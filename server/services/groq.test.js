const test = require('node:test');
const assert = require('node:assert/strict');

const {
    createModelRouter,
    createUsageLogger,
    parseModelSelection,
    providerForModel,
    estimateCostUsd,
    INTERVIEW_MODELS,
    isModelAvailable,
    DEFAULT_MODEL_ID,
    failedReport,
} = require('./groq');
const { resolveProviderConfig } = require('./ai/providers');
const { costFor, priceFor, cachedTokensOf } = require('./ai/pricing');
const { toInr } = require('../utils/money');
const {
    AVAILABLE_MODELS,
    availableModelsFor,
    normaliseModelId,
    activeModelId,
    normaliseLegacyRow,
    createGetConfig,
    createUpdateConfig,
} = require('../controllers/aiUsageController');

// A selection has to reach its own provider. Sending a DeepSeek id to Groq's endpoint
// would ask for a model Groq does not host, so these tests assert the endpoint and
// the key, not just the id. They use a fake env read through the shared provider
// registry, so a wrong base URL shows up here instead of as a live 404.
const ENV = { GROQ_API_KEY: 'groq-key', DEEPSEEK_API_KEY: 'deepseek-key' };
const MESSAGES = [{ role: 'user', content: 'hi' }];

// DeepSeek bills peak and off-peak rates (config/modelPrices.json), and a call is
// costed at the time it is logged, so tests that check a DeepSeek rate pin the clock.
// Sunday is off-peak all day: flash $0.15 miss / $0.003 hit / $0.60 out per 1M.
const OFF_PEAK = new Date('2026-09-27T02:00:00Z');
const PEAK = new Date('2026-09-28T02:00:00Z'); // Monday

function routerFor(storedValue, { env } = {}) {
    const created = [];
    const requests = [];
    const router = createModelRouter({
        readActiveValue: async () => storedValue,
        resolveProvider: (name) => resolveProviderConfig(name, ENV),
        createClient: (cfg) => {
            created.push({ provider: cfg.provider, baseUrl: cfg.baseUrl, apiKey: cfg.apiKey });
            return {
                chat: {
                    completions: {
                        create: async (params) => {
                            requests.push(params);
                            return {
                                choices: [{ message: { content: '{}' } }],
                                usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
                            };
                        },
                    },
                },
            };
        },
        ...(env ? { env } : {}),
    });
    return { router, created, requests };
}

function fakeRes() {
    return {
        code: 200,
        body: null,
        status(code) { this.code = code; return this; },
        json(body) { this.body = body; return this; },
    };
}

test('selecting a DeepSeek model calls DeepSeek, with DeepSeek\'s key and the bare model id', async () => {
    const { router, created, requests } = routerFor('deepseek:deepseek-flash');

    const result = await router.chatCompletion({ messages: MESSAGES, temperature: 0.4 });

    assert.equal(result.provider, 'deepseek');
    assert.equal(result.model, 'deepseek-flash');
    assert.deepEqual(created, [{
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'deepseek-key',
    }]);
    // The "<provider>:" prefix exists only in the stored config value. A provider
    // that is sent "deepseek:deepseek-flash" as the model 400s the request.
    assert.equal(requests[0].model, 'deepseek-flash');
});

test('a DeepSeek call carries the registry\'s measured 16000 budget and no unsupported fields', async () => {
    const { router, requests } = routerFor('deepseek:deepseek-flash');

    await router.chatCompletion({ messages: MESSAGES, temperature: 0.4 });
    await router.chatCompletion({ messages: MESSAGES, temperature: 0.5, wantsJson: true });

    // 16000 is providers.js's measured figure: at 8000 a verbose model is cut off
    // mid-JSON, and reasoning bills against the same completion budget.
    assert.equal(requests[0].max_tokens, 16000);
    assert.equal(requests[1].max_tokens, 16000);

    // JSON mode only where the caller asked for it.
    assert.equal('response_format' in requests[0], false);
    assert.deepEqual(requests[1].response_format, { type: 'json_object' });

    // An unknown field is a 400 on the whole request, so neither spelling of the
    // reasoning control goes out from here.
    assert.equal('reasoning_effort' in requests[1], false);
    assert.equal('thinking' in requests[1], false);
});

test('selecting a Groq model still goes to Groq with nothing new in the request body', async () => {
    // llama-3.3-70b-versatile is enterprise-gated: exercised here with the
    // gate open, since this test is about the request body Groq receives, not
    // about the gate itself (covered separately below).
    const { router, created, requests } = routerFor('groq:llama-3.3-70b-versatile', { env: { GROQ_ENTERPRISE: 'true' } });

    await router.chatCompletion({ messages: MESSAGES, temperature: 0.4, wantsJson: true });

    assert.deepEqual(created, [{
        provider: 'groq',
        baseUrl: 'https://api.groq.com/openai/v1',
        apiKey: 'groq-key',
    }]);
    // Groq declares neither a default budget nor JSON mode in the registry, so the
    // body is exactly three fields.
    assert.deepEqual(Object.keys(requests[0]).sort(), ['messages', 'model', 'temperature']);
    assert.equal(requests[0].model, 'llama-3.3-70b-versatile');
});

test('a legacy bare stored value resolves to Groq, so an admin\'s existing pick keeps working', async () => {
    // openai/gpt-oss-120b carries no access gate at all, so a legacy bare value
    // for it keeps reaching Groq unchanged with no extra env needed.
    for (const stored of ['openai/gpt-oss-120b']) {
        assert.deepEqual(parseModelSelection(stored), { provider: 'groq', model: stored });

        const { router, created, requests } = routerFor(stored);
        await router.chatCompletion({ messages: MESSAGES, temperature: 0 });
        assert.equal(created[0].baseUrl, 'https://api.groq.com/openai/v1', stored);
        assert.equal(requests[0].model, stored, stored);
    }

    // llama-3.1-8b-instant is enterprise-gated: a legacy bare value for it still
    // parses to Groq, but only reaches Groq once the gate is open.
    assert.deepEqual(parseModelSelection('llama-3.1-8b-instant'), { provider: 'groq', model: 'llama-3.1-8b-instant' });
    const gated = routerFor('llama-3.1-8b-instant', { env: { GROQ_ENTERPRISE: 'true' } });
    await gated.router.chatCompletion({ messages: MESSAGES, temperature: 0 });
    assert.equal(gated.requests[0].model, 'llama-3.1-8b-instant');

    // Parsing a bare id is a property of any unrecognised string, independent of
    // whether the catalogue offers that model: a decommissioned id
    // (mixtral-8x7b-32768) still parses to Groq, it just does not route there
    // (see 'the router falls back...' below).
    assert.deepEqual(parseModelSelection('mixtral-8x7b-32768'), { provider: 'groq', model: 'mixtral-8x7b-32768' });

    // Nothing stored at all (a fresh install) is Groq's default.
    assert.deepEqual(parseModelSelection(null), { provider: 'groq', model: 'openai/gpt-oss-120b' });
    assert.deepEqual(parseModelSelection(''), { provider: 'groq', model: 'openai/gpt-oss-120b' });

    // A colon is only a provider prefix when the shared registry knows that
    // provider — otherwise it is part of the model id and stays on Groq, rather
    // than being routed at an endpoint nobody configured.
    assert.deepEqual(parseModelSelection('someorg:some-model'), { provider: 'groq', model: 'someorg:some-model' });
});

test('getActiveModel stays a bare id — services outside this module pair it with a client', async () => {
    assert.equal(await routerFor('deepseek:deepseek-v4-pro').router.getActiveModel(), 'deepseek-v4-pro');
    assert.equal(await routerFor('openai/gpt-oss-120b').router.getActiveModel(), 'openai/gpt-oss-120b');
});

test('one client per provider, and invalidate() is what re-reads the selection', async () => {
    const { router, created } = routerFor('deepseek:deepseek-flash');
    await router.chatCompletion({ messages: MESSAGES, temperature: 0 });
    await router.chatCompletion({ messages: MESSAGES, temperature: 0 });
    assert.equal(created.length, 1);

    let value = 'deepseek:deepseek-v4-pro';
    const seen = [];
    const cached = createModelRouter({
        readActiveValue: async () => { seen.push(value); return value; },
        resolveProvider: (name) => resolveProviderConfig(name, ENV),
        createClient: () => ({ chat: { completions: { create: async () => ({ choices: [{ message: { content: '' } }] }) } } }),
    });
    assert.equal(await cached.getActiveModel(), 'deepseek-v4-pro');
    value = 'deepseek:deepseek-flash';
    assert.equal(await cached.getActiveModel(), 'deepseek-v4-pro');
    cached.invalidate();
    assert.equal(await cached.getActiveModel(), 'deepseek-flash');
});

test('a DeepSeek call is costed at the published rate with the cache split, not an invented one', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: OFF_PEAK });
    // The usage shape the live DeepSeek API returns (pricing.js documents it):
    // prompt_tokens is inclusive of the cached portion.
    const usage = {
        prompt_tokens: 1244,
        prompt_tokens_details: { cached_tokens: 1152 },
        prompt_cache_hit_tokens: 1152,
        prompt_cache_miss_tokens: 92,
        completion_tokens: 500,
        total_tokens: 1744,
    };
    const published = (92 / 1_000_000) * 0.15 + (1152 / 1_000_000) * 0.003 + (500 / 1_000_000) * 0.60;

    assert.equal(estimateCostUsd('deepseek', 'deepseek-flash', usage), published);
    assert.equal(estimateCostUsd('deepseek', 'deepseek-flash', usage), costFor('deepseek', 'deepseek-flash', usage).usd);

    // An invented fallback of $0.50 in / $1.00 out would be 3.5x the real off-peak
    // bill for this call.
    const invented = ((1244 * 0.50) + (500 * 1.00)) / 1_000_000;
    assert.ok(published < invented / 3, `${published} should be far below the invented ${invented}`);

    // And the cache split is actually applied: the same tokens with no cache hit
    // reported cost more, because DeepSeek bills a hit ~50x cheaper.
    const cacheBlind = estimateCostUsd('deepseek', 'deepseek-flash', { prompt_tokens: 1244, completion_tokens: 500 });
    assert.ok(cacheBlind > published, `${cacheBlind} should exceed ${published}`);
});

test('Groq costs come from the published rates, and an unknown model records zero rather than a made-up rate', () => {
    const usage = { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 };
    // GPT-OSS 120B is priced by config/modelPrices.json at Groq's published
    // $0.15 in / $0.60 out (2026-09-25).
    assert.equal(estimateCostUsd('groq', 'openai/gpt-oss-120b', usage), (1000 / 1_000_000) * 0.15 + (500 / 1_000_000) * 0.60);
    assert.equal(estimateCostUsd('groq', 'no-such-model', usage), 0);
});

test('Whisper is billed per hour of audio, not per estimated token', () => {
    assert.equal(estimateCostUsd('groq', 'whisper-large-v3', { durationSec: 3600 }), 0.111);
    assert.equal(estimateCostUsd('groq', 'whisper-large-v3', { durationSec: 1800 }), 0.0555);
    // No duration reported costs nothing rather than guessing.
    assert.equal(estimateCostUsd('groq', 'whisper-large-v3', {}), 0);
    assert.equal(estimateCostUsd('groq', 'whisper-large-v3', { prompt_tokens: 999999 }), 0);
});

test('the AILog row keeps its columns, carries the bare model id and the provider-aware cost', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: OFF_PEAK });
    const rows = [];
    const logUsage = createUsageLogger({ db: { aILog: { create: async ({ data }) => { rows.push(data); } } }, allowInTest: true });
    const usage = {
        prompt_tokens: 1244,
        prompt_cache_hit_tokens: 1152,
        prompt_cache_miss_tokens: 92,
        completion_tokens: 500,
        total_tokens: 1744,
    };

    await logUsage('interview_chat', 'deepseek-flash', usage, 120, { jobRole: 'Backend Engineer' }, 'deepseek');

    assert.equal(rows.length, 1);
    assert.deepEqual(Object.keys(rows[0]).sort(), [
        'cachedTokens', 'completionTokens', 'durationMs', 'estimatedCostInr', 'estimatedCostUsd',
        'feature', 'metadata', 'model', 'promptTokens', 'provider', 'totalTokens',
    ]);
    assert.equal(rows[0].model, 'deepseek-flash');
    assert.equal(rows[0].promptTokens, 1244);
    assert.equal(rows[0].completionTokens, 500);
    assert.equal(rows[0].estimatedCostUsd, costFor('deepseek', 'deepseek-flash', usage).usd);

    // AILog has its own provider column, and the metadata blob carries it too, so rows
    // written before that column existed read back the same way.
    assert.equal(rows[0].provider, 'deepseek');
    const metadata = JSON.parse(rows[0].metadata);
    assert.equal(metadata.provider, 'deepseek');
    assert.equal(metadata.jobRole, 'Backend Engineer');

    // Five-argument callers in other services keep working and stay on Groq.
    await logUsage('jd_parse', 'openai/gpt-oss-120b', { prompt_tokens: 1000, completion_tokens: 500 }, 10);
    assert.equal(rows[1].estimatedCostUsd, (1000 / 1_000_000) * 0.15 + (500 / 1_000_000) * 0.60);
    assert.equal(JSON.parse(rows[1].metadata).provider, 'groq');

    // ...and a five-argument caller on a DeepSeek selection is still costed as
    // DeepSeek. Such a caller names no provider, so assuming Groq here would log its
    // whole DeepSeek spend as $0.
    await logUsage('voice_screen_prepare', 'deepseek-flash', { prompt_tokens: 1000, completion_tokens: 200 }, 50, { jobTitle: 'Backend Engineer' });
    assert.equal(rows[2].estimatedCostUsd, (1000 / 1_000_000) * 0.15 + (200 / 1_000_000) * 0.60);
    assert.equal(JSON.parse(rows[2].metadata).provider, 'deepseek');
});

test('a DeepSeek cache hit lands its provider, cache split and INR cost on the AILog row itself', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: OFF_PEAK });
    // The cache split and the provider are stored in their own columns, so a row can be
    // queried by who served it and by what made it cheap.
    const rows = [];
    const logUsage = createUsageLogger({ db: { aILog: { create: async ({ data }) => { rows.push(data); } } }, allowInTest: true });
    const usage = {
        prompt_tokens: 1244,
        prompt_tokens_details: { cached_tokens: 1152 },
        prompt_cache_hit_tokens: 1152,
        prompt_cache_miss_tokens: 92,
        completion_tokens: 500,
        total_tokens: 1744,
    };

    await logUsage('interview_chat', 'deepseek-flash', usage, 120, {}, 'deepseek');

    assert.equal(rows.length, 1);
    const row = rows[0];

    // Read by pricing.js, not recomputed: the same reading costFor's own cost
    // arithmetic uses for this call.
    assert.equal(row.cachedTokens, cachedTokensOf(usage));
    assert.ok(row.cachedTokens > 0, 'a cache-hit usage payload should record a non-zero cachedTokens');

    assert.equal(row.provider, 'deepseek');

    const expectedUsd = costFor('deepseek', 'deepseek-flash', usage).usd;
    assert.equal(row.estimatedCostUsd, expectedUsd);
    assert.equal(row.estimatedCostInr, toInr(expectedUsd));
    assert.ok(row.estimatedCostInr > 0, 'a priced call should record a non-zero INR figure');
});

test('decommissioned Groq models are gone from the interview picker', () => {
    const ids = INTERVIEW_MODELS.map((m) => m.model);
    for (const gone of ['mixtral-8x7b-32768', 'gemma2-9b-it', 'llama3-70b-8192']) {
        assert.equal(ids.includes(gone), false, `${gone} should have been removed`);
    }
});

test('the two Llama models are enterprise-gated and hidden unless GROQ_ENTERPRISE is on', () => {
    const llama33 = INTERVIEW_MODELS.find((m) => m.model === 'llama-3.3-70b-versatile');
    const llama31 = INTERVIEW_MODELS.find((m) => m.model === 'llama-3.1-8b-instant');
    assert.equal(llama33.access, 'enterprise');
    assert.equal(llama31.access, 'enterprise');

    assert.equal(isModelAvailable('groq', 'llama-3.3-70b-versatile', {}), false);
    assert.equal(isModelAvailable('groq', 'llama-3.3-70b-versatile', { GROQ_ENTERPRISE: 'true' }), true);
    assert.equal(isModelAvailable('groq', 'llama-3.1-8b-instant', {}), false);
    // GPT-OSS and DeepSeek carry no access gate at all.
    assert.equal(isModelAvailable('groq', 'openai/gpt-oss-120b', {}), true);
    assert.equal(isModelAvailable('deepseek', 'deepseek-flash', {}), true);
    // A model the catalogue does not know at all is never available.
    assert.equal(isModelAvailable('groq', 'mixtral-8x7b-32768', { GROQ_ENTERPRISE: 'true' }), false);

    const offIds = availableModelsFor({}).map((m) => m.id);
    assert.equal(offIds.includes('groq:llama-3.3-70b-versatile'), false);
    assert.equal(offIds.includes('groq:llama-3.1-8b-instant'), false);
    const onIds = availableModelsFor({ GROQ_ENTERPRISE: 'true' }).map((m) => m.id);
    assert.ok(onIds.includes('groq:llama-3.3-70b-versatile'));
    assert.ok(onIds.includes('groq:llama-3.1-8b-instant'));
});

test('the router falls back to the default model when the stored selection is no longer available, and warns', async () => {
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
        const router = createModelRouter({
            readActiveValue: async () => 'groq:llama-3.3-70b-versatile',
            resolveProvider: (name) => resolveProviderConfig(name, ENV),
            createClient: () => ({ chat: { completions: { create: async () => ({ choices: [{ message: { content: '' } }] }) } } }),
            env: {},
        });
        const selection = await router.getSelection();
        assert.deepEqual(selection, parseModelSelection(DEFAULT_MODEL_ID));
        assert.ok(warnings.length >= 1, 'expected a console.warn when falling back');
    } finally {
        console.warn = originalWarn;
    }
});

test('the router keeps a stored selection that is available', async () => {
    const router = createModelRouter({
        readActiveValue: async () => 'deepseek:deepseek-v4-pro',
        resolveProvider: (name) => resolveProviderConfig(name, ENV),
        createClient: () => ({ chat: { completions: { create: async () => ({ choices: [{ message: { content: '' } }] }) } } }),
    });
    assert.deepEqual(await router.getSelection(), { provider: 'deepseek', model: 'deepseek-v4-pro' });
});

test('the model catalogue says who hosts each model, and Whisper/TTS never leave Groq', () => {
    assert.equal(providerForModel('openai/gpt-oss-120b'), 'groq');
    assert.equal(providerForModel('llama-3.3-70b-versatile'), 'groq');
    assert.equal(providerForModel('deepseek-flash'), 'deepseek');
    assert.equal(providerForModel('deepseek-v4-pro'), 'deepseek');
    // Fixed Groq-hosted models, not driven by the active selection.
    assert.equal(providerForModel('whisper-large-v3'), 'groq');
    assert.equal(providerForModel('canopylabs/orpheus-v1-english'), 'groq');
    // An id nobody declared is taken to be Groq's.
    assert.equal(providerForModel('some-unknown-model'), 'groq');

    for (const entry of INTERVIEW_MODELS) {
        assert.ok(entry.provider, JSON.stringify(entry));
        assert.ok(entry.model, JSON.stringify(entry));
        assert.equal(entry.model.includes(':'), false, entry.model);
    }
});

test('the screen offers both DeepSeek models, tags every entry with its provider, and prices from the shared module', () => {
    const ids = AVAILABLE_MODELS.map((m) => m.id);
    assert.ok(ids.includes('deepseek:deepseek-flash'), ids.join(','));
    assert.ok(ids.includes('deepseek:deepseek-v4-pro'), ids.join(','));
    assert.equal(new Set(ids).size, ids.length);

    for (const m of AVAILABLE_MODELS) {
        assert.ok(m.provider, m.id);
        assert.equal(m.id, `${m.provider}:${m.model}`);
        assert.ok(Number.isFinite(m.contextWindow) && m.contextWindow > 0, m.id);
        // A zero rate on the screen reads as "free". Nothing offered here is free.
        assert.ok(m.pricing.input > 0, m.id);
        assert.ok(m.pricing.output > 0, m.id);
    }

    // Read from services/ai/pricing.js, not copied into a second table. The list is
    // built once at load, so it shows whichever DeepSeek rate (peak or off-peak) was
    // in force then — either is a published rate, neither is a second copy.
    for (const model of ['deepseek-flash', 'deepseek-v4-pro']) {
        const entry = AVAILABLE_MODELS.find((m) => m.id === `deepseek:${model}`);
        const published = [priceFor('deepseek', model, OFF_PEAK), priceFor('deepseek', model, PEAK)];
        const match = published.find((p) => p.input === entry.pricing.input);
        assert.ok(match, `${model}: ${entry.pricing.input} is not a published DeepSeek rate`);
        assert.equal(entry.pricing.output, match.output, model);
        assert.equal(entry.pricing.cachedInput, match.cachedInput, model);
    }
    // GPT-OSS 120B shows Groq's published rate, from the shared config.
    assert.equal(AVAILABLE_MODELS.find((m) => m.id === 'groq:openai/gpt-oss-120b').pricing.input, 0.15);
});

test('an AILog row reports the provider it was actually billed to, and survives a bad metadata blob', () => {
    const base = { id: 1, createdAt: new Date(), feature: 'interview_chat', model: 'deepseek-flash', estimatedCostUsd: 0.0002 };

    assert.equal(normaliseLegacyRow({ ...base, metadata: JSON.stringify({ provider: 'deepseek', jobRole: 'X' }) }).provider, 'deepseek');
    // Rows with no recorded provider are Groq's.
    for (const metadata of [null, undefined, '', 'not json', '"a string"', '[]']) {
        assert.equal(normaliseLegacyRow({ ...base, metadata }).provider, 'groq', String(metadata));
    }
    // The blob is still passed through untouched for the log table.
    assert.equal(normaliseLegacyRow({ ...base, metadata: 'not json' }).metadata, 'not json');
});

test('a valid pick cannot be rejected and an invalid one cannot be stored', () => {
    assert.equal(normaliseModelId('deepseek:deepseek-flash'), 'deepseek:deepseek-flash');
    // A client posting a bare id is posting a valid pick.
    assert.equal(normaliseModelId('openai/gpt-oss-120b'), 'groq:openai/gpt-oss-120b');
    // Enterprise-gated models are a valid pick once the gate is open.
    assert.equal(normaliseModelId('groq:llama-3.3-70b-versatile', { GROQ_ENTERPRISE: 'true' }), 'groq:llama-3.3-70b-versatile');

    for (const bad of [undefined, null, '', 'deepseek:', 'deepseek:deepseek-v9', 'kimi:kimi-k3', 'not-a-model', 42]) {
        assert.equal(normaliseModelId(bad, {}), null, String(bad));
    }
    // Not rejected outright, merely unavailable without the enterprise flag.
    assert.equal(normaliseModelId('groq:llama-3.3-70b-versatile', {}), null);
    // Decommissioned models stay rejected regardless of the flag.
    assert.equal(normaliseModelId('groq:mixtral-8x7b-32768', { GROQ_ENTERPRISE: 'true' }), null);
});

// DeepSeek retired the name deepseek-v4-flash and serves it as deepseek-flash
// (config/modelPrices.json `aliases`). An AIConfig row holding the old name must
// keep working and must show as the model that actually runs, not as an unknown id.
test('a stored retired DeepSeek id resolves to the model DeepSeek serves for it', async () => {
    assert.deepEqual(parseModelSelection('deepseek:deepseek-v4-flash'), { provider: 'deepseek', model: 'deepseek-flash' });
    assert.equal(activeModelId('deepseek:deepseek-v4-flash'), 'deepseek:deepseek-flash');
    assert.equal(normaliseModelId('deepseek:deepseek-v4-flash'), 'deepseek:deepseek-flash');
    assert.equal(providerForModel('deepseek-v4-flash'), 'deepseek');

    const { router, requests } = routerFor('deepseek:deepseek-v4-flash');
    await router.chatCompletion({ messages: MESSAGES, temperature: 0 });
    assert.equal(requests[0].model, 'deepseek-flash');
});

test('whatever is stored, the active model resolves to an id the screen can match', () => {
    assert.equal(activeModelId(null), 'groq:openai/gpt-oss-120b');
    assert.equal(activeModelId('llama-3.3-70b-versatile'), 'groq:llama-3.3-70b-versatile');
    assert.equal(activeModelId('deepseek:deepseek-v4-pro'), 'deepseek:deepseek-v4-pro');

    // If it cannot be matched, the card falls back to printing a raw id.
    for (const stored of [null, '', 'openai/gpt-oss-120b', 'deepseek:deepseek-flash', 'deepseek:deepseek-v4-flash']) {
        assert.ok(AVAILABLE_MODELS.some((m) => m.id === activeModelId(stored)), String(stored));
    }
});

test('getConfig normalises a legacy bare value so the screen highlights the right row', async () => {
    const handler = createGetConfig({ db: { aIConfig: { findUnique: async () => ({ value: 'llama-3.3-70b-versatile' }) } } });
    const res = fakeRes();
    await handler({}, res);

    assert.equal(res.code, 200);
    assert.equal(res.body.activeModel, 'groq:llama-3.3-70b-versatile');
    assert.ok(res.body.availableModels.some((m) => m.id === 'deepseek:deepseek-flash'));
});

test('updateConfig stores the provider-qualified value and invalidates the model cache', async () => {
    let stored;
    let invalidated = 0;
    const db = { aIConfig: { upsert: async ({ update }) => { stored = update.value; } } };
    const handler = createUpdateConfig({ db, onChange: () => { invalidated++; } });

    const res = fakeRes();
    await handler({ body: { model: 'deepseek:deepseek-flash' } }, res);
    assert.equal(res.code, 200);
    assert.equal(stored, 'deepseek:deepseek-flash');
    assert.equal(res.body.activeModel, 'deepseek:deepseek-flash');
    assert.equal(invalidated, 1);

    await handler({ body: { model: 'openai/gpt-oss-120b' } }, fakeRes());
    assert.equal(stored, 'groq:openai/gpt-oss-120b');

    // An invalid pick never reaches the database and never clears the cache.
    stored = undefined;
    const rejected = fakeRes();
    await handler({ body: { model: 'deepseek:deepseek-v9' } }, rejected);
    assert.equal(rejected.code, 400);
    assert.equal(stored, undefined);
    assert.equal(invalidated, 2);
});

test('the default usage logger does not touch the database under NODE_ENV=test', async () => {
    const { createUsageLogger } = require('./groq');
    let writes = 0;
    const log = createUsageLogger({ db: { aILog: { create: async () => { writes++; } } }, env: { NODE_ENV: 'test' } });
    await log('feature', 'm', { prompt_tokens: 1 }, 1, {}, 'deepseek');
    assert.equal(writes, 0);
    const live = createUsageLogger({ db: { aILog: { create: async () => { writes++; } } }, env: { NODE_ENV: 'development' } });
    await live('feature', 'm', { prompt_tokens: 1 }, 1, {}, 'deepseek');
    assert.equal(writes, 1);
});

// A failed report carries no score and no assessment. GET /report keeps a failed
// report until someone retries, so a placeholder score would be counted as a real
// result by the dashboard averages.
test('a failed report generation stores no score and no invented assessment', () => {
    const r = failedReport();
    assert.equal(r.score, null);
    assert.equal(r.generation_failed, true);
    assert.deepEqual(r.strengths, []);
    assert.deepEqual(r.areas_for_improvement, []);
    assert.match(r.summary, /^AI analysis failed\./, 'isFailedReport recognises stored failures by this prefix');
    assert.doesNotMatch(r.summary, /passing/i);
});

// The DeepSeek catalogue is authoritative, like Groq's. A DeepSeek id the provider
// does not list 400s every call, so it is not "available" just because the provider
// prefix resolves.
test('only the listed DeepSeek ids, plus the legacy alias, are available', () => {
    assert.equal(isModelAvailable('deepseek', 'deepseek-flash', {}), true);
    assert.equal(isModelAvailable('deepseek', 'deepseek-v4-pro', {}), true);
    assert.equal(isModelAvailable('deepseek', 'deepseek-v4-flash', {}), true);
    assert.equal(isModelAvailable('deepseek', 'deepseek-v5-brand-new', {}), false);
    assert.equal(isModelAvailable('deepseek', 'deepseek-v4-flash-vision-exp', {}), false);
});

test('the picker\'s DeepSeek entries are the provider registry\'s list, not a second copy', () => {
    const { listedModels } = require('./ai/providers');
    const pickerIds = INTERVIEW_MODELS.filter((m) => m.provider === 'deepseek').map((m) => m.model);
    assert.deepEqual(pickerIds, listedModels('deepseek').map((m) => m.id));
    // The legacy alias is accepted, but it is never offered as a separate pick.
    const offered = availableModelsFor({}).map((m) => m.id);
    assert.equal(offered.includes('deepseek:deepseek-v4-flash'), false);
});

test('a stored DeepSeek id the provider does not list falls back to the default model, with a warning', async () => {
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
        const router = createModelRouter({
            readActiveValue: async () => 'deepseek:deepseek-v5-brand-new',
            resolveProvider: (name) => resolveProviderConfig(name, ENV),
            createClient: () => ({ chat: { completions: { create: async () => ({ choices: [{ message: { content: '' } }] }) } } }),
            env: {},
        });
        assert.deepEqual(await router.getSelection(), parseModelSelection(DEFAULT_MODEL_ID));
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /deepseek:deepseek-v5-brand-new/);
    } finally {
        console.warn = originalWarn;
    }
});

test('getConfig marks an unlisted stored DeepSeek id unavailable and names the router\'s fallback', async () => {
    const db = { aIConfig: { findUnique: async () => ({ value: 'deepseek:deepseek-v5-brand-new' }) } };
    const res = { body: null, code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    await createGetConfig({ db, env: {} })({}, res);
    assert.equal(res.code, 200);
    assert.equal(res.body.activeModel, 'deepseek:deepseek-v5-brand-new');
    assert.equal(res.body.activeModelAvailable, false);
    assert.equal(res.body.fallbackModel, DEFAULT_MODEL_ID);
    assert.equal(res.body.availableModels.some((m) => m.id === 'deepseek:deepseek-v5-brand-new'), false);
});
