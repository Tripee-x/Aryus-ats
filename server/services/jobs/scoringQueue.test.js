const test = require('node:test');
const assert = require('node:assert/strict');
const { createScoringQueue, REASON_INTERNAL_ERROR, LEASE_EXHAUSTED_REASON, COMPILE_LEASE_EXHAUSTED_REASON, COMPILE_CRASH_RECLAIMS } = require('./scoringQueue');

function fakePrisma() {
    const rows = [];
    return {
        rows,
        scoringJob: {
            create: async ({ data }) => { const r = { id: `j${rows.length + 1}`, attempts: 0, maxAttempts: 3, status: 'queued', leaseUntil: null, ...data }; rows.push(r); return r; },
            findFirst: async ({ where }) => rows.find((r) => Object.entries(where).every(([k, v]) => (k === 'status' ? v.in.includes(r.status) : r[k] === v))) || null,
            update: async ({ where, data }) => Object.assign(rows.find((r) => r.id === where.id), data),
            updateMany: async ({ where, data }) => { let n = 0; for (const r of rows) if (where.status.in.includes(r.status)) { Object.assign(r, data); n++; } return { count: n }; },
        },
        // Mirrors the real claim SQL: an expired lease is reclaimed only below
        // maxAttempts, plus COMPILE_CRASH_RECLAIMS for a compile.
        claim: async (limit, leaseUntil, nowDate) => {
            const cap = (r) => r.maxAttempts + (r.kind === 'compile' ? COMPILE_CRASH_RECLAIMS : 0);
            const due = rows.filter((r) => r.status === 'queued' || (r.status === 'running' && r.leaseUntil < nowDate && r.attempts < cap(r))).slice(0, limit);
            for (const r of due) Object.assign(r, { status: 'running', leaseUntil, attempts: r.attempts + 1 });
            return due;
        },
        expireExhausted: async (nowDate, reasons) => {
            const cap = (r) => r.maxAttempts + (r.kind === 'compile' ? COMPILE_CRASH_RECLAIMS : 0);
            const out = rows.filter((r) => r.status === 'running' && r.leaseUntil < nowDate && r.attempts >= cap(r));
            for (const r of out) Object.assign(r, { status: 'failed', leaseUntil: null, lastError: r.kind === 'compile' ? reasons.compile : reasons.score });
            return out;
        },
    };
}

test('a job whose worker died is reclaimed after its lease and finishes', async () => {
    const prisma = fakePrisma(); let t = 0; const ran = [];
    const q = createScoringQueue({ prisma, now: () => new Date(t), leaseMs: 1000, concurrency: 2,
        handlers: { score: async (job) => { ran.push(job.id); return { status: 'scored' }; } } });
    await q.enqueueScore({ applicationId: 'a1' });
    prisma.rows[0].status = 'running'; prisma.rows[0].leaseUntil = new Date(500); // simulated crash mid-run
    t = 2000; await q.tick();
    assert.deepEqual(ran, ['j1']);
    assert.equal(prisma.rows[0].status, 'done');
});
test('enqueue is idempotent while a job is pending', async () => {
    const prisma = fakePrisma();
    const q = createScoringQueue({ prisma, handlers: { score: async () => ({}) } });
    await q.enqueueScore({ applicationId: 'a1' }); await q.enqueueScore({ applicationId: 'a1' });
    assert.equal(prisma.rows.length, 1);
});
test('billing errors pause instead of failing, and do not burn an attempt', async () => {
    const prisma = fakePrisma();
    const q = createScoringQueue({ prisma, handlers: { score: async () => { throw Object.assign(new Error('402'), { code: 'BILLING' }); } } });
    await q.enqueueScore({ applicationId: 'a1' }); await q.tick();
    assert.equal(prisma.rows[0].status, 'paused_billing');
    assert.equal(prisma.rows[0].attempts, 0);
    await q.resumePaused();
    assert.equal(prisma.rows[0].status, 'queued');
});
test('an error below maxAttempts requeues; at maxAttempts it fails', async () => {
    const prisma = fakePrisma();
    const q = createScoringQueue({ prisma, handlers: { score: async () => { throw new Error('boom'); } } });
    await q.enqueueScore({ applicationId: 'a1' });
    await q.tick(); assert.equal(prisma.rows[0].status, 'queued');
    await q.tick(); await q.tick(); assert.equal(prisma.rows[0].status, 'failed');
});

// ─── Our own bug is not retried (each attempt re-runs three paid passes) ───
const prismaValidationError = () => Object.assign(
    new Error('\nInvalid `prisma.candidateScore.create()` invocation:\n\nInvalid value for argument `classifications[0]`'),
    { name: 'PrismaClientValidationError' },
);
const quietly = async (fn) => {
    const original = console.error; console.error = () => {};
    try { return await fn(); } finally { console.error = original; }
};

test('a Prisma validation error fails on the FIRST attempt with a distinct reason code, and settles once', async () => {
    const prisma = fakePrisma(); const settled = []; let calls = 0;
    const q = createScoringQueue({ prisma, onSettled: async (job, status, err) => { settled.push([status, err.name]); },
        handlers: { score: async () => { calls += 1; throw prismaValidationError(); } } });
    await q.enqueueScore({ applicationId: 'a1' });
    await quietly(async () => { await q.tick(); await q.tick(); await q.tick(); });
    assert.equal(calls, 1, 'one paid attempt, not three');
    assert.equal(prisma.rows[0].status, 'failed');
    assert.equal(prisma.rows[0].attempts, 1);
    assert.deepEqual(prisma.rows[0].result, { reasonCode: REASON_INTERNAL_ERROR, retryable: false });
    assert.match(prisma.rows[0].lastError, /Invalid value for argument/);
    assert.deepEqual(settled, [['failed', 'PrismaClientValidationError']], 'the failure is reported to the item once');
});

test('the same bug with its class name lost (a plain Error) is not retried either', async () => {
    const prisma = fakePrisma(); let calls = 0;
    const q = createScoringQueue({ prisma, handlers: { score: async () => { calls += 1; throw new Error('Invalid `prisma.candidateScore.create()` invocation:\n\nbad'); } } });
    await q.enqueueScore({ applicationId: 'a1' });
    await quietly(async () => { await q.tick(); await q.tick(); });
    assert.equal(calls, 1);
    assert.equal(prisma.rows[0].status, 'failed');
});

test('transient errors are still retried up to maxAttempts, with no internal-error code', async () => {
    for (const make of [
        () => new Error('boom'),
        () => Object.assign(new Error('Timed out fetching a new connection from the connection pool.'), { name: 'PrismaClientKnownRequestError', code: 'P2024' }),
        () => Object.assign(new Error("Can't reach database server"), { name: 'PrismaClientInitializationError' }),
        () => Object.assign(new Error('CANDIDATE_SCORE call to deepseek/x responded 503'), { code: 'HTTP_ERROR' }),
    ]) {
        const prisma = fakePrisma(); let calls = 0;
        const q = createScoringQueue({ prisma, handlers: { score: async () => { calls += 1; throw make(); } } });
        await q.enqueueScore({ applicationId: 'a1' });
        await quietly(async () => {
            await q.tick(); assert.equal(prisma.rows[0].status, 'queued', 'first failure requeues');
            await q.tick(); await q.tick();
        });
        assert.equal(calls, 3);
        assert.equal(prisma.rows[0].status, 'failed');
        assert.equal(prisma.rows[0].result, undefined, 'a job that ran out of attempts carries no internal-error code');
    }
});

// ─── waiting_for_rubric / discarded are not failures ───
test('a waiting_for_rubric error settles the job as waiting_for_rubric, not failed, and burns no attempt', async () => {
    const prisma = fakePrisma();
    let calls = 0;
    const q = createScoringQueue({
        prisma,
        handlers: { score: async () => { calls += 1; throw Object.assign(new Error('rubric still a draft'), { code: 'waiting_for_rubric' }); } },
    });
    await q.enqueueScore({ applicationId: 'a1' });
    await q.tick();
    assert.equal(prisma.rows[0].status, 'waiting_for_rubric');
    assert.equal(prisma.rows[0].attempts, 0, 'a settled non-failure must not count toward maxAttempts');
    // The 2s interval tick (or any later tick) must never reclaim a settled
    // waiting_for_rubric row the way it would an ordinary requeued 'queued' one.
    await q.tick(); await q.tick();
    assert.equal(calls, 1, 'a settled waiting_for_rubric job must not be re-run');
});

test('a discarded error settles the job as discarded, not failed', async () => {
    const prisma = fakePrisma();
    const q = createScoringQueue({
        prisma,
        handlers: { score: async () => { throw Object.assign(new Error('run was cancelled'), { code: 'discarded' }); } },
    });
    await q.enqueueScore({ applicationId: 'a1' });
    await q.tick();
    assert.equal(prisma.rows[0].status, 'discarded');
});

test('re-enqueuing a waiting_for_rubric application opens a fresh job instead of handing back the settled one', async () => {
    const prisma = fakePrisma();
    const q = createScoringQueue({
        prisma,
        handlers: { score: async () => { throw Object.assign(new Error('draft'), { code: 'waiting_for_rubric' }); } },
    });
    await q.enqueueScore({ applicationId: 'a1' });
    await q.tick();
    assert.equal(prisma.rows[0].status, 'waiting_for_rubric');
    // This is what freezeRubric does when it lifts the wait: it enqueues the
    // same applicationId again. Dedup must not hand back the settled job, which
    // would leave the application waiting forever with nothing left to retry it.
    await q.enqueueScore({ applicationId: 'a1' });
    assert.equal(prisma.rows.length, 2, 'freezing the rubric must be able to open a fresh attempt');
});

// ─── A heartbeat keeps a genuinely running job leased ───
// tick() awaits every job it claims, so awaiting the claiming tick here would let the
// handler finish first, and the reclaiming tick would only ever see a done job: the
// test would pass with no heartbeat at all. The claiming tick's promise is kept and
// awaited at the end, so the second tick runs while the handler is still in flight.
test('a heartbeat renews the lease while the handler is still running, so a slow job is not reclaimed mid-run', async () => {
    const prisma = fakePrisma();
    let calls = 0;
    const q = createScoringQueue({
        prisma, leaseMs: 60, concurrency: 2,
        handlers: { score: async () => { calls += 1; await new Promise((r) => setTimeout(r, 220)); return { status: 'scored' }; } },
    });
    await q.enqueueScore({ applicationId: 'a1' });
    const first = q.tick(); // claims and starts the 220ms handler; do NOT await here — the raw lease alone would expire at ~60ms
    await new Promise((r) => setTimeout(r, 150)); // past the original lease, well before the handler finishes
    await q.tick(); // the periodic tick that would otherwise reclaim an expired lease and double-run the still-live job
    assert.equal(calls, 1, 'a heartbeat-renewed lease must not let a second claim double-run the still-running job');
    assert.equal(prisma.rows[0].attempts, 1, 'the reclaim tick must not have incremented attempts on the live job');
    await first; // let the original claiming tick's handler finish
    assert.equal(prisma.rows[0].status, 'done');
});

// ─── A sync failure after a real score must not re-run it ───
test('an onSettled failure does not flip an already-done job back to queued', async () => {
    const prisma = fakePrisma();
    const settledCalls = [];
    let scoreCalls = 0;
    const q = createScoringQueue({
        prisma,
        handlers: { score: async () => { scoreCalls += 1; return { status: 'scored' }; } },
        onSettled: async (job, status) => { settledCalls.push(status); throw new Error('bulk item sync failed'); },
    });
    await q.enqueueScore({ applicationId: 'a1' });
    await q.tick();
    assert.equal(prisma.rows[0].status, 'done', 'the job itself scored successfully and must stay done even though its onSettled sync failed');
    assert.deepEqual(settledCalls, ['done']);
    await q.tick(); await q.tick();
    assert.equal(scoreCalls, 1, 'a done job must never be re-run because its settlement sync failed');
});

test('the enqueue-triggered tick logs a claim failure instead of silently swallowing it', async () => {
    const prisma = fakePrisma();
    prisma.claim = async () => { throw new Error('claim exploded'); };
    const originalError = console.error;
    const logged = [];
    console.error = (...args) => logged.push(args);
    try {
        const q = createScoringQueue({ prisma, handlers: { score: async () => ({}) } });
        await q.enqueueScore({ applicationId: 'a1' });
        await new Promise((r) => setTimeout(r, 20)); // let the setImmediate-scheduled tick run and reject
    } finally {
        console.error = originalError;
    }
    assert.ok(
        logged.some((args) => String(args[0] || '').includes('enqueue-triggered tick') && String(args[1] || '').includes('claim exploded')),
        'a failure on the hot-path (enqueue-triggered) tick must be logged, not silently discarded',
    );
});

// ─── A lease that expires at maxAttempts fails, it is not reclaimed ───
// A worker that dies (or hangs past its lease) on its last attempt leaves a failed
// job with a reason, not another paid run.
test('an expired lease at maxAttempts settles the job as failed with a reason and never runs it again', async () => {
    const prisma = fakePrisma(); let t = 0; let calls = 0; const settled = [];
    const q = createScoringQueue({
        prisma, now: () => new Date(t), leaseMs: 1000, concurrency: 2,
        handlers: { score: async () => { calls += 1; return { status: 'scored' }; } },
        onSettled: async (job, status, err) => { settled.push([job.id, status, err && err.message]); },
    });
    await q.enqueueScore({ applicationId: 'a1' });
    Object.assign(prisma.rows[0], { status: 'running', attempts: 3, leaseUntil: new Date(500) }); // third worker died mid-run
    t = 2000; await q.tick(); await q.tick();
    assert.equal(calls, 0, 'an exhausted row must not be claimed and run a fourth time');
    assert.equal(prisma.rows[0].status, 'failed');
    assert.equal(prisma.rows[0].attempts, 3);
    assert.equal(prisma.rows[0].lastError, LEASE_EXHAUSTED_REASON);
    assert.deepEqual(settled, [['j1', 'failed', LEASE_EXHAUSTED_REASON]], 'the bulk item / application must learn why, exactly once');
});

test('an expired lease below maxAttempts is still reclaimed and run', async () => {
    const prisma = fakePrisma(); let t = 0; let calls = 0;
    const q = createScoringQueue({ prisma, now: () => new Date(t), leaseMs: 1000, concurrency: 2,
        handlers: { score: async () => { calls += 1; return { status: 'scored' }; } } });
    await q.enqueueScore({ applicationId: 'a1' });
    Object.assign(prisma.rows[0], { status: 'running', attempts: 2, leaseUntil: new Date(500) });
    t = 2000; await q.tick();
    assert.equal(calls, 1);
    assert.equal(prisma.rows[0].status, 'done');
    assert.equal(prisma.rows[0].attempts, 3);
});

// The raw SQL itself (the fakes above bypass it). $queryRaw binds a JS Date as
// timestamptz; "leaseUntil"/"updatedAt" are timestamp WITHOUT time zone
// holding UTC wall-clock. Without AT TIME ZONE 'UTC', Postgres compares in the
// session TimeZone, and on an Asia/Kolkata database every heartbeat-renewed
// lease reads as 5.5 h expired, so running jobs are claimed again.
test('every Date the claim and expiry SQL binds is converted to UTC wall-clock, and reclaim is capped by maxAttempts', async () => {
    const calls = [];
    const prisma = {
        scoringJob: { findFirst: async () => null, create: async () => ({}), update: async () => ({}), updateMany: async () => ({}) },
        $queryRaw: async (strings, ...values) => { calls.push({ sql: strings.join('?'), strings, values }); return []; },
    };
    const q = createScoringQueue({ prisma, handlers: { score: async () => ({}) }, concurrency: 1 });
    await q.tick();
    assert.equal(calls.length, 2, 'one expiry sweep and one claim per tick');
    for (const { strings, values } of calls) {
        values.forEach((v, i) => {
            if (v instanceof Date) {
                assert.match(strings[i + 1], /^::timestamptz AT TIME ZONE 'UTC'/, `Date parameter ${i} in: ${strings.join('?')}`);
            }
        });
    }
    const [expiry, claim] = calls;
    const allowance = `"maxAttempts" + (CASE WHEN kind = 'compile' THEN ${COMPILE_CRASH_RECLAIMS} ELSE 0 END)`.replace(/[()+]/g, '\\$&');
    assert.match(expiry.sql, new RegExp(`attempts >= ${allowance}`));
    assert.match(claim.sql, new RegExp(`status = 'running' AND "leaseUntil" < \\(\\?::timestamptz AT TIME ZONE 'UTC'\\) AND attempts < ${allowance}`));
    // The failure reason is chosen per kind in SQL: a compile's reason is shown
    // on the rubric page, a score's on a candidate.
    assert.match(expiry.sql, /"lastError" = CASE WHEN kind = 'compile' THEN \? ELSE \? END/);
    assert.ok(expiry.values.includes(COMPILE_LEASE_EXHAUSTED_REASON) && expiry.values.includes(LEASE_EXHAUSTED_REASON));
});

// ─── A restart during a rubric compile ───
// Compile jobs have maxAttempts 1 so a handler failure (JD_QUALITY_TOO_LOW) is
// never retried. A crash is not a failure of the compile, so it gets
// COMPILE_CRASH_RECLAIMS (one) reclaim; a compile whose worker dies again is failed
// with a reason worded for the rubric page, not for a candidate.
test('a compile interrupted by a restart is reclaimed once and finishes', async () => {
    const prisma = fakePrisma(); let t = 0; let calls = 0;
    const q = createScoringQueue({ prisma, now: () => new Date(t), leaseMs: 1000, concurrency: 2,
        handlers: { compile: async () => { calls += 1; return { rubricId: 'r1' }; } } });
    await q.enqueueCompile({ jobId: 'job-1', payload: {} });
    Object.assign(prisma.rows[0], { status: 'running', attempts: 1, leaseUntil: new Date(500) }); // the worker died mid-compile
    t = 2000; await q.tick();
    assert.equal(calls, 1, 'the interrupted compile must run again by itself');
    assert.equal(prisma.rows[0].status, 'done');
    assert.equal(prisma.rows[0].attempts, 2);
    assert.equal(prisma.rows[0].lastError, null);
});

test('a reclaimed compile whose handler fails is failed with the handler reason, not requeued', async () => {
    const prisma = fakePrisma(); let t = 0; let calls = 0;
    const q = createScoringQueue({ prisma, now: () => new Date(t), leaseMs: 1000, concurrency: 2,
        handlers: { compile: async () => { calls += 1; throw new Error('JD_QUALITY_TOO_LOW'); } } });
    await q.enqueueCompile({ jobId: 'job-1', payload: {} });
    Object.assign(prisma.rows[0], { status: 'running', attempts: 1, leaseUntil: new Date(500) });
    t = 2000; await q.tick(); await q.tick();
    assert.equal(calls, 1, 'maxAttempts 1 still means a handler failure is not retried');
    assert.equal(prisma.rows[0].status, 'failed');
    assert.equal(prisma.rows[0].lastError, 'JD_QUALITY_TOO_LOW');
});

test('a compile whose worker dies again is failed with a rubric-build reason, not a candidate one', async () => {
    const prisma = fakePrisma(); let t = 0; let calls = 0; const settled = [];
    const q = createScoringQueue({ prisma, now: () => new Date(t), leaseMs: 1000, concurrency: 2,
        handlers: { compile: async () => { calls += 1; return {}; } },
        onSettled: async (job, status, err) => { settled.push([job.id, status, err && err.message]); } });
    await q.enqueueCompile({ jobId: 'job-1', payload: {} });
    Object.assign(prisma.rows[0], { status: 'running', attempts: 1 + COMPILE_CRASH_RECLAIMS, leaseUntil: new Date(500) }); // the reclaim died too
    t = 2000; await q.tick(); await q.tick();
    assert.equal(calls, 0, 'a compile must not be reclaimed past its crash allowance');
    assert.equal(prisma.rows[0].status, 'failed');
    assert.equal(prisma.rows[0].lastError, COMPILE_LEASE_EXHAUSTED_REASON);
    assert.doesNotMatch(COMPILE_LEASE_EXHAUSTED_REASON, /candidate/i);
    assert.deepEqual(settled, [['j1', 'failed', COMPILE_LEASE_EXHAUSTED_REASON]]);
});

test('a score row keeps no crash allowance: at maxAttempts its expired lease fails it', async () => {
    const prisma = fakePrisma(); let t = 0; let calls = 0;
    const q = createScoringQueue({ prisma, now: () => new Date(t), leaseMs: 1000, concurrency: 2,
        handlers: { score: async () => { calls += 1; return {}; }, compile: async () => { calls += 1; return {}; } } });
    await q.enqueueScore({ applicationId: 'a1' });
    await q.enqueueCompile({ jobId: 'job-1', payload: {} });
    Object.assign(prisma.rows[0], { status: 'running', attempts: 3, leaseUntil: new Date(500) });
    Object.assign(prisma.rows[1], { status: 'running', attempts: 1, leaseUntil: new Date(500) });
    t = 2000; await q.tick();
    assert.equal(prisma.rows[0].status, 'failed');
    assert.equal(prisma.rows[0].lastError, LEASE_EXHAUSTED_REASON);
    assert.equal(prisma.rows[1].status, 'done');
    assert.equal(calls, 1, 'only the compile ran');
});

// A failed score must be logged, or it is visible only as a DB column. The log names
// the job and the application (ids only: no candidate name or email).
test('a failed score attempt is logged with its job id and application id', async () => {
    const prisma = fakePrisma();
    const originalError = console.error;
    const logged = [];
    console.error = (...args) => logged.push(args.map(String).join(' '));
    try {
        const q = createScoringQueue({ prisma, handlers: { score: async () => { throw new Error('provider timed out'); } } });
        await q.enqueueScore({ applicationId: 'app-42' });
        await q.tick(); // attempt 1 of 3: requeued
        await q.tick(); await q.tick(); // attempt 3 of 3: failed
    } finally {
        console.error = originalError;
    }
    const lines = logged.filter((l) => l.includes('app-42'));
    assert.equal(lines.length, 3, `one line per failed attempt, got:\n${logged.join('\n')}`);
    assert.ok(lines.every((l) => l.includes('j1') && l.includes('provider timed out')));
    assert.match(lines[0], /will retry/);
    assert.match(lines[2], /giving up/);
});

// ─── One compile at a time per job ──────────────────────────────────────────
// A second click on Generate/Rebuild while a compile for the same job is queued or
// running returns the in-flight job, so the page polls the one that is already paid
// for instead of starting a second 3-way compile of the same JD.
test('a second compile for a job while one is queued or running returns the in-flight job', async () => {
    for (const status of ['queued', 'running']) {
        const prisma = fakePrisma();
        const q = createScoringQueue({ prisma, handlers: { compile: async () => ({}) } });
        const first = await q.enqueueCompile({ jobId: 'job-1', payload: {} });
        prisma.rows[0].status = status;
        const second = await q.enqueueCompile({ jobId: 'job-1', payload: { force: true } });
        assert.equal(second.id, first.id, status);
        assert.equal(prisma.rows.filter((r) => r.kind === 'compile').length, 1, status);
    }
});

test('a compile for another job, or after the last one settled, is a new job', async () => {
    const prisma = fakePrisma();
    const q = createScoringQueue({ prisma, handlers: { compile: async () => ({}) } });
    await q.enqueueCompile({ jobId: 'job-1', payload: {} });
    prisma.rows[0].status = 'running';
    await q.enqueueCompile({ jobId: 'job-2', payload: {} });
    prisma.rows[0].status = 'done';
    await q.enqueueCompile({ jobId: 'job-1', payload: {} });
    assert.equal(prisma.rows.length, 3);
});

test('a pending compile for a job does not swallow a score enqueue, and vice versa', async () => {
    const prisma = fakePrisma();
    const q = createScoringQueue({ prisma, handlers: { compile: async () => ({}), score: async () => ({}) } });
    await q.enqueueCompile({ jobId: 'job-1', payload: {} });
    prisma.rows[0].status = 'running';
    const score = await q.enqueueScore({ applicationId: 'a1' });
    assert.equal(score.kind, 'score');
    assert.equal(prisma.rows.length, 2);
});
