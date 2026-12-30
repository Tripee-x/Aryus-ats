// Pinned: this file checks conversion arithmetic written at 83 and 11.5, not the
// default rate, which utils/money.test.js owns.
process.env.USD_INR_RATE = '83';
process.env.CNY_INR_RATE = '11.5';
const test = require('node:test');
const assert = require('node:assert/strict');

const {
    createGetConfig,
    createUpdateConfig,
    availableModelsFor,
    getBalance,
    createGetStats,
    createGetLogs,
    normaliseLegacyRow,
} = require('./aiUsageController');
const { createBalanceMonitor } = require('../services/ai/balanceMonitor');
const { DEFAULT_MODEL_ID } = require('../services/groq');

function fakeRes() {
    return {
        code: 200,
        body: null,
        status(code) { this.code = code; return this; },
        json(body) { this.body = body; return this; },
    };
}

// getConfig and updateConfig offer only what the catalogue says is available. A model
// that Groq decommissioned, or that needs an enterprise plan, must not look like a valid
// pick: it would 400 or run on a different model at call time.

test('getConfig reports the stored model unavailable and names the fallback when it needs an enterprise plan this env does not have', async () => {
    // A stored value from before the model was gated.
    const db = { aIConfig: { findUnique: async () => ({ value: 'llama-3.3-70b-versatile' }) } };
    const handler = createGetConfig({ db, env: {} });
    const res = fakeRes();

    await handler({}, res);

    assert.equal(res.code, 200);
    assert.equal(res.body.activeModelAvailable, false);
    assert.equal(res.body.fallbackModel, 'groq:openai/gpt-oss-120b');
    assert.equal(res.body.fallbackModel, DEFAULT_MODEL_ID);
    // The gated model must not appear in what the screen offers to pick.
    assert.equal(res.body.availableModels.some((m) => m.id === 'groq:llama-3.3-70b-versatile'), false);
});

test('getConfig reports the stored model available once the enterprise flag is on', async () => {
    const db = { aIConfig: { findUnique: async () => ({ value: 'llama-3.3-70b-versatile' }) } };
    const handler = createGetConfig({ db, env: { GROQ_ENTERPRISE: 'true' } });
    const res = fakeRes();

    await handler({}, res);

    assert.equal(res.code, 200);
    assert.equal(res.body.activeModelAvailable, true);
    assert.ok(res.body.availableModels.some((m) => m.id === 'groq:llama-3.3-70b-versatile'));
});

test('getConfig reports availability true and no concerning fallback for a model that is simply active', async () => {
    const db = { aIConfig: { findUnique: async () => ({ value: 'openai/gpt-oss-120b' }) } };
    const handler = createGetConfig({ db, env: {} });
    const res = fakeRes();

    await handler({}, res);

    assert.equal(res.body.activeModelAvailable, true);
    assert.equal(res.body.activeModel, DEFAULT_MODEL_ID);
});

test('updateConfig 400s a model this env cannot actually reach, even though the catalogue knows it', async () => {
    let upserted = false;
    const db = { aIConfig: { upsert: async () => { upserted = true; } } };
    const handler = createUpdateConfig({ db, onChange: () => {}, env: {} });
    const res = fakeRes();

    await handler({ body: { model: 'groq:llama-3.3-70b-versatile' } }, res);

    assert.equal(res.code, 400);
    assert.equal(upserted, false, 'an unavailable model must never be persisted');
    assert.equal(res.body.valid.includes('groq:llama-3.3-70b-versatile'), false);
});

test('updateConfig accepts the same model once the enterprise flag is on', async () => {
    let stored;
    const db = { aIConfig: { upsert: async ({ update }) => { stored = update.value; } } };
    const handler = createUpdateConfig({ db, onChange: () => {}, env: { GROQ_ENTERPRISE: 'true' } });
    const res = fakeRes();

    await handler({ body: { model: 'groq:llama-3.3-70b-versatile' } }, res);

    assert.equal(res.code, 200);
    assert.equal(stored, 'groq:llama-3.3-70b-versatile');
});

test('updateConfig still 400s a model the catalogue never knew (decommissioned or invented)', async () => {
    const db = { aIConfig: { upsert: async () => { throw new Error('must not be called'); } } };
    const handler = createUpdateConfig({ db, onChange: () => {}, env: { GROQ_ENTERPRISE: 'true' } });
    const res = fakeRes();

    await handler({ body: { model: 'groq:mixtral-8x7b-32768' } }, res);

    assert.equal(res.code, 400);
});

test('availableModelsFor is the single source getConfig and updateConfig both read', () => {
    const off = availableModelsFor({});
    const on = availableModelsFor({ GROQ_ENTERPRISE: 'true' });
    assert.ok(on.length > off.length);
    assert.ok(off.every((m) => m.access !== 'enterprise'));
});

// The endpoint hands the client the monitor's own threshold (AI_BALANCE_ALERT_INR) and
// low flag, so the banner and the watchdog cannot disagree. Amounts are rupees, with the
// provider's own figure kept beside them.
test('GET /ai-usage/balance returns the balance and threshold in rupees, and the original amount', async () => {
    const balanceMonitor = createBalanceMonitor({
        thresholdInr: 800,
        fetchBalance: async () => ({ inr: 581, original: [{ currency: 'USD', amount: 7 }] }),
        onLow: async () => {}, onRecovered: async () => {},
    });
    await balanceMonitor.check();
    const res = fakeRes();
    getBalance({ app: { locals: { balanceMonitor } } }, res);
    assert.equal(res.body.inr, 581);
    assert.equal(res.body.thresholdInr, 800);
    assert.equal(res.body.low, true);
    assert.deepEqual(res.body.original, [{ currency: 'USD', amount: 7 }]);
    assert.equal('usd' in res.body, false);
    assert.equal('thresholdUsd' in res.body, false);
});

test('GET /ai-usage/balance is null before the first poll', () => {
    const res = fakeRes();
    getBalance({ app: { locals: {} } }, res);
    assert.equal(res.body, null);
});

// The admin API speaks rupees.
const advancedRow = (over = {}) => ({
    id: 'a1', createdAt: new Date('2026-09-28T10:00:00Z'), feature: 'CANDIDATE_SCORE', provider: 'deepseek', model: 'deepseek-flash',
    durationMs: 4700, promptTokens: 10100, cachedTokens: 8400, completionTokens: 1200, reasoningTokens: 0, totalTokens: 11300,
    estimatedCostUsd: 0.0017, estimatedCostInr: 0.1411, usdInrRate: 83, cacheSavingsUsd: 0.0012, cacheSavingsInr: null, unpriced: false, outcome: 'ok',
    ...over,
});
const legacyRow = (over = {}) => ({
    id: 'l1', createdAt: new Date('2026-09-28T11:00:00Z'), feature: 'interview_chat', model: 'openai/gpt-oss-120b', promptTokens: 1000,
    completionTokens: 200, totalTokens: 1200, estimatedCostUsd: 0.01, estimatedCostInr: 0, durationMs: 900, metadata: null, ...over,
});
const statsDeps = ({ advanced = [advancedRow()], legacy = [legacyRow()] } = {}) => ({
    prisma: { aILog: { findMany: async () => legacy }, aIConfig: { findUnique: async () => ({ value: 'openai/gpt-oss-120b' }) } },
    services: () => ({ db: { aiUsageLog: { findMany: async () => advanced } } }),
    now: () => new Date('2026-09-30T00:00:00Z'),
});

test('GET /ai-usage/stats is in rupees end to end, legacy rows included, with no dollar field', async () => {
    const res = fakeRes();
    await createGetStats(statsDeps())({ query: { range: '7d' } }, res);
    assert.equal(res.code, 200);
    // 0.1411 from the screening engine's row + the AILog row's 0.01 USD converted at the one rate (83) = 0.83.
    assert.ok(Math.abs(res.body.estimatedCostInr - (0.1411 + 0.83)) < 1e-6, String(res.body.estimatedCostInr));
    assert.ok(res.body.cacheSavingsInr > 0, 'cache saving derived from the USD audit column when cacheSavingsInr is null');
    assert.ok(Math.abs(res.body.byEngine.advanced.costInr - 0.1411) < 1e-9);
    assert.ok(Math.abs(res.body.byEngine.legacy.costInr - 0.83) < 1e-9);
    assert.equal(/Usd/.test(JSON.stringify(res.body)), false, 'no USD key in the stats payload');
});

test('GET /ai-usage/logs rows carry a rupee cost, converted for a row that only has the USD audit figure', async () => {
    const res = fakeRes();
    await createGetLogs(statsDeps())({ query: {} }, res);
    const byId = Object.fromEntries(res.body.logs.map((r) => [r.id, r]));
    assert.equal(byId.a1.estimatedCostInr, 0.1411);
    assert.ok(Math.abs(byId.l1.estimatedCostInr - 0.83) < 1e-9);
    assert.ok(Math.abs(byId.a1.cacheSavingsInr - 0.0012 * 83) < 1e-6);
});

test('normaliseLegacyRow keeps a stored rupee cost and otherwise converts the USD one', () => {
    assert.equal(normaliseLegacyRow(legacyRow({ estimatedCostInr: 2.5 })).estimatedCostInr, 2.5);
    assert.ok(Math.abs(normaliseLegacyRow(legacyRow()).estimatedCostInr - 0.83) < 1e-9);
});

test('getConfig offers every model with its price in rupees per million tokens, not dollars', async () => {
    const db = { aIConfig: { findUnique: async () => ({ value: 'openai/gpt-oss-120b' }) } };
    const res = fakeRes();
    await createGetConfig({ db, env: {} })({}, res);
    const gpt = res.body.availableModels.find((m) => m.id === 'groq:openai/gpt-oss-120b');
    assert.ok(Math.abs(gpt.pricingInr.input - 0.15 * 83) < 1e-6);
    assert.ok(Math.abs(gpt.pricingInr.output - 0.6 * 83) < 1e-6);
    assert.equal('pricing' in gpt, false, 'the published USD rate is a conversion input, not part of the payload');
});
