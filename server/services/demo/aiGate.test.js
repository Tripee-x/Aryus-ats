'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAiGate, maxCostUsd, UNPRICED_CALL_USD, RESERVED } = require('./aiGate');

const KEYS = { DEEPSEEK_API_KEY: 'sk-test' };
const CALL = { provider: 'deepseek', model: 'deepseek-flash', usd: 0.01 };

/** Usage tables in memory. Its $transaction runs one caller at a time, as the advisory lock does. */
function fakeDb({ usage = [], legacy = [] } = {}) {
    const inDay = (rows, where) => rows.filter((r) => !where.createdAt || (r.createdAt || new Date()) >= where.createdAt.gte);
    const sum = (rows) => ({ _sum: { estimatedCostUsd: rows.reduce((s, r) => s + r.estimatedCostUsd, 0) } });
    let last = Promise.resolve(); let ids = 0;
    const db = {
        usage,
        aiUsageLog: {
            aggregate: async ({ where }) => sum(inDay(usage, where)),
            count: async ({ where }) => inDay(usage, where).filter((r) => r.unpriced || ['timeout', 'network_error'].includes(r.outcome)).length,
            create: async ({ data }) => { const row = { id: `u${ids += 1}`, ...data }; usage.push(row); return row; },
            deleteMany: async ({ where }) => { const i = usage.findIndex((r) => r.id === where.id && r.outcome === where.outcome); if (i >= 0) usage.splice(i, 1); },
        },
        aILog: {
            aggregate: async ({ where }) => sum(inDay(legacy, where)),
            count: async ({ where }) => inDay(legacy, where).filter((r) => r.estimatedCostUsd <= 0 && r.totalTokens > 0).length,
        },
        $executeRaw: async () => 1,
        $transaction: (fn) => { const run = last.then(() => fn(db)); last = run.catch(() => {}); return run; },
    };
    return db;
}
const gateFor = (env, db = fakeDb(), extra = {}) => createAiGate({ env: { DEMO_MODE: 'true', ...env }, getPrisma: () => db, schedule: (fn) => fn(), ...extra });
const code = (expected) => (err) => err.code === expected;

test('outside the demo a call runs untouched and no query is made', async () => {
    const gate = createAiGate({ env: {}, getPrisma: () => { throw new Error('queried'); } });
    assert.equal(await gate.run(CALL, async () => 'answer'), 'answer');
    await gate.assertAvailable();
});

test('no budget, a bad budget or no key: refused before any call or query', async () => {
    for (const env of [KEYS, { ...KEYS, DEMO_AI_DAILY_BUDGET_USD: '0' }, { ...KEYS, DEMO_AI_DAILY_BUDGET_USD: '-1' }, { ...KEYS, DEMO_AI_DAILY_BUDGET_USD: 'lots' }, { DEMO_AI_DAILY_BUDGET_USD: '1' }]) {
        const gate = createAiGate({ env: { DEMO_MODE: 'true', ...env }, getPrisma: () => { throw new Error('queried'); } });
        await assert.rejects(gate.run(CALL, async () => assert.fail('reached the provider')), code('DEMO_AI_DISABLED'));
        await assert.rejects(gate.assertAvailable(), code('DEMO_AI_DISABLED'));
        assert.equal(gate.isLive(), false);
    }
    assert.equal(gateFor({ ...KEYS, DEMO_AI_DAILY_BUDGET_USD: '1' }).isLive(), true);
    // Scoring is live, so a feature of a provider without a key must not say that live AI is off.
    assert.throws(() => gateFor({ DEEPSEEK_API_KEY: 'k', DEMO_AI_DAILY_BUDGET_USD: '1' }).assertEnabled('groq'),
        (err) => err.code === 'DEMO_AI_DISABLED' && /not set up in this demo/.test(err.message));
});

test('the cap adds up both usage tables, today only', async () => {
    const yesterday = new Date(Date.now() - 36 * 3600 * 1000);
    const env = { ...KEYS, DEMO_AI_DAILY_BUDGET_USD: '1' };
    const old = gateFor(env, fakeDb({ usage: [{ estimatedCostUsd: 5, createdAt: yesterday }] }));
    assert.equal(await old.run(CALL, async () => 'ok'), 'ok');
    const spent = gateFor(env, fakeDb({ usage: [{ estimatedCostUsd: 0.6 }], legacy: [{ estimatedCostUsd: 0.4, totalTokens: 9 }] }));
    await assert.rejects(spent.run(CALL, async () => assert.fail('reached the provider')), code('DEMO_AI_BUDGET_REACHED'));
    await assert.rejects(spent.assertAvailable(), code('DEMO_AI_BUDGET_REACHED'));
});

test('a call without a known price is never counted as free', async () => {
    assert.equal(maxCostUsd({ provider: 'deepseek', model: 'no-such-model', at: new Date() }), UNPRICED_CALL_USD);
    const db = fakeDb({
        usage: [{ estimatedCostUsd: 0, unpriced: true }, { estimatedCostUsd: 0, outcome: 'timeout' }],
        legacy: [{ estimatedCostUsd: 0, totalTokens: 500 }],
    });
    const gate = gateFor({ ...KEYS, DEMO_AI_DAILY_BUDGET_USD: String(3 * UNPRICED_CALL_USD) }, db);
    assert.equal(await gate.spentToday(db), 3 * UNPRICED_CALL_USD);
    await assert.rejects(gate.assertAvailable(), code('DEMO_AI_BUDGET_REACHED'));
});

test('a burst cannot overrun the budget: calls in flight are reserved', async () => {
    const db = fakeDb();
    const gate = gateFor({ ...KEYS, DEMO_AI_DAILY_BUDGET_USD: '0.035' }, db);
    let finish; const held = new Promise((r) => { finish = r; });
    let reached = 0;
    const calls = Array.from({ length: 10 }, () => gate.run(CALL, () => { reached += 1; return held; }).then(() => 'ok', (e) => e.code));
    await new Promise((r) => { setTimeout(r, 30); });
    assert.equal(reached, 3);
    finish();
    const results = await Promise.all(calls);
    assert.equal(results.filter((r) => r === 'ok').length, 3);
    assert.equal(results.filter((r) => r === 'DEMO_AI_BUDGET_REACHED').length, 7);
    assert.equal(db.usage.length, 0, 'finished reservations are released');
});

test('a reservation is released when the call fails, and kept when it is the only record', async () => {
    const db = fakeDb();
    const gate = gateFor({ ...KEYS, DEMO_AI_DAILY_BUDGET_USD: '1' }, db);
    await assert.rejects(gate.run(CALL, async () => { throw new Error('provider down'); }), /provider down/);
    assert.equal(db.usage.length, 0);
    await gate.run({ ...CALL, keep: true }, async () => 'ok');
    assert.deepEqual(db.usage.map((r) => [r.outcome, r.estimatedCostUsd]), [[RESERVED, 0.01]]);
});

test('a failed call that may still be billed keeps its reservation; a refused one does not', async () => {
    const db = fakeDb();
    const gate = gateFor({ ...KEYS, DEMO_AI_DAILY_BUDGET_USD: '1' }, db);
    const failing = (err) => assert.rejects(gate.run({ ...CALL, keepOnError: (e) => !e.status }, async () => { throw err; }));
    await failing(Object.assign(new Error('rate limited'), { status: 429 }));
    assert.equal(db.usage.length, 0);
    await failing(new Error('Request timed out.'));
    assert.deepEqual(db.usage.map((r) => [r.outcome, r.estimatedCostUsd]), [[RESERVED, 0.01]]);
});
