const { costFor } = require('./pricing');
const { formatInr } = require('../../utils/money');

// Default logger: console only. The DB-backed logger (dbUsageLogger.js) is wired
// in at services/index.js — the gateway itself never talks to Prisma directly.
function consoleUsageLogger({ callType, provider, model, latencyMs, usage, reasoningTokens = 0 }) {
  const cost = costFor(provider, model, usage);
  const priceNote = cost.unpriced ? ' (unpriced model — cost not tracked)' : '';
  // Output tokens are this pipeline's latency bottleneck, so a call that spends
  // most of its budget thinking must not look identical in the logs to one that
  // spends it answering — surface the reasoning share of the completion budget
  // whenever the provider reports it.
  const reasoningNote =
    reasoningTokens > 0
      ? ` reasoning=${reasoningTokens} (${Math.round((reasoningTokens / cost.outputTokens) * 100)}% of out)`
      : '';
  // Cache reads are billed at up to 1/50th of a fresh read, so two calls with the
  // same `in=` can differ 50x in price. Logging only the total would make a cheap
  // call and an expensive one indistinguishable, and a broken cache would go
  // unnoticed until the bill arrives.
  const cacheNote =
    cost.cachedTokens > 0
      ? ` cached=${cost.cachedTokens} (${Math.round(cost.cacheHitRate * 100)}% of in, saved ${formatInr(cost.cacheSavingsInr)})`
      : '';
  console.log(
    `[ai] ${callType} ${provider}/${model} ${latencyMs}ms ` +
      `in=${cost.inputTokens} out=${cost.outputTokens} ${formatInr(cost.inr)}${priceNote}${cacheNote}${reasoningNote}`
  );
}

module.exports = { consoleUsageLogger };
