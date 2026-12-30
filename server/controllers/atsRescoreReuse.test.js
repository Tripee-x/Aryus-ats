/**
 * A re-score that changes nothing costs nothing.
 *
 * Scoring is temperature 0: a second read of unchanged inputs is a resample, not new
 * information. The re-score endpoint answers with the stored score unless the recruiter
 * asks for a forced read, allows one forced read per application per 10 minutes, and
 * never starts a second scoring of an application that is already being scored.
 *
 * Drives the real chain (atsController.scoreApplication -> applicationController
 * .processATSScore -> services/screening/scoreReuse.js) with prisma and the
 * screening bridge replaced through the require cache, as atsRescoreOutcome.test.js
 * does.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    const mod = new Module(filename);
    mod.filename = filename;
    mod.loaded = true;
    mod.exports = exports;
    require.cache[filename] = mod;
    return exports;
};

const { resumeHashOf } = require('../services/screening/scoreReuse');

const RESUME = 'Staff engineer. Owned the payments service end to end for four years.';

const state = {};
const reset = () => {
    state.row = {
        id: 'app-1',
        jobId: 'job-1',
        pipelineStage: 'shortlist',
        submissionSource: 'candidate_apply',
        questionnaireAnswers: null,
        parsedResume: null,
        atsBreakdown: null,
        resumeText: RESUME,
        job: { id: 'job-1', screeningQuestions: null, requiredSkills: '[]', preferredSkills: '[]' },
    };
    state.scores = [];
    state.frozen = { id: 'rub-2' };
    state.jobs = [];
    state.logs = [];
    state.screeningCalls = 0;
    state.screening = async () => {
        state.screeningCalls += 1;
        const score = scoreRow({ id: `score-${state.scores.length + 1}` });
        state.scores.push(score);
        return { score, parsedResumeJson: { skills: [] } };
    };
};

const scoreRow = (over = {}) => ({
    id: 'score-1',
    overallScore: 71,
    classification: 'P0',
    needsHumanReview: false,
    p0Score: 80,
    rubricVersionId: 'rub-2',
    resumeHash: resumeHashOf(RESUME),
    createdAt: new Date(),
    summaryJson: { oneLine: 'Owns payments end to end.', whyStrong: [], whyCautious: [], redFlags: [], mustHaves: [], keyPoints: [] },
    resumeQualityJson: { ambiguities: [] },
    lensJson: null,
    ...over,
});

const prisma = {
    application: {
        findUnique: async ({ where }) => (where.id === state.row.id ? state.row : null),
        update: async ({ where, data }) => {
            if (where.id === state.row.id) Object.assign(state.row, data);
            return state.row;
        },
    },
    job: { findUnique: async ({ where }) => ({ id: where.id, companyId: null, groupId: null }) },
    activityLog: {
        create: async ({ data }) => { state.logs.push({ ...data, createdAt: data.createdAt || new Date() }); },
        findFirst: async ({ where }) => state.logs
            .filter((l) => l.applicationId === where.applicationId && l.action === where.action
                && (!where.createdAt || l.createdAt >= where.createdAt.gte))
            .sort((a, b) => b.createdAt - a.createdAt)[0] || null,
    },
    rubricRule: { findMany: async () => [] },
    rubricVersion: { findFirst: async () => state.frozen },
    scoringJob: {
        findFirst: async ({ where }) => state.jobs.find((j) => j.applicationId === where.applicationId
            && j.kind === where.kind && where.status.in.includes(j.status)) || null,
    },
    candidateScore: {
        findFirst: async ({ where }) => state.scores.filter((s) => s.applicationId === undefined || s.applicationId === where.applicationId).at(-1) || null,
        findUnique: async ({ where }) => state.scores.find((s) => s.id === where.id) || null,
    },
};

stub('../utils/prismaClient', prisma);
stub('../services/screeningBridge', {
    runAdvancedScreening: (...args) => state.screening(...args),
    extractResumeText: async () => '',
    parseApplicantResume: async () => ({}),
    getServices: () => ({ db: prisma }),
});

const { scoreApplication } = require('./atsController');
const { processATSScore } = require('./applicationController');

const rescore = async (body) => {
    const res = {
        code: 200,
        body: null,
        status(code) { this.code = code; return this; },
        json(b) { this.body = b; return this; },
    };
    await scoreApplication({ params: { applicationId: 'app-1' }, body, user: { role: 'super_admin', userId: 'staff-1' } }, res);
    return res;
};

test('an unchanged resume against the same frozen rubric answers with the stored score and calls no model', async () => {
    reset();
    state.scores.push(scoreRow());

    const res = await rescore();

    assert.equal(res.code, 200);
    assert.equal(state.screeningCalls, 0, 'no model call for inputs that did not change');
    assert.equal(res.body.scored.status, 'scored');
    assert.equal(res.body.scored.reused, true);
    assert.equal(res.body.scored.scoreId, 'score-1');
    assert.equal(res.body.scored.overallScore, 71);
    assert.match(res.body.message, /nothing changed/i);
    assert.equal(state.scores.length, 1, 'no new score row');
    assert.equal(state.row.atsScore, 80, 'the application still shows the stored score, the computed one');
});

test('the scoring queue path reuses the same way (processATSScore with no force)', async () => {
    reset();
    state.scores.push(scoreRow());
    const outcome = await processATSScore('app-1');
    assert.equal(outcome.status, 'scored', 'the queue handler treats this as done, not as a failure');
    assert.equal(outcome.reused, true);
    assert.equal(state.screeningCalls, 0);
});

test('a changed resume or a newer frozen rubric is scored again', async () => {
    reset();
    state.scores.push(scoreRow());
    state.row.resumeText = `${RESUME} Led the ledger migration.`;
    let res = await rescore();
    assert.equal(res.code, 200);
    assert.equal(state.screeningCalls, 1);
    assert.equal(res.body.scored.reused, undefined);

    reset();
    state.scores.push(scoreRow());
    state.frozen = { id: 'rub-3' };
    res = await rescore();
    assert.equal(state.screeningCalls, 1);
});

test('force: true scores again, and a second forced re-score within 10 minutes is refused with 429', async () => {
    reset();
    state.scores.push(scoreRow());

    let res = await rescore({ force: true });
    assert.equal(res.code, 200);
    assert.equal(state.screeningCalls, 1, 'a forced read calls the model');
    assert.equal(res.body.scored.reused, undefined);
    assert.ok(state.logs.some((l) => l.action === 'ats_rescore_forced'), 'the forced read is on record');

    res = await rescore({ force: true });
    assert.equal(res.code, 429);
    assert.equal(res.body.code, 'FORCED_RESCORE_TOO_SOON');
    assert.match(res.body.error, /10 minutes/);
    assert.ok(Number.isFinite(res.body.retryAfterSeconds) && res.body.retryAfterSeconds > 0);
    assert.equal(state.screeningCalls, 1, 'the refused one made no call');

    // Eleven minutes later it is allowed again.
    for (const l of state.logs) l.createdAt = new Date(Date.now() - 11 * 60 * 1000);
    res = await rescore({ force: true });
    assert.equal(res.code, 200);
    assert.equal(state.screeningCalls, 2);
});

test('only a literal force: true forces; anything else is an ordinary re-score', async () => {
    reset();
    state.scores.push(scoreRow());
    const res = await rescore({ force: 'yes' });
    assert.equal(res.body.scored.reused, true);
    assert.equal(state.screeningCalls, 0);
});

test('while a scoring job for the application is queued or running, that job is returned instead of a new scoring', async () => {
    for (const status of ['queued', 'running']) {
        reset();
        state.jobs.push({ id: 'sj-1', kind: 'score', applicationId: 'app-1', status });
        const res = await rescore({ force: true });
        assert.equal(res.code, 202, status);
        assert.equal(res.body.code, 'SCORING_IN_PROGRESS');
        assert.deepEqual(res.body.job, { id: 'sj-1', status });
        assert.equal(state.screeningCalls, 0, status);
    }
});

test('two re-scores of the same application at once share one scoring', async () => {
    reset();
    let release;
    const gate = new Promise((r) => { release = r; });
    state.screening = async () => {
        state.screeningCalls += 1;
        await gate;
        const score = scoreRow({ id: 'score-new' });
        state.scores.push(score);
        return { score, parsedResumeJson: { skills: [] } };
    };
    const a = rescore();
    const b = rescore();
    await new Promise((r) => setImmediate(r));
    release();
    const [ra, rb] = await Promise.all([a, b]);
    assert.equal(state.screeningCalls, 1);
    assert.equal(ra.code, 200);
    assert.equal(rb.code, 200);
    assert.equal(rb.body.scored.scoreId, 'score-new');
});
