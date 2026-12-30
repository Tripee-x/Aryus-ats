/**
 * The usage logger that PERSISTS, so spend survives the process and the AI usage
 * screen has a table to read.
 *
 * Two properties this must have:
 *
 *   1. IT MUST NEVER BREAK A MODEL CALL. Accounting is bookkeeping about work that has
 *      already succeeded. A failed insert is logged and swallowed — losing a usage row
 *      is a reporting gap, while throwing here would fail a screening run that had
 *      already been paid for.
 *   2. It records the CACHE SPLIT. A cached prompt token is up to 50x cheaper, so a row
 *      that stores only promptTokens cannot reproduce its own cost.
 */

'use strict';

const { costFor } = require('./pricing');
const { consoleUsageLogger } = require('./usageLogger');

/**
 * @param {object} deps
 * @param {object} deps.aiUsageRepo             repository with create()
 * @param {Function} [deps.consoleLogger]       kept so the live tail still works
 * @param {Function} [deps.onError]             injection seam for tests
 */
function createDbUsageLogger({ aiUsageRepo, consoleLogger = consoleUsageLogger, onError } = {}) {
  const reportError = onError || ((err) => {
    console.warn('[ai] usage row not recorded (call itself was fine):', err.message);
  });

  return function dbUsageLogger(entry) {
    // The console line first and unconditionally — the live tail is how latency and
    // cache behaviour get watched during a run, and it must not depend on the DB.
    try {
      if (consoleLogger) consoleLogger(entry);
    } catch (err) {
      reportError(err);
    }

    if (!aiUsageRepo || typeof aiUsageRepo.create !== 'function') return undefined;

    const { callType, provider, model, latencyMs, usage, reasoningTokens = 0, meta } = entry || {};
    const cost = costFor(provider, model, usage);

    // Fire and forget, with the rejection handled. Awaiting would put a database
    // round trip on the critical path of every model call.
    return Promise.resolve()
      .then(() => aiUsageRepo.create({
        feature: String(callType || 'unknown'),
        provider: String(provider || 'unknown'),
        model: String(model || 'unknown'),
        durationMs: Math.round(Number(latencyMs) || 0),
        promptTokens: cost.inputTokens,
        cachedTokens: cost.cachedTokens,
        freshInputTokens: cost.freshInputTokens,
        completionTokens: cost.outputTokens,
        reasoningTokens: Math.round(Number(reasoningTokens) || 0),
        totalTokens: cost.inputTokens + cost.outputTokens,
        estimatedCostUsd: cost.usd,
        estimatedCostInr: cost.inr,
        usdInrRate: cost.inrRate,
        cacheSavingsUsd: cost.cacheSavingsUsd,
        cacheSavingsInr: cost.cacheSavingsInr,
        unpriced: Boolean(cost.unpriced),
        // Attribution: which job, which candidate and which step the spend came from.
        // These columns stay null unless the caller passes `meta`.
        jobId: meta?.jobId || null,
        applicationId: meta?.applicationId || null,
        rubricVersionId: meta?.rubricVersionId || null,
        actorId: meta?.actorId || null,
        stage: meta?.stage || null,
        // One id per rubric compile or synthesis (screeningRunner), on every call
        // it made — failed attempts included — so a compile's spend can be
        // grouped even when it never produced a rubric version to point at.
        correlationId: meta?.correlationId || null,
        // A call the provider billed for and this code rejected still costs money.
        outcome: String(meta?.outcome || 'ok'),
        attempt: Math.max(1, Math.round(Number(meta?.attempt) || 1)),
      }))
      .catch(reportError);
  };
}

module.exports = { createDbUsageLogger };
