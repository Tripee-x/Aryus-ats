'use strict';
// Pinned: this file checks conversion arithmetic written at 83 and 11.5, not the
// default rate, which utils/money.test.js owns.
process.env.USD_INR_RATE = '83';
process.env.CNY_INR_RATE = '11.5';
const test = require('node:test');
const assert = require('node:assert/strict');
const { planAiUsageLog, planAiLog, summarise, parseArgs, columnDefinitions } = require('./backfillInr');

// Old rows get their rupee figures from USD x the rate stored on the row. Idempotent: a converted row
// is never touched again.
const usage = (over = {}) => ({
    id: 'u1', estimatedCostUsd: 0.01, estimatedCostInr: 0.83, usdInrRate: 83, cacheSavingsUsd: 0.02, cacheSavingsInr: null, ...over,
});

test('a row with no cacheSavingsInr gets USD x the stored rate; the cost it already has is left alone', () => {
    const plan = planAiUsageLog(usage({ usdInrRate: 80 }), {});
    assert.deepEqual(plan, { cacheSavingsInr: 1.6 });
});

test('a row whose rupee cost is zero but whose USD cost is not gets it too, and a missing rate is filled', () => {
    const plan = planAiUsageLog(usage({ estimatedCostInr: 0, usdInrRate: 0, cacheSavingsInr: 0.5 }), {});
    assert.deepEqual(plan, { estimatedCostInr: 0.96, usdInrRate: 96 });
});

test('a converted row plans nothing, so a second run changes nothing (idempotent)', () => {
    assert.equal(planAiUsageLog(usage({ cacheSavingsInr: 1.66 }), {}), null);
    assert.equal(planAiUsageLog(usage({ estimatedCostUsd: 0, estimatedCostInr: 0, cacheSavingsUsd: 0, cacheSavingsInr: 0 }), {}), null);
});

test('a row with no savings is set to 0, not left null, so it is not revisited', () => {
    assert.deepEqual(planAiUsageLog(usage({ cacheSavingsUsd: 0, cacheSavingsInr: null }), {}), { cacheSavingsInr: 0 });
});

test('before the column exists every row counts as needing it, but a plan never mentions it', () => {
    const plan = planAiUsageLog({ ...usage(), cacheSavingsInr: undefined }, {}, { hasCacheSavingsInr: false });
    assert.deepEqual(plan, null, 'nothing else to fill on this row');
    const needs = planAiUsageLog({ ...usage({ estimatedCostInr: 0 }), cacheSavingsInr: undefined }, {}, { hasCacheSavingsInr: false });
    assert.deepEqual(needs, { estimatedCostInr: 0.83 });
});

test('a legacy AILog row with only USD is converted at the current rate (it never stored one)', () => {
    assert.deepEqual(planAiLog({ id: 'l', estimatedCostUsd: 0.01, estimatedCostInr: 0 }, { USD_INR_RATE: '90' }), { estimatedCostInr: 0.9 });
    assert.equal(planAiLog({ id: 'l', estimatedCostUsd: 0.01, estimatedCostInr: 0.83 }, {}), null);
    assert.equal(planAiLog({ id: 'l', estimatedCostUsd: 0, estimatedCostInr: 0 }, {}), null);
});

test('summarise reports counts and rupee totals, never dollars', () => {
    const s = summarise([{ id: 'a', data: { cacheSavingsInr: 2 } }, { id: 'b', data: { estimatedCostInr: 1, cacheSavingsInr: 0.5 } }]);
    assert.equal(s.rows, 2);
    assert.equal(s.addedCostInr, 1);
    assert.equal(s.addedSavingsInr, 2.5);
});

test('dry-run is the default; --apply and --dry-run together are refused', () => {
    assert.deepEqual(parseArgs([]), { apply: false });
    assert.equal(parseArgs(['--apply']).apply, true);
    assert.throws(() => parseArgs(['--apply', '--dry-run']), /one of/);
    assert.throws(() => parseArgs(['--nope']), /unknown/);
});

test('the SQL touches only the rupee columns and is a plain UPDATE by id', () => {
    const d = columnDefinitions();
    for (const sql of [d.updateAiUsageLog(['estimatedCostInr', 'cacheSavingsInr']), d.updateAiLog(['estimatedCostInr'])]) {
        assert.match(sql, /^UPDATE "(AiUsageLog|AILog)" SET .* WHERE id = \$\d+$/);
        assert.equal(/Usd/.test(sql), false);
    }
});
