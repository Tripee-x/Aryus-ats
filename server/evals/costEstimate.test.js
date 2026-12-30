const test = require('node:test');
const assert = require('node:assert/strict');

const {
    estimateSpend, formatEstimate, confirmationRefusal, TOKENS_PER_CALL, CONFIRM_ABOVE_APPS,
} = require('./costEstimate');
const { priceFor } = require('../services/ai/pricing');
const { toInr } = require('../utils/money');

const OFF_PEAK = new Date('2026-09-27T02:00:00Z'); // Sunday
const PEAK = new Date('2026-09-28T02:00:00Z');     // Monday, inside 01:00-04:00 UTC
const flash = () => ({ provider: 'deepseek', model: 'deepseek-flash' });

// Rupees: the prices are published in USD, the estimate is converted once by utils/money.
const inrOf = (callType, at) => {
    const t = TOKENS_PER_CALL[callType];
    const p = priceFor('deepseek', 'deepseek-flash', at);
    return toInr(((t.prompt - t.cached) * p.input + t.cached * p.cachedInput + t.completion * p.output) / 1e6);
};

test('an application costs one lens call plus the score call and its two second-opinion passes', () => {
    const est = estimateSpend({ apps: 10, at: OFF_PEAK, policyFor: flash, env: {} });
    const perApp = inrOf('RESUME_LENS', OFF_PEAK) + 3 * inrOf('CANDIDATE_SCORE', OFF_PEAK);
    assert.equal(est.calls, 40);
    // (toInr rounds each call type's sum to 1e-5 rupee, so the two sides can differ by a few of those.)
    assert.ok(Math.abs(est.inr - 10 * perApp) < 1e-4);
});

test('the cap keeps the worst case of 1 + 2 score calls in every mode but off; the expected figure follows the mode', () => {
    const cap = (mode) => estimateSpend({ apps: 100, at: OFF_PEAK, policyFor: flash, env: { SCREENING_SECOND_OPINION_MODE: mode } });
    const near = cap('near_threshold');
    const always = cap('always');
    const off = cap('off');
    assert.equal(near.calls, 400);
    assert.equal(always.calls, 400);
    assert.equal(off.calls, 200);
    // the default is near_threshold: a run with nothing set caps at the same worst case
    assert.equal(estimateSpend({ apps: 100, at: OFF_PEAK, policyFor: flash, env: {} }).calls, 400);
    // expected: 1 + 2 x 0.19 score calls near the threshold (the new scale's measured rate), 1 + 2 x 0.50 on any borderline trigger, 1 with it off
    assert.equal(Math.round(near.expectedCalls), 238);
    assert.equal(Math.round(always.expectedCalls), 300);
    assert.equal(Math.round(off.expectedCalls), 200);
    assert.ok(near.expectedInr < always.expectedInr && always.expectedInr < always.inr && near.expectedInr < near.inr);
    assert.match(formatEstimate(near), /up to ₹[\d.]+ now \(cap\).*expected about ₹[\d.]+ in 238 calls with the second opinion on near_threshold/);
    assert.doesNotMatch(formatEstimate(off), /expected about/, 'nothing to add when the expected figure is the cap');
});

test('with the second opinion off an application is two calls', () => {
    const est = estimateSpend({ apps: 5, at: OFF_PEAK, policyFor: flash, env: { SCREENING_SECOND_OPINION_MODE: 'off' } });
    assert.equal(est.calls, 10);
});

test('a compile is one JD analysis and three rubric builds', () => {
    const est = estimateSpend({ compiles: 2, at: OFF_PEAK, policyFor: flash, env: {} });
    assert.equal(est.calls, 8);
    const want = 2 * (inrOf('JD_ANALYSIS', OFF_PEAK) + 3 * inrOf('RUBRIC_BUILD', OFF_PEAK));
    assert.ok(Math.abs(est.inr - want) < 1e-5);
});

test('the peak figure is the DeepSeek peak rate, twice off-peak for flash', () => {
    const est = estimateSpend({ apps: 3, compiles: 1, at: OFF_PEAK, policyFor: flash, env: {} });
    const atPeak = estimateSpend({ apps: 3, compiles: 1, at: PEAK, policyFor: flash, env: {} });
    assert.ok(Math.abs(est.peakInr - atPeak.inr) < 1e-5);
    assert.ok(Math.abs(est.peakInr - 2 * est.inr) < 1e-5);
});

test('an unpriced model is said to be unpriced, not costed at zero silently', () => {
    const est = estimateSpend({ apps: 1, at: OFF_PEAK, policyFor: () => ({ provider: 'nobody', model: 'x' }), env: {} });
    assert.equal(est.unpriced, true);
    assert.match(formatEstimate(est), /unpriced/);
});

test('the printed estimate names apps, calls and both rupee figures', () => {
    const text = formatEstimate(estimateSpend({ apps: 12, compiles: 0, at: OFF_PEAK, policyFor: flash, env: {} }));
    assert.match(text, /12 applications/);
    assert.match(text, /48 model calls/);
    assert.match(text, /₹\d/);
    assert.equal(text.includes('$'), false, 'no dollar sign in the estimate');
    assert.equal(/usd/i.test(text), false);
    assert.match(text, /peak/);
});

test('more than ten applications need --yes; ten or fewer, or --from-db, do not', () => {
    assert.equal(CONFIRM_ABOVE_APPS, 10);
    assert.equal(confirmationRefusal({ apps: 10, args: {} }), null);
    assert.match(confirmationRefusal({ apps: 11, args: {} }), /--yes/);
    assert.equal(confirmationRefusal({ apps: 11, args: { yes: true } }), null);
    assert.equal(confirmationRefusal({ apps: 500, args: { 'from-db': true } }), null);
});

test('the per-call tokens are the recorded measurement scaled by the measured prompt shrink, completion untouched', () => {
    const { MEASURED_BEFORE_SHRINK, PROMPT_SHRINK } = require('./costEstimate');
    for (const type of Object.keys(MEASURED_BEFORE_SHRINK)) {
        const before = MEASURED_BEFORE_SHRINK[type];
        const after = TOKENS_PER_CALL[type];
        assert.ok(PROMPT_SHRINK[type] > 0 && PROMPT_SHRINK[type] < 1, `${type}: a shrink factor below 1`);
        assert.equal(after.prompt, Math.round(before.prompt * PROMPT_SHRINK[type]), `${type} prompt`);
        assert.equal(after.cached, Math.round(before.cached * PROMPT_SHRINK[type]), `${type} cached`);
        assert.equal(after.completion, before.completion, `${type} completion is unchanged: the output schemas did not change`);
        assert.ok(after.cached <= after.prompt, `${type}: cached is part of the prompt`);
    }
    // 10 applications at the worst case (lens + 3 scoring calls each) cost less than they did on the old prompts.
    const est = estimateSpend({ apps: 10, at: OFF_PEAK, policyFor: flash, env: {} });
    const old = (t, p) => toInr(((t.prompt - t.cached) * p.input + t.cached * p.cachedInput + t.completion * p.output) / 1e6);
    const p = priceFor('deepseek', 'deepseek-flash', OFF_PEAK);
    const oldPerApp = old(MEASURED_BEFORE_SHRINK.RESUME_LENS, p) + 3 * old(MEASURED_BEFORE_SHRINK.CANDIDATE_SCORE, p);
    assert.ok(est.inr < 10 * oldPerApp);
});

test('the old-scale near-threshold rate stays on record for frozen rubrics', () => {
  const { HISTORICAL_NEAR_THRESHOLD_RATE, EXPECTED_ESCALATION_RATE } = require('./costEstimate');
  assert.equal(HISTORICAL_NEAR_THRESHOLD_RATE, 0.16);
  assert.ok(EXPECTED_ESCALATION_RATE.near_threshold > HISTORICAL_NEAR_THRESHOLD_RATE);
});
