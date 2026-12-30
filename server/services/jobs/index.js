'use strict';
const prisma = require('../../utils/prismaClient');
const { createScoringQueue, NON_FAILURE_CODES } = require('./scoringQueue');
const { recruiterMessage } = require('../../utils/recruiterMessage');
const { isDemoError } = require('../demo/config');
const { aiGate } = require('../demo/aiGate');
const { aiShare } = require('../demo/visitorLimits');

// Every settled job's write to its BulkUploadItem, plus the batch-completion
// check: once no item in the batch is still 'committing' or 'scoring', the
// batch is done, whether every row actually scored or some are sitting at
// 'waiting_for_rubric' / 'discarded' / 'failed'.
async function syncBulkItemAndMaybeFinishBatch(bulkItemId, itemData) {
    const item = await prisma.bulkUploadItem.update({ where: { id: bulkItemId }, data: itemData });
    const open = await prisma.bulkUploadItem.count({ where: { batchId: item.batchId, status: { in: ['committing', 'scoring'] } } });
    if (open === 0) await prisma.bulkUploadBatch.update({ where: { id: item.batchId }, data: { status: 'done' } });
}

// A waiting_for_rubric / discarded outcome is terminal and not a failure:
// the job never ran the model, so there is nothing to retry until a person
// freezes the rubric (which enqueues a fresh job itself). The row shows
// that status instead of a red 'failed' badge.
async function onSettled(job, status, resultOrErr) {
    // Keep why scoring did not happen on the Application itself, for
    // single-candidate jobs as well as bulk rows, so the candidate page and
    // applicants list can say "Not scored" and why. processATSScore clears it
    // on a later success. Its own try: a missing row must not stop the bulk
    // item below from settling, or the batch would never reach 'done'.
    if (status === 'failed' && job.kind === 'score' && job.applicationId) {
        try {
            await prisma.application.update({ where: { id: job.applicationId }, data: { atsFailureReason: recruiterMessage(resultOrErr) } });
        } catch (e) {
            console.error('[scoringQueue] could not store atsFailureReason for application', job.applicationId, e && e.message);
        }
    }
    if (!job.bulkItemId) return;
    if (status === 'done') {
        const app = await prisma.application.findUnique({ where: { id: job.applicationId }, select: { atsScore: true } });
        await syncBulkItemAndMaybeFinishBatch(job.bulkItemId, {
            status: 'scored',
            atsScore: Number.isFinite(Number(app && app.atsScore)) ? Number(app.atsScore) : null,
            failureReason: null,
        });
        return;
    }
    if (status === 'waiting_for_screening') {
        // The same honest status and reason createBatchApplications
        // gives an ai_call row at commit (services/ats/bulkUpload.js).
        await syncBulkItemAndMaybeFinishBatch(job.bulkItemId, { status, failureReason: 'Scores after the AI phone screening is completed' });
        return;
    }
    if (status === 'waiting_for_rubric' || status === 'discarded') {
        await syncBulkItemAndMaybeFinishBatch(job.bulkItemId, { status, failureReason: (resultOrErr && resultOrErr.message) || null });
        return;
    }
    await syncBulkItemAndMaybeFinishBatch(job.bulkItemId, { status: 'failed', failureReason: recruiterMessage(resultOrErr) });
}

// Saving a candidate must work in a demo without live AI: the application stands,
// and says why it has no score, instead of a job being queued to fail. Returns null
// then; `onRefused` gets the DemoError, for a caller that answers with the reason.
const scoreOrExplain = (enqueueScore) => async ({ onRefused, ...args }) => {
    try {
        await aiGate.assertAvailable();
        aiShare.takeForCurrent();
    } catch (err) {
        if (!isDemoError(err)) throw err;
        await onSettled({ kind: 'score', ...args }, 'failed', err);
        if (onRefused) onRefused(err);
        return null;
    }
    return enqueueScore(args);
};

let queue = null;
function getScoringQueue() {
    if (queue) return queue;
    queue = createScoringQueue({
        prisma,
        handlers: {
            score: async (job) => {
                const { processATSScore } = require('../../controllers/applicationController');
                let outcome;
                try {
                    outcome = await processATSScore(job.applicationId);
                } catch (err) {
                    // Waiting for screening answers is a wait on a person (the AI call, or
                    // staff entering them), not a failure to retry and then mark red.
                    if (err && err.code === 'SCREENING_ANSWERS_REQUIRED') throw Object.assign(new Error(err.message), { code: 'waiting_for_screening' });
                    throw err;
                }
                if (outcome && outcome.status && outcome.status !== 'scored') throw Object.assign(new Error(outcome.reason || outcome.status), { code: outcome.status });
                return outcome;
            },
            compile: async (job) => {
                const { getServices } = require('../screeningBridge');
                // Force only on the recruiter's explicit Rebuild; otherwise compileForJob
                // can reuse an unchanged rubric.
                const payload = job.payload || {};
                const r = await getServices().screeningRunner.compileForJob({ jobId: job.jobId, ...payload, force: payload.force === true });
                return { version: r.rubric.version, reused: r.reused };
            },
        },
        onSettled,
    });
    queue.enqueueScore = scoreOrExplain(queue.enqueueScore);
    return queue;
}

// scoringQueue.js run() writes a job's terminal status and only then calls
// onSettled. A restart between the two leaves the BulkUploadItem at 'scoring' (or
// 'committing') for good: the job is terminal, so no worker claims it again, and
// the batch never reaches 'done'. Run once at worker start (index.js), this replays
// onSettled for exactly those items.
//
// Idempotent: a synced item has left committing/scoring, so a second run finds
// nothing. Two guards keep it from undoing live work: the item's newest job
// must be settled (a retry's fresh job still pending means it is not
// stranded), and the item must not have been written after that job settled
// (bulkRetry flips a failed item back to 'scoring' and only then enqueues; in
// that gap the newest job is the old failed one).
const SETTLED = ['done', 'failed', ...NON_FAILURE_CODES];

function outcomeOf(job) {
    if (job.status === 'done') return job.result;
    const err = new Error(job.lastError || job.status);
    if (job.status !== 'failed') err.code = job.status;
    return err;
}

async function reconcileStrandedBulkItems() {
    const items = await prisma.bulkUploadItem.findMany({ where: { status: { in: ['committing', 'scoring'] } }, select: { id: true, updatedAt: true } });
    if (!items.length) return { reconciled: 0 };
    const jobs = await prisma.scoringJob.findMany({ where: { kind: 'score', bulkItemId: { in: items.map((i) => i.id) } }, orderBy: { createdAt: 'desc' } });
    const newest = new Map();
    for (const j of jobs) if (!newest.has(j.bulkItemId)) newest.set(j.bulkItemId, j);
    let reconciled = 0;
    for (const item of items) {
        const job = newest.get(item.id);
        if (!job || !SETTLED.includes(job.status)) continue;
        if (item.updatedAt && job.updatedAt && item.updatedAt > job.updatedAt) continue;
        try {
            await onSettled(job, job.status, outcomeOf(job));
            reconciled += 1;
        } catch (e) {
            console.error('[scoringQueue] could not reconcile bulk item', item.id, 'from job', job.id, e && e.message);
        }
    }
    return { reconciled };
}

module.exports = { getScoringQueue, reconcileStrandedBulkItems };
