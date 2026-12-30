// Pinned: this file checks conversion arithmetic written at 83 and 11.5, not the
// default rate, which utils/money.test.js owns.
process.env.USD_INR_RATE = '83';
process.env.CNY_INR_RATE = '11.5';
const test = require('node:test');
const assert = require('node:assert/strict');
const { summariseUsage, rangeStart } = require('./usageStats');

const row = (over = {}) => ({
  createdAt: new Date('2026-08-13T10:00:00Z'),
  feature: 'CANDIDATE_SCORE',
  provider: 'deepseek',
  model: 'deepseek-v4-flash',
  durationMs: 8000,
  promptTokens: 10000,
  cachedTokens: 9000,
  freshInputTokens: 1000,
  completionTokens: 1500,
  reasoningTokens: 0,
  totalTokens: 11500,
  estimatedCostInr: 0.001,
  cacheSavingsInr: 0.00123,
  unpriced: false,
  ...over,
});

test('totals add up across rows', () => {
  const s = summariseUsage([row(), row(), row()]);

  assert.equal(s.totalCalls, 3);
  assert.equal(s.promptTokens, 30000);
  assert.equal(s.completionTokens, 4500);
  assert.equal(s.totalTokens, 34500);
  assert.ok(Math.abs(s.estimatedCostInr - 0.003) < 1e-9);
});

test('the cache split is reported, not folded into the token total', () => {
  const s = summariseUsage([row(), row()]);

  assert.equal(s.cachedTokens, 18000);
  assert.equal(s.freshInputTokens, 2000);
  assert.equal(s.cacheHitRate, 0.9);
  // Without this, 20,000 prompt tokens on this screen implies a bill ~20x the real one.
  assert.ok(Math.abs(s.cacheSavingsInr - 0.00246) < 1e-9);
});

test('costWithoutCacheInr shows what the cache is actually worth', () => {
  const s = summariseUsage([row()]);
  assert.ok(Math.abs(s.costWithoutCacheInr - (0.001 + 0.00123)) < 1e-9);
  assert.ok(s.costWithoutCacheInr > s.estimatedCostInr);
});

test('unpriced calls are counted so a zero cost is not read as free', () => {
  const s = summariseUsage([row(), row({ unpriced: true, estimatedCostInr: 0 })]);
  assert.equal(s.unpricedCalls, 1);
});

test('spend is grouped by day, feature and model', () => {
  const s = summariseUsage([
    row(),
    row({ createdAt: new Date('2026-08-12T09:00:00Z'), feature: 'RUBRIC_BUILD', estimatedCostInr: 0.002 }),
    row({ model: 'deepseek-v4-pro', estimatedCostInr: 0.004 }),
  ]);

  assert.deepEqual(Object.keys(s.daily).sort(), ['2026-08-12', '2026-08-13']);
  assert.equal(s.daily['2026-08-13'].calls, 2);
  assert.equal(s.byFeature.RUBRIC_BUILD.calls, 1);
  assert.ok(Math.abs(s.byFeature.RUBRIC_BUILD.costInr - 0.002) < 1e-9);
  assert.equal(s.byModel['deepseek/deepseek-v4-pro'].calls, 1);
  // Per-feature cache saving, so an expensive feature with a cold cache stands out.
  assert.ok(s.byFeature.CANDIDATE_SCORE.cacheSavingsInr > 0);
});

test('cachedTokens can never exceed promptTokens in the totals', () => {
  const s = summariseUsage([row({ promptTokens: 100, cachedTokens: 5000 })]);
  assert.equal(s.cachedTokens, 100);
  assert.equal(s.freshInputTokens, 0);
  assert.ok(s.cacheHitRate <= 1);
});

test('totalTokens falls back to prompt + completion when the row lacks it', () => {
  const s = summariseUsage([row({ totalTokens: 0 })]);
  assert.equal(s.daily['2026-08-13'].tokens, 11500);
});

test('an empty or junk row set summarises to zeroes rather than throwing', () => {
  for (const input of [[], null, undefined, [null, 3, 'x']]) {
    const s = summariseUsage(input);
    assert.equal(s.estimatedCostInr, 0);
    assert.equal(s.cacheHitRate, 0);
    assert.deepEqual(s.daily, {});
  }
});

test('the active model is passed through for the screen to display', () => {
  assert.equal(summariseUsage([], { activeModel: 'deepseek-v4-flash' }).activeModel, 'deepseek-v4-flash');
});

test('rangeStart maps the screen’s range keys to real windows', () => {
  const now = new Date('2026-08-13T15:30:00Z');

  assert.equal(rangeStart('all', now), null);
  assert.equal(rangeStart('7d', now).toISOString(), '2026-08-06T15:30:00.000Z');
  assert.equal(rangeStart('30d', now).toISOString(), '2026-07-14T15:30:00.000Z');
  // "today" is midnight local, not 24h ago — they are different questions.
  const today = rangeStart('today', now);
  assert.equal(today.getHours(), 0);
  assert.equal(today.getMinutes(), 0);
  // An unknown key falls back to 30 days rather than returning everything ever.
  assert.equal(rangeStart('bogus', now).toISOString(), '2026-07-14T15:30:00.000Z');
});

// A compile is the set of rows sharing a correlationId, whether or not the
// rubricVersionId back-fill reached them. Rows without one are older than the id and
// are reported as unattributed calls, not guessed into compiles.
test('rubric compiles are counted by correlation id, failed ones included', () => {
  const s = summariseUsage([
    row({ feature: 'JD_ANALYSIS', correlationId: 'c1', rubricVersionId: 'rv1', estimatedCostInr: 0.001 }),
    row({ feature: 'RUBRIC_BUILD', correlationId: 'c1', rubricVersionId: 'rv1', estimatedCostInr: 0.002 }),
    row({ feature: 'RUBRIC_BUILD', correlationId: 'c1', rubricVersionId: null, estimatedCostInr: 0.002 }),
    // A compile that failed: never got a version, still a compile that cost money.
    row({ feature: 'JD_ANALYSIS', correlationId: 'c2', rubricVersionId: null, outcome: 'truncated', estimatedCostInr: 0.003 }),
    // Legacy rows: no id at all.
    row({ feature: 'RUBRIC_BUILD', correlationId: null, rubricVersionId: null, estimatedCostInr: 0.004 }),
    row({ feature: 'CANDIDATE_SCORE', correlationId: null, rubricVersionId: 'rv1' }),
  ]);
  assert.equal(s.compiles.count, 2);
  assert.equal(s.compiles.calls, 4);
  assert.ok(Math.abs(s.compiles.costInr - 0.008) < 1e-12);
  assert.equal(s.compiles.unattributedCalls, 1);
  assert.ok(Math.abs(s.compiles.unattributedCostInr - 0.004) < 1e-12);
});

test('no compile rows reports zero compiles', () => {
  assert.deepEqual(summariseUsage([row()]).compiles, { count: 0, calls: 0, costInr: 0, unattributedCalls: 0, unattributedCostInr: 0 });
});

// Rows logged under the legacy alias deepseek-v4-flash were served and billed as
// deepseek-flash, so the per-model breakdown counts them as one model.
test('byModel counts the legacy alias deepseek-v4-flash as deepseek-flash', () => {
  const rows = [
    { provider: 'deepseek', model: 'deepseek-v4-flash', feature: 'CANDIDATE_SCORE', promptTokens: 10, completionTokens: 5, estimatedCostInr: 0.01, createdAt: new Date('2026-09-28T00:00:00Z') },
    { provider: 'deepseek', model: 'deepseek-flash', feature: 'CANDIDATE_SCORE', promptTokens: 10, completionTokens: 5, estimatedCostInr: 0.01, createdAt: new Date('2026-09-28T00:00:00Z') },
  ];
  const s = summariseUsage(rows);
  assert.equal(s.byModel['deepseek/deepseek-flash'].calls, 2);
  assert.equal(s.byModel['deepseek/deepseek-v4-flash'], undefined);
});

// The payload is rupees only. A row that carries only the USD audit figure (a legacy AILog row, or
// an AiUsageLog row written before cacheSavingsInr existed) is converted at ITS stored rate, else the one rate.
test('a row with only USD is converted to rupees at its stored rate; the payload has no dollar fields', () => {
  const s = summariseUsage([
    row({ estimatedCostInr: undefined, cacheSavingsInr: null, estimatedCostUsd: 0.01, cacheSavingsUsd: 0.02, usdInrRate: 80 }),
    row({ estimatedCostInr: 0, cacheSavingsInr: undefined, estimatedCostUsd: 0.01, cacheSavingsUsd: 0.02, usdInrRate: 0 }),
  ]);
  assert.ok(Math.abs(s.estimatedCostInr - (0.8 + 0.83)) < 1e-9, String(s.estimatedCostInr));
  assert.ok(Math.abs(s.cacheSavingsInr - (1.6 + 1.66)) < 1e-9, String(s.cacheSavingsInr));
  assert.ok(Math.abs(s.byFeature.CANDIDATE_SCORE.costInr - (0.8 + 0.83)) < 1e-9);
  assert.ok(!JSON.stringify(s).match(/Usd/), 'no *Usd key anywhere in the stats payload');
});
