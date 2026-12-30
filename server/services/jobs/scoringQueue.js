'use strict';
// One durable table for every piece of background model work, so a restart does not
// strand a batch, freezing a rubric does not score every waiting application at once,
// and a compile does not run inside the HTTP request. Claims are leased: a worker that
// dies mid-job loses its lease and the job is picked up again. Concurrency is global
// to the process, not per batch.
const { isInternalError } = require('../../utils/recruiterMessage');
const { isDemoError } = require('../demo/config');

const PENDING = ['queued', 'running', 'paused_billing'];

// Outcomes a handler can throw that are neither a success nor a failure: the
// job is done for now, but for a reason the work decided (waiting on a person),
// not the queue. Deliberately excluded from PENDING (see run()'s comment on
// them): the recruiter-facing trigger that lifts one of these (freezing a
// rubric) calls enqueueScore again for the same applicationId, and that call
// must open a fresh job, not hand back this settled one.
// waiting_for_screening: the application needs its screening answers first; the
// AI call's completion scores it.
const NON_FAILURE_CODES = ['waiting_for_rubric', 'discarded', 'waiting_for_screening'];

// Why a job failed on its first attempt without being retried. Stored on the settled row's
// `result` ({ reasonCode, retryable: false }) so it can be told apart from a job that ran out
// of attempts. INTERNAL_ERROR: our own data was refused by the database (a Prisma validation
// error); the same input is refused the same way every time, and every attempt re-runs the
// paid scoring passes, so retrying only spends money.
const REASON_INTERNAL_ERROR = 'INTERNAL_ERROR';

// The lease columns are timestamp WITHOUT time zone, written by the Prisma client as
// UTC wall-clock, while $queryRaw binds a JS Date as timestamptz. Postgres reads the
// naive column in the session time zone, so on a database whose TimeZone is not UTC a
// freshly renewed lease can look hours expired and a running job would be claimed twice.
// Every Date in the raw SQL therefore goes through AT TIME ZONE 'UTC', the convention
// Prisma uses for these columns.
//
// maxAttempts is checked when a handler throws and also when an expired lease is
// reclaimed; otherwise a worker that keeps dying would re-run a row forever. An expired
// running row at maxAttempts is settled 'failed' with a short reason.
//
// The per-call deadline lives in services/ai/gateway.js (AI_CALL_BUDGET_MS, default
// 360 s across every retry and failover hop).
//
// The default concurrency is the best measured value. Measured with deepseek-v4-flash,
// second opinion off, about $0.0018 per resume:
//   concurrency 5,  n=15: 32.8 resumes/min
//   concurrency 20, n=15: 94.3 resumes/min
//   concurrency 20, n=50: 108.6 resumes/min, 0 failed
// That throughput depends on the HTTP client: see createDefaultHttpClient in
// services/ai/gateway.js.
const DEFAULT_SCORING_WORKER_CONCURRENCY = 20;

// Shown to recruiters as the item's failure reason (utils/recruiterMessage.js
// passes an unmatched message through).
const LEASE_EXHAUSTED_REASON = 'Scoring stopped responding on every attempt. Retry this candidate.';

// A compile has maxAttempts 1 so a handler failure is never retried (see
// enqueueCompile). A worker that dies mid-compile (a deploy or restart; a compile takes
// 35-120 s) is not a failure of the compile, so a compile gets this many lease reclaims
// beyond maxAttempts. If the reclaimed run's worker dies too, it fails with a reason
// written for the rubric page, which shows it through GET /screening/compile-jobs/:id.
const COMPILE_CRASH_RECLAIMS = 1;
const COMPILE_LEASE_EXHAUSTED_REASON = 'The rubric build stopped before it finished, most likely because the server restarted. Start the build again.';

function createScoringQueue({
    prisma, handlers, concurrency = Number(process.env.SCORING_WORKER_CONCURRENCY) || DEFAULT_SCORING_WORKER_CONCURRENCY,
    // A short lease, renewed by a heartbeat while the job is still running (below), gives
    // fast recovery from a real crash without reclaiming, and double-running, a job that is
    // slow but alive. A long lease would strand every claimed row for its full length
    // whenever the process died.
    leaseMs = Number(process.env.SCORING_LEASE_MS) || 90 * 1000,
    now = () => new Date(), onSettled = async () => {},
} = {}) {
    let inFlight = 0; let timer = null;
    // Shutdown state: `running` is what this process holds a lease on, `claiming`
    // is a claim whose rows it does not know yet, `released` is what it gave back.
    let stopping = false; let claiming = null; let again = false;
    const running = new Map(); const released = new Set();

    // Every write about a job this process is running goes through here. The row can
    // be gone (the demo reset deletes the queue), or no longer ours: a process
    // suspended past its lease wakes up to find another worker on a later attempt.
    // Either way the write is dropped, not thrown. Returns whether it was written.
    async function writeOwn(job, data) {
        if (released.has(job.id)) return false;
        try {
            await prisma.scoringJob.update({ where: { id: job.id, attempts: job.attempts }, data });
            return true;
        } catch (err) {
            if (!err || err.code !== 'P2025') throw err;
            console.warn(`[scoringQueue] job ${job.id} is no longer held by this worker; its result was not recorded.`);
            return false;
        }
    }

    // Every JS Date below is bound by $queryRaw as timestamptz; the columns are
    // timestamp(3) WITHOUT time zone holding UTC wall-clock (how the Prisma
    // client writes them, heartbeat included). AT TIME ZONE 'UTC' turns the
    // parameter into that same UTC wall-clock, so the comparison and the write
    // do not depend on the database session's TimeZone (see the header).
    const claim = prisma.claim
        ? (limit, leaseUntil, nowDate) => prisma.claim(limit, leaseUntil, nowDate)
        : (limit, leaseUntil, nowDate) => prisma.$queryRaw`
            UPDATE "ScoringJob" SET status = 'running', "leaseUntil" = (${leaseUntil}::timestamptz AT TIME ZONE 'UTC'), attempts = attempts + 1, "updatedAt" = (${nowDate}::timestamptz AT TIME ZONE 'UTC')
            WHERE id IN (SELECT id FROM "ScoringJob"
                         WHERE status = 'queued'
                            OR (status = 'running' AND "leaseUntil" < (${nowDate}::timestamptz AT TIME ZONE 'UTC') AND attempts < "maxAttempts" + (CASE WHEN kind = 'compile' THEN 1 ELSE 0 END))
                         ORDER BY "createdAt" LIMIT ${limit} FOR UPDATE SKIP LOCKED)
            RETURNING *`;

    // A running row whose lease expired at its last allowed attempt: the
    // worker died (or hung past its lease) maxAttempts times (a compile:
    // maxAttempts + COMPILE_CRASH_RECLAIMS, the literal 1 in both statements).
    // It is settled 'failed' with a reason a recruiter can act on, worded for
    // the page that shows it, and never claimed again.
    const expireExhausted = prisma.expireExhausted
        ? (nowDate, reasons) => prisma.expireExhausted(nowDate, reasons)
        : (nowDate, reasons) => prisma.$queryRaw`
            UPDATE "ScoringJob" SET status = 'failed', "leaseUntil" = NULL, "lastError" = CASE WHEN kind = 'compile' THEN ${reasons.compile} ELSE ${reasons.score} END, "updatedAt" = (${nowDate}::timestamptz AT TIME ZONE 'UTC')
            WHERE id IN (SELECT id FROM "ScoringJob"
                         WHERE status = 'running' AND "leaseUntil" < (${nowDate}::timestamptz AT TIME ZONE 'UTC') AND attempts >= "maxAttempts" + (CASE WHEN kind = 'compile' THEN 1 ELSE 0 END)
                         FOR UPDATE SKIP LOCKED)
            RETURNING *`;

    async function enqueue(kind, data) {
        if (data.applicationId) {
            const existing = await prisma.scoringJob.findFirst({ where: { applicationId: data.applicationId, kind, status: { in: PENDING } } });
            if (existing) return existing;
        } else if (kind === 'compile' && data.jobId) {
            // One compile per job at a time. A second Generate/Rebuild while one is
            // queued or running gets that job back to poll, instead of paying for a
            // second 3-way compile of the same JD.
            const existing = await prisma.scoringJob.findFirst({ where: { jobId: data.jobId, kind, status: { in: PENDING } } });
            if (existing) return existing;
        }
        const job = await prisma.scoringJob.create({ data: { kind, ...data } });
        // This tick runs most jobs: it claims them within milliseconds of enqueue,
        // well before the interval tick below fires. Its rejection is logged so
        // errors on this path are not hidden.
        setImmediate(() => { tick().catch((e) => console.error('[scoringQueue] enqueue-triggered tick failed:', e && e.message)); });
        return job;
    }

    // Renews `leaseUntil` on a fixed cadence while the handler is still running, so a
    // job slower than `leaseMs` (a failover-heavy model call, say) is never mistaken
    // for a dead one and double-run. Cleared the moment the handler settles, before any
    // further write, so it cannot resurrect a leaseUntil the completing job just cleared.
    function startHeartbeat(job) {
        const intervalMs = Math.max(50, Math.floor(leaseMs / 3));
        const entry = { job, alive: true, renewedAt: now().getTime() };
        entry.stop = () => { entry.alive = false; clearInterval(handle); };
        entry.renew = async () => {
            if (!entry.alive) return;
            const at = now().getTime();
            try {
                if (await writeOwn(job, { leaseUntil: new Date(at + leaseMs) })) entry.renewedAt = at;
                else entry.stop();
            } catch (e) {
                console.error('[scoringQueue] lease heartbeat failed for job', job.id, e && e.message);
            }
        };
        const handle = setInterval(entry.renew, intervalMs);
        return entry;
    }

    // onSettled runs a bulk item / batch write that is not part of this job's own
    // outcome. It has its own try that only logs: if a sync error there (a missing
    // BulkUploadItem, a transient DB error) were treated as a handler failure, an
    // already 'done' job would go back to 'queued' and re-run a paid model call.
    async function settle(job, status, resultOrErr) {
        try {
            await onSettled(job, status, resultOrErr);
        } catch (e) {
            console.error(`[scoringQueue] onSettled failed after job ${job.id} settled as '${status}' (left as '${status}', not re-queued):`, e && e.message);
        }
    }

    async function run(job) {
        const entry = startHeartbeat(job);
        running.set(job.id, entry);
        try {
            const result = await handlers[job.kind](job);
            entry.stop();
            if (await writeOwn(job, { status: 'done', result: result || null, leaseUntil: null, lastError: null })) await settle(job, 'done', result);
        } catch (err) {
            entry.stop();
            if (err && err.code === 'BILLING') {
                await writeOwn(job, { status: 'paused_billing', attempts: Math.max(0, job.attempts - 1), leaseUntil: null, lastError: String(err.message || err) });
                return;
            }
            // waiting_for_rubric / discarded are the job's own "nothing to score yet"
            // outcomes (the score handler in services/jobs/index.js), not failures.
            // On the ordinary retry path they would be re-run within seconds and a
            // candidate who is merely waiting would end up marked 'failed'.
            if (err && NON_FAILURE_CODES.includes(err.code)) {
                if (await writeOwn(job, { status: err.code, attempts: Math.max(0, job.attempts - 1), leaseUntil: null, lastError: String(err.message || err) })) await settle(job, err.code, err);
                return;
            }
            if (released.has(job.id)) return;
            // Not worth another attempt: fail at once, with a reason code that says why.
            // A demo refusal (live AI off, or today's budget spent) is the same on every attempt.
            const reasonCode = isInternalError(err) ? REASON_INTERNAL_ERROR : (isDemoError(err) ? err.code : null);
            const retryable = !reasonCode;
            const final = !retryable || job.attempts >= job.maxAttempts;
            // Ids only, never a candidate's name or email. Without this line a failed
            // score is visible only as a DB column.
            const target = job.applicationId ? `application ${job.applicationId}` : `job ${job.jobId}`;
            console.error(`[scoringQueue] ${job.kind} job ${job.id} for ${target} failed on attempt ${job.attempts}/${job.maxAttempts} (${final ? (retryable ? 'giving up' : `giving up, not retryable: ${reasonCode}`) : 'will retry'}):`, (err && err.message) || err);
            const written = await writeOwn(job, {
                status: final ? 'failed' : 'queued', leaseUntil: null, lastError: String((err && err.message) || err),
                ...(retryable ? {} : { result: { reasonCode, retryable: false } }),
            });
            if (final && written) await settle(job, 'failed', err);
        } finally {
            if (running.get(job.id) === entry) running.delete(job.id);
        }
    }

    // This process may just have been suspended (a container that sleeps when idle), or
    // its heartbeat held up: whatever still is ours is renewed before anything with an
    // expired lease is claimed, or it would claim and pay for its own running job again.
    async function renewStale(nowDate) {
        for (const entry of running.values()) {
            if (entry.renewedAt + leaseMs / 2 > nowDate.getTime()) continue;
            await entry.renew();
        }
    }

    async function claimAndStart() {
        const nowDate = now();
        await renewStale(nowDate);
        const exhausted = await expireExhausted(nowDate, { score: LEASE_EXHAUSTED_REASON, compile: COMPILE_LEASE_EXHAUSTED_REASON });
        for (const job of exhausted) await settle(job, 'failed', new Error(job.lastError));
        const free = concurrency - inFlight;
        if (free <= 0 || stopping) return { work: null };
        const jobs = await claim(free, new Date(nowDate.getTime() + leaseMs), nowDate);
        if (stopping) { await release(jobs); return { work: null }; }
        return { work: Promise.all(jobs.map(async (job) => { inFlight++; try { await run(job); } finally { inFlight--; } })) };
    }

    // One claim at a time: while the database is slow (or locked by the demo reset) the
    // interval keeps firing, and each waiting tick would hold a connection of the pool.
    async function tick() {
        if (stopping) return;
        if (claiming) {
            again = true; // the row this tick was for may have come after the claim read the table
            await (await claiming).work;
            return;
        }
        const started = [];
        do {
            again = false;
            claiming = claimAndStart();
            try { started.push((await claiming).work); } finally { claiming = null; }
        } while (again && !stopping);
        await Promise.all(started);
    }

    // Back to 'queued' with the attempt refunded, so another instance picks it up on
    // its next tick instead of waiting out the lease. Only while the attempt is still the
    // one claimed here: after a lapsed lease the row belongs to another instance.
    async function release(jobs) {
        jobs.forEach((job) => released.add(job.id));
        const results = await Promise.all(jobs.map((job) => prisma.scoringJob.updateMany({
            where: { id: job.id, status: 'running', attempts: job.attempts },
            data: { status: 'queued', leaseUntil: null, attempts: { decrement: 1 } },
        })));
        return results.reduce((sum, { count }) => sum + count, 0);
    }

    // For SIGTERM. The model calls in flight are abandoned with the process.
    async function shutdown() {
        stopping = true;
        clearInterval(timer); timer = null;
        await Promise.resolve(claiming).catch(() => {});
        const held = [...running.values()];
        held.forEach((entry) => entry.stop());
        return release(held.map((entry) => entry.job));
    }

    return {
        enqueueScore: ({ applicationId, bulkItemId = null }) => enqueue('score', { applicationId, bulkItemId }),
        // maxAttempts: 1, because a compile failure (most commonly JD_QUALITY_TOO_LOW,
        // services/screening/screeningPipeline.js) is never worth a silent retry:
        // the model call already ran and the JD hasn't changed, so a requeue would
        // just fail again for the same reason a few seconds later while the
        // recruiter's screen sits on 'queued'. One attempt, then 'failed' with the
        // reason surfaced through GET /compile-jobs/:id. A worker that dies
        // mid-compile is not such a failure: COMPILE_CRASH_RECLAIMS above.
        enqueueCompile: ({ jobId, payload }) => enqueue('compile', { jobId, payload, maxAttempts: 1 }),
        tick,
        shutdown,
        start: (intervalMs = 2000) => { if (!timer) timer = setInterval(() => { tick().catch((e) => console.error('[scoringQueue] tick failed:', e.message)); }, intervalMs); },
        stop: () => { clearInterval(timer); timer = null; },
        resumePaused: () => prisma.scoringJob.updateMany({ where: { status: { in: ['paused_billing'] } }, data: { status: 'queued' } }),
    };
}

module.exports = {
    createScoringQueue, PENDING, NON_FAILURE_CODES, DEFAULT_SCORING_WORKER_CONCURRENCY, REASON_INTERNAL_ERROR,
    LEASE_EXHAUSTED_REASON, COMPILE_LEASE_EXHAUSTED_REASON, COMPILE_CRASH_RECLAIMS,
};
