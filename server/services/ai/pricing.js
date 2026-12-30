/**
 * Per-model pricing, in USD per 1M tokens, read from config/modelPrices.json.
 *
 * The rates live in a dated config file rather than in code because providers change
 * them and a stale copy silently misreports spend. `asOf` in the file is the date the
 * rates were read, so a stale table shows up as an old date.
 *
 * DeepSeek bills a PEAK and an OFF-PEAK rate, so a price depends on when the call
 * was made as well as on the model. `peakUtc` holds the provider's windows:
 * 01:00-04:00 and 06:00-10:00 UTC, Monday to Friday. The provider also treats
 * Chinese public holidays as off-peak; those are not modelled, so a holiday weekday
 * is costed at the peak rate, which over-states rather than under-states.
 *
 * `aliases` maps a requested model id to the model the provider serves and bills:
 * DeepSeek serves `deepseek-v4-flash` as `deepseek-flash` (V4.1-Flash).
 *
 * The cache-hit rates are the real published ones. The screening pipeline sends a
 * near-identical system prompt on every candidate call, which is the shape prompt
 * caching rewards, so billing hits at the miss rate would overstate cost ~50x.
 *
 * Anything absent from the file records a cost of zero and is flagged `unpriced`
 * rather than being assigned an invented rate — a fabricated price is worse than a
 * missing one, because it silently becomes the number someone budgets against.
 *
 * Sources, all published in USD:
 *   DeepSeek https://api-docs.deepseek.com/quick_start/pricing     (read 2026-09-25)
 *   Groq     https://console.groq.com/docs/models                  (read 2026-09-25)
 *   Kimi     https://platform.kimi.ai/docs/pricing/chat-k27-code   (read 2026-09-26,
 *            unchanged since 2026-07-28; Kimi has no peak rate, so peak = off-peak)
 *
 * Every rate here is published in USD, so a cost is computed in USD and converted ONCE, in
 * costFor, by utils/money.js toInr (the only rate in the codebase, USD_INR_RATE, default 96). What
 * a person sees or configures is rupees, so `inr` and `cacheSavingsInr` are the figures to show; `usd` stays as
 * the audit column and the input of that conversion.
 */

const CONFIG = require('../../config/modelPrices.json');
const { toInr, usdInrRate } = require('../../utils/money');

// Requested model -> the model the provider serves and bills, both "<provider>:<model>".
const MODEL_ALIASES = CONFIG.aliases;

const isPeak = (at) => {
  const d = at.getUTCDay(); if (!CONFIG.peakUtc.days.includes(d)) return false;
  const m = at.getUTCHours() * 60 + at.getUTCMinutes();
  return CONFIG.peakUtc.windows.some(([a, b]) => { const [ah, am] = a.split(':').map(Number); const [bh, bm] = b.split(':').map(Number); return m >= ah * 60 + am && m < bh * 60 + bm; });
};

// `at` is when the call was made; it picks the peak or the off-peak rate.
function priceFor(provider, model, at = new Date()) {
  const key = `${provider}:${model}`;
  const entry = CONFIG.models[CONFIG.aliases[key] || key];
  if (!entry || typeof entry.perHourUsd === 'number') return { input: 0, output: 0, cachedInput: 0, unpriced: true };
  return { ...(isPeak(at) ? entry.peak : entry.offpeak), unpriced: false };
}

// A handful of models (Whisper) are billed per hour of audio, not per token, so
// they carry a `perHourUsd` rate instead of an offpeak/peak token table. Returns
// null for anything not billed this way, so a caller can tell "no rate" apart
// from "priced at $0" without inspecting the config shape itself.
function perHourRateFor(provider, model) {
  const key = `${provider}:${model}`;
  const entry = CONFIG.models[CONFIG.aliases[key] || key];
  return entry && typeof entry.perHourUsd === 'number' ? entry.perHourUsd : null;
}

/**
 * Cost of one call. `cachedTokens` is the portion of the prompt served from the
 * provider's prompt cache, which is billed at a much lower rate — on Kimi it is
 * 5x cheaper, so ignoring it materially overstates the cost of a batch where
 * every candidate reuses the same rubric prompt prefix.
 */
/**
 * The cached portion of the prompt, read from whichever field the provider reports.
 *
 * The DeepSeek API returns BOTH the OpenAI-compatible shim and its own native
 * fields, and they agree:
 *
 *   { prompt_tokens: 1244, prompt_tokens_details: { cached_tokens: 1152 },
 *     prompt_cache_hit_tokens: 1152, prompt_cache_miss_tokens: 92 }
 *
 * Reading only `prompt_tokens_details.cached_tokens` works, but it is the
 * COMPATIBILITY SHIM, not DeepSeek's own field. If a provider version ever drops
 * it, cache accounting would silently revert to zero and every cost would inflate
 * by up to 50x ($0.15 vs $0.003 per 1M off-peak) with nothing in the logs to show
 * why. So both spellings are read, and the native field wins when they disagree.
 */
function cachedTokensOf(usage) {
  const native = usage?.prompt_cache_hit_tokens;
  if (Number.isFinite(native)) return Math.max(0, native);
  const shim = usage?.prompt_tokens_details?.cached_tokens;
  if (Number.isFinite(shim)) return Math.max(0, shim);
  // Anthropic-style, for when a provider is added that reports it this way.
  const anthropic = usage?.cache_read_input_tokens;
  if (Number.isFinite(anthropic)) return Math.max(0, anthropic);
  return 0;
}

function costFor(provider, model, usage, at = new Date()) {
  const price = priceFor(provider, model, at);
  const rate = usdInrRate();

  const outputTokens = usage?.completion_tokens ?? usage?.output_tokens ?? 0;
  const reportedInput = usage?.prompt_tokens ?? usage?.input_tokens ?? 0;
  const rawCached = cachedTokensOf(usage);

  // Is prompt_tokens INCLUSIVE of the cached portion, or additional to it? DeepSeek
  // is inclusive (1244 = 1152 hit + 92 miss), and the arithmetic below assumes that.
  // A provider that reports them separately would make `freshInput` collapse to zero
  // and undercount the bill, so the miss count is used to detect the exclusive case
  // rather than trusting one convention everywhere.
  const miss = usage?.prompt_cache_miss_tokens;
  const inclusive = !Number.isFinite(miss) || (rawCached + miss) <= reportedInput + 1;
  const inputTokens = inclusive ? reportedInput : reportedInput + rawCached;

  // Never let a bad report bill negative fresh input.
  const cachedTokens = Math.min(rawCached, inputTokens);
  const freshInput = Math.max(0, inputTokens - cachedTokens);

  const usd = price.unpriced
    ? 0
    : (freshInput / 1_000_000) * price.input +
      (cachedTokens / 1_000_000) * price.cachedInput +
      (outputTokens / 1_000_000) * price.output;

  // What the cache actually saved on this call — the difference between billing the
  // cached tokens at the miss rate and at the hit rate. Reported so the saving is a
  // number someone can see and audit, not an invisible discount.
  const cacheSavingsUsd = price.unpriced
    ? 0
    : (cachedTokens / 1_000_000) * (price.input - price.cachedInput);

  return {
    usd,
    // The same figure in rupees, and the rate used. Providers bill in USD and the
    // people who read the usage screen budget in INR; a cost they have to convert
    // themselves is a cost nobody checks. The rate travels with the number so a
    // future change to USD_INR_RATE cannot retroactively restate old spend.
    inr: toInr(usd, 'USD', { rate }),
    inrRate: rate,
    unpriced: price.unpriced,
    inputTokens,
    outputTokens,
    cachedTokens,
    freshInputTokens: freshInput,
    cacheSavingsUsd,
    cacheSavingsInr: toInr(cacheSavingsUsd, 'USD', { rate }),
    // 0..1. The share of the prompt served from cache, for spotting a call whose
    // prompt prefix stopped being stable and quietly got expensive.
    cacheHitRate: inputTokens > 0 ? cachedTokens / inputTokens : 0,
  };
}

module.exports = { priceFor, costFor, cachedTokensOf, MODEL_ALIASES, perHourRateFor };
