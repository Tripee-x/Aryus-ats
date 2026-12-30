const test = require('node:test');
const assert = require('node:assert/strict');

const { createModelRouter } = require('./groq');
const { resolveProviderConfig } = require('./ai/providers');
const { createCompleteJson } = require('./voiceScreeningAIService');

// Screening calls must reach the admin's selected endpoint and key through the router,
// the same way groq.test.js proves it for the interview chat. Inferring the provider
// from a bare model id would fall back to Groq for an id the catalogue does not know.
const ENV = { GROQ_API_KEY: 'groq-key', DEEPSEEK_API_KEY: 'deepseek-key' };

function routerFor(storedValue, completionContent = '{}', { env } = {}) {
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
                                choices: [{ message: { content: completionContent } }],
                                usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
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

test('an admin\'s DeepSeek selection is what voice screening actually calls', async () => {
    const { router, created, requests } = routerFor('deepseek:deepseek-flash', '{"ok":true}');
    const completeJson = createCompleteJson({ router });

    const content = await completeJson('voice_screen_prepare', [{ role: 'user', content: 'hi' }]);

    assert.deepEqual(created, [{
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'deepseek-key',
    }]);
    assert.equal(requests[0].model, 'deepseek-flash');
    assert.equal(content, '{"ok":true}');
});

test('a legacy stored value or a never-touched admin selection still resolves to Groq\'s default model', async () => {
    for (const stored of [null, '', 'openai/gpt-oss-120b']) {
        const { router, created, requests } = routerFor(stored);
        const completeJson = createCompleteJson({ router });
        await completeJson('voice_screen_prepare', [{ role: 'user', content: 'hi' }]);
        assert.equal(created[0].baseUrl, 'https://api.groq.com/openai/v1', String(stored));
        assert.equal(requests[0].model, 'openai/gpt-oss-120b', String(stored));
    }
});

test('an explicit Groq selection reaches Groq\'s endpoint', async () => {
    // llama-3.3-70b-versatile is enterprise-gated, so the gate is opened here. This test
    // is about the request reaching Groq's endpoint with the bare model id, not about the
    // gate itself.
    const { router, created, requests } = routerFor('groq:llama-3.3-70b-versatile', '{}', { env: { GROQ_ENTERPRISE: 'true' } });
    const completeJson = createCompleteJson({ router });
    await completeJson('voice_screen_answer', [{ role: 'user', content: 'hi' }]);

    assert.equal(created[0].baseUrl, 'https://api.groq.com/openai/v1');
    assert.equal(requests[0].model, 'llama-3.3-70b-versatile');
});

// DeepSeek lists exactly deepseek-flash and deepseek-v4-pro, so any other id 400s
// every call. The router falls back to the default model, and warns, instead of calling
// DeepSeek with an id it will refuse or sending that id to Groq's endpoint.
test('a DeepSeek model id the provider does not list falls back to the default model, with a warning', async () => {
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
        const { router, created, requests } = routerFor('deepseek:deepseek-v5-brand-new', '{}', { env: {} });
        const completeJson = createCompleteJson({ router });
        await completeJson('voice_screen_process', [{ role: 'user', content: 'hi' }]);

        assert.equal(created[0].provider, 'groq');
        assert.equal(created[0].baseUrl, 'https://api.groq.com/openai/v1');
        assert.equal(requests[0].model, 'openai/gpt-oss-120b');
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /deepseek:deepseek-v5-brand-new/);
    } finally {
        console.warn = originalWarn;
    }
});

test('the legacy DeepSeek alias reaches DeepSeek as deepseek-flash', async () => {
    const { router, created, requests } = routerFor('deepseek:deepseek-v4-flash');
    const completeJson = createCompleteJson({ router });
    await completeJson('voice_screen_process', [{ role: 'user', content: 'hi' }]);
    assert.equal(created[0].provider, 'deepseek');
    assert.equal(requests[0].model, 'deepseek-flash');
});
