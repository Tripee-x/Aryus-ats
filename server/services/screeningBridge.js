/**
 * The one seam between the HTTP controllers and the screening subsystem
 * (services/index.js's createServices). Nothing else in the controllers talks
 * to the pipeline directly — this is where the per-job `screeningEngine`
 * toggle actually branches.
 *
 * Kept deliberately thin: the controllers stay in charge of HTTP, storage,
 * email and dedup. This module only does resume text extraction (with real OCR
 * fallback) and the rubric-based scoring run.
 */

const { loadConfig } = require('../config');
const { createServices } = require('./index');
const { extractDocument, IngestionError } = require('./ingestion/extract');
const { localOcr } = require('./ingestion/ocr');
const { resumeSignals } = require('./ingestion/resumeSignals');
const { parseResume: parseResumeDeterministic, ROLE_TITLE_WORDS, COMPANY_SUFFIX, TEAM_WORDS } = require('./ingestion/resumeParser');
const { isPlaceName } = require('../utils/placeNames');
const { parseContact } = require('./ingestion/resumeContact');
const { boundText } = require('../utils/boundText');
const { createResumeStructurer } = require('./ingestion/resumeStructurer');
const resumeStructurePrompt = require('./screening/prompts/resumeStructure');

let singleton = null;
function getServices() {
  if (!singleton) {
    singleton = createServices(loadConfig());
  }
  return singleton;
}

/**
 * Raw uploaded bytes -> { text, styledRuns, backgroundColor }, using the
 * ingestion pipeline (PDF/DOCX extraction with real OCR fallback for scanned
 * documents, not a plain pdf-parse call). Throws with a human-readable
 * `.message` and `.code` (UNREADABLE_FILE | NEEDS_OCR | EXTRACTION_FAILED |
 * NOT_A_RESUME) on failure — callers should turn that into a 400/422.
 *
 * `styledRuns` carries colour/font-size per text run (empty when OCR was
 * used, or the source format has none) — the input integrityGate.js's
 * `hiddenTextFindingsAt` needs, and which the plain-text-only
 * `extractResumeText` below drops. `backgroundColor` is left undefined: no
 * extractor here computes a page background, so callers that pass it to
 * hiddenTextFindingsAt/scanHiddenText get that function's own white-page
 * default.
 *
 * The not-a-resume gate runs INSIDE this function, same order as
 * extractResumeText: before any hidden-text check a caller runs on the
 * result, and before any scoring.
 */
async function extractResumeWithStyles(buffer, fileName) {
  const result = await extractDocument(buffer, {
    fileName,
    ocr: (buf) => localOcr(buf, { fileName }),
  });
  if (!result.ok) {
    const err = new Error(result.reason || 'Could not read this resume file.');
    err.code = result.code;
    throw err;
  }
  const signals = resumeSignals(result.text);
  if (!signals.isResume) {
    const err = new Error(signals.reason);
    err.code = 'NOT_A_RESUME';
    throw err;
  }
  return { text: result.text, styledRuns: result.styledRuns || [], backgroundColor: undefined };
}

/**
 * Raw uploaded bytes -> resume text only. Kept for the many existing callers
 * that only ever wanted the text (autofill/parse-only endpoints, re-reads of
 * an already-stored resume) — same extraction, same errors, just the `.text`
 * of extractResumeWithStyles's result.
 */
async function extractResumeText(buffer, fileName) {
  const { text } = await extractResumeWithStyles(buffer, fileName);
  return text;
}

/**
 * The human gate.
 *
 * A rubric must be read and frozen by a person before it can score anyone (see
 * schema.prisma's comment on RubricVersion.status and
 * screeningRunner.freezeRubric). Compiling and freezing automatically here
 * would mean the rubric every candidate for a job is judged against was written
 * and authorised with no person in the loop, and a bad rubric is not one bad
 * screening, it is every screening for that role.
 *
 * So this only READS. A job with no frozen rubric is not scored; the recruiter
 * is told to review and finalise it first (controllers/screeningRubricController.js
 * serves that screen, and freezing there scores everyone who was waiting).
 *
 * A draft compiled but not yet frozen is reported differently from nothing at
 * all, because those are different things for the recruiter to do.
 */
async function requireFrozenRubric(jobId) {
  const { db } = getServices();
  const frozen = await db.rubricVersion.findFirst({ where: { jobId, status: 'frozen' }, orderBy: { version: 'desc' } });
  if (frozen) return frozen;

  const draft = await db.rubricVersion.findFirst({ where: { jobId }, orderBy: { version: 'desc' } });
  const err = new Error(
    draft
      ? 'This job\'s screening rubric is still a draft. Review the weights and finalise it before candidates can be scored.'
      : 'This job has no screening rubric yet. Generate one from the job description and finalise it before candidates can be scored.'
  );
  err.code = 'RUBRIC_NOT_FROZEN';
  err.statusCode = 409;
  err.hasDraft = Boolean(draft);
  throw err;
}

/**
 * Score one application with the rubric-based pipeline (resume ingestion + PII
 * masking + integrity scan, evidence-gated scoring against the job's FROZEN
 * rubric). Throws RUBRIC_NOT_FROZEN when a person has not yet finalised that
 * rubric — scoring against an unreviewed rubric is the one thing the freeze
 * gate exists to stop. Returns the CandidateScore row (classification,
 * overallScore, summaryJson, etc.) — callers decide how much of that to mirror
 * into the Application columns.
 */
async function runAdvancedScreening(applicationId, actorId = 'system') {
  const { screeningRunner, db } = getServices();
  const application = await db.application.findUnique({ where: { id: applicationId }, select: { jobId: true } });
  if (!application) throw new Error(`Application ${applicationId} not found`);

  await requireFrozenRubric(application.jobId);
  const score = await screeningRunner.scoreApplication({ applicationId, actorId });

  // scoreApplication persists parsedResumeJson (encrypted at rest) via the
  // pipeline's own write path but doesn't return it. Re-read it through the
  // SAME wrapped client so the caller gets it already decrypted — reading it
  // through the plain `prisma` client would hand back raw ciphertext.
  const { parsedResumeJson } = await db.application.findUnique({ where: { id: applicationId }, select: { parsedResumeJson: true } });

  return { score, parsedResumeJson };
}

/**
 * JD autofill, routed through the extraction pipeline (services/job/jdParser)
 * rather than the older jdParserService. Two independent reasons:
 *
 *   1. When its Groq call fails, jdParserService's catch block returns an
 *      all-null result with an HTTP 200, so the form silently renders empty
 *      instead of surfacing a failure.
 *   2. This pipeline keeps an unstated salary or opening count empty rather
 *      than coercing it to a hard zero (`Number(null)`), filters the skill list
 *      (a JD can otherwise yield dozens of "skills" such as "unit economics"),
 *      and classifies the interview questions.
 *
 * Uses the same DeepSeek-backed model gateway the screening engine itself
 * uses (STRUCTURED_PARSE / TIERS.LITE), so it depends on DEEPSEEK_API_KEY
 * and not on GROQ_API_KEY.
 */
async function parseJobDescription(jdText) {
  const { jdParser } = getServices();
  return jdParser.parseJd(jdText);
}

/**
 * Manual candidate upload's resume-to-fields autofill, routed through the
 * ingestion pipeline.
 *
 * Deterministic-first (services/ingestion/resumeParser.js — the same parser the
 * screening pipeline scores every candidate with), falling back to a single
 * DeepSeek-backed call ONLY when the deterministic pass finds no usable work
 * history (services/ingestion/resumeStructurer.js's coverage check) — most
 * resumes cost nothing here. Contact fields (email/phone/location/links) come
 * from resumeContact.js, which the screening pipeline deliberately never touches
 * (identity is masked out of every model call) but which a recruiter's upload
 * form legitimately needs filled in.
 *
 * `projects[].technologies` must be a real array: given a JSON-stringified
 * string, the client's `Array.isArray` check fails and it renders the raw
 * `["React"]` text as a tag.
 */
// structureResume isn't exposed on getServices() — services/index.js builds it
// only as a private dependency of screeningRunner, wired to the SAME (logged)
// gateway exposed here as screeningModelGateway. Build one more instance from
// that same gateway rather than reaching into screeningRunner's internals.
let structurer = null;
function getStructurer() {
  if (!structurer) {
    const { screeningModelGateway } = getServices();
    structurer = createResumeStructurer({
      runCall: screeningModelGateway.callModel,
      structurePrompt: resumeStructurePrompt,
    }).structure;
  }
  return structurer;
}

/**
 * "Backend Engineer, Example Retail" over its dates is read as company, title. For the form
 * the side that names a job is the title. Only here: the scoring reads the resume itself, so
 * a score never changes with this.
 */
function titleBeforeCompany({ company, role }) {
  const swapped = company && role
    && ROLE_TITLE_WORDS.test(company) && !COMPANY_SUFFIX.test(company)
    && !ROLE_TITLE_WORDS.test(role) && !TEAM_WORDS.test(role) && !isPlaceName(role);
  return swapped ? { company: role, role: company } : { company: company || '', role: role || '' };
}

async function parseApplicantResume(text) {
  // A candidate may send this text in a request body, not only through a file.
  const resumeText = boundText(text);
  const structureResume = getStructurer();
  const deterministic = parseResumeDeterministic(resumeText);
  const facts = await structureResume({
    resumeText,
    deterministic,
    meta: { feature: 'resume_upload' },
  });
  const contact = parseContact(resumeText, { name: deterministic && deterministic.name });

  const experience = (facts.work_experience || []).map((role) => ({
    ...titleBeforeCompany(role),
    duration: [role.start_date, role.end_date || 'Present'].filter(Boolean).join(' - '),
    location: role.location || '',
    description: role.description || '',
  }));
  const education = (facts.education || []).map((entry) => ({
    institution: entry.institution || '',
    degree: entry.degree || '',
    fieldOfStudy: '',
    year: entry.year || entry.end_year || '',
    grade: '',
  }));
  const projects = (facts.projects || []).map((project) => ({
    name: project.name || '',
    technologies: Array.isArray(project.technologies) ? project.technologies : [],
    description: project.description || '',
  }));

  return {
    name: facts.name || null,
    email: contact.email || null,
    phone: contact.phone || null,
    location: contact.location || null,
    linkedIn: contact.linkedIn || null,
    github: contact.github || null,
    totalYearsExperience: facts.total_experience_years ?? null,
    experience,
    education,
    projects,
    skills: facts.skills || [],
  };
}

module.exports = {
  getServices,
  extractResumeText,
  extractResumeWithStyles,
  requireFrozenRubric,
  runAdvancedScreening,
  parseJobDescription,
  parseApplicantResume,
  IngestionError,
};
