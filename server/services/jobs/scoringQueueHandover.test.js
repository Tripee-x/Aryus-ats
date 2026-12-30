'use strict';
// A worker that is stopped, suspended past its lease, or whose rows the demo reset
// deleted. Two queues here share one table, as two instances do.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createScoringQueue } = require('./scoringQueue');
const { DemoError } = require('../demo/config');

const gone = () => Object.assign(new Error('Record to update not found.'), { code: 'P2025' });

function sharedTable() {
    const rows = [];
    const settled = [];
    const prisma = {
        scoringJob: {
            create: async ({ data }) => { const row = { id: `j${rows.length + 1}`, attempts: 0, maxAttempts: 3, status: 'queued', leaseUntil: null, ...data }; rows.push(row); return row; },
            findFirst: async () => null,
            // Prisma's own rule: no row matches the whole `where`, no write.
            update: async ({ where, data }) => { const row = rows.find((r) => r.id === where.id && r.attempts === where.attempts); if (!row) throw gone(); return Object.assign(row, data); },
            updateMany: async ({ where, data }) => {
                const hit = rows.filter((r) => r.id === where.id && r.status === where.status && r.attempts === where.attempts);
                for (const r of hit) Object.assign(r, data, { attempts: r.attempts - data.attempts.decrement });
                return { count: hit.length };
            },
        },
        claim: async (limit, leaseUntil, now) => {
            const due = rows.filter((r) => r.status === 'queued' || (r.status === 'running' && r.leaseUntil < now && r.attempts < r.maxAttempts)).slice(0, limit);
            for (const r of due) Object.assign(r, { status: 'running', leaseUntil, attempts: r.attempts + 1 });
            return due.map((r) => ({ ...r }));
        },
        expireExhausted: async () => [],
    };
    const instance = (score, now = () => new Date()) => createScoringQueue({ prisma, now, leaseMs: 60000, concurrency: 5, handlers: { score }, onSettled: async (job, status) => { settled.push([job.id, status]); } });
    return { prisma, rows, settled, instance, add: () => prisma.scoringJob.create({ data: { kind: 'score', applicationId: `a${rows.length}` } }) };
}
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const quiet = async (fn) => { const saved = [console.warn, console.error]; console.warn = console.error = () => {}; try { return await fn(); } finally { [console.warn, console.error] = saved; } };

test('shutdown hands running jobs back at once: another instance finishes them, the old one records nothing', async () => {
    const t = sharedTable(); await t.add(); await t.add();
    const work = deferred();
    const old = t.instance(() => work.promise);
    const ticking = old.tick();
    await new Promise((r) => { setImmediate(r); });
    assert.equal(await old.shutdown(), 2);
    assert.deepEqual(t.rows.map((r) => [r.status, r.attempts, r.leaseUntil]), [['queued', 0, null], ['queued', 0, null]]);

    await t.instance(async () => ({ by: 'new' })).tick();
    work.resolve({ by: 'old' });
    await ticking;
    assert.deepEqual(t.rows.map((r) => [r.status, r.result.by]), [['done', 'new'], ['done', 'new']]);
    assert.equal(t.settled.length, 2);
    await old.tick();
    assert.equal(await old.shutdown(), 0, 'a stopped queue claims nothing more');
});

test('a suspended worker that wakes after its lease was taken over does not overwrite the result', async () => {
    const t = sharedTable(); await t.add();
    const work = deferred();
    const ticking = t.instance(() => work.promise).tick();
    await new Promise((r) => { setImmediate(r); });
    await t.instance(async () => ({ by: 'second' }), () => new Date(Date.now() + 5 * 60000)).tick();
    work.resolve({ by: 'first' });
    await quiet(() => ticking);
    assert.equal(t.rows[0].result.by, 'second');
    assert.deepEqual(t.settled, [['j1', 'done']]);
});

test('rows deleted under a running job (the demo reset) are dropped, not thrown', async () => {
    for (const finish of [async () => ({ status: 'scored' }), async () => { throw new Error('foreign key'); }]) {
        const t = sharedTable(); await t.add();
        await quiet(() => t.instance(async () => { t.rows.length = 0; return finish(); }).tick());
        assert.deepEqual(t.settled, []);
        assert.equal(t.rows.length, 0);
    }
});

test('a demo refusal fails once and is not retried', async () => {
    const t = sharedTable(); await t.add();
    let runs = 0;
    const queue = t.instance(async () => { runs += 1; throw new DemoError('DEMO_AI_BUDGET_REACHED'); });
    await quiet(() => queue.tick()); await queue.tick();
    assert.equal(runs, 1);
    assert.equal(t.rows[0].status, 'failed');
    assert.equal(t.rows[0].result.reasonCode, 'DEMO_AI_BUDGET_REACHED');
});

test('a worker stopped after its lease was taken over does not hand back the job of the other instance', async () => {
    const t = sharedTable(); await t.add();
    const first = deferred(); const second = deferred();
    const old = t.instance(() => first.promise);
    const oldTick = old.tick();
    await new Promise((r) => { setImmediate(r); });
    const newTick = t.instance(() => second.promise, () => new Date(Date.now() + 5 * 60000)).tick();
    await new Promise((r) => { setImmediate(r); });
    assert.equal(await old.shutdown(), 0);
    assert.deepEqual([t.rows[0].status, t.rows[0].attempts], ['running', 2]);
    second.resolve({ by: 'new' }); first.resolve({ by: 'old' });
    await Promise.all([oldTick, newTick]);
    assert.equal(t.rows[0].result.by, 'new');
});

test('a process that slept past its own lease renews it instead of running its job twice', async () => {
    const t = sharedTable(); await t.add();
    const work = deferred();
    let clock = Date.now(); let runs = 0;
    const queue = t.instance(() => { runs += 1; return work.promise; }, () => new Date(clock));
    const ticking = queue.tick();
    await new Promise((r) => { setImmediate(r); });
    clock += 30 * 60000;
    await queue.tick();
    assert.equal(runs, 1);
    assert.ok(t.rows[0].leaseUntil.getTime() > clock);
    work.resolve({ by: 'only' });
    await ticking;
    assert.deepEqual([t.rows[0].status, t.rows[0].attempts], ['done', 1]);
});

test('ticks do not pile up behind a slow claim, and a job added meanwhile still runs', async () => {
    const t = sharedTable(); await t.add();
    const gate = deferred();
    let claims = 0; let ran = 0;
    const claim = t.prisma.claim;
    t.prisma.claim = async (...args) => { claims += 1; const rows = await claim(...args); if (claims === 1) await gate.promise; return rows; };
    const queue = t.instance(async () => { ran += 1; return {}; });
    const ticks = Array.from({ length: 10 }, () => queue.tick());
    await new Promise((r) => { setImmediate(r); });
    assert.equal(claims, 1);
    await t.add();
    ticks.push(queue.tick());
    gate.resolve();
    await Promise.all(ticks);
    assert.deepEqual([claims, ran], [2, 2]);
});
