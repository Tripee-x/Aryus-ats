'use strict';
/**
 * getScoringQueue()'s score handler and its onSettled hook are what keep
 * BulkUploadItem and BulkUploadBatch in sync with scoring. These tests pin their
 * outcomes against a fake prisma and a fake processATSScore: a real score, a
 * waiting_for_rubric outcome, a final failure, the last open item in a batch
 * flipping the batch to 'done', and a job with no bulkItemId (the single-candidate
 * path) touching neither.
 *
 * getScoringQueue() takes neither prisma nor processATSScore by injection, so both are
 * replaced in the require cache before this module loads, as in
 * screeningRubricController.test.js and bulkUploadRoutes.test.js.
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
    scoringJobs: [],
    applications: {},
    bulkUploadItems: {},
    bulkUploadBatches: {},
    processATSScoreImpl: async () => ({ status: 'scored' }),
};

const prisma = {
    scoringJob: {
        create: async ({ data }) => {
            const r = { id: `j${state.scoringJobs.length + 1}`, attempts: 0, maxAttempts: 3, status: 'queued', leaseUntil: null, ...data };
            state.scoringJobs.push(r);
            return r;
        },
        findFirst: async ({ where }) => state.scoringJobs.find((r) => Object.entries(where).every(([k, v]) => (k === 'status' ? v.in.includes(r.status) : r[k] === v))) || null,
        // Only the shape reconcileStrandedBulkItems asks for: a kind, a set of
        // bulkItemIds, newest first.
        findMany: async ({ where, orderBy }) => {
            const rows = state.scoringJobs.filter((r) => r.kind === where.kind && where.bulkItemId.in.includes(r.bulkItemId));
            if (orderBy && orderBy.createdAt === 'desc') rows.sort((x, y) => y.createdAt - x.createdAt);
            return rows;
        },
        update: async ({ where, data }) => Object.assign(state.scoringJobs.find((r) => r.id === where.id), data),
        updateMany: async ({ where, data }) => {
            let n = 0;
            for (const r of state.scoringJobs) if (where.status.in.includes(r.status)) { Object.assign(r, data); n += 1; }
            return { count: n };
        },
    },
    // Bypasses the real Postgres `FOR UPDATE SKIP LOCKED` query, same as
    // scoringQueue.test.js's own fake.
    claim: async (limit, leaseUntil, nowDate) => {
        const due = state.scoringJobs.filter((r) => r.status === 'queued' || (r.status === 'running' && r.leaseUntil < nowDate && r.attempts < r.maxAttempts)).slice(0, limit);
        for (const r of due) Object.assign(r, { status: 'running', leaseUntil, attempts: r.attempts + 1 });
        return due;
    },
    expireExhausted: async (nowDate, reason) => {
        const out = state.scoringJobs.filter((r) => r.status === 'running' && r.leaseUntil < nowDate && r.attempts >= r.maxAttempts);
        for (const r of out) Object.assign(r, { status: 'failed', leaseUntil: null, lastError: reason });
        return out;
    },
    application: {
        findUnique: async ({ where }) => state.applications[where.id] || null,
        update: async ({ where, data }) => {
            state.applications[where.id] = { ...(state.applications[where.id] || {}), ...data };
            return state.applications[where.id];
        },
    },
    bulkUploadItem: {
        update: async ({ where, data }) => { Object.assign(state.bulkUploadItems[where.id], data); return state.bulkUploadItems[where.id]; },
        count: async ({ where }) => Object.values(state.bulkUploadItems).filter((i) => i.batchId === where.batchId && where.status.in.includes(i.status)).length,
        findMany: async ({ where }) => Object.values(state.bulkUploadItems).filter((i) => where.status.in.includes(i.status)),
    },
    bulkUploadBatch: {
        update: async ({ where, data }) => { Object.assign(state.bulkUploadBatches[where.id], data); return state.bulkUploadBatches[where.id]; },
    },
};

stub('../../utils/prismaClient', prisma);
state.compileArgs = [];
stub('../screeningBridge', {
    getServices: () => ({
        screeningRunner: {
            compileForJob: async (args) => { state.compileArgs.push(args); return { rubric: { version: 2 }, reused: !args.force }; },
        },
    }),
});
stub('../../controllers/applicationController', {
    processATSScore: async (applicationId) => state.processATSScoreImpl(applicationId),
});

const { getScoringQueue, reconcileStrandedBulkItems } = require('./index');
const queue = getScoringQueue();

function reset() {
    state.scoringJobs.length = 0;
    state.applications = {};
    state.bulkUploadItems = {};
    state.bulkUploadBatches = {};
    state.processATSScoreImpl = async () => ({ status: 'scored' });
}

// The queue is never started here (no .start()), so the only thing driving a
// requeued attempt forward is another explicit tick() — same as
// scoringQueue.test.js. Repeatedly ticking until the predicate holds copes
// with both the single enqueue-triggered tick and, for the failure test,
// however many retries maxAttempts allows.
async function waitUntil(predicate, timeoutMs = 2000) {
    const start = Date.now();
    while (!predicate()) {
        await queue.tick();
        if (Date.now() - start > timeoutMs) throw new Error('waitUntil timed out waiting for a status change');
        await new Promise((r) => setTimeout(r, 5));
    }
}

test('a real score flips the BulkUploadItem to scored with the application\'s real atsScore', async () => {
    reset();
    state.applications['app-1'] = { atsScore: 91 };
    state.bulkUploadItems['item-1'] = { id: 'item-1', batchId: 'batch-1', status: 'scoring', atsScore: null, failureReason: null };
    state.bulkUploadBatches['batch-1'] = { id: 'batch-1', status: 'committing' };

    await queue.enqueueScore({ applicationId: 'app-1', bulkItemId: 'item-1' });
    await waitUntil(() => state.bulkUploadItems['item-1'].status === 'scored');

    assert.equal(state.bulkUploadItems['item-1'].atsScore, 91);
    assert.equal(state.bulkUploadItems['item-1'].failureReason, null);
});

test('a waiting_for_rubric outcome settles the item honestly, not as failed', async () => {
    reset();
    state.bulkUploadItems['item-2'] = { id: 'item-2', batchId: 'batch-2', status: 'scoring', atsScore: null, failureReason: null };
    state.bulkUploadBatches['batch-2'] = { id: 'batch-2', status: 'committing' };
    state.processATSScoreImpl = async () => ({ status: 'waiting_for_rubric', reason: 'Rubric is still a draft' });

    await queue.enqueueScore({ applicationId: 'app-2', bulkItemId: 'item-2' });
    await waitUntil(() => state.bulkUploadItems['item-2'].status === 'waiting_for_rubric');

    assert.equal(state.bulkUploadItems['item-2'].failureReason, 'Rubric is still a draft');
});

test('a job that exhausts its attempts marks its item failed with a recruiter message', async () => {
    reset();
    state.bulkUploadItems['item-3'] = { id: 'item-3', batchId: 'batch-3', status: 'scoring', atsScore: null, failureReason: null };
    state.bulkUploadBatches['batch-3'] = { id: 'batch-3', status: 'committing' };
    state.processATSScoreImpl = async () => { throw new Error('responded 500 from provider'); };

    await queue.enqueueScore({ applicationId: 'app-3', bulkItemId: 'item-3' });
    await waitUntil(() => state.bulkUploadItems['item-3'].status === 'failed');

    assert.match(state.bulkUploadItems['item-3'].failureReason, /AI service returned an error/);
});

test('the last open item in a batch flips the batch to done', async () => {
    reset();
    state.applications['app-4a'] = { atsScore: 70 };
    state.applications['app-4b'] = { atsScore: 80 };
    state.bulkUploadItems['item-4a'] = { id: 'item-4a', batchId: 'batch-4', status: 'scoring', atsScore: null, failureReason: null };
    state.bulkUploadItems['item-4b'] = { id: 'item-4b', batchId: 'batch-4', status: 'scoring', atsScore: null, failureReason: null };
    state.bulkUploadBatches['batch-4'] = { id: 'batch-4', status: 'committing' };

    await queue.enqueueScore({ applicationId: 'app-4a', bulkItemId: 'item-4a' });
    await waitUntil(() => state.bulkUploadItems['item-4a'].status === 'scored');
    assert.equal(state.bulkUploadBatches['batch-4'].status, 'committing', 'one sibling still open — the batch must not finish early');

    await queue.enqueueScore({ applicationId: 'app-4b', bulkItemId: 'item-4b' });
    await waitUntil(() => state.bulkUploadItems['item-4b'].status === 'scored');
    assert.equal(state.bulkUploadBatches['batch-4'].status, 'done');
});

test('a job with no bulkItemId (the single-candidate path) touches no BulkUploadItem or batch', async () => {
    reset();
    state.applications['app-5'] = { atsScore: 60 };

    await queue.enqueueScore({ applicationId: 'app-5' });
    await waitUntil(() => state.scoringJobs[0].status === 'done');

    assert.deepEqual(state.bulkUploadItems, {});
    assert.deepEqual(state.bulkUploadBatches, {});
});

// The reason scoring did not happen is kept on the Application itself, so the
// candidate page and the applicants list can say "Not scored" with the reason
// instead of an empty analysis or a bare zero.
test('a job that exhausts its attempts stores the recruiter message on the application', async () => {
    reset();
    state.applications['app-6'] = { atsScore: null };
    state.bulkUploadItems['item-6'] = { id: 'item-6', batchId: 'batch-6', status: 'scoring', atsScore: null, failureReason: null };
    state.bulkUploadBatches['batch-6'] = { id: 'batch-6', status: 'committing' };
    state.processATSScoreImpl = async () => {
        throw Object.assign(new Error('This file does not look like a resume: no experience, education or skills sections were found.'), { code: 'NOT_A_RESUME' });
    };

    await queue.enqueueScore({ applicationId: 'app-6', bulkItemId: 'item-6' });
    await waitUntil(() => state.bulkUploadItems['item-6'].status === 'failed');

    const expected = 'This file does not look like a resume. Upload the candidate\'s CV instead.';
    assert.equal(state.applications['app-6'].atsFailureReason, expected);
    assert.equal(state.bulkUploadItems['item-6'].failureReason, expected);
});

test('a failed single-candidate job (no bulkItemId) still stores the reason on the application', async () => {
    reset();
    state.applications['app-7'] = { atsScore: null };
    state.processATSScoreImpl = async () => { throw new Error('request exceeded the 240000ms timeout'); };

    await queue.enqueueScore({ applicationId: 'app-7' });
    await waitUntil(() => state.scoringJobs[0].status === 'failed');
    await waitUntil(() => Boolean(state.applications['app-7'].atsFailureReason));

    assert.match(state.applications['app-7'].atsFailureReason, /took too long/);
    assert.deepEqual(state.bulkUploadItems, {});
});

test('an internal (Prisma validation) error fails after ONE attempt and tells the recruiter retrying will not help', async () => {
    reset();
    state.applications['app-8'] = { atsScore: null };
    state.bulkUploadItems['item-8'] = { id: 'item-8', batchId: 'batch-8', status: 'scoring', atsScore: null, failureReason: null };
    state.bulkUploadBatches['batch-8'] = { id: 'batch-8', status: 'committing' };
    let calls = 0;
    state.processATSScoreImpl = async () => {
        calls += 1;
        throw Object.assign(new Error('Invalid `prisma.candidateScore.create()` invocation: Invalid value for argument `classifications[0]`'), { name: 'PrismaClientValidationError' });
    };

    await queue.enqueueScore({ applicationId: 'app-8', bulkItemId: 'item-8' });
    await waitUntil(() => state.bulkUploadItems['item-8'].status === 'failed');
    await queue.tick(); await queue.tick();

    assert.equal(calls, 1, 'a bug in our own data is not paid for three times');
    assert.match(state.bulkUploadItems['item-8'].failureReason, /internal error[\s\S]*Retrying will not help/);
    assert.match(state.applications['app-8'].atsFailureReason, /Retrying will not help/);
});

test('a waiting_for_rubric outcome is not a failure and writes no failure reason', async () => {
    reset();
    state.applications['app-8'] = { atsScore: null };
    state.processATSScoreImpl = async () => ({ status: 'waiting_for_rubric', reason: 'Rubric is still a draft' });

    await queue.enqueueScore({ applicationId: 'app-8' });
    await waitUntil(() => state.scoringJobs[0].status === 'waiting_for_rubric');

    assert.equal(state.applications['app-8'].atsFailureReason, undefined);
});

// processATSScore refuses an ai_call (or manual / legacy staff) application whose
// screening answers are missing with SCREENING_ANSWERS_REQUIRED. That is a wait on a
// person, not a failure: the call's completion scores it. It must not be retried to
// maxAttempts, flip its BulkUploadItem to 'failed' or write an atsFailureReason.
test('a screening-answers wait settles as waiting_for_screening, not failed, and writes no failure reason', async () => {
    reset();
    state.applications['app-9'] = { atsScore: null };
    state.bulkUploadItems['item-9'] = { id: 'item-9', batchId: 'batch-9', status: 'waiting_for_screening', atsScore: null, failureReason: 'Scores after the AI phone screening is completed' };
    state.bulkUploadBatches['batch-9'] = { id: 'batch-9', status: 'done' };
    state.processATSScoreImpl = async () => {
        throw Object.assign(new Error('ATS scoring is waiting for screening answers (0/1 answered).'), { statusCode: 409, code: 'SCREENING_ANSWERS_REQUIRED' });
    };

    await queue.enqueueScore({ applicationId: 'app-9', bulkItemId: 'item-9' });
    await waitUntil(() => state.scoringJobs[0].status !== 'queued' && state.scoringJobs[0].status !== 'running');

    assert.equal(state.scoringJobs[0].status, 'waiting_for_screening');
    assert.equal(state.scoringJobs[0].attempts, 0, 'a wait on a person must not burn a retry');
    assert.equal(state.bulkUploadItems['item-9'].status, 'waiting_for_screening');
    assert.equal(state.bulkUploadItems['item-9'].failureReason, 'Scores after the AI phone screening is completed');
    assert.equal(state.applications['app-9'].atsFailureReason, undefined);
});

// ── Crash window between a job's terminal write and its item sync ──────────
//
// scoringQueue.js run() writes the ScoringJob 'done' and only then calls onSettled,
// which moves the BulkUploadItem off 'scoring'. A restart between the two leaves the
// item (and so its batch) at 'scoring': the job is terminal, so no worker claims it
// again. reconcileStrandedBulkItems runs at worker start and replays the sync for
// exactly those items.

const T0 = new Date('2026-09-27T10:00:00Z');
const at = (s) => new Date(T0.getTime() + s * 1000);

function strand({ itemId, batchId, appId, jobStatus, lastError = null, itemUpdatedAt = at(0), jobUpdatedAt = at(5), itemStatus = 'scoring' }) {
    state.bulkUploadItems[itemId] = { id: itemId, batchId, status: itemStatus, atsScore: null, failureReason: null, updatedAt: itemUpdatedAt };
    state.bulkUploadBatches[batchId] = state.bulkUploadBatches[batchId] || { id: batchId, status: 'committing' };
    const job = {
        id: `job-${itemId}`, kind: 'score', applicationId: appId, bulkItemId: itemId, status: jobStatus,
        attempts: 1, maxAttempts: 3, leaseUntil: null, lastError, result: null, createdAt: at(1), updatedAt: jobUpdatedAt,
    };
    state.scoringJobs.push(job);
    return job;
}

test('reconcile: a done job whose item was left at scoring settles the item and finishes the batch', async () => {
    reset();
    state.applications['app-r1'] = { atsScore: 77 };
    strand({ itemId: 'item-r1', batchId: 'batch-r1', appId: 'app-r1', jobStatus: 'done' });

    const out = await reconcileStrandedBulkItems();

    assert.equal(out.reconciled, 1);
    assert.equal(state.bulkUploadItems['item-r1'].status, 'scored');
    assert.equal(state.bulkUploadItems['item-r1'].atsScore, 77);
    assert.equal(state.bulkUploadBatches['batch-r1'].status, 'done');
});

test('reconcile: a failed job settles its stranded item as failed with a recruiter message', async () => {
    reset();
    state.applications['app-r2'] = { atsScore: null };
    strand({ itemId: 'item-r2', batchId: 'batch-r2', appId: 'app-r2', jobStatus: 'failed', lastError: 'request exceeded the 240000ms timeout' });

    await reconcileStrandedBulkItems();

    assert.equal(state.bulkUploadItems['item-r2'].status, 'failed');
    assert.match(state.bulkUploadItems['item-r2'].failureReason, /took too long/);
    assert.match(state.applications['app-r2'].atsFailureReason, /took too long/);
});

test('reconcile: a waiting_for_rubric job settles its stranded item honestly, not as failed', async () => {
    reset();
    strand({ itemId: 'item-r3', batchId: 'batch-r3', appId: 'app-r3', jobStatus: 'waiting_for_rubric', lastError: 'Rubric is still a draft' });

    await reconcileStrandedBulkItems();

    assert.equal(state.bulkUploadItems['item-r3'].status, 'waiting_for_rubric');
    assert.equal(state.bulkUploadItems['item-r3'].failureReason, 'Rubric is still a draft');
});

test('reconcile: an item left at committing with a settled job is synced too', async () => {
    reset();
    state.applications['app-r4'] = { atsScore: 64 };
    strand({ itemId: 'item-r4', batchId: 'batch-r4', appId: 'app-r4', jobStatus: 'done', itemStatus: 'committing' });

    await reconcileStrandedBulkItems();

    assert.equal(state.bulkUploadItems['item-r4'].status, 'scored');
});

test('reconcile: leaves an item alone while its newest job is still pending', async () => {
    reset();
    strand({ itemId: 'item-r5', batchId: 'batch-r5', appId: 'app-r5', jobStatus: 'failed', lastError: 'old failure' });
    // A newer job for the same item, still running (a retry): the item is not stranded.
    state.scoringJobs.push({ id: 'job-r5-new', kind: 'score', applicationId: 'app-r5', bulkItemId: 'item-r5', status: 'running', attempts: 1, maxAttempts: 3, leaseUntil: at(100), lastError: null, result: null, createdAt: at(10), updatedAt: at(10) });

    const out = await reconcileStrandedBulkItems();

    assert.equal(out.reconciled, 0);
    assert.equal(state.bulkUploadItems['item-r5'].status, 'scoring');
    assert.equal(state.bulkUploadBatches['batch-r5'].status, 'committing');
});

test('reconcile: leaves an item alone when it was written after its job settled (a retry about to enqueue)', async () => {
    reset();
    // bulkRetry flips a failed item back to scoring and only then enqueues; in
    // that gap the newest job is the old failed one. Replaying it would undo the retry.
    strand({ itemId: 'item-r6', batchId: 'batch-r6', appId: 'app-r6', jobStatus: 'failed', lastError: 'old failure', jobUpdatedAt: at(5), itemUpdatedAt: at(9) });

    const out = await reconcileStrandedBulkItems();

    assert.equal(out.reconciled, 0);
    assert.equal(state.bulkUploadItems['item-r6'].status, 'scoring');
});

test('reconcile: an item with no job at all (commit still enqueuing) is left alone', async () => {
    reset();
    state.bulkUploadItems['item-r7'] = { id: 'item-r7', batchId: 'batch-r7', status: 'committing', atsScore: null, failureReason: null, updatedAt: at(0) };
    state.bulkUploadBatches['batch-r7'] = { id: 'batch-r7', status: 'committing' };

    const out = await reconcileStrandedBulkItems();

    assert.equal(out.reconciled, 0);
    assert.equal(state.bulkUploadItems['item-r7'].status, 'committing');
});

test('reconcile: is idempotent, a second run finds nothing left to do', async () => {
    reset();
    state.applications['app-r8'] = { atsScore: 55 };
    strand({ itemId: 'item-r8', batchId: 'batch-r8', appId: 'app-r8', jobStatus: 'done' });

    assert.equal((await reconcileStrandedBulkItems()).reconciled, 1);
    assert.equal((await reconcileStrandedBulkItems()).reconciled, 0);
    assert.equal(state.bulkUploadItems['item-r8'].status, 'scored');
    assert.equal(state.bulkUploadItems['item-r8'].atsScore, 55);
});

// The compile handler forces only when the request was an explicit Rebuild, so that
// compileForJob can reuse an unchanged rubric otherwise.
test('the compile handler forces only when the request asked for a Rebuild', async () => {
    reset();
    state.compileArgs = [];
    await queue.enqueueCompile({ jobId: 'job-9', payload: { actorId: 'u', gapAnswers: [], recruiterEdits: '' } });
    await waitUntil(() => state.compileArgs.length === 1);
    await waitUntil(() => state.scoringJobs[0].status === 'done');
    await queue.enqueueCompile({ jobId: 'job-9', payload: { actorId: 'u', gapAnswers: [], recruiterEdits: '', force: true } });
    await waitUntil(() => state.compileArgs.length === 2);
    assert.equal(state.compileArgs[0].force, false);
    assert.equal(state.compileArgs[1].force, true);
    await waitUntil(() => state.scoringJobs[1].status === 'done');
    assert.deepEqual(state.scoringJobs[0].result, { version: 2, reused: true });
});

test('demo without live AI: nothing is queued, and the application and bulk item say why', async () => {
    reset();
    state.applications['app-d'] = { atsScore: null };
    state.bulkUploadItems['item-d'] = { id: 'item-d', batchId: 'batch-d', status: 'scoring', atsScore: null, failureReason: null };
    state.bulkUploadBatches['batch-d'] = { id: 'batch-d', status: 'committing' };
    process.env.DEMO_MODE = 'true';
    try {
        assert.equal(await queue.enqueueScore({ applicationId: 'app-d', bulkItemId: 'item-d' }), null);
    } finally {
        delete process.env.DEMO_MODE;
    }
    assert.equal(state.scoringJobs.length, 0);
    assert.match(state.applications['app-d'].atsFailureReason, /Live AI is turned off/);
    assert.match(state.bulkUploadItems['item-d'].failureReason, /Live AI is turned off/);
    assert.equal(state.bulkUploadBatches['batch-d'].status, 'done');
});

test('demo: one visitor\'s bulk upload stops at their share, and every other row says why', async () => {
    const { aiGate } = require('../demo/aiGate');
    const { aiShare } = require('../demo/visitorLimits');
    const saved = aiGate.assertAvailable;
    aiGate.assertAvailable = async () => {};
    const queue = getScoringQueue();
    const commit = (ip, prefix, n) => aiShare.run({ ip }, async () => {
        let queued = 0;
        for (let i = 0; i < n; i += 1) {
            const id = `${prefix}-${i}`;
            state.applications[id] = { id };
            if (await queue.enqueueScore({ applicationId: id })) queued += 1;
        }
        return queued;
    });
    try {
        assert.equal(await commit('203.0.113.9', 'bulk', 100), 60);
        let refusal;
        await aiShare.run({ ip: '203.0.113.9' }, () => queue.enqueueScore({ applicationId: 'bulk-99', onRefused: (err) => { refusal = err; } }));
        assert.equal(refusal.code, 'DEMO_AI_BUDGET_REACHED');
        assert.match(refusal.message, /your share/);
        assert.match(state.applications['bulk-99'].atsFailureReason, /your share/);
        assert.equal(await commit('198.51.100.9', 'other', 1), 1, 'the next visitor still has theirs');
        state.applications.call = { id: 'call' };
        assert.ok(await queue.enqueueScore({ applicationId: 'call' }), 'work no visitor asked for is not counted');
    } finally { aiGate.assertAvailable = saved; }
});
