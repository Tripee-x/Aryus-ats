/**
 * Up-front model-spend estimate for the eval runner and the live sweep, so a run
 * says what it will cost before it spends anything on the (shared) DeepSeek key.
 * In rupees: priced from the USD table, converted once by utils/money.
 *
 *   cost = sum over call types of  count x tokens-per-call x modelPrices.json rate, then toInr()
 *
 * TOKENS_PER_CALL are the per-call averages measured from a test database's AiUsageLog
 * (deepseek-flash, reasoning none; 352 CANDIDATE_SCORE, 263
 * RESUME_LENS, 51 RUBRIC_BUILD, 21 JD_ANALYSIS rows), scaled by the measured shrink of the
 * prompts since (PROMPT_SHRINK below). Calls per application are the
 * worst case of one scoring run, the CAP an up-front rupee quote is bounded by: one resume lens, one score, and
 * the two second-opinion passes unless SCREENING_SECOND_OPINION_MODE is `off`. The expected figure printed beside
 * it is lower and follows the mode (the default is `near_threshold`): of 256
 * scored test applications, 41 escalated on a computed score near the threshold (0.16, the old scale) and 127 on any borderline
 * trigger (0.50); 0.19 was measured by a replay at the new scale's narrower margin (see EXPECTED_ESCALATION_RATE). A repeat is also skipped when it cannot change anything
 * (escalation.borderlineViewOf, hardMissDecidedByCode). A compile is
 * one JD analysis and a three-way rubric build. The model and provider come from
 * modelPolicy, so an env override is priced as the model it would really call.
 */

'use strict';

const PRICES = require('../config/modelPrices.json');
const { priceFor } = require('../services/ai/pricing');
const { toInr, formatInr } = require('../utils/money');
const { secondOpinionModeOf } = require('../services/screening/screeningPipeline');

// Measured before the prompts were shortened (see PROMPT_SHRINK).
const MEASURED_BEFORE_SHRINK = Object.freeze({
    CANDIDATE_SCORE: { prompt: 9524, cached: 6533, completion: 1158 },
    RESUME_LENS: { prompt: 2872, cached: 2267, completion: 336 },
    RUBRIC_BUILD: { prompt: 6987, cached: 4706, completion: 2266 },
    JD_ANALYSIS: { prompt: 4496, cached: 3066, completion: 1411 },
});

// The prompts were shortened since that measurement. After / before prompt tokens per call, measured with
// the same method on both sides (promptForge.estimateTokens, ceil(chars/4), DeepSeek system prompt included) on
// the five fixture candidates and the fixture job's compile: score 9,855 / 13,151, lens 2,967 / 3,434, rubric build
// (three builds) 24,216 / 28,958, JD analysis 4,362 / 5,350.
// The score prompt was then shortened again, 9,861 -> 8,111 (node evals/promptTokens.js), so its
// factor is 8,111 / 13,151. It is an UPPER bound: the static rules also moved into the cached prefix, so the real
// uncached share is smaller than this scales it, and the score answer lost about 400-500 of its ~1,158 output
// tokens, which is NOT applied here (completion stays as measured) until AiUsageLog has rows to measure.
// Applied to BOTH the prompt and its cached share (the cached prefix is the shared static + job text, which shrank
// in the same proportion); completion tokens are unchanged, the output schemas did not change. This is an
// estimate: replace it with a fresh AiUsageLog average once rows written by the shorter prompts exist.
const PROMPT_SHRINK = Object.freeze({
    CANDIDATE_SCORE: 0.617, RESUME_LENS: 0.864, RUBRIC_BUILD: 0.836, JD_ANALYSIS: 0.815,
});

const TOKENS_PER_CALL = Object.freeze(Object.fromEntries(Object.entries(MEASURED_BEFORE_SHRINK).map(([type, t]) => [
    type,
    { prompt: Math.round(t.prompt * PROMPT_SHRINK[type]), cached: Math.round(t.cached * PROMPT_SHRINK[type]), completion: t.completion },
])));

const SECOND_OPINION_PASSES = 2;
// Share of scored candidates that buy the two extra passes, by mode. Only for the EXPECTED figure; the cap ignores it.
//   near_threshold: 0.19, the rate on the NEW scale (v3, which every new compile writes), measured by replaying the stored
//     verdicts of a 53-resume test corpus at scale_version=3 with the level share and counting scores within the scaled margin (8) of the threshold:
//     10 of 53 (0.19); another database's 80 replayable applications give 2 (0.03), so 0.19 is the dense end, not the average. The
//     margin itself was chosen to hold this (scoreModel.SCALED_THRESHOLD_MARGIN; at the old 12 it was 29 of 53, 0.55). The 0.16
//     this replaces was measured on old-scale scores (41 of 256 near the threshold) and is the rate a frozen
//     rubric still has: HISTORICAL_NEAR_THRESHOLD_RATE.
//   always: 127 of 256 on any borderline trigger (old scale).
const HISTORICAL_NEAR_THRESHOLD_RATE = 0.16;
const EXPECTED_ESCALATION_RATE = Object.freeze({ off: 0, near_threshold: 0.19, always: 0.5 });
const COMPILE_CALLS = Object.freeze({ JD_ANALYSIS: 1, RUBRIC_BUILD: 3 });
const CONFIRM_ABOVE_APPS = 10;

// A moment inside DeepSeek's first peak window, derived from modelPrices.json so the
// peak figure follows the config. 2026-09-27 is a Sunday (getUTCDay() === 0).
const peakInstant = () => {
    const [h, m] = PRICES.peakUtc.windows[0][0].split(':').map(Number);
    return new Date(Date.UTC(2026, 8, 27 + PRICES.peakUtc.days[0], h, m));
};

const callsPerApp = (env, { expected = false } = {}) => ({
    RESUME_LENS: 1,
    CANDIDATE_SCORE: 1 + (expected
        ? SECOND_OPINION_PASSES * EXPECTED_ESCALATION_RATE[secondOpinionModeOf(env)]
        : (secondOpinionModeOf(env) === 'off' ? 0 : SECOND_OPINION_PASSES)),
});

function costOf(callType, count, at, policyFor) {
    const { provider, model } = policyFor(callType);
    const t = TOKENS_PER_CALL[callType];
    const p = priceFor(provider, model, at);
    // Priced in USD (the providers' unit), converted once to rupees: what a person sees is rupees.
    const usd = ((t.prompt - t.cached) * p.input + t.cached * p.cachedInput + t.completion * p.output) / 1e6;
    return { inr: toInr(count * usd), unpriced: p.unpriced, model: `${provider}:${model}` };
}

/**
 * @param {object} o
 * @param {number} [o.apps]      applications to score
 * @param {number} [o.compiles]  rubric compiles
 * @param {Date}   [o.at]        when the run happens (picks the peak/off-peak rate)
 * @param {Function} o.policyFor modelPolicy.policyFor
 * @param {object} [o.env]       environment read for the second-opinion mode
 */
function estimateSpend({ apps = 0, compiles = 0, at = new Date(), policyFor, env = process.env }) {
    const counts = {};
    const expectedCounts = {};
    for (const [type, n] of Object.entries(callsPerApp(env))) counts[type] = (counts[type] || 0) + n * apps;
    for (const [type, n] of Object.entries(callsPerApp(env, { expected: true }))) expectedCounts[type] = (expectedCounts[type] || 0) + n * apps;
    for (const [type, n] of Object.entries(COMPILE_CALLS)) {
        counts[type] = (counts[type] || 0) + n * compiles;
        expectedCounts[type] = (expectedCounts[type] || 0) + n * compiles;
    }

    const peakAt = peakInstant();
    let inr = 0;
    let peakInr = 0;
    let unpriced = false;
    const models = new Set();
    for (const [type, n] of Object.entries(counts)) {
        if (!n) continue;
        const now = costOf(type, n, at, policyFor);
        inr += now.inr;
        peakInr += costOf(type, n, peakAt, policyFor).inr;
        unpriced = unpriced || now.unpriced;
        models.add(now.model);
    }
    const calls = Object.values(counts).reduce((a, b) => a + b, 0);
    // The same run at the mode's measured escalation rate: what it is expected to cost, beside the cap above.
    let expectedInr = 0;
    for (const [type, n] of Object.entries(expectedCounts)) {
        if (n) expectedInr += costOf(type, n, at, policyFor).inr;
    }
    const expectedCalls = Object.values(expectedCounts).reduce((a, b) => a + b, 0);
    return { apps, compiles, calls, inr, peakInr, unpriced, models: [...models], expectedCalls, expectedInr, mode: secondOpinionModeOf(env) };
}

function formatEstimate(est) {
    const parts = [];
    if (est.apps) parts.push(`${est.apps} applications`);
    if (est.compiles) parts.push(`${est.compiles} compiles`);
    const price = est.unpriced
        ? 'cost unknown: a model in this run is unpriced in config/modelPrices.json'
        : `up to ${formatInr(est.inr)} now (cap), up to ${formatInr(est.peakInr)} at the DeepSeek peak rate`;
    // Beside the cap: what the mode is expected to cost (second opinions at their measured rate). The cap is what a
    // spend limit must be quoted against; the expected figure is what the run should actually cost.
    const expected = !est.unpriced && Number.isFinite(est.expectedInr) && est.expectedInr < est.inr
        ? `; expected about ${formatInr(est.expectedInr)} in ${Math.round(est.expectedCalls)} calls with the second opinion on ${est.mode}`
        : '';
    return `cost estimate: ${parts.join(' + ') || 'nothing'} = up to ${est.calls} model calls on ${est.models.join(', ') || '-'}; ${price}${expected}`;
}

// A refusal message when a live run is large enough to need an explicit --yes.
function confirmationRefusal({ apps, args }) {
    if (args['from-db'] || args.yes || apps <= CONFIRM_ABOVE_APPS) return null;
    return `refusing to score ${apps} applications (more than ${CONFIRM_ABOVE_APPS}) without --yes; `
        + 're-run with --yes to spend it, or --from-db for a free run on stored scores';
}

module.exports = {
    estimateSpend, formatEstimate, confirmationRefusal, TOKENS_PER_CALL, MEASURED_BEFORE_SHRINK, PROMPT_SHRINK,
    CONFIRM_ABOVE_APPS, COMPILE_CALLS, EXPECTED_ESCALATION_RATE, HISTORICAL_NEAR_THRESHOLD_RATE,
};

// `node evals/costEstimate.js [--apps N] [--compiles N]`: the estimate for a run, no network, no key. Default: a scoring run of
// 66 applications, no compile, at today's prices from config/modelPrices.json.
if (require.main === module) {
    const arg = (name, fallback) => {
        const i = process.argv.indexOf(`--${name}`);
        return i >= 0 && Number.isFinite(Number(process.argv[i + 1])) ? Number(process.argv[i + 1]) : fallback;
    };
    const { policyFor } = require('../services/screening/modelPolicy');
    console.log(formatEstimate(estimateSpend({ apps: arg('apps', 66), compiles: arg('compiles', 0), policyFor })));
}
