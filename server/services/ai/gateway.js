const http = require('http');
const https = require('https');
const { resolveProviderConfig, getModelQuirks } = require('./providers');
const { createCircuitBreaker } = require('./circuitBreaker');
const { ScreeningModelError } = require('./errors');
const { consoleUsageLogger } = require('./usageLogger');
const { MODEL_ALIASES } = require('./pricing');
const { aiGate: demoAiGate } = require('../demo/aiGate');
const { isDemoError } = require('../demo/config');

// Every AI call in the entire system goes through this module. Provider-
// agnostic over OpenAI-compatible HTTP. Never a fabricated default on failure —
// every failure mode throws ScreeningModelError.

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Base backoff for transport blips. Sub-second is fine here: a dropped socket is
// usually retryable immediately.
function jitteredBackoffMs(attempt) {
  return 300 * 2 ** (attempt - 1) + Math.floor(Math.random() * 200);
}

// Server-side overload (429 / 5xx) needs a materially longer wait than a transport
// blip — retrying an overloaded engine 300ms later just burns an attempt and lands
// on the same saturated capacity. Confirmed against Kimi, which returns
// `engine_overloaded_error` as a 429 under load.
function overloadBackoffMs(attempt) {
  return 2000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 1000);
}

// A provider can serve a different model behind the id it was asked for: DeepSeek
// answers `deepseek-v4-flash` with `deepseek-flash`. A served model that is neither
// the one requested nor its alias in config/modelPrices.json means the call may be
// priced as the wrong model, so it is warned about — once per pair, not per call.
const warnedServedPairs = new Set();
function warnOnUnexpectedServedModel(provider, model, served) {
  if (!served || served === model) return;
  if (MODEL_ALIASES[`${provider}:${model}`] === `${provider}:${served}`) return;
  const pair = `${provider}:${model}->${served}`;
  if (warnedServedPairs.has(pair)) return;
  warnedServedPairs.add(pair);
  console.warn(`[ai] ${provider} served ${served} for ${model}; check config/modelPrices.json`);
}

// Billing is decided from the provider's own error code or type first, then from
// the wording of its error message, and never from the raw body.
// Groq's routine 429 says code rate_limit_exceeded and ends with an upgrade link to
// console.groq.com/settings/billing; OpenAI's out-of-credit 429 says
// insufficient_quota; Moonshot's spent balance says exceeded_current_quota_error.
// A rate limit read as billing is never retried, opens the breaker, pauses the
// scoring queue and tells recruiters the balance ran out.
const BILLING_ERROR_CODES = new Set(['insufficient_quota', 'billing_not_active', 'billing_hard_limit_reached', 'exceeded_current_quota_error']);
const NOT_BILLING_ERROR_CODES = new Set(['rate_limit_exceeded', 'rate_limit_reached_error', 'engine_overloaded_error']);
const BILLING_WORDING = /insufficient balance|suspended|quota exceeded|billing/i;
// Links, with or without a scheme, so "billing" in a URL path is not wording.
const URL_PATTERN = /(?:https?:\/\/|www\.)\S+|\b[\w-]+(?:\.[\w-]+)+\/\S*/gi;

// Node fires a timer once its whole-millisecond loop clock has advanced by the
// delay, so Date.now() can show it firing up to 1 ms early. An attempt cut at the
// budget can therefore end with 1 ms apparently left. That sliver counts as
// spent: it must not buy a retry or a failover hop.
const TIMER_SLACK_MS = 1;

function isBillingRefusal(status, body) {
  const error = body && typeof body === 'object' ? body.error : undefined;
  for (const tag of [error?.code, error?.type]) {
    if (typeof tag !== 'string') continue;
    if (NOT_BILLING_ERROR_CODES.has(tag.toLowerCase())) return false;
    if (BILLING_ERROR_CODES.has(tag.toLowerCase())) return true;
  }
  if (status === 402) return true;
  // Only the provider's error message is read: an HTML 5xx page ({ raw }) or a
  // field name elsewhere in the body is not the provider saying "billing".
  const message = typeof error === 'string' ? error : error?.message;
  return typeof message === 'string' && BILLING_WORDING.test(message.replace(URL_PATTERN, ' '));
}

// Tolerant JSON extraction: direct parse -> fenced block -> widest bracket span -> undefined.
function extractJson(content) {
  if (typeof content !== 'string' || !content.trim()) return undefined;

  try {
    return JSON.parse(content);
  } catch {
    /* fall through */
  }

  const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) {
    try {
      return JSON.parse(fenced[1]);
    } catch {
      /* fall through */
    }
  }

  const first = content.indexOf('{');
  const last = content.lastIndexOf('}');
  if (first !== -1 && last > first) {
    try {
      return JSON.parse(content.slice(first, last + 1));
    } catch {
      /* fall through */
    }
  }

  return undefined;
}

// Without an explicit timeout, a request waits indefinitely. A provider that accepts a
// connection and then stalls would hang a screening run forever with no error and
// no way to recover short of restarting the process — observed against Kimi, where
// a reasoning call sat open for 15+ minutes. A stalled request must become a
// retryable failure, not an unbounded wait.
//
// This abort is not enough on its own: over undici's HTTP/2 transport a
// CANDIDATE_SCORE call was measured at 51 minutes over five attempts under a 240 s
// timeout, more than five full timeouts can add up to. The attempt loop in
// runOnProvider races every call against its own deadline as the backstop.
// The abort error carries code TIMEOUT so both paths are logged and thrown the
// same way.
//
// The client is node:http(s) with one keep-alive agent per provider, not global
// fetch. Node 26's fetch (undici 8, HTTP/2 to api.deepseek.com) runs concurrent
// requests to the provider one after another once its connection is warm.
// Measured with eight identical tiny calls at once: 5.1 s wall through warm fetch,
// 0.8 s through warm keep-alive sockets. That serialisation caps a scoring batch's
// throughput whatever the worker count. Here each in-flight request gets its own
// socket.
function createDefaultHttpClient(providerConfig) {
  const url = new URL(`${providerConfig.baseUrl}/chat/completions`);
  const transport = url.protocol === 'http:' ? http : https;
  const agent = new transport.Agent({ keepAlive: true });

  function post(payload, signal) {
    return new Promise((resolve, reject) => {
      const req = transport.request(url, {
        method: 'POST',
        agent,
        signal,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          Authorization: `Bearer ${providerConfig.apiKey}`,
        },
      }, (res) => {
        const chunks = [];
        let ended = false;
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          ended = true;
          const text = Buffer.concat(chunks).toString('utf8');
          let body;
          try {
            body = JSON.parse(text);
          } catch {
            body = { raw: text };
          }
          resolve({ status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300, body });
        });
        res.on('error', reject);
        // A body cut off part-way (socket reset, or the abort below) must not
        // resolve as a short answer.
        res.on('close', () => { if (!ended) reject(Object.assign(new Error('the response closed before its body ended'), { code: 'ECONNRESET' })); });
      });
      req.on('error', reject);
      req.end(payload);
    });
  }

  return {
    async chatCompletion({ model, messages, temperature, max_tokens, response_format, reasoning_effort, timeoutMs }) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      // response_format and reasoning_effort are both omitted entirely unless the
      // caller resolved them to a value. Sending either to a provider that does
      // not understand it is a 400 on the whole request, so an unsupported
      // provider must see no such key at all.
      const payload = JSON.stringify({
        model,
        messages,
        temperature,
        max_tokens,
        ...(response_format ? { response_format } : {}),
        ...(reasoning_effort ? { reasoning_effort } : {}),
      });
      try {
        return await post(payload, controller.signal);
      } catch (err) {
        if (controller.signal.aborted || (err && err.name === 'AbortError')) {
          throw Object.assign(new Error(`request exceeded the ${timeoutMs}ms timeout`), { code: 'TIMEOUT' });
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

// clientFactory and sleep are injection seams — tests supply a fake HTTP client
// and a no-op sleep so retry/backoff logic is exercised without real network
// calls or real delays.
function createAiGateway({
  usageLogger = consoleUsageLogger,
  sleep = defaultSleep,
  clientFactory = createDefaultHttpClient,
  resolveProvider = resolveProviderConfig,
  resolveModelQuirks = getModelQuirks,
  breaker = createCircuitBreaker(),
  aiGate = demoAiGate,
} = {}) {
  const clientCache = new Map(); // one client per provider — never construct per call

  function clientFor(providerConfig) {
    if (!clientCache.has(providerConfig.provider)) {
      clientCache.set(providerConfig.provider, clientFactory(providerConfig));
    }
    return clientCache.get(providerConfig.provider);
  }

  // Errors that mean THE PROVIDER could not serve — the next one in the chain
  // may. A truncated or non-JSON answer is the model's own doing and is not
  // failed over: a different model would be a different judgement, not a retry.
  // BILLING is here because a provider out of balance is exactly when a fallback
  // is wanted. BUDGET_EXHAUSTED is not: the budget belongs to the whole call, so
  // once it is spent no hop has any left.
  const FAILOVER_CODES = new Set(['NETWORK_ERROR', 'HTTP_ERROR', 'TIMEOUT', 'BILLING']);

  /**
   * One call, tried across a chain of providers: the primary first, then each
   * fallback in order. A provider whose circuit is open (circuitBreaker.js) is
   * moved to the END of the chain, never dropped — with no fallback it is still
   * the only thing to try. The first success wins; if every hop fails, the last
   * error is thrown carrying the chain it walked.
   *
   * @param {Array<{provider: string, model?: string|null}>} [args.fallbacks]
   *        null/absent model means the fallback provider's own default model.
   */
  async function runStructuredCall(args) {
    const {
      provider, model, fallbacks = [], meta,
      // The whole call, across every retry AND every failover hop. Per-attempt
      // timeouts alone let five attempts add up to 20 minutes for one candidate,
      // and a fresh budget per hop would multiply it again. Each attempt is
      // clamped to what is left, so no call outlives this.
      callBudgetMs = Number(process.env.AI_CALL_BUDGET_MS) || 360000,
    } = args;
    // Public demo only: refused here, before the breaker or a provider is touched.
    aiGate.assertEnabled(provider);
    const callStartedAt = Date.now();
    const hops = [{ provider, model }, ...(Array.isArray(fallbacks) ? fallbacks : [])]
      .filter((h) => h && h.provider);
    // tryAcquireTrial, not isOpen, and one pass over hops rather than two: a
    // provider whose window just elapsed grants the trial to exactly one
    // caller, and that caller must be whichever one actually asks first. A
    // pure isOpen read (or reading it once per filter) would let every hop in
    // the chain observe it, including a fallback that ends up sorted in here
    // but is never actually invoked because an earlier hop already
    // succeeded — spending the trial on a hop nobody called.
    const available = [];
    const stillOpen = [];
    for (const h of hops) (breaker.tryAcquireTrial(h.provider) ? available : stillOpen).push(h);
    const ordered = [...available, ...stillOpen];

    let lastErr = null;
    const walked = [];
    for (let i = 0; i < ordered.length; i += 1) {
      const hop = ordered[i];
      walked.push(hop.provider);
      try {
        const result = await runOnProvider({ ...args, provider: hop.provider, model: hop.model, callBudgetMs, callStartedAt });
        breaker.recordSuccess(hop.provider);
        return i === 0 && hop.provider === provider ? result : { ...result, failedOver: true, chain: walked };
      } catch (err) {
        // The demo's own refusal says nothing about the provider.
        if (isDemoError(err)) throw err;
        lastErr = err;
        breaker.recordFailure(hop.provider);
        // A spent budget ends the chain here: the next hop could not make an
        // attempt, and charging its breaker for this hop's time would be wrong.
        const hasBudgetLeft = callBudgetMs - (Date.now() - callStartedAt) > TIMER_SLACK_MS;
        const canFailOver = FAILOVER_CODES.has(err && err.code) && i < ordered.length - 1 && hasBudgetLeft;
        if (!canFailOver) break;
        // The failed hop goes on the usage log like any other call, so a day of
        // silent failovers is visible in the same table as the spend.
        usageLogger({
          callType: args.callType, provider: hop.provider, model: hop.model || null,
          latencyMs: 0, usage: null, reasoningTokens: 0,
          meta: { ...(meta || {}), outcome: 'failover', error: String(err.message || '').slice(0, 200) },
        });
      }
    }
    if (lastErr && walked.length > 1) {
      lastErr.message = `${lastErr.message} (failover chain: ${walked.join(' → ')})`;
      lastErr.chain = walked;
    }
    throw lastErr;
  }

  async function runOnProvider({
    callType,
    system,
    prompt,
    meta,
    provider,
    model: requestedModel,
    temperature = 0,
    // Deliberately undefined by default. Whether reasoning gets turned off is a
    // property of the CALL TYPE (modelPolicy.js CALL_REASONING_EFFORT), not of this
    // function — leave it alone unless a caller explicitly resolved a value.
    // Follows the same pattern as response_format below: sent only when set AND the
    // provider declares supportsReasoningEffort, because an unknown key on the
    // request body is a 400 on the whole call, not a no-op.
    reasoningEffort,
    // Deliberately undefined rather than a number. The right output budget is a
    // property of the PROVIDER, not of this function — DeepSeek needs 16000 on the
    // heaviest call and Kimi needs 8000 — and a hardcoded default here would
    // silently override that for every caller. Resolved against the provider
    // below; an explicit argument still wins.
    maxTokens,
    // 4 retries with overloadBackoffMs spans roughly 2s+4s+8s+16s ≈ 30s of waiting,
    // which is what it takes to ride out a transient provider-capacity spike rather
    // than failing a whole screening run over one busy moment.
    maxRetries = 4,
    // Generous, because a reasoning model on a long prompt legitimately takes a
    // while — but finite, so a stalled connection fails and retries instead of
    // hanging the run. 120s is measured to be too tight for CANDIDATE_SCORE on
    // deepseek-v4-pro with reasoning on, the heaviest call in the pipeline (full
    // rubric_dsl JSON, one field_matches entry per rule, evidence cards, the whole
    // resume), and pro-with-reasoning took 187s on RUBRIC_BUILD.
    timeoutMs = Number(process.env.AI_REQUEST_TIMEOUT_MS) || 240000,
    // The call's budget and when the call began, both set once by
    // runStructuredCall so that one budget spans every retry and every hop.
    callBudgetMs,
    callStartedAt,
  }) {
    const providerConfig = resolveProvider(provider);
    // A fallback hop may name only the provider; its config's default model
    // stands in. The primary always arrives with a model from modelPolicy.
    const model = requestedModel || providerConfig.defaultModel || null;
    if (!model) {
      throw new ScreeningModelError(`${callType}: no model named for provider ${provider} and it declares no default.`, {
        code: 'NO_MODEL', callType, provider, model: null,
      });
    }
    const client = clientFor(providerConfig);
    const messages = [
      { role: 'system', content: system },
      { role: 'user', content: prompt },
    ];
    const quirks = resolveModelQuirks(provider, model);
    const effectiveTemperature = quirks.fixedTemperature ?? temperature;

    // Budget, then ceiling — in that order.
    //
    // The BUDGET is what the model needs to finish (provider-specific; 8000 is only
    // the fallback for a provider that declares nothing). The CEILING is what the
    // provider refuses to exceed. Clamping to the ceiling rather than letting the
    // provider reject the request is what makes a tier-capped provider usable at
    // all: such a provider 400s the whole call if max_tokens exceeds its
    // subscription-tier limit, so an unclamped budget sized for another provider
    // fails every call outright rather than merely returning a shorter answer.
    // No wired provider declares a ceiling today; it arrives via <PROVIDER>_MAX_TOKENS.
    // Truncation is still surfaced honestly below via finish_reason === 'length'.
    const requestedMaxTokens = maxTokens ?? providerConfig.defaultMaxTokens ?? 8000;
    const effectiveMaxTokens = providerConfig.maxTokensCeiling
      ? Math.min(requestedMaxTokens, providerConfig.maxTokensCeiling)
      : requestedMaxTokens;

    const start = Date.now();
    const maxAttempts = maxRetries + 1;
    const budgetLeftMs = () => callBudgetMs - (Date.now() - callStartedAt);
    const budgetExhausted = (attemptsMade) => new ScreeningModelError(
      `${callType}: gave up after ${Math.round((Date.now() - callStartedAt) / 1000)}s across ${attemptsMade} attempt(s).`,
      { code: 'BUDGET_EXHAUSTED', callType, provider, model }
    );
    // A backoff is never slept past the budget: the attempt after it could not
    // start anyway, so the loop's budget check ends the call at the budget.
    const backoff = (ms) => sleep(Math.max(0, Math.min(ms, budgetLeftMs())));

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const attemptBudgetMs = budgetLeftMs();
      if (attemptBudgetMs <= TIMER_SLACK_MS) throw budgetExhausted(attempt - 1);
      // No attempt outlives the budget, the grace below included: without this
      // clamp a stalled attempt started just inside the budget would run its full
      // timeoutMs + 1000 past it.
      const attemptTimeoutMs = Math.min(timeoutMs, attemptBudgetMs);
      let response;
      const attemptStart = Date.now();
      try {
        // The extra 1000 lets the client's own AbortController fire first when
        // it works; the race is the backstop for a body that stalls past it.
        let deadline;
        const backstopMs = Math.min(attemptTimeoutMs + 1000, attemptBudgetMs);
        response = await aiGate.run({ provider, model, promptChars: String(system || '').length + String(prompt || '').length, maxTokens: effectiveMaxTokens }, () => Promise.race([
          client.chatCompletion({
            model,
            messages,
            temperature: effectiveTemperature,
            max_tokens: effectiveMaxTokens,
            // Every call this gateway makes is a structured call — the name says so,
            // and extractJson below exists purely to recover from providers that
            // cannot promise JSON. Where the provider CAN promise it, ask: it turns a
            // recoverable-if-we-are-lucky parse into a guarantee.
            response_format: providerConfig.supportsJsonMode ? { type: 'json_object' } : undefined,
            // Same "no key at all unless supported" rule as response_format above.
            // reasoningEffort undefined (the common case: JD_ANALYSIS/RUBRIC_BUILD
            // leave reasoning on) or a provider that never declared support both
            // resolve to sending nothing.
            reasoning_effort: reasoningEffort && providerConfig.supportsReasoningEffort ? reasoningEffort : undefined,
            timeoutMs: attemptTimeoutMs,
          }),
          new Promise((_, reject) => { deadline = setTimeout(() => reject(Object.assign(new Error(`request exceeded the ${attemptTimeoutMs}ms timeout`), { code: 'TIMEOUT' })), backstopMs); }),
        ]).finally(() => clearTimeout(deadline)));
      } catch (err) {
        if (isDemoError(err)) throw err;
        // Every failed attempt gets a row, not only the one that finally succeeds
        // or gives up: a call can succeed on attempt 5 after 51 minutes, and
        // attempts 1-4 must not leave nothing behind.
        const timedOut = Boolean(err && err.code === 'TIMEOUT');
        usageLogger({ callType, provider, model, latencyMs: Date.now() - attemptStart, usage: null, reasoningTokens: 0,
          meta: { ...(meta || {}), outcome: timedOut ? 'timeout' : 'network_error', attempt } });
        if (attempt >= maxAttempts) {
          throw new ScreeningModelError(`Network error calling ${provider}/${model}: ${err.message}`, {
            code: timedOut ? 'TIMEOUT' : 'NETWORK_ERROR',
            callType,
            provider,
            model,
            cause: err,
          });
        }
        await backoff(jitteredBackoffMs(attempt));
        continue;
      }

      if (!response.ok) {
        const status = response.status;
        // Billing is read from the body as well as the status: a suspended Kimi
        // account answers 429 "insufficient balance", which the status alone makes
        // look like a rate limit worth four more attempts.
        // isBillingRefusal reads the error code and message, not the whole body.
        const bodyText = JSON.stringify(response.body || {});
        const isBilling = isBillingRefusal(status, response.body);
        // A refusal body that reports usage is tokens the provider may bill for,
        // so the row carries them. Most refusals report none: null.
        const refusedUsage = response.body && typeof response.body.usage === 'object' ? response.body.usage : null;
        usageLogger({ callType, provider, model, latencyMs: Date.now() - attemptStart, usage: refusedUsage,
          reasoningTokens: refusedUsage?.completion_tokens_details?.reasoning_tokens || 0,
          meta: { ...(meta || {}), outcome: isBilling ? 'billing' : `http_${status}`, attempt } });
        // The start of the body rides on the error so a misclassified refusal can
        // be diagnosed from the error alone.
        if (isBilling) throw new ScreeningModelError(`${callType}: ${provider} refused for billing (${status}): ${bodyText.slice(0, 200)}`, { code: 'BILLING', callType, provider, model, status });

        const isAuth = status === 401 || status === 403;
        const isRetryable = status === 429 || status >= 500;
        const err = new ScreeningModelError(
          `${callType} call to ${provider}/${model} responded ${status}: ${bodyText.slice(0, 500)}`,
          { code: 'HTTP_ERROR', callType, provider, model }
        );

        if (isAuth) throw err; // never retry auth errors
        if (isRetryable && attempt < maxAttempts) {
          await backoff(overloadBackoffMs(attempt));
          continue;
        }
        throw err;
      }

      warnOnUnexpectedServedModel(provider, model, response.body?.model);

      const choice = response.body?.choices?.[0];
      const finishReason = choice?.finish_reason;
      const content = choice?.message?.content;
      const usage = response.body?.usage;
      const latencyMs = Date.now() - start;
      // Not every provider reports this (only Kimi/DeepSeek-style reasoning models
      // do); default to 0 so callers never have to guard against undefined.
      const reasoningTokens = usage?.completion_tokens_details?.reasoning_tokens || 0;

      // ── COUNT THE SPEND BEFORE DECIDING WHETHER THE ANSWER IS USABLE ─────────
      //
      // The provider charges for tokens it generated, not for tokens we could use.
      // A response that is about to be rejected — truncated output, reasoning that
      // ate the whole budget, unparseable JSON — is still billed, and so is every
      // attempt that gets retried. A usage table that only counted successes would
      // under-report the bill and hide the runs that are expensive precisely
      // BECAUSE they keep failing.
      //
      // Logged once per attempt, tagged with what became of it.
      let outcome = 'ok';
      if (finishReason === 'length') outcome = 'truncated';
      else if ((!content || !content.trim()) && reasoningTokens > 0) outcome = 'reasoning_exhausted';
      else if (extractJson(content) === undefined) outcome = 'invalid_json';

      usageLogger({
        callType, provider, model, latencyMs, usage, reasoningTokens,
        meta: { ...(meta || {}), outcome, attempt },
      });

      if (finishReason === 'length') {
        throw new ScreeningModelError(
          `${callType} truncated: ${provider}/${model} hit the ${effectiveMaxTokens}-token cap before finishing (trap #10 — never inherit the provider default, and never treat this as malformed JSON).`,
          { code: 'TRUNCATED', callType, provider, model }
        );
      }

      // A distinct, quieter failure than TRUNCATED: finish_reason is 'stop' (the
      // model thinks it's done) but reasoning consumed the whole completion budget
      // and left nothing for the actual answer. Measured live against
      // deepseek-v4-flash: max_tokens 2000, completion_tokens 2000, reasoning_tokens
      // 2000, content 0 characters. Without this check that falls through to
      // extractJson returning undefined and gets reported as generic INVALID_JSON,
      // which sends whoever is debugging it looking for a JSON-formatting problem
      // instead of the real cause. Must run before extractJson.
      if ((!content || !content.trim()) && reasoningTokens > 0) {
        throw new ScreeningModelError(
          `${callType}: ${provider}/${model} spent ${reasoningTokens} of ${effectiveMaxTokens} completion tokens reasoning and returned no content. Raise max_tokens so the budget covers reasoning + output, not just output.`,
          { code: 'REASONING_EXHAUSTED_BUDGET', callType, provider, model }
        );
      }

      const data = extractJson(content);
      if (data === undefined) {
        // One retry. A structured call that came back as prose is a generation
        // slip, not a request problem: the next attempt usually returns JSON, and
        // without a retry a single slip would cost a whole scored candidate.
        // Exactly one, because the same prompt producing prose twice is a real
        // fault the caller should see, not something to hammer on.
        if (attempt === 1 && maxAttempts > 1) {
          await backoff(jitteredBackoffMs(attempt));
          continue;
        }
        throw new ScreeningModelError(`${callType}: could not extract JSON from ${provider}/${model} response.`, {
          code: 'INVALID_JSON',
          callType,
          provider,
          model,
        });
      }

      // Already logged above, before the validity checks — see the note there.
      return { data, model, provider, latencyMs, usage, reasoningTokens };
    }

    // Unreachable — the loop always throws or returns — but keeps the function's
    // control flow explicit rather than relying on fallthrough.
    throw new ScreeningModelError(`${callType}: exhausted retries calling ${provider}/${model}.`, {
      code: 'NETWORK_ERROR',
      callType,
      provider,
      model,
    });
  }

  return { runStructuredCall };
}

module.exports = { createAiGateway, extractJson, createDefaultHttpClient };
