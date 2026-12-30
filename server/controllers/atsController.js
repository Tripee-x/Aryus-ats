const { readFileToBuffer } = require('../utils/fileBuffer');
const { uploadBufferAsRaw } = require('../utils/uploadToCloudinary');
const { isSameResumeText, getResumeHash } = require('../utils/resumeDeduplication');
const { createDedup } = require('../services/ingestion/dedup');
const {
    normalizeScreeningQuestions,
    canonicalizeScreeningAnswers,
    getScreeningCompletion,
    shouldWaitForScreening
} = require('../utils/screeningAnswers');

const prisma = require('../utils/prismaClient');
const { guardJob, assertJobAccess, jobIdOfApplication, jobIdOfBatch } = require('../utils/jobAccess');
const {
    createParseBatch, createBatchApplications, releaseStoredResume, profileFieldsFromResume, DEFAULT_SCORE_CONCURRENCY,
} = require('../services/ats/bulkUpload');
const { storageKeyOf } = require('../services/compliance/retention');
const { checkIngestionIntegrity } = require('../services/ingestion/integrityGate');
const { headlineScore } = require('../services/screening/headlineScore');
const { assertNotDemoAccount, assertExternalAllowed, isDemoError, sendDemoError } = require('../services/demo/config');
const { longPoll } = require('../utils/longPoll');

const NO_CALLS = 'The demo does not make phone calls. Choose another way to collect the screening answers.';

// Deletes a file bulk parse stored, by the URL it returned. Only the
// authenticated /api/files/ URLs storage.put mints are ours to remove.
const removeStoredFile = async (url) => {
    const key = storageKeyOf(url);
    if (!key) return;
    const { getServices } = require('../services/screeningBridge');
    await getServices().storage.remove(key);
};
const { mapWithConcurrency } = require('../utils/concurrency');
const { buildReportFilename } = require('../utils/reportFilename');

const safeParseList = (value) => {
    if (Array.isArray(value)) return value;
    if (!value) return [];
    try {
        const parsed = typeof value === 'string' ? JSON.parse(value) : value;
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
};

const normalizeTextField = (value) => {
    const text = String(value || '').trim();
    return text || null;
};

const normalizeLpaValue = (value, label) => {
    if (value == null || value === '') return null;
    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric < 0) {
        throw new Error(`${label} must be a valid number in LPA.`);
    }
    return numeric.toString();
};

const normalizeExperienceEntries = (entries) => safeParseList(entries)
    .map((item) => ({
        company: String(item?.company || '').trim(),
        role: String(item?.role || '').trim(),
        duration: String(item?.duration || '').trim(),
        location: String(item?.location || '').trim(),
        description: String(item?.description || '').trim()
    }))
    .filter((item) => Object.values(item).some(Boolean));

const normalizeEducationEntries = (entries) => safeParseList(entries)
    .map((item) => ({
        institution: String(item?.institution || '').trim(),
        degree: String(item?.degree || '').trim(),
        fieldOfStudy: String(item?.fieldOfStudy || '').trim(),
        year: String(item?.year || '').trim(),
        grade: String(item?.grade || '').trim()
    }))
    .filter((item) => Object.values(item).some(Boolean));

const normalizeProjectEntries = (entries) => safeParseList(entries)
    .map((item) => ({
        name: String(item?.name || '').trim(),
        technologies: Array.isArray(item?.technologies)
            ? item.technologies.map((technology) => String(technology || '').trim()).filter(Boolean)
            : String(item?.technologies || '').split(',').map((technology) => technology.trim()).filter(Boolean),
        description: String(item?.description || '').trim()
    }))
    .filter((item) => item.name || item.technologies.length || item.description);

const buildEnteredProfileText = ({
    candidateName, candidateEmail, phone, location, linkedIn, github, totalExperience,
    currentCompany, noticePeriod, workAuthorization, experience, education, projects, answers
}) => [
    `Candidate: ${candidateName || ''}`,
    `Email: ${candidateEmail || ''}`,
    phone ? `Phone: ${phone}` : '',
    location ? `Location: ${location}` : '',
    linkedIn ? `LinkedIn: ${linkedIn}` : '',
    github ? `Portfolio: ${github}` : '',
    totalExperience ? `Total experience: ${totalExperience} years` : '',
    currentCompany ? `Current or last company: ${currentCompany}` : '',
    noticePeriod ? `Notice period: ${noticePeriod}` : '',
    workAuthorization ? `Work authorization: ${workAuthorization}` : '',
    experience.length ? `Experience:\n${experience.map((item) => [item.role, item.company, item.duration, item.location, item.description].filter(Boolean).join(' | ')).join('\n')}` : '',
    education.length ? `Education:\n${education.map((item) => [item.degree, item.fieldOfStudy, item.institution, item.year, item.grade].filter(Boolean).join(' | ')).join('\n')}` : '',
    projects.length ? `Projects:\n${projects.map((item) => [item.name, item.technologies.join(', '), item.description].filter(Boolean).join(' | ')).join('\n')}` : '',
    answers.length ? `Screening responses:\n${answers.map((item) => `${item.question || 'Question'}: ${item.answer || ''}`).join('\n')}` : ''
].filter(Boolean).join('\n');

// Re-scores running in THIS process, by applicationId. A second click (or a
// second tab) while one is in flight waits for the same outcome instead of
// paying for a second scoring of the same inputs.
const inFlightRescores = new Map();

// ─── Trigger ATS Scoring for a single application ───
//
// Spend guards. Without `force: true` an unchanged application gets its
// stored score back with no model call (processATSScore). A forced re-score is
// allowed once per application per 10 minutes. While the scoring queue is
// already scoring the application, that job is returned rather than a second
// scoring started.
const scoreApplication = async (req, res) => {
    try {
        const { applicationId } = req.params;
        if (!(await guardJob(req, res, await jobIdOfApplication(applicationId)))) return;
        const force = req.body?.force === true;

        const { PENDING } = require('../services/jobs/scoringQueue');
        const queued = await prisma.scoringJob.findFirst({
            where: { applicationId, kind: 'score', status: { in: PENDING } },
            orderBy: { createdAt: 'desc' },
            select: { id: true, status: true },
        });
        if (queued) {
            return res.status(202).json({
                message: 'This candidate is already being scored. The score appears when that run finishes.',
                code: 'SCORING_IN_PROGRESS',
                job: { id: queued.id, status: queued.status },
            });
        }

        let outcome;
        if (inFlightRescores.has(applicationId)) {
            outcome = await inFlightRescores.get(applicationId);
        } else {
            if (force) {
                const { FORCED_RESCORE_WINDOW_MS } = require('../services/screening/scoreReuse');
                const last = await prisma.activityLog.findFirst({
                    where: { applicationId, action: 'ats_rescore_forced', createdAt: { gte: new Date(Date.now() - FORCED_RESCORE_WINDOW_MS) } },
                    orderBy: { createdAt: 'desc' },
                    select: { createdAt: true },
                });
                if (last) {
                    const retryAfterSeconds = Math.max(1, Math.ceil((new Date(last.createdAt).getTime() + FORCED_RESCORE_WINDOW_MS - Date.now()) / 1000));
                    res.set?.('Retry-After', String(retryAfterSeconds));
                    return res.status(429).json({
                        error: `This candidate was force re-scored less than 10 minutes ago. Try again in ${Math.ceil(retryAfterSeconds / 60)} minute(s).`,
                        code: 'FORCED_RESCORE_TOO_SOON',
                        retryAfterSeconds,
                    });
                }
            }
            const { processATSScore } = require('./applicationController');
            const run = processATSScore(applicationId, { force });
            inFlightRescores.set(applicationId, run);
            try {
                outcome = await run;
            } finally {
                inFlightRescores.delete(applicationId);
            }
            // Recorded after the fact, so a forced read that scored nobody (no
            // frozen rubric, a cancelled run, an error) does not use up the window.
            if (force && outcome && outcome.status === 'scored') {
                await prisma.activityLog.create({
                    data: {
                        applicationId,
                        action: 'ats_rescore_forced',
                        details: JSON.stringify({ scoreId: outcome.scoreId || null, actorId: req.user?.userId || null }),
                    },
                });
            }
        }

        // A re-score that scored nobody is not "completed". The recruiter clicked
        // for a fresh read; tell them why there is not one.
        if (outcome && outcome.status === 'waiting_for_rubric') {
            return res.status(409).json({
                error: outcome.reason,
                code: 'RUBRIC_NOT_FROZEN',
                hasDraft: outcome.hasDraft,
                jobId: outcome.jobId,
            });
        }
        if (outcome && outcome.status === 'discarded') {
            return res.status(409).json({ error: 'The screening run was cancelled before this candidate was scored.', code: 'RUN_CANCELLED' });
        }

        const updated = await prisma.application.findUnique({
            where: { id: applicationId },
            select: { atsScore: true, atsBreakdown: true, matchedSkills: true, missingSkills: true, aiSummary: true, status: true }
        });

        res.json({
            message: outcome && outcome.reused
                ? 'Nothing changed since the last score (same resume, same rubric), so the stored score stands. No model was called.'
                : 'ATS scoring completed',
            scored: outcome || null,
            data: updated,
        });
    } catch (err) {
        console.error('[scoreApplication] Error:', err);
        res.status(err.statusCode || 500).json({ error: err.message, code: err.code });
    }
};

// ─── Download a candidate's report as a PDF ───
const downloadCandidateReport = async (req, res) => {
    try {
        const { applicationId } = req.params;

        // Narrow lookup first (jobId only), same order bulkCommit/bulkStatus
        // below use: guardJob runs before the wider candidate/job read.
        if (!(await guardJob(req, res, await jobIdOfApplication(applicationId)))) return;

        const application = await prisma.application.findUnique({
            where: { id: applicationId },
            include: {
                candidate: { select: { name: true } },
                job: { select: { title: true } },
            },
        });
        if (!application) return res.status(404).json({ error: 'Application not found' });

        // The latest score for this application: the same narrow-id-then-full-row
        // shape applicationController.js's syncApplicationWithLatestScore uses.
        // The full row has to come from the screening services' db client, not
        // this file's own `prisma`: CandidateScore.summaryJson is encrypted at
        // rest (db/encryptedFields.js), and only that client's field-encryption
        // extension decrypts it. Reading it through `prisma` here would hand
        // buildCandidateReportModel a ciphertext string where it expects an
        // object, silently emptying every section that reads summaryJson
        // (mustHaves, risks, recruiterRead) rather than failing loudly.
        const latestScoreId = (await prisma.candidateScore.findFirst({
            where: { applicationId },
            orderBy: { createdAt: 'desc' },
            select: { id: true },
        }))?.id;

        const refuseNotScored = () => res.status(409).json({
            error: 'This candidate has not been scored yet — there is no report to download.',
            code: 'NOT_SCORED',
        });
        if (!latestScoreId) return refuseNotScored();

        const { getServices } = require('../services/screeningBridge');
        const db = getServices().db;
        const score = await db.candidateScore.findUnique({ where: { id: latestScoreId } });
        if (!score) return refuseNotScored();

        const rubric = score.rubricVersionId
            ? await db.rubricVersion.findUnique({ where: { id: score.rubricVersionId } })
            : null;

        // What the report needs beyond the score row: the parse-time facts, of which the report
        // reads only the three experience figures, and the review reasons the scoring run
        // logged. Both are encrypted at rest (Application.parsedResumeJson, ScreeningDecisionLog.detailJson),
        // so they too are read through the screening services' db client. A failure here costs the years
        // line and the reasons, never the download.
        let facts;
        let reviewReasons;
        try {
            const parsed = await db.application.findUnique({ where: { id: applicationId }, select: { parsedResumeJson: true } });
            facts = parsed ? parsed.parsedResumeJson : undefined;
            const logged = db.screeningDecisionLog
                ? await db.screeningDecisionLog.findFirst({
                    where: { applicationId, action: 'candidate_scored' },
                    orderBy: { createdAt: 'desc' },
                    select: { detailJson: true },
                })
                : null;
            reviewReasons = logged && logged.detailJson ? logged.detailJson.reviewReasons : undefined;
        } catch (err) {
            console.error('[downloadCandidateReport] facts / review reasons unavailable:', err.message);
        }

        const { buildCandidateReportModel } = require('../services/report/candidateReportModel');
        const { renderCandidateReportPdf } = require('../services/report/candidateReportPdf');
        // Which of the job's required skills this rubric does not score: a rubric frozen without the
        // coverage check reads as fully assessed otherwise. The model never reads the JD, so only the
        // finished sentence is handed over. A failure costs the notice, never the download.
        let coverageNotice = null;
        try {
            const jobRow = await prisma.job.findUnique({ where: { id: application.jobId }, select: { description: true, requiredSkills: true } });
            coverageNotice = require('../services/screening/jdCoverage').uncheckedNoticeFor({ job: jobRow, rubricVersion: rubric });
        } catch (err) {
            console.error('[downloadCandidateReport] coverage notice unavailable:', err.message);
        }
        const model = buildCandidateReportModel({ application, score, rubric, facts, reviewReasons, coverageNotice });

        // Candidate name and job title are typed by people this endpoint does
        // not otherwise trust with header content — sanitized to [A-Za-z0-9._-]
        // only so neither can inject a header (a quote or CR/LF breaking out of
        // the quoted filename) or a path-traversal segment (a stripped `/`
        // leaves no `../` for anything to resolve).
        const filename = buildReportFilename(model.header.candidateName, model.header.jobTitle);

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

        await renderCandidateReportPdf(model, res);
    } catch (err) {
        console.error('[downloadCandidateReport] Error:', err);
        // The PDF is streamed straight to `res`; once a chunk has gone out the
        // headers are already flushed and a JSON error body can no longer be
        // sent — this only fires for a failure before streaming started.
        if (!res.headersSent) {
            res.status(err.statusCode || 500).json({ error: err.message });
        }
    }
};

// ─── Batch Score all pending applications for a job ───
const batchScoreJob = async (req, res) => {
    try {
        const { jobId } = req.params;
        // The route's roleGuard admits recruitment_manager, who is scoped by
        // allocation, not by role. Without this check a jobId alone would be enough to
        // start a scoring run over another company's pending applications.
        if (!(await guardJob(req, res, jobId))) return;

        // ?all=true also re-queues applications already scored, for a job whose
        // rubric was recompiled and re-frozen: freeze enqueues only the waiting
        // ones, so the rest would keep old-rubric scores.
        const all = req.query?.all === 'true';
        const applications = await prisma.application.findMany({
            where: all ? { jobId } : { jobId, atsScore: null },
            include: { job: true }
        });

        if (applications.length === 0) {
            return res.json({ message: 'No pending applications to score', count: 0 });
        }

        // The same gate processATSScore applies, so a deferred (score-now)
        // staff submission is not held back here by a second copy of the rule.
        const eligibleApplications = applications.filter((application) => (
            !shouldWaitForScreening(application, application.job)
        ));
        const waitingForScreening = applications.length - eligibleApplications.length;
        if (!eligibleApplications.length) {
            return res.json({
                message: `${waitingForScreening} application(s) are waiting for screening answers`,
                count: 0,
                waitingForScreening
            });
        }

        // Durable, not fire-and-forget: each application becomes a leased
        // ScoringJob row, so a restart mid-run does not lose track of who was
        // queued.
        const { getScoringQueue } = require('../services/jobs');
        let count = 0;
        let refusal = null;
        for (const app of eligibleApplications) {
            const queued = await getScoringQueue().enqueueScore({ applicationId: app.id, onRefused: (err) => { refusal = err; } });
            if (queued !== null) count += 1;
        }

        res.json({
            message: `Queued ${count} application(s) for scoring` +
                (waitingForScreening ? `; ${waitingForScreening} waiting for screening answers` : '') +
                (refusal ? `; ${eligibleApplications.length - count} not scored. ${refusal.message}` : ''),
            count,
            waitingForScreening,
            ...(refusal && { code: refusal.code })
        });
    } catch (err) {
        console.error('[batchScoreJob] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Parse Resume (standalone) ───
const parseResume = async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ error: 'Resume file is required' });

        const dataBuffer = await readFileToBuffer(req.file);
        // The shared ingestion pipeline, not pdfService.js's parsePDF. parsePDF can flatten a
        // resume onto one line with no \n at all, and every downstream section, name and
        // line-based parser reads lines, so that alone can blank the candidate's name.
        // extractResumeText (services/ingestion/extract.js, the same extractor the screening
        // pipeline scores every application with) preserves real line breaks.
        const { extractResumeText, parseApplicantResume } = require('../services/screeningBridge');
        const text = await extractResumeText(dataBuffer, req.file.originalname);
        const parsed = await parseApplicantResume(text);

        res.json({ text, parsed });
    } catch (err) {
        console.error('[parseResume] Error:', err);
        const status = err.code ? 422 : 500;
        res.status(status).json({ error: err.message, code: err.code });
    }
};

/**
 * Candidate + resume storage + Application, shared by the single manual
 * upload (manualUpload) and the bulk commit path (bulkCommit / commitBatch), so the
 * resume de-duplication (isSameResumeText against the candidate's own prior
 * applications) and the choice of storage backend exist only once.
 *
 * It covers everything from the candidate lookup through Application creation. The
 * callers keep the initial validation, the guardJob call, the job-status check, resume
 * extraction (they resolve `resumeText`/`dataBuffer`/`resumeFileName` first, because
 * bulk commit has no upload to read), the activity-log entry and the ATS-scoring
 * trigger, because bulk upload does not do those the same way (no `manual_upload`
 * activity log row). Both callers pass `screeningMode`, which processATSScore's
 * screening gate (shouldWaitForScreening) reads.
 *
 * `storedResumeUrl` is set by the bulk path, which stored the file at parse
 * time; storage upload below is skipped for it.
 *
 * `job` is accepted but unused below; job load and the status gate both stay with the
 * caller.
 *
 * `dataBuffer` may be null (the bulk-commit path). The storage-upload branch
 * below gates on `dataBuffer` being truthy, so a null buffer just
 * skips storage upload and leaves `resumeUrl` as whatever the de-dup step set
 * it to: `storedResumeUrl` for a brand new candidate/resume (null if the
 * caller stored nothing).
 *
 * `extraFields` carries everything manualUpload collects that bulk upload
 * does not: the candidate's location/linkedIn/github, and the Application's
 * totalExperience/CTC/notice period/experience-education-project details/
 * screening answers/submittedBy* trio. Bulk upload passes `{}`, so a bulk-created
 * application gets those fields empty or default (schema defaults for the JSON-array
 * columns, null otherwise), to be filled in later by whoever reviews the batch.
 *
 * `resumeHash` is the sha256 of the uploaded file, the same fingerprint the
 * candidate apply path stores (utils/resumeDeduplication.js getResumeHash). The
 * single upload computes it from `dataBuffer`; bulk commit has no buffer, so it
 * passes the hash parse time recorded on the item. It is written on the
 * Application and fed to the same advisory duplicate check the candidate path
 * runs: another account on this job with the same file, phone or email marks the
 * new row `duplicateOfId`. Never blocking, never skipping; a failed check is logged
 * and the application is created without the mark.
 *
 * Returns { applicationId, candidateId, duplicate, resumeUrl }. `resumeUrl` is
 * the file the application points at, so bulk commit can tell whether the
 * file it stored at parse time was kept or replaced by a reused one.
 * `duplicate: true` means this candidate already has an application on this job
 * (applicationId is null in that case). The caller decides whether that is an error
 * (single upload: yes, 400) or a skip (bulk commit: yes, one `skipped_duplicate` row).
 *
 * checkIngestionIntegrity(text) runs here, where both callers meet, before the
 * Application row is created. It throws (err.code = 'LANGUAGE_UNSUPPORTED') rather
 * than persisting an unscoreable resume. `ingestionIntegrityJson` is the caller's
 * already-computed hidden-text finding (hiddenTextFindingsAt, run while the
 * upload's styledRuns still existed: manualUpload runs it fresh, bulkCommit passes
 * through what parse time recorded on the BulkUploadItem). It is never recomputed
 * here: this function never sees a buffer's styled runs, only text.
 */
const createApplicationFromResume = async ({
    jobId, job: _job, candidateName, candidateEmail, phone,
    resumeText, dataBuffer, resumeFileName, resumeHash: providedResumeHash = null,
    storedResumeUrl = null, screeningMode = null,
    ingestionIntegrityJson = null,
    extraFields = {},
    // Location / LinkedIn / GitHub read off the resume itself. Unlike
    // extraFields, which is what a recruiter typed or confirmed, these only ever
    // fill a blank: they never replace what the recruiter entered here or what the
    // candidate record already holds. The bulk path is the one that passes them,
    // because its review table has no columns for these three.
    parsedContact = {},
}) => {
    const integrityProblem = checkIngestionIntegrity({ text: resumeText });
    if (integrityProblem) {
        const err = new Error(integrityProblem.reason);
        err.code = integrityProblem.code;
        err.statusCode = 422;
        throw err;
    }

    const {
        location, linkedIn, github,
        totalExperience, relevantExperience, currentCompany, currentCTC, expectedCTC,
        noticePeriod, workAuthorization, currentLocation, preferredLocation,
        experienceDetails, educationDetails, projectDetails, questionnaireAnswers,
        submittedById = null, submittedByName = null, submittedByRole = null,
    } = extraFields;

    const normalizedEmail = String(candidateEmail).trim().toLowerCase();
    // storedResumeUrl: the bulk path stored the file at parse time (its buffer
    // is gone by commit), so it arrives already stored.
    let resumeUrl = storedResumeUrl;
    let resumeReused = false;

    assertNotDemoAccount(normalizedEmail);

    // Find or create candidate user
    let candidate = await prisma.candidate.findUnique({ where: { email: normalizedEmail } });
    if (candidate) {
        const existing = await prisma.application.findFirst({
            where: { jobId, candidateId: candidate.id }
        });
        if (existing) {
            return { applicationId: null, candidateId: candidate.id, duplicate: true, resumeUrl: null };
        }

        if (isSameResumeText(resumeText, candidate.resumeText)) {
            // `|| resumeUrl`: a reused resume with no stored file must not wipe
            // the file the bulk path already stored (storedResumeUrl).
            resumeUrl = candidate.resumeUrl || resumeUrl;
            resumeFileName = candidate.resumeFileName || resumeFileName;
            resumeReused = true;
        } else if (resumeText) {
            const previousApplications = await prisma.application.findMany({
                where: { candidateId: candidate.id },
                select: { resumeText: true, resumeUrl: true, resumeFileName: true }
            });
            const storedApplication = previousApplications.find((application) => (
                isSameResumeText(resumeText, application.resumeText)
            ));
            if (storedApplication) {
                resumeUrl = storedApplication.resumeUrl || resumeUrl;
                resumeFileName = storedApplication.resumeFileName || resumeFileName;
                resumeReused = true;
            }
        }
    }

    if (dataBuffer && !resumeReused && !storedResumeUrl) {
        // Which storage backend a resume lands in is infrastructure, not a
        // screeningEngine choice, so it depends only on whether Cloudinary is
        // configured. Without CLOUDINARY_CLOUD_NAME/API_KEY/API_SECRET an upload
        // there fails with "Must supply api_key", so it falls back to the storage
        // driver (services/storage/index.js).
        const hasCloudinary = Boolean(
            process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET
        );
        if (!hasCloudinary) {
            const { getServices } = require('../services/screeningBridge');
            const stored = await getServices().storage.put(dataBuffer, { fileName: resumeFileName, prefix: 'resumes' });
            resumeUrl = stored.url;
        } else {
            const uploadResult = await uploadBufferAsRaw({
                buffer: dataBuffer,
                folder: 'interview-agent/manual-applications',
                originalName: resumeFileName,
                publicIdPrefix: 'manual_resume',
                uniqueKey: `${candidateEmail}_${jobId}_${Date.now()}`
            });
            resumeUrl = uploadResult?.secure_url || null;
        }
    }

    if (!candidate) {
        const bcrypt = require('bcryptjs');
        candidate = await prisma.candidate.create({
            data: {
                email: normalizedEmail,
                name: candidateName,
                password: await bcrypt.hash(require('crypto').randomBytes(8).toString('hex'), 10),
                phone: normalizeTextField(phone),
                location: normalizeTextField(location) || normalizeTextField(parsedContact.location),
                linkedIn: normalizeTextField(linkedIn) || normalizeTextField(parsedContact.linkedIn),
                github: normalizeTextField(github) || normalizeTextField(parsedContact.github),
                resumeText,
                resumeFileName,
                resumeUrl
            }
        });
    } else {
        candidate = await prisma.candidate.update({
            where: { id: candidate.id },
            data: {
                name: normalizeTextField(candidateName) || candidate.name,
                phone: normalizeTextField(phone) || candidate.phone,
                location: normalizeTextField(location) || candidate.location || normalizeTextField(parsedContact.location),
                linkedIn: normalizeTextField(linkedIn) || candidate.linkedIn || normalizeTextField(parsedContact.linkedIn),
                github: normalizeTextField(github) || candidate.github || normalizeTextField(parsedContact.github),
                resumeText: resumeText || candidate.resumeText,
                resumeFileName: resumeFileName || candidate.resumeFileName,
                resumeUrl: resumeUrl || candidate.resumeUrl
            }
        });
    }

    const experience = experienceDetails || [];
    const education = educationDetails || [];
    const projects = projectDetails || [];
    const answers = questionnaireAnswers || [];

    const atsEvidenceText = resumeText || buildEnteredProfileText({
        candidateName, candidateEmail: normalizedEmail, phone, location, linkedIn, github,
        totalExperience, currentCompany, noticePeriod, workAuthorization,
        experience, education, projects, answers
    });

    // Same file, phone or email as someone else already on this job? Advisory, like
    // the candidate apply path (applicationController.submitApplication): recorded
    // on the row and shown in the applicants list, never blocking and never skipping.
    const resumeHash = providedResumeHash || getResumeHash(dataBuffer);
    let duplicateOfId = null;
    try {
        const found = await createDedup({ db: prisma }).findDuplicate({
            jobId, candidateId: candidate.id, resumeHash, phone, email: normalizedEmail,
        });
        duplicateOfId = found ? found.applicationId : null;
    } catch (err) {
        console.error('[createApplicationFromResume] duplicate check failed (continuing):', err.message);
    }

    // Create application
    const application = await prisma.application.create({
        data: {
            jobId,
            candidateId: candidate.id,
            duplicateOfId,
            totalExperience: totalExperience ? parseFloat(totalExperience) : null,
            relevantExperience: relevantExperience ? parseFloat(relevantExperience) : null,
            currentCompany: normalizeTextField(currentCompany),
            currentCTC: currentCTC ?? null,
            expectedCTC: expectedCTC ?? null,
            noticePeriod: normalizeTextField(noticePeriod),
            workAuthorization: normalizeTextField(workAuthorization),
            currentLocation: normalizeTextField(currentLocation),
            preferredLocation: normalizeTextField(preferredLocation),
            experienceDetails: JSON.stringify(experience),
            educationDetails: JSON.stringify(education),
            projectDetails: JSON.stringify(projects),
            questionnaireAnswers: JSON.stringify(answers),
            resumeText: atsEvidenceText,
            resumeUrl,
            resumeFileName,
            resumeHash,
            ingestionIntegrityJson,
            submissionSource: 'staff_submission',
            screeningMode,
            submittedById,
            submittedByName,
            submittedByRole,
            status: 'applied',
            pipelineStage: 'applied',
            vendorId: null
        }
    });

    return { applicationId: application.id, candidateId: candidate.id, duplicate: false, resumeUrl: resumeUrl || null };
};

// ─── Manual Candidate Upload ───
const manualUpload = async (req, res) => {
    try {
        const {
            jobId, candidateName, candidateEmail, phone, location, linkedIn, github,
            totalExperience, relevantExperience, currentCompany, currentCTC, expectedCTC,
            noticePeriod, workAuthorization, currentLocation, preferredLocation,
            experienceDetails, educationDetails, projectDetails, questionnaireAnswers, screeningMode
        } = req.body;

        if (!jobId || !candidateName || !candidateEmail) {
            return res.status(400).json({ error: 'Job, candidate name and candidate email are required' });
        }

        // The route's roleGuard admits recruiter and recruitment_manager, both
        // scoped by allocation, not by role. Without this check a jobId alone would
        // be enough to attach a candidate and their resume to a job outside the
        // uploader's allocated companies.
        if (!(await guardJob(req, res, jobId))) return;

        const job = await prisma.job.findUnique({ where: { id: jobId } });
        if (!job) return res.status(404).json({ error: 'Job not found' });
        if (job.status !== 'published') {
            return res.status(400).json({ error: 'Applications can only be submitted for published jobs.' });
        }

        const normalizedExperienceDetails = normalizeExperienceEntries(experienceDetails);
        const normalizedEducationDetails = normalizeEducationEntries(educationDetails);
        const normalizedProjectDetails = normalizeProjectEntries(projectDetails);
        const configuredQuestions = normalizeScreeningQuestions(job.screeningQuestions);
        const requestedScreeningMode = configuredQuestions.length
            ? String(screeningMode || '').trim().toLowerCase()
            : 'not_required';
        if (configuredQuestions.length && !['manual', 'ai_call', 'deferred'].includes(requestedScreeningMode)) {
            return res.status(400).json({ error: 'Choose how screening answers will be collected.' });
        }

        const submittedAnswers = canonicalizeScreeningAnswers(job.screeningQuestions, questionnaireAnswers);
        const normalizedAnswers = requestedScreeningMode === 'manual' ? submittedAnswers : [];
        const screeningCompletion = getScreeningCompletion(job.screeningQuestions, normalizedAnswers);
        if (requestedScreeningMode === 'manual' && !screeningCompletion.complete) {
            return res.status(400).json({
                error: `Complete all required screening answers before submission (${screeningCompletion.answeredCount}/${screeningCompletion.questionCount} answered).`
            });
        }
        if (requestedScreeningMode === 'ai_call') assertExternalAllowed(NO_CALLS);
        if (requestedScreeningMode === 'ai_call' && !normalizeTextField(phone)) {
            return res.status(400).json({ error: 'A candidate phone number is required for AI phone screening.' });
        }
        const screeningReadyForAts = configuredQuestions.length === 0 || requestedScreeningMode === 'deferred'
            || (requestedScreeningMode === 'manual' && screeningCompletion.complete);
        const normalizedCurrentCTC = normalizeLpaValue(currentCTC, 'Current CTC');
        const normalizedExpectedCTC = normalizeLpaValue(expectedCTC, 'Expected CTC');

        // Parse resume
        let resumeText = '';
        let resumeFileName = null;
        let dataBuffer = null;
        let ingestionIntegrityJson = null;

        if (req.file) {
            try {
                dataBuffer = await readFileToBuffer(req.file);
                // The scoring engine reads straight off Application.resumeText, so every
                // upload gets the shared extraction, not pdfService.js's parsePDF, which can
                // flatten a resume onto a single line with no \n at all and blank
                // name/section detection for every downstream reader.
                const { extractResumeWithStyles } = require('../services/screeningBridge');
                const { hiddenTextFindingsAt } = require('../services/ingestion/integrityGate');
                const extracted = await extractResumeWithStyles(dataBuffer, req.file.originalname);
                resumeText = extracted.text;
                resumeFileName = req.file.originalname;
                // Computed here, once, while the file's styledRuns still exist; see
                // createApplicationFromResume's own comment on why it never recomputes
                // this. Always recorded (an empty array means "checked, found
                // nothing"), never a refusal.
                ingestionIntegrityJson = {
                    hiddenTextFindings: hiddenTextFindingsAt({
                        styledRuns: extracted.styledRuns,
                        backgroundColor: extracted.backgroundColor,
                    }),
                };
            } catch (err) {
                console.error('[manualUpload] Resume extraction error:', err);
                return res.status(400).json({ error: err.message || 'Failed to parse resume file', code: err.code });
            }
        }

        // Who gets credit for the submission: resolved once here and used both for
        // the Application (via extraFields, below) and the activity log entry a few
        // lines down.
        const uploader = await prisma.staff.findUnique({
            where: { id: req.user.userId },
            select: { id: true, name: true, email: true, role: true }
        });

        const { applicationId, candidateId, duplicate } = await createApplicationFromResume({
            jobId,
            job,
            candidateName,
            candidateEmail,
            phone,
            resumeText,
            dataBuffer,
            resumeFileName,
            ingestionIntegrityJson,
            screeningMode: requestedScreeningMode,
            extraFields: {
                location, linkedIn, github,
                totalExperience, relevantExperience, currentCompany,
                currentCTC: normalizedCurrentCTC,
                expectedCTC: normalizedExpectedCTC,
                noticePeriod, workAuthorization, currentLocation, preferredLocation,
                experienceDetails: normalizedExperienceDetails,
                educationDetails: normalizedEducationDetails,
                projectDetails: normalizedProjectDetails,
                questionnaireAnswers: normalizedAnswers,
                submittedById: req.user.userId,
                submittedByName: uploader?.name || uploader?.email || null,
                submittedByRole: uploader?.role || req.user.role || null,
            },
        });

        if (duplicate) {
            return res.status(400).json({ error: 'Application already exists for this candidate and job' });
        }

        await prisma.activityLog.create({
            data: {
                applicationId,
                action: 'manual_upload',
                details: JSON.stringify({
                    submissionSource: 'staff_submission',
                    uploadedById: req.user.userId,
                    uploadedByName: uploader?.name || uploader?.email || null,
                    uploadedByRole: uploader?.role || req.user.role || null,
                    resumeAttached: Boolean(req.file),
                    screeningMode: requestedScreeningMode,
                    screeningAnswersComplete: screeningReadyForAts
                })
            }
        });

        // Staff-submitted applications are scored only after required screening answers exist.
        // Durable, not fire-and-forget: a leased ScoringJob row survives a restart,
        // unlike an in-process promise.
        // Refused only in the demo: live AI off, or an allowance used up (services/jobs/index.js).
        let refusal = null;
        if (screeningReadyForAts) {
            const { getScoringQueue } = require('../services/jobs');
            await getScoringQueue().enqueueScore({ applicationId, onRefused: (err) => { refusal = err; } });
        }
        if (refusal) {
            return res.status(201).json({
                applicationId, candidateId, screeningMode: requestedScreeningMode, atsStatus: 'NOT_SCORED',
                code: refusal.code,
                message: `Candidate submitted but not scored. ${refusal.message}`,
            });
        }

        res.status(201).json({
            applicationId,
            candidateId,
            screeningMode: requestedScreeningMode,
            atsStatus: screeningReadyForAts ? 'SCORING' : 'WAITING_FOR_SCREENING',
            message: requestedScreeningMode === 'deferred'
                ? 'Candidate submitted. ATS scoring has started; screening answers can be collected later.'
                : screeningReadyForAts
                    ? 'Candidate submitted with screening answers. ATS scoring has started.'
                    : 'Resume uploaded. ATS scoring will begin after the recruiter-approved AI phone screening is completed.'
        });
    } catch (err) {
        if (isDemoError(err)) return sendDemoError(res, err);
        console.error('[manualUpload] Error:', err);
        if (err.message?.includes('must be a valid number in LPA')) {
            return res.status(400).json({ error: err.message });
        }
        if (err.code === 'LANGUAGE_UNSUPPORTED') {
            return res.status(422).json({ error: err.message, code: err.code });
        }
        res.status(500).json({ error: err.message });
    }
};

// A batch-addressed bulk route (commit, status, retry, a later upload chunk):
// the batch's job decides access, resolved with the narrow jobId-only lookup
// before any batch row or item (candidate PII) is read. A caller who may not act
// on that job gets exactly the answer a missing batch gets, the same 404 and
// body, so a batch id from another company cannot be confirmed to exist.
// Returns the batch's jobId when the handler may continue, null once refused.
async function guardBatch(req, res, batchId) {
    const jobId = await jobIdOfBatch(batchId);
    if (!jobId || await assertJobAccess(req.user, jobId)) {
        res.status(404).json({ error: 'Batch not found' });
        return null;
    }
    return jobId;
}

// ─── Bulk upload: phase 1, parse every file into a reviewable batch ───
// POST /api/ats/bulk-upload/parse
const bulkParse = async (req, res) => {
    try {
        // A large upload means several requests, because the server caps each
        // one (100 files, 150 MB) to bound memory. `batchId` is how a later chunk
        // lands in the batch its first chunk created instead of starting a new
        // one: the job, uploader and screening mode all come from that existing
        // batch, not from this request's body, so a later chunk cannot quietly
        // redirect the batch to a different job or answer-collection mode.
        const { batchId: appendToBatchId } = req.body;
        let existingBatch = null;
        let jobId = req.body.jobId;

        if (appendToBatchId) {
            if (!(await guardBatch(req, res, appendToBatchId))) return;
            existingBatch = await prisma.bulkUploadBatch.findUnique({ where: { id: appendToBatchId } });
            if (!existingBatch) return res.status(404).json({ error: 'Batch not found' });
            // 'committing'/'done': the review table this batch feeds has
            // already moved on, so a chunk arriving late would add rows
            // nobody reviews and nothing commits.
            if (existingBatch.status !== 'reviewing') {
                return res.status(400).json({ error: 'This batch is no longer accepting files — it has already been committed.' });
            }
            jobId = existingBatch.jobId;
        }

        if (!jobId) return res.status(400).json({ error: 'A job is required' });
        if (!(await guardJob(req, res, jobId))) return;

        // A batch cannot collect typed answers row by row, so its two modes are
        // "score now, collect answers later" and the AI phone call. An
        // existing batch keeps the mode its first chunk chose: a later
        // chunk does not get to change how the whole batch collects answers.
        const screeningMode = existingBatch
            ? existingBatch.screeningMode
            : String(req.body.screeningMode || 'deferred');
        if (screeningMode === 'ai_call') assertExternalAllowed(NO_CALLS);
        if (!existingBatch && !['deferred', 'ai_call'].includes(screeningMode)) {
            return res.status(400).json({ error: 'Choose "score now" or "AI phone screening" for this batch.' });
        }

        const files = Array.isArray(req.files) ? req.files : [];
        if (!files.length) return res.status(400).json({ error: 'Upload at least one resume' });

        if (!existingBatch) {
            const job = await prisma.job.findUnique({ where: { id: jobId } });
            if (!job) return res.status(404).json({ error: 'Job not found' });
            if (job.status !== 'published') {
                return res.status(400).json({ error: 'Applications can only be submitted for published jobs.' });
            }
        }

        const { extractResumeWithStyles, getServices } = require('../services/screeningBridge');
        const { parseResume } = require('../services/ingestion/resumeParser');
        // Contact fields (email/phone) come from resumeContact.js, NOT from
        // resumeParser.js's facts — the same split screeningBridge.js's
        // parseApplicantResume already uses for the manual-upload intake form.
        // resumeParser.js's facts shape is documented to carry no contact PII.
        const { parseContact: extractContact } = require('../services/ingestion/resumeContact');
        // Each file is checked on its own (size, then PDF/DOCX by its bytes), so
        // one bad file fails as one item instead of rejecting the batch.
        const { validateResumeFile } = require('../utils/pdfValidator');
        // Hidden text is computed here, once, while each file's styledRuns still
        // exist (never a refusal); language still refuses, through the same
        // per-file mechanism as validateFile just above.
        const { checkIngestionIntegrity, hiddenTextFindingsAt } = require('../services/ingestion/integrityGate');

        const result = await createParseBatch({
            jobId,
            // req.user.userId is the field the JWT payload carries (authController.js
            // signs { userId: user.id, ... }, never a bare `id`). req.user.id is
            // undefined on a real request, and uploadedById on BulkUploadBatch is not
            // nullable.
            uploadedById: req.user.userId,
            files: files.map((f) => ({ originalname: f.originalname, buffer: f.buffer })),
            deps: {
                prisma, extractResumeWithStyles, parseResume, extractContact, concurrency: mapWithConcurrency,
                validateFile: validateResumeFile,
                checkIngestionIntegrity, hiddenTextFindingsAt,
                storeFile: (buffer, fileName) => getServices().storage.put(buffer, { fileName, prefix: 'resumes' }),
                removeStoredFile,
            },
            screeningMode,
            appendToBatchId: existingBatch ? existingBatch.id : null,
        });

        res.json(result);
    } catch (err) {
        if (isDemoError(err)) return sendDemoError(res, err);
        console.error('[bulkParse] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Bulk upload: phase 2, commit the reviewed rows into applications ───
// POST /api/ats/bulk-upload/:batchId/commit
const bulkCommit = async (req, res) => {
    try {
        const { batchId } = req.params;
        // Narrow lookup first (jobId only) so an unauthorized caller never
        // causes a read of another company's candidate PII or job row; the
        // wider include below only runs once guardBatch has cleared it.
        if (!(await guardBatch(req, res, batchId))) return;

        const batch = await prisma.bulkUploadBatch.findUnique({
            where: { id: batchId },
            include: { items: true, job: true },
        });
        if (!batch) return res.status(404).json({ error: 'Batch not found' });

        const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
        const known = new Set(batch.items.map((i) => i.id));
        const unknown = rows.find((r) => !known.has(r.itemId));
        if (unknown) return res.status(400).json({ error: 'A submitted row does not belong to this batch' });

        // The upload buffers do not reach this request. Each item's resume text
        // was persisted at parse time, so re-read it rather than asking the
        // browser to upload the files twice.
        const deps = {
            prisma,
            createApplicationFromResume: async (row) => {
                const item = batch.items.find((i) => i.id === row.itemId);
                return createApplicationFromResume({
                    jobId: batch.jobId,
                    job: batch.job,
                    candidateName: row.candidateName,
                    candidateEmail: row.candidateEmail,
                    phone: row.phone,
                    resumeText: item.resumeText,
                    dataBuffer: null,
                    resumeFileName: item.fileName,
                    // Hashed at parse time, while the file's bytes still existed.
                    resumeHash: item.resumeHash || null,
                    storedResumeUrl: item.resumeUrl || null,
                    // Recorded at parse time (services/ats/bulkUpload.js's
                    // createParseBatch), while this file's styledRuns still existed.
                    // The buffer is gone by commit, so this is the only copy.
                    ingestionIntegrityJson: item.ingestionIntegrityJson || null,
                    screeningMode: batch.screeningMode,
                    // The review table edits name, email and phone only, so a
                    // location / LinkedIn / GitHub on the resume is read from the
                    // text parse stored (deterministic, no model) and only fills blanks.
                    parsedContact: profileFieldsFromResume(item.resumeText, { name: row.candidateName }),
                });
            },
            // A row that did not end up owning the file parse stored for it gives the
            // file up, so erasure never misses it.
            releaseStoredResume: ({ itemId, keptUrl }) => releaseStoredResume({
                prisma, removeFile: removeStoredFile, item: batch.items.find((i) => i.id === itemId), keptUrl,
            }),
            processATSScore: require('./applicationController').processATSScore,
            concurrency: mapWithConcurrency,
        };

        // Two phases, and only the first is awaited, as in batchScoreJob above.
        // Creating the applications is bounded database work; scoring them is one
        // live model call per row at 15-18s, so a full 100-row batch is over five
        // minutes. Awaiting that here would hold the HTTP request open past every
        // proxy timeout between the browser and the server, and a timed-out request
        // would look like a failed upload while the batch carried on scoring.
        const { committed, skipped, failed, toScore } = await createBatchApplications({
            batchId, rows, deps, screeningMode: batch.screeningMode,
        });

        // Durable, not fire-and-forget: each row becomes a leased ScoringJob row,
        // so a restart mid-batch does not strand it at 'scoring'; the worker
        // resumes claimed jobs on its own. Per-row progress is durable on
        // BulkUploadItem and the client polls /bulk-upload/:batchId/status for it.
        const { getScoringQueue } = require('../services/jobs');
        let scoring = 0;
        let refusal = null;
        for (const row of toScore) {
            // Null only when the demo refuses to score; the row then carries the reason too.
            const queued = await getScoringQueue().enqueueScore({ applicationId: row.applicationId, bulkItemId: row.itemId, onRefused: (err) => { refusal = err; } });
            if (queued !== null) scoring += 1;
        }
        const notScored = toScore.length - scoring;

        // services/jobs/index.js's onSettled writes a batch's 'done', and it never
        // runs when no job was created. So a batch where every row was a duplicate
        // or failed to create has to be finished here, or it would stay at
        // 'committing' and the client would poll for 'done' forever.
        if (!toScore.length) {
            await prisma.bulkUploadBatch.update({ where: { id: batchId }, data: { status: 'done' } });
        }

        res.json({
            batchId,
            committed,
            skipped,
            failed,
            scoring,
            notScored,
            ...(refusal && { code: refusal.code }),
            message: scoring
                ? `${scoring} application(s) created and now scoring${refusal ? `; ${notScored} created but not scored. ${refusal.message}` : ''}`
                : refusal ? `${notScored} application(s) created but not scored. ${refusal.message}`
                : (batch.screeningMode === 'ai_call' && committed
                    ? `${committed} application(s) created; each is scored after its AI phone screening`
                    : 'No applications to score'),
        });
    } catch (err) {
        console.error('[bulkCommit] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// The two figures a bulk row adds to its headline: what the rubric had reached before a missed
// requirement lowered the score, and why the band is what it is (scoreModel's cap_reason).
const scoreBasisOf = (score) => {
    const metrics = score && score.scoreMetricsJson && typeof score.scoreMetricsJson === 'object' ? score.scoreMetricsJson : {};
    const realized = metrics.realized_score;
    return {
        realizedScore: realized !== null && realized !== undefined && realized !== '' && Number.isFinite(Number(realized)) ? Number(realized) : null,
        capReason: typeof metrics.cap_reason === 'string' && metrics.cap_reason ? metrics.cap_reason : null,
    };
};

// ─── Bulk upload: poll a batch's per-item progress ───
// GET /api/ats/bulk-upload/:batchId/status
const bulkStatus = async (req, res) => {
    try {
        const { batchId } = req.params;
        // Same narrow-then-wide order as bulkCommit above: resolve the job id
        // alone first, so guardBatch runs before any item (candidate PII) is read.
        if (!(await guardBatch(req, res, batchId))) return;

        await longPoll.wait({
            key: `bulk:${batchId}`, viewer: req.user.userId, res,
            read: async () => {
                const byStatus = await prisma.bulkUploadItem.groupBy({ by: ['status'], where: { batchId }, _count: { _all: true }, orderBy: { status: 'asc' } });
                return { pending: byStatus.some((g) => ['committing', 'scoring'].includes(g.status)), fingerprint: JSON.stringify(byStatus) };
            },
        });

        const batch = await prisma.bulkUploadBatch.findUnique({
            where: { id: batchId },
            include: { items: { orderBy: { createdAt: 'asc' } } },
        });
        if (!batch) return res.status(404).json({ error: 'Batch not found' });

        // Recruiter-facing: a queued/running item whose ScoringJob is paused on a
        // billing stop (services/jobs/scoringQueue.js) would otherwise sit at
        // 'scoring' with no visible reason. One query for the whole batch's paused
        // jobs, keyed by bulkItemId, reports it as its own status instead. It
        // resumes on its own once billing recovers.
        const pausedItemIds = new Set(
            batch.items.length
                ? (await prisma.scoringJob.findMany({
                    where: { bulkItemId: { in: batch.items.map((i) => i.id) }, status: 'paused_billing' },
                    select: { bulkItemId: true },
                })).map((j) => j.bulkItemId)
                : []
        );

        // Each row's headline: the raw P0 score, band and threshold of its
        // application's newest CandidateScore, read through the one definition every
        // headline shares. One query for the whole batch. A row with no score
        // (legacy engine, not scored yet, never became an application) gets nulls
        // and the page falls back to atsScore.
        const appIds = [...new Set(batch.items.map((i) => i.applicationId).filter(Boolean))];
        const latestScoreByApp = new Map();
        if (appIds.length) {
            const scores = await prisma.candidateScore.findMany({
                where: { applicationId: { in: appIds } },
                orderBy: { createdAt: 'desc' },
                // Newest row per application only (the same distinct-after-order
                // the review queue uses); the loop below keeps the first anyway.
                distinct: ['applicationId'],
                select: { applicationId: true, p0Score: true, classification: true, scoreMetricsJson: true },
            });
            for (const sc of scores) if (!latestScoreByApp.has(sc.applicationId)) latestScoreByApp.set(sc.applicationId, sc);
        }

        res.json({
            batchId: batch.id,
            status: batch.status,
            totalCount: batch.totalCount,
            // So a page that resumes a saved batch knows its job and whether its
            // rows need a phone (ai_call).
            jobId: batch.jobId,
            screeningMode: batch.screeningMode,
            items: batch.items.map((i) => ({
                id: i.id,
                fileName: i.fileName,
                candidateName: i.candidateName,
                candidateEmail: i.candidateEmail,
                phone: i.phone,
                status: pausedItemIds.has(i.id) ? 'paused_billing' : i.status,
                applicationId: i.applicationId,
                atsScore: i.atsScore,
                ...headlineScore(i.applicationId ? latestScoreByApp.get(i.applicationId) : null),
                // A low match: the rubric score before the requirement lowered the headline, so the
                // row's tooltip is as specific as the applicants table's. Already on the row read
                // above (scoreMetricsJson); null, never 0, when there is none.
                ...scoreBasisOf(i.applicationId ? latestScoreByApp.get(i.applicationId) : null),
                failureReason: i.failureReason,
            })),
        });
    } catch (err) {
        console.error('[bulkStatus] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Bulk upload: retry every item this batch failed to score ───
// POST /api/ats/bulk-upload/:batchId/retry
//
// A failed item still carries its applicationId: the application itself was
// created and is real, and only the score is missing (createBatchApplications,
// services/ats/bulkUpload.js, only parks a row at 'scoring' with its
// applicationId once the application exists; a row that never got that far
// is 'failed' with no applicationId and is not retried here). Retrying re-queues the
// same application through the durable worker rather than creating a duplicate,
// and flips the item back to 'scoring' so the progress screen's poll picks it up.
const bulkRetry = async (req, res) => {
    try {
        if (!(await guardBatch(req, res, req.params.batchId))) return;
        const failed = await prisma.bulkUploadItem.findMany({ where: { batchId: req.params.batchId, status: 'failed', applicationId: { not: null } } });
        const { getScoringQueue } = require('../services/jobs');
        // Reopened first: the last item to settle, or to be refused, marks the batch done again.
        if (failed.length) await prisma.bulkUploadBatch.update({ where: { id: req.params.batchId }, data: { status: 'committing' } });
        let retried = 0;
        let refusal = null;
        for (const it of failed) {
            await prisma.bulkUploadItem.update({ where: { id: it.id }, data: { status: 'scoring', failureReason: null } });
            const queued = await getScoringQueue().enqueueScore({ applicationId: it.applicationId, bulkItemId: it.id, onRefused: (err) => { refusal = err; } });
            if (queued !== null) retried += 1;
        }
        res.json({ retried, ...(refusal && { code: refusal.code, message: refusal.message }) });
    } catch (err) {
        console.error('[bulkRetry] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

module.exports = {
    scoreApplication, batchScoreJob, parseResume, manualUpload,
    bulkParse, bulkCommit, bulkStatus, bulkRetry, createApplicationFromResume,
    downloadCandidateReport,
};
