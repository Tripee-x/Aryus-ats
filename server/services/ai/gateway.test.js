const test = require('node:test');
const assert = require('node:assert/strict');
const { createAiGateway, extractJson, createDefaultHttpClient } = require('./gateway');

const FAKE_PROVIDER_CONFIG = { provider: 'fake', baseUrl: 'https://fake.test', apiKey: 'k' };

function gatewayWithClient(chatCompletionImpl) {
  const calls = [];
  const gateway = createAiGateway({
    resolveProvider: () => FAKE_PROVIDER_CONFIG,
    clientFactory: () => ({
      chatCompletion: async (args) => {
        calls.push(args);
        return chatCompletionImpl(calls.length);
      },
    }),
    sleep: async () => {}, // no real delay in tests
    usageLogger: () => {},
  });
  return { gateway, calls };
}

function okResponse(content, extra = {}) {
  return {
    status: 200,
    ok: true,
    body: { choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 }, ...extra },
  };
}

test('extractJson: direct parse', () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
});

test('extractJson: fenced block', () => {
  assert.deepEqual(extractJson('here you go:\n```json\n{"a":1}\n```\nthanks'), { a: 1 });
});

test('extractJson: widest bracket span survives leading/trailing prose', () => {
  assert.deepEqual(extractJson('Sure! {"a":1,"b":{"c":2}} — done.'), { a: 1, b: { c: 2 } });
});

test('extractJson: unparseable content returns undefined, never throws', () => {
  assert.equal(extractJson('no json here'), undefined);
  assert.equal(extractJson(''), undefined);
  assert.equal(extractJson(null), undefined);
});

test('runStructuredCall returns data, model, provider, latency, usage on success', async () => {
  const { gateway } = gatewayWithClient(() => okResponse('{"role":"backend engineer"}'));
  const result = await gateway.runStructuredCall({
    callType: 'JD_ANALYSIS',
    system: 'sys',
    prompt: 'p',
    provider: 'kimi',
    model: 'moonshot-v1-auto',
  });

  assert.deepEqual(result.data, { role: 'backend engineer' });
  assert.equal(result.provider, 'kimi');
  assert.equal(result.model, 'moonshot-v1-auto');
  assert.equal(typeof result.latencyMs, 'number');
  assert.ok(result.usage);
});

test('finish_reason length throws a distinct TRUNCATED error naming call/model/cap, not a JSON parse error', async () => {
  const { gateway } = gatewayWithClient(() => ({
    status: 200,
    ok: true,
    body: { choices: [{ message: { content: '{"incomple' }, finish_reason: 'length' }], usage: {} },
  }));

  await assert.rejects(
    () => gateway.runStructuredCall({ callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'kimi', model: 'm', maxTokens: 4000 }),
    (err) => {
      assert.equal(err.name, 'ScreeningModelError');
      assert.equal(err.code, 'TRUNCATED');
      assert.match(err.message, /CANDIDATE_SCORE/);
      assert.match(err.message, /4000/);
      return true;
    }
  );
});

test('unparseable model output throws INVALID_JSON, never a fabricated default', async () => {
  const { gateway } = gatewayWithClient(() => okResponse('I refuse to output JSON today.'));

  await assert.rejects(
    () => gateway.runStructuredCall({ callType: 'RESUME_LENS', system: 's', prompt: 'p', provider: 'kimi', model: 'm' }),
    (err) => {
      assert.equal(err.code, 'INVALID_JSON');
      return true;
    }
  );
});

test('unparseable output is retried once before INVALID_JSON is thrown', async () => {
  // A structured call can occasionally come back as prose with no JSON, and the next
  // call returns JSON. A single retry is cheap next to losing a scored candidate.
  const { gateway, calls } = gatewayWithClient((n) => (n === 1
    ? okResponse('Here is my analysis, in prose, sorry.')
    : okResponse('{"ok":true}')));
  const result = await gateway.runStructuredCall({ callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'kimi', model: 'm' });
  assert.deepEqual(result.data, { ok: true });
  assert.equal(calls.length, 2);
});

test('unparseable output twice in a row still throws INVALID_JSON — one retry, not a loop', async () => {
  const { gateway, calls } = gatewayWithClient(() => okResponse('still prose'));
  await assert.rejects(
    () => gateway.runStructuredCall({ callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'kimi', model: 'm' }),
    (err) => err.code === 'INVALID_JSON'
  );
  assert.equal(calls.length, 2);
});

test('a billing/auth error (401/402/403) throws immediately without retrying', async () => {
  let attempts = 0;
  const { gateway } = gatewayWithClient(() => {
    attempts++;
    return { status: 401, ok: false, body: { error: 'unauthorized' } };
  });

  await assert.rejects(
    () => gateway.runStructuredCall({ callType: 'JD_ANALYSIS', system: 's', prompt: 'p', provider: 'kimi', model: 'm', maxRetries: 3 }),
    (err) => {
      assert.equal(err.code, 'HTTP_ERROR');
      return true;
    }
  );
  assert.equal(attempts, 1, 'billing/auth errors must never be retried');
});

test('a 429 is retried with backoff and succeeds on a later attempt', async () => {
  const { gateway, calls } = gatewayWithClient((callNumber) => {
    if (callNumber < 3) return { status: 429, ok: false, body: { error: 'rate limited' } };
    return okResponse('{"ok":true}');
  });

  const result = await gateway.runStructuredCall({
    callType: 'JD_ANALYSIS',
    system: 's',
    prompt: 'p',
    provider: 'kimi',
    model: 'm',
    maxRetries: 3,
  });

  assert.deepEqual(result.data, { ok: true });
  assert.equal(calls.length, 3);
});

test('a rate limit that never recovers throws after exhausting retries', async () => {
  const { gateway } = gatewayWithClient(() => ({ status: 429, ok: false, body: {} }));

  await assert.rejects(
    () => gateway.runStructuredCall({ callType: 'JD_ANALYSIS', system: 's', prompt: 'p', provider: 'kimi', model: 'm', maxRetries: 2 }),
    (err) => {
      assert.equal(err.code, 'HTTP_ERROR');
      return true;
    }
  );
});

test('a transport-level network error is retried then thrown as NETWORK_ERROR', async () => {
  let calls = 0;
  const gateway = createAiGateway({
    resolveProvider: () => FAKE_PROVIDER_CONFIG,
    clientFactory: () => ({
      chatCompletion: async () => {
        calls++;
        throw new Error('ECONNRESET');
      },
    }),
    sleep: async () => {},
    usageLogger: () => {},
  });

  await assert.rejects(
    () => gateway.runStructuredCall({ callType: 'JD_ANALYSIS', system: 's', prompt: 'p', provider: 'kimi', model: 'm', maxRetries: 2 }),
    (err) => {
      assert.equal(err.code, 'NETWORK_ERROR');
      return true;
    }
  );
  assert.equal(calls, 3); // 1 initial + 2 retries
});

test('a model-level fixed-temperature quirk overrides the requested temperature', async () => {
  let sentTemperature;
  const gateway = createAiGateway({
    resolveProvider: () => FAKE_PROVIDER_CONFIG,
    resolveModelQuirks: () => ({ fixedTemperature: 1 }),
    clientFactory: () => ({
      chatCompletion: async (args) => {
        sentTemperature = args.temperature;
        return okResponse('{"ok":true}');
      },
    }),
    sleep: async () => {},
    usageLogger: () => {},
  });

  await gateway.runStructuredCall({ callType: 'JD_ANALYSIS', system: 's', prompt: 'p', provider: 'kimi', model: 'kimi-k2.6', temperature: 0 });
  assert.equal(sentTemperature, 1, 'quirk must win over the caller-requested temperature');
});

test('a timeout budget is passed to the HTTP client on every call', async () => {
  let receivedTimeout;
  const gateway = createAiGateway({
    resolveProvider: () => FAKE_PROVIDER_CONFIG,
    clientFactory: () => ({
      chatCompletion: async (args) => {
        receivedTimeout = args.timeoutMs;
        return okResponse('{"ok":true}');
      },
    }),
    sleep: async () => {},
    usageLogger: () => {},
  });

  await gateway.runStructuredCall({ callType: 'JD_ANALYSIS', system: 's', prompt: 'p', provider: 'kimi', model: 'm', timeoutMs: 45000 });
  assert.equal(receivedTimeout, 45000, 'an unbounded request would hang a screening run forever');
});

test('a stalled request that aborts is retried like any transport failure', async () => {
  let calls = 0;
  const gateway = createAiGateway({
    resolveProvider: () => FAKE_PROVIDER_CONFIG,
    clientFactory: () => ({
      chatCompletion: async () => {
        calls++;
        if (calls < 2) throw new Error('request exceeded the 1000ms timeout');
        return okResponse('{"recovered":true}');
      },
    }),
    sleep: async () => {},
    usageLogger: () => {},
  });

  const result = await gateway.runStructuredCall({ callType: 'JD_ANALYSIS', system: 's', prompt: 'p', provider: 'kimi', model: 'm' });
  assert.deepEqual(result.data, { recovered: true });
  assert.equal(calls, 2);
});

test('one client is constructed per provider, not per call', async () => {
  let constructions = 0;
  const gateway = createAiGateway({
    resolveProvider: () => FAKE_PROVIDER_CONFIG,
    clientFactory: () => {
      constructions++;
      return { chatCompletion: async () => okResponse('{"ok":true}') };
    },
    sleep: async () => {},
    usageLogger: () => {},
  });

  await gateway.runStructuredCall({ callType: 'JD_ANALYSIS', system: 's', prompt: 'p', provider: 'kimi', model: 'm' });
  await gateway.runStructuredCall({ callType: 'RESUME_LENS', system: 's', prompt: 'p', provider: 'kimi', model: 'm' });

  assert.equal(constructions, 1);
});

test('a provider max-token ceiling clamps the request instead of letting it 400', async () => {
  let sentMaxTokens;
  const gateway = createAiGateway({
    // Some OpenAI-compatible providers reject the ENTIRE request when max_tokens
    // exceeds their subscription tier's ceiling, so an unclamped budget sized for
    // another provider fails every single call rather than merely producing a
    // shorter answer. No provider in PROVIDER_DEFAULTS declares a ceiling today —
    // it arrives via <PROVIDER>_MAX_TOKENS — which is exactly why the clamp needs
    // a test that does not depend on one being wired.
    resolveProvider: () => ({ ...FAKE_PROVIDER_CONFIG, maxTokensCeiling: 4096 }),
    clientFactory: () => ({
      chatCompletion: async (args) => {
        sentMaxTokens = args.max_tokens;
        return okResponse('{"ok":true}');
      },
    }),
    sleep: async () => {},
    usageLogger: () => {},
  });

  await gateway.runStructuredCall({ callType: 'RESUME_LENS', system: 's', prompt: 'p', provider: 'tier-capped', model: 'capped-model', maxTokens: 16000 });
  assert.equal(sentMaxTokens, 4096);
});

test('a provider with no ceiling gets the full requested budget', async () => {
  let sentMaxTokens;
  const gateway = createAiGateway({
    resolveProvider: () => ({ ...FAKE_PROVIDER_CONFIG, maxTokensCeiling: null }),
    clientFactory: () => ({
      chatCompletion: async (args) => {
        sentMaxTokens = args.max_tokens;
        return okResponse('{"ok":true}');
      },
    }),
    sleep: async () => {},
    usageLogger: () => {},
  });

  await gateway.runStructuredCall({ callType: 'JD_ANALYSIS', system: 's', prompt: 'p', provider: 'kimi', model: 'm', maxTokens: 16000 });
  assert.equal(sentMaxTokens, 16000);
});

// ── Provider-driven output budget + JSON mode ─────────────────────────────────

test('the output budget comes from the PROVIDER, not a hardcoded default', async () => {
  // DeepSeek's measured worst case on JD_ANALYSIS is 8725 output tokens, so a
  // hardcoded 8000 would truncate that mid-JSON. The budget belongs with the provider
  // that needs it, not with whichever caller happened to remember to pass one.
  let seen;
  const gateway = createAiGateway({
    usageLogger: () => {},
    sleep: async () => {},
    resolveProvider: () => ({
      provider: 'deepseek', baseUrl: 'x', apiKey: 'k',
      defaultMaxTokens: 16000, maxTokensCeiling: null, supportsJsonMode: true,
    }),
    clientFactory: () => ({
      async chatCompletion(args) {
        seen = args;
        return { status: 200, ok: true, body: { choices: [{ message: { content: '{"a":1}' }, finish_reason: 'stop' }], usage: {} } };
      },
    }),
  });

  await gateway.runStructuredCall({ callType: 'JD_ANALYSIS', system: 's', prompt: 'p', provider: 'deepseek', model: 'deepseek-v4-flash' });
  assert.equal(seen.max_tokens, 16000);
});

test('an explicit maxTokens argument still overrides the provider default', async () => {
  let seen;
  const gateway = createAiGateway({
    usageLogger: () => {}, sleep: async () => {},
    resolveProvider: () => ({ provider: 'deepseek', baseUrl: 'x', apiKey: 'k', defaultMaxTokens: 16000, maxTokensCeiling: null }),
    clientFactory: () => ({
      async chatCompletion(args) {
        seen = args;
        return { status: 200, ok: true, body: { choices: [{ message: { content: '{}' }, finish_reason: 'stop' }], usage: {} } };
      },
    }),
  });

  await gateway.runStructuredCall({ callType: 'X', system: 's', prompt: 'p', provider: 'deepseek', model: 'm', maxTokens: 4000 });
  assert.equal(seen.max_tokens, 4000);
});

test('a provider ceiling still clamps the provider default', async () => {
  // Ordering matters: budget first, then ceiling. A tier-capped provider 400s the
  // whole request if max_tokens exceeds its subscription tier.
  let seen;
  const gateway = createAiGateway({
    usageLogger: () => {}, sleep: async () => {},
    resolveProvider: () => ({ provider: 'tier-capped', baseUrl: 'x', apiKey: 'k', defaultMaxTokens: 16000, maxTokensCeiling: 4096 }),
    clientFactory: () => ({
      async chatCompletion(args) {
        seen = args;
        return { status: 200, ok: true, body: { choices: [{ message: { content: '{}' }, finish_reason: 'stop' }], usage: {} } };
      },
    }),
  });

  await gateway.runStructuredCall({ callType: 'X', system: 's', prompt: 'p', provider: 'tier-capped', model: 'm' });
  assert.equal(seen.max_tokens, 4096);
});

test('JSON mode is requested only from providers that declare support', async () => {
  // Sending response_format to a provider that does not understand it is a 400 on
  // the entire request, so an unsupporting provider must see no such key at all.
  const capture = (supportsJsonMode) => {
    let seen;
    const gateway = createAiGateway({
      usageLogger: () => {}, sleep: async () => {},
      resolveProvider: () => ({ provider: 'p', baseUrl: 'x', apiKey: 'k', supportsJsonMode, maxTokensCeiling: null }),
      clientFactory: () => ({
        async chatCompletion(args) {
          seen = args;
          return { status: 200, ok: true, body: { choices: [{ message: { content: '{}' }, finish_reason: 'stop' }], usage: {} } };
        },
      }),
    });
    return gateway.runStructuredCall({ callType: 'X', system: 's', prompt: 'p', provider: 'p', model: 'm' })
      .then(() => seen);
  };

  assert.deepEqual((await capture(true)).response_format, { type: 'json_object' });
  assert.equal((await capture(false)).response_format, undefined);
});

// ── Reasoning-token visibility + exhausted-budget guard ───────────────────────
//
// Measured against deepseek-v4-flash, max_tokens 2000: the response came back
// with completion_tokens_details.reasoning_tokens = 2000, completion_tokens =
// 2000, and message.content was 0 characters — the entire budget went to
// reasoning and nothing was left for the answer.

test('reasoning_tokens is extracted and passed to the usage logger when present', async () => {
  let loggedArgs;
  const gateway = createAiGateway({
    resolveProvider: () => FAKE_PROVIDER_CONFIG,
    clientFactory: () => ({
      chatCompletion: async () =>
        okResponse('{"ok":true}', {
          usage: { prompt_tokens: 10, completion_tokens: 500, completion_tokens_details: { reasoning_tokens: 300 } },
        }),
    }),
    sleep: async () => {},
    usageLogger: (args) => {
      loggedArgs = args;
    },
  });

  const result = await gateway.runStructuredCall({ callType: 'JD_ANALYSIS', system: 's', prompt: 'p', provider: 'kimi', model: 'm' });

  assert.equal(loggedArgs.reasoningTokens, 300);
  assert.equal(result.reasoningTokens, 300);
  assert.ok(result.usage, 'existing usage object must still be returned unchanged');
});

test('reasoning_tokens defaults to 0 when the provider omits completion_tokens_details', async () => {
  let loggedArgs;
  const gateway = createAiGateway({
    resolveProvider: () => FAKE_PROVIDER_CONFIG,
    clientFactory: () => ({ chatCompletion: async () => okResponse('{"ok":true}') }),
    sleep: async () => {},
    usageLogger: (args) => {
      loggedArgs = args;
    },
  });

  const result = await gateway.runStructuredCall({ callType: 'JD_ANALYSIS', system: 's', prompt: 'p', provider: 'kimi', model: 'm' });

  assert.equal(loggedArgs.reasoningTokens, 0);
  assert.equal(result.reasoningTokens, 0);
});

test('empty content with reasoning_tokens > 0 throws REASONING_EXHAUSTED_BUDGET naming the token numbers', async () => {
  const gateway = createAiGateway({
    resolveProvider: () => FAKE_PROVIDER_CONFIG,
    clientFactory: () => ({
      chatCompletion: async () => ({
        status: 200,
        ok: true,
        body: {
          choices: [{ message: { content: '', reasoning_content: 'thinking forever...' }, finish_reason: 'stop' }],
          // Distinct numbers for reasoning spend vs. the overall budget so the
          // assertions below can confirm the message names each one individually,
          // not just a single shared value.
          usage: { prompt_tokens: 50, completion_tokens: 2500, completion_tokens_details: { reasoning_tokens: 2500 } },
        },
      }),
    }),
    sleep: async () => {},
    usageLogger: () => {},
  });

  await assert.rejects(
    () =>
      gateway.runStructuredCall({
        callType: 'CANDIDATE_SCORE',
        system: 's',
        prompt: 'p',
        provider: 'deepseek',
        model: 'deepseek-v4-flash',
        maxTokens: 3000,
      }),
    (err) => {
      assert.equal(err.name, 'ScreeningModelError');
      assert.equal(err.code, 'REASONING_EXHAUSTED_BUDGET');
      assert.match(err.message, /2500/); // reasoning tokens spent
      assert.match(err.message, /3000/); // completion budget (max_tokens)
      assert.match(err.message, /max_tokens/i);
      return true;
    }
  );
});

test('empty content without reasoning tokens still produces the pre-existing INVALID_JSON error', async () => {
  const gateway = createAiGateway({
    resolveProvider: () => FAKE_PROVIDER_CONFIG,
    clientFactory: () => ({
      chatCompletion: async () => okResponse(''),
    }),
    sleep: async () => {},
    usageLogger: () => {},
  });

  await assert.rejects(
    () => gateway.runStructuredCall({ callType: 'RESUME_LENS', system: 's', prompt: 'p', provider: 'kimi', model: 'm' }),
    (err) => {
      assert.equal(err.code, 'INVALID_JSON');
      return true;
    }
  );
});

// ── Reasoning effort control (latency knob, gated on provider support) ────────
//
// Measured live against deepseek-v4-flash: reasoning_effort:"none" cuts latency
// ~6.5x (10.5s -> 1.6s) for comparable content. gateway.js must follow the exact
// same "omit the key entirely unless supported" rule as response_format, because
// an unknown field on the request body is a 400 on the whole call, not a no-op.

test('reasoning_effort is sent when the value is set and the provider supports it', async () => {
  let seen;
  const gateway = createAiGateway({
    usageLogger: () => {}, sleep: async () => {},
    resolveProvider: () => ({ provider: 'deepseek', baseUrl: 'x', apiKey: 'k', supportsReasoningEffort: true, maxTokensCeiling: null }),
    clientFactory: () => ({
      async chatCompletion(args) {
        seen = args;
        return { status: 200, ok: true, body: { choices: [{ message: { content: '{}' }, finish_reason: 'stop' }], usage: {} } };
      },
    }),
  });

  await gateway.runStructuredCall({ callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'deepseek', model: 'deepseek-v4-flash', reasoningEffort: 'none' });
  assert.equal(seen.reasoning_effort, 'none');
});

test('reasoning_effort is absent when the provider does not support it, even with a value set', async () => {
  let seen;
  const gateway = createAiGateway({
    usageLogger: () => {}, sleep: async () => {},
    resolveProvider: () => ({ provider: 'kimi', baseUrl: 'x', apiKey: 'k', supportsReasoningEffort: false, maxTokensCeiling: null }),
    clientFactory: () => ({
      async chatCompletion(args) {
        seen = args;
        return { status: 200, ok: true, body: { choices: [{ message: { content: '{}' }, finish_reason: 'stop' }], usage: {} } };
      },
    }),
  });

  await gateway.runStructuredCall({ callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'kimi', model: 'm', reasoningEffort: 'none' });
  assert.equal(seen.reasoning_effort, undefined, 'an unsupported provider must see no such key at all — sending it is a 400 on the whole request');
});

test('reasoning_effort is absent when the value is undefined, even on a supporting provider', async () => {
  let seen;
  const gateway = createAiGateway({
    usageLogger: () => {}, sleep: async () => {},
    resolveProvider: () => ({ provider: 'deepseek', baseUrl: 'x', apiKey: 'k', supportsReasoningEffort: true, maxTokensCeiling: null }),
    clientFactory: () => ({
      async chatCompletion(args) {
        seen = args;
        return { status: 200, ok: true, body: { choices: [{ message: { content: '{}' }, finish_reason: 'stop' }], usage: {} } };
      },
    }),
  });

  // No reasoningEffort passed at all — this is the JD_ANALYSIS/RUBRIC_BUILD case,
  // where reasoning is deliberately left on.
  await gateway.runStructuredCall({ callType: 'JD_ANALYSIS', system: 's', prompt: 'p', provider: 'deepseek', model: 'deepseek-v4-pro' });
  assert.equal(seen.reasoning_effort, undefined);
});

test('a normal successful response is unaffected by the reasoning-token change', async () => {
  const { gateway } = gatewayWithClient(() => okResponse('{"role":"backend engineer"}'));
  const result = await gateway.runStructuredCall({
    callType: 'JD_ANALYSIS',
    system: 'sys',
    prompt: 'p',
    provider: 'kimi',
    model: 'moonshot-v1-auto',
  });

  assert.deepEqual(result.data, { role: 'backend engineer' });
  assert.equal(result.reasoningTokens, 0);
  assert.ok(result.usage);
});

// ── Failover across providers ────────────────────────────────────────────────

function gatewayWithProviders(impls, { breaker } = {}) {
  // impls: { providerName: (callNumber) => response | throws }
  const calls = [];
  const logs = [];
  const gateway = createAiGateway({
    resolveProvider: (name) => ({ provider: name, baseUrl: `https://${name}.test`, apiKey: 'k', defaultModel: `${name}-default` }),
    clientFactory: (cfg) => ({
      chatCompletion: async (args) => {
        calls.push({ provider: cfg.provider, model: args.model });
        return impls[cfg.provider](calls.filter((c) => c.provider === cfg.provider).length);
      },
    }),
    sleep: async () => {},
    usageLogger: (row) => logs.push(row),
    breaker,
  });
  return { gateway, calls, logs };
}

const httpError = (status) => ({ status, ok: false, body: { error: 'x' } });

test('a 503 from the primary after its retries fails over to the next provider in the chain', async () => {
  const { gateway, calls, logs } = gatewayWithProviders({
    deepseek: () => httpError(503),
    groq: () => okResponse('{"from":"groq"}'),
  });
  const result = await gateway.runStructuredCall({
    callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p',
    provider: 'deepseek', model: 'deepseek-v4-flash', maxRetries: 1,
    fallbacks: [{ provider: 'groq', model: null }],
  });
  assert.deepEqual(result.data, { from: 'groq' });
  assert.equal(result.provider, 'groq');
  assert.equal(result.model, 'groq-default', 'null model means the provider default');
  assert.equal(result.failedOver, true);
  assert.equal(calls.filter((c) => c.provider === 'deepseek').length, 2, 'primary got its retries first');
  assert.ok(logs.some((l) => l.provider === 'deepseek' && l.meta.outcome === 'failover'), 'the failed hop is on the usage log');
});

test('a network error fails over; a billing/auth error does too — a dead key is exactly when a fallback is wanted', async () => {
  const { gateway } = gatewayWithProviders({
    deepseek: () => { throw new Error('ECONNRESET'); },
    groq: () => httpError(401),
    kimi: () => okResponse('{"from":"kimi"}'),
  });
  const result = await gateway.runStructuredCall({
    callType: 'RESUME_LENS', system: 's', prompt: 'p', provider: 'deepseek', model: 'm', maxRetries: 0,
    fallbacks: [{ provider: 'groq', model: 'g' }, { provider: 'kimi', model: 'k' }],
  });
  assert.equal(result.provider, 'kimi');
});

test('a truncated or non-JSON answer is the model\'s problem, not the provider\'s — no failover', async () => {
  const { gateway, calls } = gatewayWithProviders({
    deepseek: () => okResponse('prose only'),
    groq: () => okResponse('{"from":"groq"}'),
  });
  await assert.rejects(
    () => gateway.runStructuredCall({
      callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'deepseek', model: 'm', maxRetries: 1,
      fallbacks: [{ provider: 'groq', model: null }],
    }),
    (err) => err.code === 'INVALID_JSON'
  );
  assert.equal(calls.some((c) => c.provider === 'groq'), false);
});

test('when every provider in the chain fails, the LAST error is thrown and it names the chain', async () => {
  const { gateway } = gatewayWithProviders({
    deepseek: () => httpError(500),
    groq: () => httpError(502),
  });
  await assert.rejects(
    () => gateway.runStructuredCall({
      callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'deepseek', model: 'm', maxRetries: 0,
      fallbacks: [{ provider: 'groq', model: null }],
    }),
    (err) => {
      assert.equal(err.code, 'HTTP_ERROR');
      assert.match(err.message, /groq/);
      assert.deepEqual(err.chain, ['deepseek', 'groq']);
      return true;
    }
  );
});

// ── Circuit breaker ──────────────────────────────────────────────────────────

test('after FAILURES_TO_OPEN consecutive failures a provider is tried LAST, not skipped; a success closes it', async () => {
  const { createCircuitBreaker } = require('./circuitBreaker');
  let now = 0;
  const breaker = createCircuitBreaker({ now: () => now, failuresToOpen: 2, openMs: 60000 });
  let deepseekOk = false;
  const { gateway, calls } = gatewayWithProviders({
    deepseek: () => (deepseekOk ? okResponse('{"from":"deepseek"}') : httpError(503)),
    groq: () => okResponse('{"from":"groq"}'),
  }, { breaker });
  const call = () => gateway.runStructuredCall({
    callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'deepseek', model: 'm', maxRetries: 0,
    fallbacks: [{ provider: 'groq', model: null }],
  });

  await call(); // deepseek fails (1), groq serves
  await call(); // deepseek fails (2) -> open, groq serves
  calls.length = 0;
  const third = await call(); // deepseek is open: groq goes first, deepseek not even tried
  assert.equal(third.provider, 'groq');
  assert.deepEqual(calls.map((c) => c.provider), ['groq']);

  // With NO fallback an open provider is still tried — the alternative is
  // refusing every call for a minute on the strength of two failures.
  calls.length = 0;
  deepseekOk = true;
  const alone = await gateway.runStructuredCall({ callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'deepseek', model: 'm', maxRetries: 0 });
  assert.equal(alone.provider, 'deepseek');
  assert.equal(breaker.isOpen('deepseek'), false, 'a success closes the circuit');
});

test('an open circuit closes by itself after openMs', () => {
  const { createCircuitBreaker } = require('./circuitBreaker');
  let now = 0;
  const breaker = createCircuitBreaker({ now: () => now, failuresToOpen: 3, openMs: 1000 });
  breaker.recordFailure('x'); breaker.recordFailure('x');
  assert.equal(breaker.isOpen('x'), false);
  breaker.recordFailure('x');
  assert.equal(breaker.isOpen('x'), true);
  now = 999;
  assert.equal(breaker.isOpen('x'), true);
  now = 1000;
  assert.equal(breaker.isOpen('x'), false, 'half-open: the next call may try it');
});

test('a provider serving a model other than the one requested is warned about once per pair', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { gateway } = gatewayWithClient(() => okResponse('{"a":1}', { model: 'renamed-model' }));
  const call = () => gateway.runStructuredCall({ callType: 'JD_ANALYSIS', system: 's', prompt: 'p', provider: 'served-check', model: 'requested-model' });

  await call();
  await call();

  assert.equal(warn.mock.callCount(), 1);
  assert.equal(
    warn.mock.calls[0].arguments[0],
    '[ai] served-check served renamed-model for requested-model; check config/modelPrices.json'
  );
});

test('no served-model warning for the requested model, a configured alias target, or no model in the body', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const served = ['deepseek-v4-flash', 'deepseek-flash', undefined];
  let i = 0;
  const { gateway } = gatewayWithClient(() => {
    const model = served[i++];
    return okResponse('{"a":1}', model ? { model } : {});
  });

  for (let n = 0; n < served.length; n += 1) {
    // deepseek-v4-flash is served as deepseek-flash, which config/modelPrices.json
    // aliases, so it is expected rather than a surprise.
    await gateway.runStructuredCall({ callType: 'JD_ANALYSIS', system: 's', prompt: 'p', provider: 'deepseek', model: 'deepseek-v4-flash' });
  }

  assert.equal(warn.mock.callCount(), 0);
});

// ── Deadlines, call budget, failed-attempt logging, billing ───────────────────
//
// Measured case behind these: one CANDIDATE_SCORE succeeded on attempt 5 after
// 3,079,733 ms against a 240 s timeout. Every failed attempt must leave a usage
// row, and a billing-suspended Kimi (429 "insufficient balance") must not be
// retried as if it were a rate limit.

test('a stalled attempt is abandoned at timeoutMs even if the client never settles', async () => {
  const logged = [];
  const gw = createAiGateway({ sleep: async () => {}, usageLogger: (x) => logged.push(x),
    clientFactory: () => ({ chatCompletion: () => new Promise(() => {}) }),
    resolveProvider: () => ({ provider: 'deepseek', baseUrl: 'x', apiKey: 'k', supportsJsonMode: true }) });
  const t0 = Date.now();
  await assert.rejects(gw.runStructuredCall({ callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'deepseek', model: 'm', timeoutMs: 50, maxRetries: 1 }));
  // Two attempts, each abandoned at timeoutMs + 1000 ms of grace: about 2.1 s.
  // Without the backstop this call would never return at all.
  assert.ok(Date.now() - t0 < 3000);
  assert.equal(logged.filter((l) => l.meta.outcome === 'timeout').length, 2);
});

test('insufficient balance is billing, never retried', async () => {
  let calls = 0;
  const gw = createAiGateway({ sleep: async () => {}, usageLogger: () => {},
    clientFactory: () => ({ chatCompletion: async () => { calls++; return { ok: false, status: 429, body: { error: { message: 'Your account is suspended due to insufficient balance' } } }; } }),
    resolveProvider: () => ({ provider: 'kimi', baseUrl: 'x', apiKey: 'k' }) });
  await assert.rejects(gw.runStructuredCall({ callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'kimi', model: 'm' }), (e) => e.code === 'BILLING');
  assert.equal(calls, 1);
});

test('every failed attempt is on the usage log, tagged with what became of it', async () => {
  const logged = [];
  let calls = 0;
  const gw = createAiGateway({ sleep: async () => {}, usageLogger: (x) => logged.push(x),
    resolveProvider: () => FAKE_PROVIDER_CONFIG,
    clientFactory: () => ({ chatCompletion: async () => {
      calls++;
      if (calls === 1) throw new Error('ECONNRESET');
      if (calls === 2) return httpError(503);
      return okResponse('{"ok":true}');
    } }) });
  await gw.runStructuredCall({ callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'kimi', model: 'm', meta: { jobId: 'j1' } });
  assert.deepEqual(logged.map((l) => [l.meta.outcome, l.meta.attempt]), [['network_error', 1], ['http_503', 2], ['ok', 3]]);
  assert.equal(logged[0].usage, null, 'a failed attempt reports no tokens rather than invented ones');
  assert.equal(logged[1].meta.jobId, 'j1', 'attribution survives on failed rows');
});

test('a call past its total budget stops retrying with BUDGET_EXHAUSTED', async () => {
  let calls = 0;
  const gw = createAiGateway({ sleep: async () => {}, usageLogger: () => {},
    resolveProvider: () => FAKE_PROVIDER_CONFIG,
    clientFactory: () => ({ chatCompletion: async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 30));
      return httpError(503);
    } }) });
  await assert.rejects(
    gw.runStructuredCall({ callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'kimi', model: 'm', maxRetries: 4, callBudgetMs: 10 }),
    (e) => {
      assert.equal(e.code, 'BUDGET_EXHAUSTED');
      assert.match(e.message, /across 1 attempt\(s\)/);
      return true;
    }
  );
  assert.equal(calls, 1, 'four retries were allowed; the budget stopped them');
});

test('billing and timeout are provider failures: each is thrown alone and fails over when a fallback exists', async () => {
  // A 402 (BILLING) and a timed-out attempt (TIMEOUT) must both fail over: a
  // provider out of balance is exactly when a fallback is wanted.
  // The budget is large so neither case can turn into BUDGET_EXHAUSTED on a slow runner.
  const primaries = {
    BILLING: () => ({ status: 402, ok: false, body: { error: { message: 'Insufficient Balance' } } }),
    TIMEOUT: () => { throw Object.assign(new Error('request exceeded the 10ms timeout'), { code: 'TIMEOUT' }); },
  };
  const args = { callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'deepseek', model: 'm', maxRetries: 2, callBudgetMs: 60000 };
  for (const [code, deepseek] of Object.entries(primaries)) {
    const alone = gatewayWithProviders({ deepseek });
    await assert.rejects(alone.gateway.runStructuredCall(args), (e) => e.code === code);
    if (code === 'BILLING') assert.equal(alone.calls.length, 1, 'billing is never retried on the same provider');

    const chained = gatewayWithProviders({ deepseek, groq: () => okResponse('{"from":"groq"}') });
    const result = await chained.gateway.runStructuredCall({ ...args, fallbacks: [{ provider: 'groq', model: null }] });
    assert.equal(result.provider, 'groq', `${code} must fail over`);
  }
});

test('a billing refusal carries its HTTP status and at most 200 characters of the provider body', async () => {
  const { gateway } = gatewayWithProviders({ deepseek: () => ({ status: 402, ok: false, body: { error: { message: 'Insufficient Balance' } } }) });
  await assert.rejects(
    gateway.runStructuredCall({ callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'deepseek', model: 'm' }),
    (e) => {
      assert.equal(e.code, 'BILLING');
      assert.equal(e.status, 402);
      assert.match(e.message, /Insufficient Balance/, 'a misclassified refusal must be diagnosable from the error alone');
      return true;
    }
  );

  const long = gatewayWithProviders({ deepseek: () => ({ status: 402, ok: false, body: { error: { message: 'x'.repeat(1000) } } }) });
  await assert.rejects(
    long.gateway.runStructuredCall({ callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'deepseek', model: 'm' }),
    (e) => e.code === 'BILLING' && e.message.includes('x'.repeat(150)) && !e.message.includes('x'.repeat(201))
  );
});

// Groq's routine TPM/TPD 429 (continuedev/continue#10920) ends with an upgrade
// link to /settings/billing. That is a rate limit to wait out, not a spent balance.
const GROQ_RATE_LIMIT_MESSAGE = 'Rate limit reached for model `llama-3.3-70b-versatile` in organization `org_01abc` service tier `on_demand` on tokens per minute (TPM): Limit 12000, Used 11234, Requested 2345. Please try again in 8.4s. Need more tokens? Upgrade to Dev Tier today at https://console.groq.com/settings/billing';

test('a Groq rate limit whose body links to /settings/billing is retried and ends as HTTP_ERROR, not BILLING', async () => {
  const bodies = {
    'with its error code': { error: { message: GROQ_RATE_LIMIT_MESSAGE, type: 'tokens', code: 'rate_limit_exceeded' } },
    // Same wording without a code: the link alone must not make it billing.
    'from its wording alone': { error: { message: GROQ_RATE_LIMIT_MESSAGE } },
  };
  for (const [label, body] of Object.entries(bodies)) {
    const { gateway, calls, logs } = gatewayWithProviders({ groq: () => ({ status: 429, ok: false, body }) });
    await assert.rejects(
      gateway.runStructuredCall({ callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'groq', model: 'm', maxRetries: 2 }),
      (e) => {
        assert.equal(e.code, 'HTTP_ERROR', label);
        return true;
      }
    );
    assert.equal(calls.length, 3, `${label}: a rate limit is retried`);
    assert.deepEqual(logs.map((l) => l.meta.outcome), ['http_429', 'http_429', 'http_429'], label);
  }
});

test('an OpenAI-style insufficient_quota 429 is billing from its error code: one call, BILLING', async () => {
  const { gateway, calls, logs } = gatewayWithProviders({
    openai: () => ({ status: 429, ok: false, body: { error: {
      message: 'You exceeded your current quota, please check your plan and billing details. For more information on this error, read the docs: https://platform.openai.com/docs/guides/error-codes/api-errors.',
      type: 'insufficient_quota', param: null, code: 'insufficient_quota',
    } } }),
  });
  await assert.rejects(
    gateway.runStructuredCall({ callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'openai', model: 'm', maxRetries: 3 }),
    (e) => e.code === 'BILLING' && e.status === 429 && /exceeded your current quota/.test(e.message)
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(logs.map((l) => l.meta.outcome), ['billing']);
});

test('billing words in a non-JSON 5xx page are not billing: only the provider error message is read', async () => {
  const { gateway, calls } = gatewayWithProviders({
    deepseek: () => ({ status: 503, ok: false, body: { raw: '<html><body><h1>Service suspended</h1><a href="/billing">billing status</a> quota exceeded</body></html>' } }),
  });
  await assert.rejects(
    gateway.runStructuredCall({ callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'deepseek', model: 'm', maxRetries: 2 }),
    (e) => e.code === 'HTTP_ERROR'
  );
  assert.equal(calls.length, 3);
});

test('callBudgetMs caps an attempt that would otherwise run its full timeoutMs', async () => {
  // A client that never settles is a stalled HTTP/2 body: its own abort
  // does not fire, so only the gateway's deadline can end the attempt.
  const logged = [];
  const sent = [];
  const gw = createAiGateway({ sleep: async () => {}, usageLogger: (x) => logged.push(x),
    resolveProvider: () => FAKE_PROVIDER_CONFIG,
    clientFactory: () => ({ chatCompletion: (args) => { sent.push(args.timeoutMs); return new Promise(() => {}); } }) });
  const t0 = Date.now();
  await assert.rejects(
    gw.runStructuredCall({ callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'kimi', model: 'm', timeoutMs: 60000, maxRetries: 4, callBudgetMs: 200 }),
    (e) => e.code === 'BUDGET_EXHAUSTED'
  );
  // Without the clamp this attempt runs 61 s. The 1 s backstop grace is not
  // added past the budget either, so the call ends well under 200 + 1000 ms.
  assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0}ms`);
  assert.equal(sent.length, 1);
  assert.ok(sent[0] > 0 && sent[0] <= 200, `the client was given ${sent[0]}ms, not the budget's remainder`);
  assert.deepEqual(logged.map((l) => l.meta.outcome), ['timeout']);
});

test('one budget spans every failover hop: a fallback gets what the primary left, not a fresh budget', async () => {
  // Clients that honour timeoutMs, as the default client's own abort does.
  const honoursTimeout = (args) => new Promise((_, reject) => setTimeout(
    () => reject(Object.assign(new Error(`request exceeded the ${args.timeoutMs}ms timeout`), { code: 'TIMEOUT' })), args.timeoutMs));
  const sent = [];
  const gateway = createAiGateway({ sleep: async () => {}, usageLogger: () => {},
    resolveProvider: (name) => ({ provider: name, baseUrl: 'x', apiKey: 'k' }),
    clientFactory: (cfg) => ({ chatCompletion: (args) => { sent.push([cfg.provider, args.timeoutMs]); return honoursTimeout(args); } }) });
  const t0 = Date.now();
  await assert.rejects(
    gateway.runStructuredCall({ callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'deepseek', model: 'm',
      timeoutMs: 300, maxRetries: 0, callBudgetMs: 500, fallbacks: [{ provider: 'groq', model: 'g' }] }),
    (e) => {
      // deepseek hit its own 300 ms timeout, a failover code; groq's only
      // attempt timed out at what was left of the one budget.
      assert.equal(e.code, 'TIMEOUT');
      assert.deepEqual(e.chain, ['deepseek', 'groq']);
      return true;
    }
  );
  assert.deepEqual(sent.map(([p]) => p), ['deepseek', 'groq']);
  assert.equal(sent[0][1], 300);
  assert.ok(sent[1][1] > 0 && sent[1][1] <= 200, `groq was given ${sent[1][1]}ms; a fresh budget would have given it 300`);
  assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0}ms`);
});

test('a spent budget is not failed over: the fallback is never called and never charged a failure', async () => {
  const { createCircuitBreaker } = require('./circuitBreaker');
  // With no retry left the last attempt's TIMEOUT is thrown; with retries left
  // the next attempt finds the budget spent. TIMEOUT is a failover code, so only
  // the spent budget keeps groq out.
  for (const [maxRetries, code] of [[0, 'TIMEOUT'], [2, 'BUDGET_EXHAUSTED']]) {
    const breaker = createCircuitBreaker({ failuresToOpen: 1 });
    const { gateway, calls, logs } = gatewayWithProviders({
      deepseek: () => new Promise(() => {}),
      groq: () => okResponse('{"from":"groq"}'),
    }, { breaker });
    await assert.rejects(
      gateway.runStructuredCall({ callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'deepseek', model: 'm',
        timeoutMs: 60000, maxRetries, callBudgetMs: 100, fallbacks: [{ provider: 'groq', model: null }] }),
      (e) => e.code === code
    );
    assert.equal(calls.some((c) => c.provider === 'groq'), false, `${code}: nothing was left for groq`);
    assert.equal(logs.some((l) => l.meta.outcome === 'failover'), false, `${code}: no failover row for a hop that never ran`);
    assert.equal(breaker.isOpen('groq'), false, `${code}: groq was not charged for deepseek's budget`);
  }
});

test('a backoff is never slept past the budget', async () => {
  const slept = [];
  const gw = createAiGateway({ sleep: async (ms) => { slept.push(ms); }, usageLogger: () => {},
    resolveProvider: () => FAKE_PROVIDER_CONFIG,
    clientFactory: () => ({ chatCompletion: async () => httpError(503) }) });
  await assert.rejects(
    gw.runStructuredCall({ callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'kimi', model: 'm', maxRetries: 3, callBudgetMs: 500 }),
    (e) => e.code === 'HTTP_ERROR'
  );
  // overloadBackoffMs starts at 2000 ms; a 500 ms budget cannot wait that out.
  assert.equal(slept.length, 3);
  assert.ok(slept.every((ms) => ms >= 0 && ms <= 500), `slept ${slept.join(', ')}ms`);
});

test('the default HTTP client\'s own abort is logged and thrown as TIMEOUT, before the backstop fires', async () => {
  const http = require('node:http');
  const server = http.createServer(() => {}); // accepts the request and never answers
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const logged = [];
  try {
    const gw = createAiGateway({ sleep: async () => {}, usageLogger: (x) => logged.push(x),
      resolveProvider: () => ({ provider: 'stall', baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: 'k' }) });
    const t0 = Date.now();
    await assert.rejects(
      gw.runStructuredCall({ callType: 'CANDIDATE_SCORE', system: 's', prompt: 'p', provider: 'stall', model: 'm', timeoutMs: 50, maxRetries: 1 }),
      (e) => e.code === 'TIMEOUT'
    );
    assert.ok(Date.now() - t0 < 1000, 'the client aborted at timeoutMs; the timeoutMs + 1000 race never had to');
    assert.deepEqual(logged.map((l) => l.meta.outcome), ['timeout', 'timeout']);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

// ─── The default client runs concurrent calls in parallel ───
// Global fetch (undici, HTTP/2 to the provider) runs concurrent calls one after
// another once warm. This server answers nothing until all N requests are in
// flight at once, so a client that queues them behind one another times out here
// instead of passing.
test('the default HTTP client keeps every concurrent call in flight at once, on warm connections too', async () => {
  const http = require('node:http');
  const N = 6;
  let waiting = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      waiting.push(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ echo: JSON.parse(raw).messages[0].content })); });
      if (waiting.length === N) { const release = waiting; waiting = []; release.forEach((send) => send()); }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const client = createDefaultHttpClient({ baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: 'k' });
    for (let round = 0; round < 2; round += 1) { // the second round reuses the kept-alive sockets
      const results = await Promise.all(Array.from({ length: N }, (_, i) => client.chatCompletion({
        model: 'm', messages: [{ role: 'user', content: `r${round}-${i}` }], temperature: 0, max_tokens: 5, timeoutMs: 2000,
      })));
      assert.deepEqual(results.map((r) => r.body.echo), Array.from({ length: N }, (_, i) => `r${round}-${i}`));
      assert.ok(results.every((r) => r.ok && r.status === 200));
    }
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('the default HTTP client returns a non-2xx status and a non-JSON body as data, not a throw', async () => {
  const http = require('node:http');
  const server = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(429, { 'content-type': 'text/plain' }); res.end('slow down'); }); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const client = createDefaultHttpClient({ baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: 'k' });
    const r = await client.chatCompletion({ model: 'm', messages: [], temperature: 0, max_tokens: 5, timeoutMs: 2000 });
    assert.deepEqual(r, { status: 429, ok: false, body: { raw: 'slow down' } });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('the default HTTP client turns a body that stalls part-way into TIMEOUT, not a short answer', async () => {
  const http = require('node:http');
  const server = http.createServer((req, res) => { req.resume(); res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"choices":'); }); // never ends
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const client = createDefaultHttpClient({ baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: 'k' });
    await assert.rejects(
      client.chatCompletion({ model: 'm', messages: [], temperature: 0, max_tokens: 5, timeoutMs: 80 }),
      (e) => e.code === 'TIMEOUT',
    );
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

// A failed attempt carries the provider's usage when it sent any. A non-2xx body
// with a usage block is tokens the provider may bill for; logging it as null
// would under-report exactly the runs that keep failing.
test('a failed HTTP attempt that reports usage is logged with that usage', async () => {
  const logged = [];
  let calls = 0;
  const usage = { prompt_tokens: 900, completion_tokens: 40 };
  const gw = createAiGateway({ sleep: async () => {}, usageLogger: (x) => logged.push(x),
    resolveProvider: () => FAKE_PROVIDER_CONFIG,
    clientFactory: () => ({ chatCompletion: async () => {
      calls++;
      if (calls === 1) return { status: 500, ok: false, body: { error: 'x', usage } };
      return okResponse('{"ok":true}');
    } }) });
  await gw.runStructuredCall({ callType: 'RUBRIC_BUILD', system: 's', prompt: 'p', provider: 'kimi', model: 'm', meta: { correlationId: 'c-1' } });
  assert.equal(logged[0].meta.outcome, 'http_500');
  assert.deepEqual(logged[0].usage, usage);
  assert.equal(logged[0].meta.correlationId, 'c-1', 'the compile correlation id survives on a failed row');
});
