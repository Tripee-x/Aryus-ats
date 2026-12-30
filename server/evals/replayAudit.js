#!/usr/bin/env node
'use strict';

/**
 * Offline replay of a recorded scoring run (docs/ATS_SCORING_STRATEGY.md section 7,
 * "Fixes are proven offline"). ZERO MODEL CALLS.
 *
 * WHAT THIS IS FOR. Every scoring or report fix has to be proven
 * against the five recorded fixture candidates (Rohan, Vikram, Sneha, Ananya, Karan) without
 * spending a token. `evals/fixtures/audit-2026-09-29/` holds what the app stored
 * for them; this file replays it:
 *
 *   loadAuditFixtures()          the frozen job, JD, rubric, five candidates, truth table
 *   reportModelFor(slug)         the report model, built from the STORED rows exactly
 *                                as controllers/atsController.js downloadCandidateReport does
 *                                (facts included: the report's years line needs them)
 *   renderReportPdf(slug, out)   ... and the PDF the recruiter would have downloaded
 *   ... { result }               either of the two from a rescore() result instead of the stored
 *                                rows: what the report says on TODAY's code
 *   rescore(slug, { now })       the CURRENT deterministic scoring path on the fixture resume,
 *                                with the STORED model verdicts standing in for the model call
 *   truthDiff(slug, result)      replay verdicts vs expected-truth.json (ok / mismatch rows)
 *
 * CLI:  node evals/replayAudit.js [--pdf outDir [--rescored]]
 *       --pdf outDir            the five reports as the stored rows print them
 *       --pdf outDir --rescored the five reports from rescore() results (stored model verdicts,
 *                               current code); nothing is ever written outside outDir
 *
 * HOW A RESCORE WORKS, AND WHY IT IS THE REAL PATH. `rescore` builds the production
 * screening runner (services/screening/screeningRunner.js) around in-memory
 * repositories and calls its own `scoreApplication`. So resume parsing, timeline
 * enrichment, the integrity scan, PII masking, the evidence gate, the deterministic
 * rules, the hard-filter gate, the second-opinion reconciliation, the score model
 * and the recruiter summary are all the code under test, not a copy of it. The only
 * thing replaced is the model call, through the seam the pipeline already has: the
 * `callModel` the runner is constructed with. No production file is touched.
 *
 * WHAT THE "RECORDED MODEL OUTPUT" IS. The app never stored the model's raw JSON.
 * It stored what survived the gates: one EvidenceItem per rule (verdict, verified
 * quote), the model's own headline numbers (CandidateScore.modelReportedJson), its
 * reasoning, the lens, and the verified red flags. `recordedModelOutput()` rebuilds
 * a scoring response from exactly those rows. Two things were never stored and are
 * therefore NOT replayed: the per-rule `note` sentences and the `strengths` array.
 * They only colour the narrative of the recruiter summary (whyCautious falls back to
 * "Closest: <quote>", whyStrong to rule labels); every verdict, quote, score and
 * gate is exact. Rules the model was never shown (the deterministic ones) have no
 * recorded verdict by construction: the code decides them, which is what is replayed.
 * A later package that turns a deterministic rule into a model-graded one supplies
 * the missing verdict itself through `rescore(slug, { extraMatches })`.
 *
 * HYBRID KEYWORD RULES. R4 / R5 are keyword gates whose PARTIAL/FAILS clause the
 * model now grades, inside the same scorer call. Their verdicts were never recorded (the
 * audit's model was never asked), so the replay stubs them from
 * fixtures/audit-2026-09-29/clause-verdicts.json: hand-written grades with verbatim
 * quotes, labelled as stubs. The stub answers a rule ONLY if the scorer prompt carries
 * that rule's id, so a rule whose gate failed (Karan) is provably never asked:
 * `result.shownToModel` lists the rubric rules the scorer prompt contained.
 *
 * DETERMINISM. Two inputs to the pipeline read the wall clock ("present" in a role's
 * end date, the tenure of the latest role). `rescore` freezes `Date` to `now`
 * (default: the moment the audit run scored the candidate, 2026-09-29 02:16 UTC) for
 * the duration of the call, so the replay gives the same answer next year.
 *
 * Requiring this file has no side effects: no database, no network, no env read.
 */

const fs = require('fs');
const path = require('path');

const FIXTURE_DIR = path.join(__dirname, 'fixtures', 'audit-2026-09-29');
const SLUGS = Object.freeze(['rohan', 'vikram', 'sneha', 'ananya', 'karan']);

// Provider keys blanked for the duration of a rescore. Nothing in the replay can reach
// a provider (the model call is a stub), so this is belt and braces: if a future change
// made a rescore call something other than the stub, it fails for lack of a key instead
// of spending money.
const PROVIDER_KEY_VARS = Object.freeze([
    'DEEPSEEK_API_KEY', 'GROQ_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY',
    'ANTHROPIC_API_KEY', 'KIMI_API_KEY', 'SARVAM_API_KEY',
]);

// Screening knobs read from the environment at call time (screeningPipeline.js). Unset during a
// replay so it always takes the default path the audit run took.
const TUNING_VARS = Object.freeze([
    'SCREENING_SKIP_LENS', 'SCREENING_SECOND_OPINION', 'SCREENING_SECOND_OPINION_MODE',
    'SCREENING_SECOND_OPINION_CONCURRENT', 'SCREENING_BORDERLINE_LOWER', 'SCREENING_BORDERLINE_UPPER',
    'SCREENING_BORDERLINE_SAMPLES',
]);

// ── Loading ─────────────────────────────────────────────────────────────────

const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, rel), 'utf8'));

/**
 * Everything the pack holds, parsed fresh on every call so a test that mutates what
 * it gets back cannot poison the next test.
 *
 * @returns {{ job: object, jd: string, rubric: object, truth: object,
 *             candidates: Record<string, object>, slugs: string[] }}
 */
function loadAuditFixtures() {
    const candidates = {};
    for (const slug of SLUGS) candidates[slug] = readJson(path.join('candidates', `${slug}.json`));
    return {
        job: readJson('job.json'),
        clauseVerdicts: readJson('clause-verdicts.json'),
        jd: fs.readFileSync(path.join(FIXTURE_DIR, 'jd.txt'), 'utf8'),
        rubric: readJson('rubric.json'),
        truth: readJson('expected-truth.json'),
        candidates,
        slugs: [...SLUGS],
    };
}

function candidateOf(fixtures, slug) {
    const candidate = fixtures.candidates[slug];
    if (!candidate) throw new Error(`Unknown audit candidate "${slug}". Known: ${SLUGS.join(', ')}`);
    return candidate;
}

// ── Rule id helpers ─────────────────────────────────────────────────────────

/**
 * "R4-work-experience-or-projects-223652" -> "R4"; "HF-MIN-YEARS-7" stays whole.
 * The truth table is written in the short ids a person reads; the rubric carries the
 * compiler's slugged ones.
 */
function shortRuleId(ruleId) {
    const id = String(ruleId || '');
    if (/^HF-/.test(id)) return id;
    const m = id.match(/^([A-Z]+\d+)(?:-|$)/);
    return m ? m[1] : id;
}

const asArray = (v) => (Array.isArray(v) ? v : []);

const activeRulesOf = (rubric) => asArray(rubric && rubric.rubricDsl && rubric.rubricDsl.rubric_dsl && rubric.rubricDsl.rubric_dsl.rules)
    .filter((r) => r && (r.status || 'active') === 'active');

// ── Report ──────────────────────────────────────────────────────────────────

// The stored rows as Prisma would hand them back: timestamps are Dates, not strings.
function asScoreRow(score) {
    return { ...score, createdAt: new Date(score.createdAt), updatedAt: new Date(score.updatedAt) };
}

/**
 * The report model, built exactly as controllers/atsController.js downloadCandidateReport
 * builds it: `buildCandidateReportModel({ application, score, rubric, facts, reviewReasons })`
 * with the application's candidate name and job title, the latest score row, its rubric
 * version, the parse-time facts (`facts`: the report reads three experience figures off it,
 * so without it the report has no years line) and the run's logged review reasons.
 *
 * By default the score row and facts are the STORED ones. With `opts.result` (a rescore()
 * result) they are the replayed ones, so the report shows what today's code decides.
 */
function reportModelFor(slug, fixtures = loadAuditFixtures(), opts = {}) {
    const { buildCandidateReportModel } = require('../services/report/candidateReportModel');
    const c = candidateOf(fixtures, slug);
    const application = {
        id: c.application.id,
        jobId: c.application.jobId,
        candidate: { name: c.candidate.name },
        job: { title: fixtures.job.title },
    };
    const result = opts.result || null;
    // As downloadCandidateReport does: which required skills the frozen rubric has no rule for
    // Deterministic, no model call.
    const coverageNotice = require('../services/screening/jdCoverage').uncheckedNoticeFor({
        job: { description: fixtures.job.description || fixtures.jd, requiredSkills: fixtures.job.requiredSkills },
        rubricVersion: fixtures.rubric,
    });
    if (!result) {
        return buildCandidateReportModel({
            application, score: asScoreRow(c.score), rubric: fixtures.rubric, facts: c.application.parsedResumeJson, coverageNotice,
        });
    }
    // The row the runner would have persisted, given the identity and timestamps the database adds.
    const score = asScoreRow({
        ...c.score,
        ...result.row,
        id: c.score.id,
        applicationId: c.score.applicationId,
        createdAt: c.score.createdAt,
        updatedAt: c.score.updatedAt,
    });
    return buildCandidateReportModel({
        application, score, rubric: fixtures.rubric, facts: result.facts, reviewReasons: result.reviewReasons, coverageNotice,
    });
}

/**
 * Renders a report to a PDF file (what the recruiter downloads): the stored rows' report, or
 * with `opts.result` the report of a rescore() result. Resolves the path.
 */
async function renderReportPdf(slug, outPath, fixtures = loadAuditFixtures(), opts = {}) {
    const { renderCandidateReportPdf } = require('../services/report/candidateReportPdf');
    const model = reportModelFor(slug, fixtures, opts);
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    const stream = fs.createWriteStream(outPath);
    await renderCandidateReportPdf(model, stream);
    return outPath;
}

/**
 * The five reports into `outDir`, one `<slug>.pdf` each. `rescored: true` renders them from
 * rescore() results (offline, stored model verdicts, current code); the default is the stored rows.
 * Resolves the file paths, in SLUGS order.
 */
async function renderAllPdfs(outDir, { fixtures = loadAuditFixtures(), rescored = false } = {}) {
    const files = [];
    for (const slug of fixtures.slugs) {
        const result = rescored ? await rescore(slug, { fixtures }) : null;
        files.push(await renderReportPdf(slug, path.join(outDir, `${slug}.pdf`), fixtures, result ? { result } : {}));
    }
    return files;
}

// ── Recorded model output ───────────────────────────────────────────────────

// hardFilterGate.js prepends this sentence to the model's reasoning when it rejects.
const GATE_REASONING_PREFIX = /^Server hard-filter gate: candidate explicitly failed a hard baseline filter\.\s*/;

/**
 * A stored evidence quote back to what the model sent. A compound rule's quote is an
 * ARRAY of passages in the model's answer, and the gate stores it joined with " … ";
 * sending the joined string back would be compacted as ONE over-long quote and cut
 * mid-passage, so it is split again. A single passage stays a string.
 */
function quotePartsOf(stored) {
    if (!stored) return '';
    const parts = String(stored).split(/\s+…\s+/).map((p) => p.trim()).filter(Boolean);
    return parts.length > 1 ? parts : String(stored);
}

/**
 * The scoring response the model gave, as far as the stored rows let it be rebuilt.
 * See the header for exactly what is and is not in it.
 *
 * Only `evaluator: 'model'` evidence becomes a field_match. A deterministic item was
 * decided in code and the pipeline hides those rules from the model, so a verdict
 * for them here would be a lie about what the model saw.
 */
function recordedModelOutput(candidate) {
    const { score, evidence } = candidate;
    const reported = score.modelReportedJson || {};
    const summary = score.summaryJson || {};
    const metrics = score.scoreMetricsJson || {};

    const fieldMatches = asArray(evidence)
        .filter((e) => e.evaluator === 'model')
        .map((e) => ({
            rule_id: e.ruleId,
            field: e.sourceField || 'work_experience',
            value_from_resume: quotePartsOf(e.evidenceQuote),
            match: e.verdict,
        }));

    // Verified red flags: the rule and note from the metrics, the quote from the summary
    // (the two are the same flags in the same order; the note joins them).
    const quoteByNote = new Map(asArray(summary.redFlags).map((f) => [f.note, f.quote]));
    const redFlags = asArray(metrics.red_flags).map((f) => ({
        rule_id: f.rule_id,
        value_from_resume: quoteByNote.get(f.note) || '',
        note: f.note,
    }));

    const classification = reported.classification || score.classification;
    return {
        results: [{
            candidate_name: candidate.candidate.name,
            field_matches: fieldMatches,
            baseline_pass: classification !== 'Reject',
            baseline_failures: [],
            p0_score: reported.p0Score,
            red_flags_found: redFlags,
            strengths: [],
            overall_score: reported.overallScore,
            classification,
            // The stored reasoning already carries the gate's own prefix; the model's did not.
            reasoning: String(score.reasoning || '').replace(GATE_REASONING_PREFIX, ''),
            ...(reported.confidence ? { confidence: reported.confidence } : {}),
        }],
    };
}

/**
 * The model-call stub. It answers the two call types a rescore makes and refuses
 * everything else, so an unexpected call is a loud failure rather than a silent spend.
 */
function makeRecordedModel(candidate, {
    extraMatches = [], calls = [], clauseVerdicts = {}, ruleIds = [], shown = new Set(),
} = {}) {
    const info = candidate.score.modelInfo || {};
    const stamp = { model: info.model, provider: info.provider, latencyMs: info.latency_ms };
    return async function callModel({ callType, prompt }) {
        calls.push(callType);
        if (callType === 'RESUME_LENS') return { data: candidate.score.lensJson, ...stamp };
        if (callType === 'CANDIDATE_SCORE') {
            const output = recordedModelOutput(candidate);
            // The model only answers what it was shown. A keyword rule whose gate failed is not in
            // the prompt, so it gets no answer here, exactly as a real model could not give one.
            const visible = ruleIds.filter((id) => String(prompt).includes(id));
            visible.forEach((id) => shown.add(id));
            for (const id of visible) {
                const grade = clauseVerdicts[shortRuleId(id)];
                if (!grade) continue;
                output.results[0].field_matches.push({
                    rule_id: id, field: 'work_experience', value_from_resume: grade.quote, match: grade.verdict,
                });
            }
            output.results[0].field_matches.push(...extraMatches);
            return { data: output, ...stamp };
        }
        throw new Error(`replayAudit: refusing a "${callType}" model call. The replay makes zero model calls.`);
    };
}

// ── Frozen clock ────────────────────────────────────────────────────────────

/**
 * Runs `fn` with `Date` reading as `now` (new Date(), Date.now()); explicit-argument
 * uses (new Date('2024-01-01'), Date.UTC) behave normally. Restored in `finally`.
 * Two rescores must not overlap in one process, which node:test's per-file sequential
 * execution guarantees for the callers here.
 */
async function withFrozenClock(now, fn) {
    const RealDate = Date;
    const fixed = new RealDate(now).getTime();
    class FrozenDate extends RealDate {
        constructor(...args) {
            if (args.length === 0) super(fixed);
            else super(...args);
        }

        static now() { return fixed; }
    }
    global.Date = FrozenDate;
    try {
        return await fn();
    } finally {
        global.Date = RealDate;
    }
}

/**
 * The environment a replay runs in: provider keys blanked, and the screening tuning knobs
 * unset so a developer's shell (SCREENING_SKIP_LENS, SCREENING_SECOND_OPINION=false ...) cannot
 * change what "the audit's code path" means. Restored in `finally`.
 */
async function withReplayEnv(fn) {
    const saved = {};
    for (const name of [...PROVIDER_KEY_VARS, ...TUNING_VARS]) saved[name] = process.env[name];
    for (const name of PROVIDER_KEY_VARS) process.env[name] = '';
    for (const name of TUNING_VARS) delete process.env[name];
    try {
        return await fn();
    } finally {
        for (const [name, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    }
}

// ── Rescore ─────────────────────────────────────────────────────────────────

/**
 * Re-runs the deterministic screening path on the fixture resume with the stored
 * model verdicts injected in place of the model call.
 *
 * @param {string} slug                       rohan | vikram | sneha | ananya | karan
 * @param {object} [opts]
 * @param {Date|string|number} [opts.now]     the frozen clock; default = when the audit scored them
 * @param {'reparse'|'stored'} [opts.facts]   `reparse` (default) parses the resume text with the
 *                                            CURRENT parser, which is what proves a parser fix;
 *                                            `stored` starts from the parsedResumeJson the app stored
 * @param {object} [opts.rubric]              a rubric row to score against instead of the frozen one
 * @param {object[]} [opts.extraMatches]      extra recorded model field_matches (rules the audit's
 *                                            model was not asked, e.g. a rule a later package adds)
 * @param {object} [opts.clauseVerdicts]      short rule id -> { verdict, quote }: the stubbed clause
 *                                            grades for keyword rules the scorer is now asked; default
 *                                            is clause-verdicts.json for this candidate
 * @param {object} [opts.fixtures]            an already loaded pack
 * @returns {Promise<object>} { p0Score, overallScore, classification, realised, perRule, experienceYears,
 *                              summary, hardFilters, redFlags, gate, capReason, evidence, facts, needsHumanReview,
 *                              modelCalls, reviewReasons, row }
 */
async function rescore(slug, opts = {}) {
    const fixtures = opts.fixtures || loadAuditFixtures();
    const c = candidateOf(fixtures, slug);
    const rubric = opts.rubric || fixtures.rubric;
    // The stored timestamp is a UTC wall time without a zone suffix.
    const now = opts.now || `${c.score.createdAt}Z`;
    const factsMode = opts.facts || 'reparse';
    if (factsMode !== 'reparse' && factsMode !== 'stored') throw new Error(`facts must be "reparse" or "stored", got "${factsMode}"`);

    // Loaded here, not at the top: requiring this file must not pull in the pipeline.
    const { createScreeningRunner } = require('../services/screening/screeningRunner');
    const { scoreCandidate } = require('../services/screening/screeningPipeline');
    const { scanIntegrity } = require('../services/screening/integrityScanner');
    const { parseResume } = require('../services/ingestion/resumeParser');
    const { enrichTimeline } = require('../services/ingestion/timeline');
    const { toEngineFacts } = require('../services/screening/factsAdapter');

    const app = c.application;
    let created = null;
    let enrichedFacts = null;
    let reviewReasons;
    const modelCalls = [];
    const shownToModel = new Set();

    const application = {
        id: app.id,
        jobId: app.jobId,
        resumeText: app.resumeText,
        resumeFileName: app.resumeFileName,
        parsedResumeJson: factsMode === 'stored' ? JSON.parse(JSON.stringify(app.parsedResumeJson)) : null,
        ingestionIntegrityJson: app.ingestionIntegrityJson,
        user: { name: c.candidate.name },
        // A first score: nothing earlier to drift from.
        scores: [],
    };

    const runner = createScreeningRunner({
        screeningRepo: {
            frozenRubric: async () => rubric,
            isCancelRequested: async () => false,
            createScore: async (data, evidence) => {
                created = { data, evidence };
                return { id: 'replay', ...data };
            },
            // The candidate_scored entry carries the run's review reasons; the report reads them from
            // there in production (atsController.downloadCandidateReport), so a replay keeps them.
            log: async (entry) => {
                if (entry && entry.action === 'candidate_scored' && entry.detailJson) reviewReasons = entry.detailJson.reviewReasons;
                return { id: 'replay-log' };
            },
        },
        // minExperience rides along: the runner reads the job's level from it (levelOf), which switches the project-partial reading off for entry jobs.
        jobRepo: { findById: async () => ({ id: fixtures.job.id, title: fixtures.job.title, description: fixtures.job.description, minExperience: fixtures.job.minExperience }) },
        applicationRepo: {
            findById: async () => application,
            update: async () => application,
        },
        scoreCandidate,
        toEngineFacts,
        parseResume,
        // Captured so the result can report the years the pipeline actually used.
        enrichTimeline: (facts, o) => { enrichedFacts = enrichTimeline(facts, o); return enrichedFacts; },
        scanIntegrity,
        // No `structureResume`: it is the pipeline's one other model call (a section-fill for
        // resumes the parser could not read), and none of the five needs it.
        callModel: makeRecordedModel(c, {
            extraMatches: opts.extraMatches,
            calls: modelCalls,
            clauseVerdicts: opts.clauseVerdicts || (fixtures.clauseVerdicts.candidates[slug] || {}),
            ruleIds: activeRulesOf(rubric).map((r) => r.rule_id),
            shown: shownToModel,
        }),
    });

    await withReplayEnv(() => withFrozenClock(now, () => runner.scoreApplication({
        applicationId: app.id,
        actorId: 'replay',
    })));

    if (!created) throw new Error(`rescore(${slug}): the runner did not persist a score`);
    return {
      ...resultOf(created, enrichedFacts, modelCalls, rubric),
      reviewReasons: reviewReasons || [],
      shownToModel: [...shownToModel],
    };
}

function resultOf({ data, evidence }, facts, modelCalls, rubric) {
    const metrics = data.scoreMetricsJson || {};
    const hardFilterIds = new Set(activeRulesOf(rubric).filter((r) => r.hard_filter === true).map((r) => r.rule_id));
    const redFlagRuleIds = new Set(asArray(metrics.red_flags).map((f) => f.rule_id));
    return {
        p0Score: data.p0Score,
        overallScore: data.overallScore,
        classification: data.classification,
        realised: metrics.realized_score ?? null,
        perRule: asArray(metrics.per_rule).map((r) => ({ rule_id: r.rule_id, verdict: r.verdict, earned: r.earned, weight: r.weight })),
        hardFilters: asArray(evidence)
            .filter((e) => hardFilterIds.has(e.ruleId))
            .map((e) => ({ rule_id: e.ruleId, verdict: e.verdict, evidence: e.evidenceQuote })),
        redFlags: [...redFlagRuleIds],
        experienceYears: facts ? (facts.total_experience_years ?? null) : null,
        summary: data.summaryJson,
        gate: data.gateJson,
        capReason: data.capReason,
        needsHumanReview: data.needsHumanReview,
        evidence,
        facts,
        modelCalls,
        row: data,
    };
}

// ── Replay vs what the audit run stored ─────────────────────────────────────

// The CandidateScore columns a replay is compared with. promptHash / promptTokens are left
// out on purpose: they describe the prompt SENT to the model, and the model is a stub.
const STORED_COLUMNS = Object.freeze([
    'classification', 'overallScore', 'p0Score', 'baselinePass', 'confidence', 'needsHumanReview',
    'reasoning', 'resumeQualityJson', 'integrityJson', 'lensDegraded', 'lensJson', 'modelInfo',
    'evidenceCoverage', 'verifiedQuoteRate', 'coverageLimited', 'scoreMetricsJson', 'modelReportedJson',
    'capReason', 'mustHaveCredit', 'mustHaveWeight', 'mustHaveEvaluatedWeight', 'gateJson',
    'edgeCaseFlags', 'secondOpinionJson', 'evidence', 'summaryJson',
]);

// summaryJson fields that quote the model's per-rule `note` sentences and its `strengths` array.
// Neither was stored (see the header), so a replay cannot reproduce them; everything else in
// summaryJson is exact.
const NARRATIVE_SUMMARY_FIELDS = Object.freeze(['oneLine', 'whyStrong', 'whyCautious']);

// Key order is not data: Postgres jsonb hands keys back sorted by length, the pipeline builds them in
// insertion order. Compared canonically so only a real difference shows up.
const canonical = (v) => {
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])]));
    return v;
};
const jsonEqual = (a, b) => JSON.stringify(canonical(a ?? null)) === JSON.stringify(canonical(b ?? null));

const evidenceKey = (e) => ({
    ruleId: e.ruleId,
    verdict: e.verdict,
    evidenceQuote: e.evidenceQuote ?? null,
    quoteVerified: e.quoteVerified ?? null,
    sourceField: e.sourceField ?? null,
    reasonCode: e.reasonCode ?? null,
    confidence: e.confidence ?? null,
    verificationLevel: e.verificationLevel ?? null,
    evaluator: e.evaluator ?? null,
    reviewReasons: e.reviewReasons ?? null,
});
const evidenceList = (rows) => asArray(rows).map(evidenceKey).sort((a, b) => a.ruleId.localeCompare(b.ruleId));

/**
 * The stored CandidateScore columns a replay does not reproduce, as a list of
 * `{ column, stored, replay }`. Empty on the code the audit ran on: the replay is
 * exact, apart from the narrative summary fields named above.
 *
 * A package that changes scoring on purpose sees its own change here, and records it
 * in replayAudit.test.js (INTENTIONALLY_CHANGED) next to the finding it fixes.
 */
function storedDiff(slug, result, fixtures = loadAuditFixtures()) {
    const candidate = candidateOf(fixtures, slug);
    const stored = candidate.score;
    const row = result.row;
    const diffs = [];
    for (const column of STORED_COLUMNS) {
        let a; let b;
        if (column === 'evidence') {
            a = evidenceList(candidate.evidence); b = evidenceList(result.evidence);
        } else if (column === 'summaryJson') {
            const strip = (summary) => Object.fromEntries(Object.entries(summary || {}).filter(([k]) => !NARRATIVE_SUMMARY_FIELDS.includes(k)));
            a = strip(stored.summaryJson); b = strip(row.summaryJson);
        } else {
            a = stored[column]; b = row[column];
        }
        if (!jsonEqual(a, b)) diffs.push({ column, stored: a, replay: b });
    }
    return diffs;
}

// ── Truth diff ──────────────────────────────────────────────────────────────

/**
 * Compares a rescore (or anything shaped like one) with expected-truth.json.
 *
 * One row per (candidate, thing checked):
 *   { slug, kind, key, expected, actual, status: 'ok' | 'mismatch', reason }
 * kinds: 'verdict' (rule), 'hardFilter', 'years', 'redFlag', 'reasonGuard'.
 *
 * A rule the truth table has an opinion on but the rubric does not evaluate (Python,
 * today) has `actual: null` and is a mismatch: the JD asks for it and nothing checks it.
 */
function truthDiff(slug, result, fixtures = loadAuditFixtures()) {
    const truth = fixtures.truth.candidates[slug];
    if (!truth) throw new Error(`expected-truth.json has no entry for "${slug}"`);
    const rows = [];
    const row = (kind, key, expected, actual, ok, reason, extra = {}) => rows.push({
        slug, kind, key, expected, actual, status: ok ? 'ok' : 'mismatch', reason: reason || '', ...extra,
    });

    const verdictByShort = new Map(asArray(result.perRule).map((r) => [shortRuleId(r.rule_id), r.verdict]));
    const evidenceByShort = new Map(asArray(result.evidence).map((e) => [shortRuleId(e.ruleId), e]));

    for (const [key, rule] of Object.entries(truth.rules || {})) {
        const actual = verdictByShort.has(key) ? verdictByShort.get(key) : null;
        row('verdict', key, rule.verdicts, actual, actual !== null && rule.verdicts.includes(actual), rule.reason,
            { probe: Boolean(rule.probe), inRubric: verdictByShort.has(key) });

        // "The reason must NOT say ..." guards: the audit caught a message that contradicted the resume.
        for (const forbidden of rule.reasonMustNotSay || []) {
            const text = String((evidenceByShort.get(key) || {}).evidenceQuote || '');
            const says = text.toLowerCase().includes(forbidden.toLowerCase());
            row('reasonGuard', key, `does not say "${forbidden}"`, says ? text : 'does not say it', !says, rule.reason);
        }
    }

    if (truth.hardFilter) {
        const hf = asArray(result.hardFilters).find((h) => shortRuleId(h.rule_id) === truth.hardFilter.rule);
        const actual = hf ? (hf.verdict === 'pass' ? 'met' : 'not_met') : null;
        row('hardFilter', truth.hardFilter.rule, truth.hardFilter.met ? 'met' : 'not_met', actual,
            actual === (truth.hardFilter.met ? 'met' : 'not_met'), truth.hardFilter.reason);
    }

    if (truth.years) {
        const actual = result.experienceYears;
        const ok = Number.isFinite(actual) && Math.abs(actual - truth.years.expected) <= truth.years.tolerance;
        row('years', 'total_experience_years', `${truth.years.expected} +/- ${truth.years.tolerance}`, actual, ok, truth.years.reason,
            { statedInSummary: truth.years.statedInSummary });
    }

    for (const [key, rf] of Object.entries(truth.redFlags || {})) {
        const fired = asArray(result.redFlags).some((id) => shortRuleId(id) === key);
        row('redFlag', key, rf.fires ? 'fires' : 'does not fire', fired ? 'fires' : 'does not fire', fired === rf.fires, rf.reason);
    }

    return rows;
}

const mismatchKey = (r) => `${r.slug}/${r.kind}/${r.key}`;
const mismatchesOf = (rows) => rows.filter((r) => r.status === 'mismatch');

// ── CLI ─────────────────────────────────────────────────────────────────────

const show = (v) => (v === null || v === undefined ? '-' : Array.isArray(v) ? v.join('|') : String(v));

const USAGE = 'usage: node evals/replayAudit.js [--pdf outDir [--rescored]]';

/** `--pdf outDir` renders the reports; `--rescored` (only with --pdf) renders them from rescore() results. */
function parseCliArgs(argv) {
    const pdfFlag = argv.indexOf('--pdf');
    const pdfDir = pdfFlag >= 0 ? argv[pdfFlag + 1] : null;
    if (pdfFlag >= 0 && (!pdfDir || pdfDir.startsWith('--'))) throw new Error(USAGE);
    const rescored = argv.includes('--rescored');
    if (rescored && pdfFlag < 0) throw new Error(`--rescored needs --pdf. ${USAGE}`);
    return { pdfDir, rescored };
}

async function main(argv) {
    let args;
    try {
        args = parseCliArgs(argv);
    } catch (err) {
        console.error(err.message);
        process.exit(2);
    }
    const { pdfDir, rescored } = args;
    const fixtures = loadAuditFixtures();
    let totalMismatches = 0;

    for (const slug of fixtures.slugs) {
        const stored = fixtures.candidates[slug].score;
        const result = await rescore(slug, { fixtures });
        const rows = truthDiff(slug, result, fixtures);
        const bad = mismatchesOf(rows);
        totalMismatches += bad.length;

        console.log(`\n== ${slug} (${fixtures.candidates[slug].candidate.name}) ==`);
        console.log(`stored  p0 ${show(stored.p0Score)}  realised ${show(stored.scoreMetricsJson.realized_score)}  ${stored.classification}`);
        console.log(`replay  p0 ${show(result.p0Score)}  realised ${show(result.realised)}  ${result.classification}  years ${show(result.experienceYears)}`);
        const drift = storedDiff(slug, result, fixtures);
        console.log(drift.length ? `replay differs from stored in: ${drift.map((d) => d.column).join(', ')}` : 'replay reproduces every stored column (narrative summary text aside)');
        console.log(`${'kind'.padEnd(13)}${'key'.padEnd(24)}${'expected'.padEnd(26)}${'actual'.padEnd(18)}status`);
        for (const r of rows) {
            console.log(`${r.kind.padEnd(13)}${String(r.key).padEnd(24)}${show(r.expected).slice(0, 25).padEnd(26)}${show(r.actual).slice(0, 17).padEnd(18)}${r.status === 'ok' ? 'ok' : 'MISMATCH'}`);
        }
        if (pdfDir) {
            const out = await renderReportPdf(slug, path.join(pdfDir, `${slug}.pdf`), fixtures, rescored ? { result } : {});
            console.log(`pdf (${rescored ? 'rescored' : 'stored rows'}): ${out}`);
        }
    }
    console.log(`\n${totalMismatches} mismatch(es) against expected-truth.json (signedOff: ${fixtures.truth.signedOff})`);
}

if (require.main === module) {
    main(process.argv.slice(2)).catch((err) => {
        console.error(err);
        process.exit(1);
    });
}

module.exports = {
    SLUGS,
    FIXTURE_DIR,
    loadAuditFixtures,
    reportModelFor,
    renderReportPdf,
    renderAllPdfs,
    parseCliArgs,
    rescore,
    truthDiff,
    storedDiff,
    STORED_COLUMNS,
    NARRATIVE_SUMMARY_FIELDS,
    recordedModelOutput,
    shortRuleId,
    mismatchKey,
    mismatchesOf,
    withFrozenClock,
};
