/**
 * Aggregation for the AI usage screen. PURE — takes rows, returns the payload.
 *
 * Separated from the repository so the arithmetic that produces a spend figure is
 * unit-testable without a database. A cost total nobody can test is a number people
 * budget against on trust.
 *
 * The cache split is carried all the way through to the response, because it is the
 * difference between "we used 4.9M prompt tokens" and "we used 4.9M prompt tokens, of
 * which 4.1M were cache reads at 1/50th the price". Without it the token counts on
 * this screen imply a bill roughly 20x the real one.
 */

'use strict';

const { canonicalModelId } = require('./providers');
const { rowInr } = require('../../utils/money');

const RANGE_DAYS = { today: 0, '24h': 1, '7d': 7, '30d': 30, '90d': 90, all: null };

/**
 * Start of the window for a range key. `now` is injected so this is testable and does
 * not depend on the clock.
 */
function rangeStart(range, now) {
  const key = String(range || '30d');
  if (key === 'all') return null;
  if (key === 'today') {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return start;
  }
  const days = RANGE_DAYS[key];
  const span = Number.isFinite(days) ? days : 30;
  return new Date(now.getTime() - span * 24 * 60 * 60 * 1000);
}

const num = (v) => (Number.isFinite(v) ? v : 0);

// The once-per-job calls a rubric compile or synthesis makes.
const COMPILE_FEATURES = new Set(['JD_ANALYSIS', 'RUBRIC_BUILD']);
const dayKey = (date) => new Date(date).toISOString().slice(0, 10);

/**
 * @param {object[]} rows      AiUsageLog rows
 * @param {object}  [options]
 * @param {string}  [options.activeModel]
 * @returns {object} the shape client/src/pages/admin/AiUsagePage.jsx reads
 */
function summariseUsage(rows, { activeModel = null } = {}) {
  const list = Array.isArray(rows) ? rows : [];

  let totalCalls = 0;
  let promptTokens = 0;
  let cachedTokens = 0;
  let completionTokens = 0;
  let reasoningTokens = 0;
  let estimatedCostInr = 0;
  let cacheSavingsInr = 0;
  let unpricedCalls = 0;

  const daily = {};
  const byFeature = {};
  const byModel = {};

  // Rubric compiles and syntheses: one per correlationId, every call of the
  // build included, failed ones too. Rows older than the id carry neither key
  // and are reported apart rather than guessed into compiles.
  const compileKeys = new Set();
  const compiles = { count: 0, calls: 0, costInr: 0, unattributedCalls: 0, unattributedCostInr: 0 };

  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    totalCalls += 1;

    const prompt = num(row.promptTokens);
    const cached = Math.min(num(row.cachedTokens), prompt);
    const completion = num(row.completionTokens);
    // Rupees: the stored rupee figure, or the USD audit column converted at its own rate.
    const cost = rowInr(row, { inr: 'estimatedCostInr', usd: 'estimatedCostUsd' });
    const saved = rowInr(row, { inr: 'cacheSavingsInr', usd: 'cacheSavingsUsd' });
    const tokens = num(row.totalTokens) || prompt + completion;

    promptTokens += prompt;
    cachedTokens += cached;
    completionTokens += completion;
    reasoningTokens += num(row.reasoningTokens);
    estimatedCostInr += cost;
    cacheSavingsInr += saved;
    if (row.unpriced) unpricedCalls += 1;

    const day = dayKey(row.createdAt || Date.now());
    if (!daily[day]) daily[day] = { costInr: 0, tokens: 0, calls: 0, cachedTokens: 0 };
    daily[day].costInr += cost;
    daily[day].tokens += tokens;
    daily[day].calls += 1;
    daily[day].cachedTokens += cached;

    const feature = String(row.feature || 'unknown');
    if (!byFeature[feature]) byFeature[feature] = { tokens: 0, costInr: 0, calls: 0, cachedTokens: 0, cacheSavingsInr: 0 };
    byFeature[feature].tokens += tokens;
    byFeature[feature].costInr += cost;
    byFeature[feature].calls += 1;
    byFeature[feature].cachedTokens += cached;
    byFeature[feature].cacheSavingsInr += saved;

    if (COMPILE_FEATURES.has(feature)) {
      if (row.correlationId) {
        compileKeys.add(row.correlationId);
        compiles.calls += 1;
        compiles.costInr += cost;
      } else {
        compiles.unattributedCalls += 1;
        compiles.unattributedCostInr += cost;
      }
    }

    // A row logged under a retired id (deepseek-v4-flash) was served and billed as
    // the model its alias names, so it is counted as that model.
    const modelKey = `${row.provider || '?'}/${(row.model && canonicalModelId(row.provider, row.model)) || '?'}`;
    if (!byModel[modelKey]) byModel[modelKey] = { tokens: 0, costInr: 0, calls: 0 };
    byModel[modelKey].tokens += tokens;
    byModel[modelKey].costInr += cost;
    byModel[modelKey].calls += 1;
  }

  return {
    totalCalls,
    totalTokens: promptTokens + completionTokens,
    promptTokens,
    completionTokens,
    reasoningTokens,
    estimatedCostInr,

    // The cache story, reported rather than folded away.
    cachedTokens,
    freshInputTokens: promptTokens - cachedTokens,
    cacheHitRate: promptTokens > 0 ? cachedTokens / promptTokens : 0,
    cacheSavingsInr,
    // What the same calls would have cost with no prompt cache at all. Makes the
    // saving legible instead of theoretical.
    costWithoutCacheInr: estimatedCostInr + cacheSavingsInr,

    // Honesty about coverage: a zero cost from an unpriced model is UNKNOWN, not free.
    unpricedCalls,

    activeModel,
    daily,
    byFeature,
    byModel,
    compiles: { ...compiles, count: compileKeys.size },
  };
}

module.exports = { summariseUsage, rangeStart, RANGE_DAYS };
