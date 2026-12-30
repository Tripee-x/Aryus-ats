'use strict';
// Polls a compile job (GET /screening/compile-jobs/:id) until it leaves
// queued/running, for evals/sweep.js. Review minor: the sweep's loop had no
// deadline, so a job that never settled hung the whole run. Past the deadline
// this returns a synthetic { status: 'timeout', error } row, which fails the
// sweep's "settles done" check with the reason in its detail.
const COMPILE_DEADLINE_MS = 10 * 60 * 1000;

async function pollCompileJob({
    poll, deadlineMs = COMPILE_DEADLINE_MS, intervalMs = 2000,
    now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
    const t0 = now();
    let job = { status: 'queued' };
    for (;;) {
        if (now() - t0 >= deadlineMs) {
            return {
                status: 'timeout',
                error: `compile did not settle within ${deadlineMs % 60000 === 0 ? `${deadlineMs / 60000} minutes` : `${deadlineMs / 1000}s`} (last status: ${job.status})`,
            };
        }
        await sleep(intervalMs);
        job = (await poll()) || {};
        if (job.status !== 'queued' && job.status !== 'running') return job;
    }
}

module.exports = { pollCompileJob, COMPILE_DEADLINE_MS };
