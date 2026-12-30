// Pinned: this file checks conversion arithmetic written at 83 and 11.5, not the
// default rate, which utils/money.test.js owns.
process.env.USD_INR_RATE = '83';
process.env.CNY_INR_RATE = '11.5';
const test = require('node:test');
const assert = require('node:assert/strict');
const { costFor, cachedTokensOf, priceFor, perHourRateFor } = require('./pricing');

const near = (actual, expected, label) => assert.ok(
  Math.abs(actual - expected) < 1e-9,
  `${label}: expected ~${expected}, got ${actual}`
);

// DeepSeek bills peak and off-peak rates, so every test that checks a rate names the
// time it was billed at. Sunday is off-peak all day: flash $0.15 miss / $0.003 hit /
// $0.60 out per 1M (config/modelPrices.json).
const OFF_PEAK = new Date('2026-09-27T02:00:00Z');

// The EXACT usage object the DeepSeek API returned for the second of two identical
// calls. Recorded rather than invented, so the test runs against the provider's real
// response shape.
const DEEPSEEK_CACHE_HIT = {
  prompt_tokens: 1244,
  completion_tokens: 62,
  total_tokens: 1306,
  prompt_tokens_details: { cached_tokens: 1152 },
  completion_tokens_details: { reasoning_tokens: 56 },
  prompt_cache_hit_tokens: 1152,
  prompt_cache_miss_tokens: 92,
};

const DEEPSEEK_CACHE_MISS = {
  prompt_tokens: 1244,
  completion_tokens: 35,
  total_tokens: 1279,
  prompt_tokens_details: { cached_tokens: 0 },
  completion_tokens_details: { reasoning_tokens: 29 },
  prompt_cache_hit_tokens: 0,
  prompt_cache_miss_tokens: 1244,
};

test('a real DeepSeek cache hit is billed at the cache rate, not the fresh rate', () => {
  const c = costFor('deepseek', 'deepseek-v4-flash', DEEPSEEK_CACHE_HIT, OFF_PEAK);

  assert.equal(c.inputTokens, 1244);
  assert.equal(c.cachedTokens, 1152);
  assert.equal(c.freshInputTokens, 92);
  // 92 fresh @ $0.15/1M + 1152 cached @ $0.003/1M + 62 out @ $0.60/1M
  near(c.usd, (92 * 0.15 + 1152 * 0.003 + 62 * 0.60) / 1e6, 'total cost');
});

test('the saving the cache produced is reported, not left invisible', () => {
  const c = costFor('deepseek', 'deepseek-v4-flash', DEEPSEEK_CACHE_HIT, OFF_PEAK);

  near(c.cacheSavingsUsd, (1152 * (0.15 - 0.003)) / 1e6, 'cache saving');
  // Worth stating plainly: on this call the saving is several times the total bill.
  assert.ok(c.cacheSavingsUsd > c.usd);
});

test('a cache MISS costs the full input rate', () => {
  const c = costFor('deepseek', 'deepseek-v4-flash', DEEPSEEK_CACHE_MISS, OFF_PEAK);

  assert.equal(c.cachedTokens, 0);
  assert.equal(c.freshInputTokens, 1244);
  assert.equal(c.cacheSavingsUsd, 0);
  near(c.usd, (1244 * 0.15 + 35 * 0.60) / 1e6, 'full-price cost');
});

test('the same prompt costs far less on the second call — the whole point of caching', () => {
  const first = costFor('deepseek', 'deepseek-v4-flash', DEEPSEEK_CACHE_MISS, OFF_PEAK);
  const second = costFor('deepseek', 'deepseek-v4-flash', DEEPSEEK_CACHE_HIT, OFF_PEAK);
  // Input side only, so the differing completion lengths do not muddy the comparison.
  const inputOnly = (c) => (c.freshInputTokens * 0.15 + c.cachedTokens * 0.003) / 1e6;
  assert.ok(inputOnly(second) < inputOnly(first) / 10, 'a cached prompt must be >10x cheaper on input');
});

test('cache tokens are read from the native field, the OpenAI shim, or Anthropic style', () => {
  assert.equal(cachedTokensOf({ prompt_cache_hit_tokens: 500 }), 500);
  assert.equal(cachedTokensOf({ prompt_tokens_details: { cached_tokens: 400 } }), 400);
  assert.equal(cachedTokensOf({ cache_read_input_tokens: 300 }), 300);
  assert.equal(cachedTokensOf({}), 0);
  assert.equal(cachedTokensOf(undefined), 0);
});

test('the provider native field wins when it disagrees with the compatibility shim', () => {
  // If the shim is ever stale or dropped, the bill must follow the provider's own
  // number rather than silently reverting to "nothing was cached".
  assert.equal(cachedTokensOf({
    prompt_cache_hit_tokens: 900,
    prompt_tokens_details: { cached_tokens: 0 },
  }), 900);
});

test('caching still counts when only the shim is present', () => {
  const c = costFor('deepseek', 'deepseek-v4-flash', {
    prompt_tokens: 1000,
    completion_tokens: 10,
    prompt_tokens_details: { cached_tokens: 800 },
  });
  assert.equal(c.cachedTokens, 800);
  assert.equal(c.freshInputTokens, 200);
});

test('a provider that reports cached tokens SEPARATELY from prompt_tokens is not undercounted', () => {
  // Exclusive convention: hit + miss exceeds the reported prompt_tokens, which means
  // prompt_tokens is the miss count alone. Treating it as inclusive would bill zero
  // fresh input and undercharge the call.
  const c = costFor('deepseek', 'deepseek-v4-flash', {
    prompt_tokens: 200,
    completion_tokens: 10,
    prompt_cache_hit_tokens: 800,
    prompt_cache_miss_tokens: 200,
  });
  assert.equal(c.inputTokens, 1000);
  assert.equal(c.cachedTokens, 800);
  assert.equal(c.freshInputTokens, 200);
});

test('a nonsensical report never bills negative fresh input', () => {
  const c = costFor('deepseek', 'deepseek-v4-flash', {
    prompt_tokens: 100,
    completion_tokens: 5,
    prompt_tokens_details: { cached_tokens: 5000 },
  });
  assert.equal(c.freshInputTokens, 0);
  assert.ok(c.cachedTokens <= c.inputTokens);
  assert.ok(c.usd >= 0);
});

test('cacheHitRate reports the share of the prompt served from cache', () => {
  assert.equal(costFor('deepseek', 'deepseek-v4-flash', DEEPSEEK_CACHE_HIT).cacheHitRate, 1152 / 1244);
  assert.equal(costFor('deepseek', 'deepseek-v4-flash', DEEPSEEK_CACHE_MISS).cacheHitRate, 0);
  assert.equal(costFor('deepseek', 'deepseek-v4-flash', {}).cacheHitRate, 0);
});

test('an unpriced model records zero and is flagged, never an invented rate', () => {
  const c = costFor('someprovider', 'some-model', DEEPSEEK_CACHE_HIT);
  assert.equal(c.usd, 0);
  assert.equal(c.cacheSavingsUsd, 0);
  assert.equal(c.unpriced, true);
  // Token counts are still reported — only the price is unknown.
  assert.equal(c.inputTokens, 1244);
  assert.equal(c.cachedTokens, 1152);
});

test('every priced model publishes a cache rate cheaper than its fresh rate', () => {
  for (const key of ['deepseek:deepseek-v4-flash', 'deepseek:deepseek-v4-pro',
    'kimi:kimi-k2.7-code', 'kimi:kimi-k2.7-code-highspeed']) {
    const [provider, model] = key.split(':');
    const p = priceFor(provider, model);
    assert.equal(p.unpriced, false, key);
    assert.ok(p.cachedInput < p.input, `${key}: cached rate must be below the fresh rate`);
  }
});

test('missing usage is costed as zero rather than throwing', () => {
  for (const usage of [undefined, null, {}, { prompt_tokens: 0, completion_tokens: 0 }]) {
    const c = costFor('deepseek', 'deepseek-v4-flash', usage);
    assert.equal(c.usd, 0);
    assert.equal(c.cachedTokens, 0);
  }
});

test('v4-flash is priced as deepseek-flash, peak vs off-peak by UTC time', () => {
    const { costFor } = require('./pricing');
    const usage = { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 };
    assert.equal(+costFor('deepseek', 'deepseek-v4-flash', usage, new Date('2026-09-28T02:00:00Z')).usd.toFixed(2), 1.50); // Monday peak
    assert.equal(+costFor('deepseek', 'deepseek-v4-flash', usage, new Date('2026-09-27T02:00:00Z')).usd.toFixed(2), 0.75); // Sunday off-peak
});

test('a per-hour model (Whisper) is unpriced through the token-rate lookup and reports its own hourly rate', () => {
    assert.equal(priceFor('groq', 'whisper-large-v3').unpriced, true);
    assert.equal(perHourRateFor('groq', 'whisper-large-v3'), 0.111);
    assert.equal(perHourRateFor('groq', 'openai/gpt-oss-120b'), null);
    assert.equal(perHourRateFor('groq', 'no-such-model'), null);
});

test('peak windows are half-open in UTC and weekends are off-peak all day', () => {
    const inputRate = (iso) => priceFor('deepseek', 'deepseek-v4-flash', new Date(iso)).input;
    // Monday 2026-09-28: peak is [01:00, 04:00) and [06:00, 10:00).
    assert.equal(inputRate('2026-09-28T00:59:59Z'), 0.15);
    assert.equal(inputRate('2026-09-28T01:00:00Z'), 0.30);
    assert.equal(inputRate('2026-09-28T03:59:59Z'), 0.30);
    assert.equal(inputRate('2026-09-28T04:00:00Z'), 0.15);
    assert.equal(inputRate('2026-09-28T06:00:00Z'), 0.30);
    assert.equal(inputRate('2026-09-28T10:00:00Z'), 0.15);
    // Saturday 2026-09-26 inside a weekday window is still off-peak.
    assert.equal(inputRate('2026-09-26T02:00:00Z'), 0.15);
});

// Rupees are the figure a person sees. One conversion (utils/money.js), rate from USD_INR_RATE.
// Stored to six decimals, so compare to half a millionth of a rupee.
const within = (a, b, label) => assert.ok(Math.abs(a - b) <= 5e-7, `${label}: expected ~${b}, got ${a}`);

test('costFor reports the cost AND the cache saving in rupees at the one configured rate', () => {
  const usage = { prompt_tokens: 1244, completion_tokens: 62, prompt_cache_hit_tokens: 1152, prompt_cache_miss_tokens: 92 };
  const at = new Date('2026-09-27T02:00:00Z');
  const prev = process.env.USD_INR_RATE;
  try {
    delete process.env.USD_INR_RATE;
    const c = costFor('deepseek', 'deepseek-flash', usage, at);
    assert.equal(c.inrRate, 96);
    within(c.inr, c.usd * 96, 'cost in rupees');
    within(c.cacheSavingsInr, c.cacheSavingsUsd * 96, 'cache saving in rupees');
    process.env.USD_INR_RATE = '90';
    const d = costFor('deepseek', 'deepseek-flash', usage, at);
    assert.equal(d.inrRate, 90);
    within(d.inr, d.usd * 90, 'rate follows USD_INR_RATE');
    within(d.cacheSavingsInr, d.cacheSavingsUsd * 90, 'saving follows USD_INR_RATE');
  } finally {
    if (prev === undefined) delete process.env.USD_INR_RATE; else process.env.USD_INR_RATE = prev;
  }
});

test('an unpriced model costs zero rupees and saves zero rupees', () => {
  const c = costFor('nobody', 'nothing', { prompt_tokens: 100, completion_tokens: 10 });
  assert.equal(c.inr, 0);
  assert.equal(c.cacheSavingsInr, 0);
});
