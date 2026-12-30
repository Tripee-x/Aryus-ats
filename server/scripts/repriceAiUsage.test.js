const test = require('node:test');
const assert = require('node:assert/strict');

const { repriceRow, repriceRows, parseArgs, applyRefusal } = require('./repriceAiUsage');
const { costFor } = require('../services/ai/pricing');

const OFF_PEAK = new Date('2026-09-27T02:00:00Z'); // Sunday
const PEAK = new Date('2026-09-28T02:00:00Z');     // Monday 02:00 UTC

const row = (over = {}) => ({
    id: 'u1', createdAt: OFF_PEAK, provider: 'deepseek', model: 'deepseek-v4-flash',
    promptTokens: 10000, cachedTokens: 6000, completionTokens: 1000,
    estimatedCostUsd: 0.5, estimatedCostInr: 41.5, usdInrRate: 83, cacheSavingsUsd: 0, cacheSavingsInr: 0, unpriced: false,
    ...over,
});

test('a row is repriced from its own token split at the rate for the time it was made', () => {
    const off = repriceRow(row());
    const peak = repriceRow(row({ createdAt: PEAK }));
    const want = costFor('deepseek', 'deepseek-flash', { prompt_tokens: 10000, prompt_cache_hit_tokens: 6000, completion_tokens: 1000 }, OFF_PEAK);
    assert.ok(Math.abs(off.estimatedCostUsd - want.usd) < 1e-12);
    assert.ok(Math.abs(off.cacheSavingsUsd - want.cacheSavingsUsd) < 1e-12);
    assert.ok(Math.abs(peak.estimatedCostUsd - 2 * off.estimatedCostUsd) < 1e-12, 'flash peak is twice off-peak');
});

test('rupees use the rate stored on the row, so a later rate change does not restate old spend', () => {
    const r = repriceRow(row({ usdInrRate: 80 }));
    assert.equal(r.usdInrRate, 80);
    assert.ok(Math.abs(r.estimatedCostInr - r.estimatedCostUsd * 80) < 1e-6);
});

test('the repriced row carries the cache saving in rupees at the same stored rate, and a row missing it is updated', () => {
    const r = repriceRow(row({ usdInrRate: 80 }));
    assert.ok(r.cacheSavingsInr > 0);
    assert.ok(Math.abs(r.cacheSavingsInr - r.cacheSavingsUsd * 80) < 1e-6);
    const settled = repriceRow(row());
    assert.deepEqual(repriceRows([row({ id: 'n', ...settled, cacheSavingsInr: null })]).updates.map((u) => u.id), ['n']);
    assert.deepEqual(repriceRows([row({ id: 'k', ...settled })]).updates, []);
});

test('a row whose model has no token price is left alone rather than zeroed', () => {
    assert.equal(repriceRow(row({ provider: 'groq', model: 'whisper-large-v3' })), null);
    assert.equal(repriceRow(row({ provider: 'nobody', model: 'x' })), null);
});

test('totals before and after, and only rows whose cost moved are updated', () => {
    const fresh = repriceRow(row({ id: 'same' }));
    const rows = [row({ id: 'a' }), row({ id: 'same', ...fresh }), row({ id: 'w', provider: 'groq', model: 'whisper-large-v3', estimatedCostUsd: 0.02, estimatedCostInr: 0 })];
    const out = repriceRows(rows);
    assert.equal(out.rows, 3);
    assert.equal(out.skipped, 1);
    assert.deepEqual(out.updates.map((u) => u.id), ['a']);
    // Totals are rupees: the stored rupee figure, or the USD one converted at the row's rate.
    assert.ok(Math.abs(out.beforeInr - (41.5 + fresh.estimatedCostInr + 0.02 * 83)) < 1e-6);
    assert.ok(Math.abs(out.afterInr - (2 * fresh.estimatedCostInr + 0.02 * 83)) < 1e-6);
});

test('dry-run is the default; --apply and --dry-run together are refused', () => {
    assert.deepEqual(parseArgs([]), { apply: false });
    assert.deepEqual(parseArgs(['--dry-run']), { apply: false });
    assert.equal(parseArgs(['--apply']).apply, true);
    assert.throws(() => parseArgs(['--apply', '--dry-run']), /one of/);
    assert.throws(() => parseArgs(['--aply']), /unknown/);
});

test('--apply against a database that is not on this machine needs --confirm-host naming it', () => {
    assert.equal(applyRefusal({ host: 'localhost', args: { apply: true } }), null);
    assert.equal(applyRefusal({ host: '127.0.0.1', args: { apply: true } }), null);
    assert.match(applyRefusal({ host: 'db.example.com', args: { apply: true } }), /--confirm-host db\.example\.com/);
    assert.equal(applyRefusal({ host: 'db.example.com', args: { apply: true, confirmHost: 'db.example.com' } }), null);
    assert.equal(applyRefusal({ host: 'db.example.com', args: { apply: false } }), null);
});
