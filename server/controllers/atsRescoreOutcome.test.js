/**
 * Re-score answers with what happened.
 *
 * A re-score can end without a score, for example when the job has no frozen rubric.
 * The endpoint must say so rather than answer "ATS scoring completed" over unchanged
 * data.
 *
 * The contract is a chain, not a function: processATSScore reports the outcome
 * and scoreApplication turns it into a status code and a body. Locking one half
 * proves nothing, so this drives the real applicationController called by the real
 * atsController.
 *
 * Neither controller takes its prisma client or its screening bridge by injection, so
 * both are replaced through the require cache below. That is test-local:
 * `node --test` gives every test file its own process.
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

// Writes land on the row, the way they land in Postgres: the endpoint's own
// read-back after scoring sees what writeScoreToApplication wrote.
const state = {
    row: {},
    logs: [],
    screening: () => { throw new Error('screening not set for this case'); },
};

const prisma = {
    application: {
        // A copy, as Postgres returns: a later change to the row (a recruiter
        // acting mid-run) is not visible through an object read before it.
        findUnique: async ({ where }) => (where.id === state.row.id ? { ...state.row } : null),
        update: async ({ where, data }) => {
            if (where.id === state.row.id) Object.assign(state.row, data);
            return state.row;
        },
    },
    job: { findUnique: async ({ where }) => ({ id: where.id, companyId: null, groupId: null }) },
    activityLog: { create: async ({ data }) => { state.logs.push(data); } },
    rubricRule: { findMany: async () => [] },
    candidateScore: { findFirst: async () => null, findUnique: async () => null },
    // No scoring job in flight, and no stored score to reuse, so every case here
    // reaches the screening bridge.
    scoringJob: { findFirst: async () => null },
    rubricVersion: { findFirst: async () => null },
};

stub('../utils/prismaClient', prisma);
stub('../services/screeningBridge', {
    runAdvancedScreening: (...args) => state.screening(...args),
    extractResumeText: async () => '',
    parseApplicantResume: async () => ({}),
    getServices: () => ({ db: prisma }),
});

const { scoreApplication } = require('./atsController');

const reset = () => {
    state.row = {
        id: 'app-1',
        jobId: 'job-1',
        pipelineStage: 'shortlist',
        submissionSource: 'candidate_apply',
        questionnaireAnswers: null,
        parsedResume: null,
        atsBreakdown: null,
        job: { id: 'job-1', screeningQuestions: null, requiredSkills: '[]', preferredSkills: '[]' },
    };
    state.logs = [];
};

// An internal super_admin: the job access rule admits them without a query, so
// what this file exercises is the outcome contract and nothing else.
const rescore = async () => {
    const res = {
        code: 200,
        body: null,
        status(code) { this.code = code; return this; },
        json(body) { this.body = body; return this; },
    };
    await scoreApplication({ params: { applicationId: 'app-1' }, user: { role: 'super_admin' } }, res);
    return res;
};

const scoreRow = (over = {}) => ({
    id: 'score-9',
    overallScore: 52,
    classification: 'Baseline',
    needsHumanReview: false,
    p0Score: 61,
    mustHaveCredit: 0.5,
    rubricVersionId: null,
    summaryJson: { oneLine: 'Reads as a fit on settlement ownership.', whyStrong: [], whyCautious: [], redFlags: [], mustHaves: [], keyPoints: [] },
    resumeQualityJson: { ambiguities: [] },
    lensJson: null,
    ...over,
});

test('a re-score on a job with no frozen rubric is refused with the reason, not reported as completed', async () => {
    reset();
    state.screening = async () => {
        const err = new Error('This job\'s screening rubric is still a draft. Finalise it before scoring candidates.');
        err.code = 'RUBRIC_NOT_FROZEN';
        err.hasDraft = true;
        throw err;
    };

    const res = await rescore();

    assert.equal(res.code, 409, 'a re-score that scored nobody is not a 200');
    assert.equal(res.body.code, 'RUBRIC_NOT_FROZEN');
    assert.equal(res.body.hasDraft, true, 'the client offers "finalise the draft" vs "set one up" off this flag');
    assert.equal(res.body.jobId, 'job-1', 'the toast links straight to the rubric screen for this job');
    assert.match(res.body.error, /draft/, 'the reason is a sentence a recruiter can act on, not a bare code');
    assert.equal(res.body.message, undefined, 'nothing was scored — there is no "ATS scoring completed" here');
    assert.equal(state.row.atsScore, undefined, 'and no score was written');
    assert.deepEqual(state.logs.map((l) => l.action), ['ats_waiting_for_rubric']);
});

test('a re-score that scored reports the number and the band back, not just "completed"', async () => {
    reset();
    state.screening = async () => ({ score: scoreRow(), parsedResumeJson: { skills: [] } });

    const res = await rescore();

    assert.equal(res.code, 200);
    // The candidate page toasts "Re-scored: 52 · Baseline" off exactly these
    // three fields. Without them a rerun that lands on the same number looks like
    // a click that did nothing.
    assert.equal(res.body.scored.status, 'scored');
    assert.equal(res.body.scored.overallScore, 52);
    assert.equal(res.body.scored.classification, 'Baseline');
    assert.equal(res.body.scored.scoreId, 'score-9');
    // The row carries the computed score (p0Score 61), the number the ring shows, not the banded 52.
    assert.equal(state.row.atsScore, 61, 'the row carries the fresh score, the computed one');
});

test('a run cancelled mid-flight is refused too — a discarded score is not a completed re-score', async () => {
    reset();
    state.screening = async () => ({ score: { discarded: true }, parsedResumeJson: null });

    const res = await rescore();

    assert.equal(res.code, 409);
    assert.equal(res.body.code, 'RUN_CANCELLED');
    assert.match(res.body.error, /cancelled/);
    assert.equal(state.row.atsScore, undefined);
});

test('a later successful score clears the stored failure reason', async () => {
    reset();
    state.row.atsFailureReason = 'The AI service took too long. Retry this candidate.';
    state.screening = async () => ({ score: scoreRow(), parsedResumeJson: { skills: [] } });

    const res = await rescore();

    assert.equal(res.code, 200);
    assert.equal(state.row.atsScore, 61);
    assert.equal(state.row.atsFailureReason, null, 'a scored row must not keep showing the old "Not scored" card');
});

// A rescore replaces the number; it does not take back a recruiter's decision.
// The Shortlist Decision panel's Hold / Reject (and a Hired set through the same
// PATCH /applications/:id/status) change only `status`, so the row stays at
// pipelineStage 'shortlist'. pipelineStage alone therefore cannot say "still in ATS
// review". `POST /ats/batch-score/:jobId?all=true` rescores a whole job's
// already-actioned applications through exactly this function.
for (const decided of ['rejected', 'on_hold', 'hired']) {
    test(`a rescore keeps a ${decided} application at shortlist ${decided}, and still writes the new score`, async () => {
        reset();
        state.row.status = decided;
        state.screening = async () => ({ score: scoreRow(), parsedResumeJson: { skills: [] } });

        const res = await rescore();

        assert.equal(res.code, 200);
        assert.equal(state.row.atsScore, 61, 'the fresh score still lands on the row');
        assert.equal(state.row.status, decided, 'the recruiter decision is not reversed to ats_reviewed');
        assert.equal(state.row.pipelineStage, 'shortlist');
    });
}

test('an untouched application still moves to ats_reviewed when it is scored', async () => {
    for (const untouched of ['applied', 'ats_reviewed']) {
        reset();
        state.row.status = untouched;
        state.row.pipelineStage = 'applied';
        state.screening = async () => ({ score: scoreRow(), parsedResumeJson: { skills: [] } });

        const res = await rescore();

        assert.equal(res.code, 200);
        assert.equal(state.row.status, 'ats_reviewed', `${untouched} -> ats_reviewed`);
        assert.equal(state.row.pipelineStage, 'shortlist');
    }
});

test('a recruiter who rejects while the model is still scoring keeps the rejection', async () => {
    reset();
    state.row.status = 'applied';
    state.screening = async () => {
        state.row.status = 'rejected'; // PATCH /applications/:id/status lands mid-run
        return { score: scoreRow(), parsedResumeJson: { skills: [] } };
    };

    const res = await rescore();

    assert.equal(res.code, 200);
    assert.equal(state.row.atsScore, 61);
    assert.equal(state.row.status, 'rejected', 'the decision is read after the run, not from the row loaded before it');
});
