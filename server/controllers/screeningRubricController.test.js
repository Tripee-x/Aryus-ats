/**
 * A bulk-uploaded candidate's status must catch up when the rubric freezes.
 *
 * createBatchApplications (services/ats/bulkUpload.js) writes
 * BulkUploadItem.status='waiting_for_rubric' when a job's rubric isn't frozen
 * yet at commit time (see bulkUpload.test.js). freezeRubric enqueues one durable
 * ScoringJob (services/jobs/scoringQueue.js) per waiting application, with that
 * application's BulkUploadItem id attached when one exists, so the worker's onSettled
 * hook (services/jobs/index.js) keeps the item in sync, not this controller. These
 * tests pin the enqueue call itself; onSettled's own behaviour is pinned in
 * services/jobs/index.test.js.
 *
 * Neither prisma nor the screening runner is taken by injection here, so both are
 * replaced through the require cache.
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

const state = {
    applications: {},
    bulkUploadItems: [],
    freezeResult: { version: 1, frozenAt: new Date('2026-09-19') },
    enqueuedScores: [],
    jobScreeningQuestions: '[]',
};

const prisma = {
    job: {
        findUnique: async () => ({ screeningQuestions: state.jobScreeningQuestions }),
    },
    application: {
        findMany: async ({ where }) => Object.values(state.applications)
            .filter((a) => a.jobId === where.jobId && a.atsScore == null)
            .map((a) => ({ id: a.id, submissionSource: a.submissionSource, screeningMode: a.screeningMode, questionnaireAnswers: a.questionnaireAnswers })),
        findUnique: async ({ where }) => state.applications[where.id]
            ? { atsScore: state.applications[where.id].atsScore ?? null }
            : null,
    },
    bulkUploadItem: {
        findMany: async ({ where }) => state.bulkUploadItems
            .filter((i) => where.applicationId.in.includes(i.applicationId))
            .map((i) => ({ id: i.id, applicationId: i.applicationId })),
        updateMany: async ({ where, data }) => {
            let count = 0;
            for (const item of state.bulkUploadItems) {
                if (item.applicationId === where.applicationId) {
                    Object.assign(item, data);
                    count += 1;
                }
            }
            return { count };
        },
    },
};

stub('../utils/prismaClient', prisma);
stub('../services/screeningBridge', {
    getServices: () => ({
        screeningRunner: {
            freezeRubric: async () => state.freezeResult,
            getRubric: async () => ({ jobId: 'job-1', version: 1 }),
        },
    }),
});
stub('../utils/staffCompanyHelper', { getAllocatedCompanyIds: async () => null });
stub('../utils/jobAccess', {
    guardJob: async () => true,
    jobIdOfApplication: async () => null,
    jobIdOfScore: async () => null,
});
// freezeRubric requires this inline (`require('../services/jobs')`) at call time, so
// the require cache is the only seam available. The fake queue only records what it was
// asked to enqueue; like the real queue, it scores nothing during this request.
stub('../services/jobs', {
    getScoringQueue: () => ({
        enqueueScore: async ({ applicationId, bulkItemId = null, onRefused }) => {
            if (state.refuseAfter !== null && state.enqueuedScores.length >= state.refuseAfter) {
                onRefused?.(Object.assign(new Error('The demo has used its AI allowance for today.'), { code: 'DEMO_AI_BUDGET_REACHED' }));
                return null;
            }
            state.enqueuedScores.push({ applicationId, bulkItemId });
            return { id: `job-${applicationId}` };
        },
    }),
});

const { freezeRubric } = require('./screeningRubricController');

const reset = () => {
    state.applications = {
        'app-1': { id: 'app-1', jobId: 'job-1', atsScore: null },
    };
    state.bulkUploadItems = [
        { id: 'item-1', applicationId: 'app-1', status: 'waiting_for_rubric', atsScore: null },
    ];
    state.enqueuedScores = [];
    state.refuseAfter = null;
    state.jobScreeningQuestions = '[]';
};

const freezeReq = () => ({
    params: { jobId: 'job-1' },
    body: {},
    user: { role: 'super_admin' },
});
const fakeRes = () => ({
    code: 200,
    body: null,
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
});

test('freezing a rubric enqueues a durable scoring job for each waiting application, with its BulkUploadItem attached', async () => {
    reset();

    const res = fakeRes();
    await freezeRubric(freezeReq(), res);
    assert.equal(res.code, 200, 'the freeze response itself is unaffected by the enqueue');
    assert.equal(res.body.scoringStarted, 1);

    assert.deepEqual(
        state.enqueuedScores,
        [{ applicationId: 'app-1', bulkItemId: 'item-1' }],
        'the waiting application must be queued through the durable worker, with the BulkUploadItem it belongs to attached so the worker keeps that row in sync itself',
    );
    // Freezing must not score anyone in-process, so the item is left exactly as
    // it was; only the worker (services/jobs/index.js, tested separately)
    // flips it once the job actually runs.
    assert.equal(state.bulkUploadItems[0].status, 'waiting_for_rubric');
});

test('freezing a rubric with no waiting applications enqueues nothing', async () => {
    reset();
    state.applications = {};

    const res = fakeRes();
    await freezeRubric(freezeReq(), res);
    assert.equal(res.body.scoringStarted, 0);

    assert.deepEqual(state.enqueuedScores, []);
    assert.equal(state.bulkUploadItems[0].status, 'waiting_for_rubric');
});

// An ai_call bulk row is settled at 'waiting_for_screening' and only its AI call's
// completion scores it. Enqueuing it on freeze would make processATSScore refuse it with
// SCREENING_ANSWERS_REQUIRED until the worker marked the row 'failed' and stamped a
// false atsFailureReason on the application.
test('freezing a rubric does not enqueue an ai_call application still waiting for its call', async () => {
    reset();
    state.jobScreeningQuestions = JSON.stringify([{ question: 'Notice period?' }]);
    state.applications = {
        'app-1': { id: 'app-1', jobId: 'job-1', atsScore: null, submissionSource: 'staff_submission', screeningMode: 'deferred', questionnaireAnswers: '[]' },
        'app-2': { id: 'app-2', jobId: 'job-1', atsScore: null, submissionSource: 'staff_submission', screeningMode: 'ai_call', questionnaireAnswers: '[]' },
    };
    state.bulkUploadItems = [
        { id: 'item-1', applicationId: 'app-1', status: 'waiting_for_rubric', atsScore: null },
        { id: 'item-2', applicationId: 'app-2', status: 'waiting_for_screening', atsScore: null },
    ];

    const res = fakeRes();
    await freezeRubric(freezeReq(), res);
    assert.equal(res.code, 200);
    assert.equal(res.body.scoringStarted, 1, 'only the application that can actually be scored counts as started');
    assert.deepEqual(state.enqueuedScores, [{ applicationId: 'app-1', bulkItemId: 'item-1' }]);
    assert.equal(state.bulkUploadItems[1].status, 'waiting_for_screening');
});

test('candidates the demo refuses to score are not reported as started', async () => {
    reset();
    state.applications['app-2'] = { id: 'app-2', jobId: 'job-1', atsScore: null };
    for (const [refuseAfter, started, notScored] of [[0, 0, 2], [1, 1, 1]]) {
        state.enqueuedScores = [];
        state.refuseAfter = refuseAfter;
        const res = fakeRes();
        await freezeRubric(freezeReq(), res);
        assert.equal(res.code, 200, 'the rubric is frozen either way');
        assert.deepEqual([res.body.scoringStarted, res.body.notScored, res.body.code], [started, notScored, 'DEMO_AI_BUDGET_REACHED']);
        assert.match(res.body.message, /allowance for today/);
    }
    state.refuseAfter = null;
    const res = fakeRes();
    await freezeRubric(freezeReq(), res);
    assert.deepEqual([res.body.scoringStarted, res.body.notScored, 'code' in res.body], [2, 0, false]);
});
