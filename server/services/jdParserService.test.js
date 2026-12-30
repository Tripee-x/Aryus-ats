const test = require('node:test');
const assert = require('node:assert/strict');

const { createModelRouter } = require('./groq');
const { resolveProviderConfig } = require('./ai/providers');
const { createParseJDText } = require('./jdParserService');

// The admin AI Usage screen's model pick applies to JD parsing too. These tests prove
// the call reaches the selected endpoint and key, the same way groq.test.js proves it
// for the interview chat: a fake env read through the shared provider registry, so a
// wrong base URL shows up here instead of as a live 404.
const ENV = { GROQ_API_KEY: 'groq-key', DEEPSEEK_API_KEY: 'deepseek-key' };

function routerFor(storedValue, completionContent = '{"jobTitle":"Backend Engineer"}', { env } = {}) {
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
                                usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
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

test('an admin\'s DeepSeek selection is what JD parsing actually calls', async () => {
    const { router, created, requests } = routerFor('deepseek:deepseek-flash');
    const parseJDText = createParseJDText({ router });

    const result = await parseJDText('We need a backend engineer with Node.js experience.');

    assert.deepEqual(created, [{
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'deepseek-key',
    }]);
    // The stored value's "<provider>:" prefix lives only in the config row — a
    // request that sends it as part of the model id 400s at the provider.
    assert.equal(requests[0].model, 'deepseek-flash');
    assert.equal(result.jobTitle, 'Backend Engineer');
});

test('a legacy stored value or a never-touched admin selection still resolves to Groq\'s default model', async () => {
    for (const stored of [null, '', 'openai/gpt-oss-120b']) {
        const { router, created, requests } = routerFor(stored);
        const parseJDText = createParseJDText({ router });
        await parseJDText('Some JD text.');
        assert.equal(created[0].baseUrl, 'https://api.groq.com/openai/v1', String(stored));
        assert.equal(requests[0].model, 'openai/gpt-oss-120b', String(stored));
    }
});

test('an explicit Groq selection reaches Groq\'s endpoint with the plain request shape', async () => {
    // llama-3.3-70b-versatile is enterprise-gated; the gate itself is covered in
    // groq.test.js, so it is opened here to test the request shape reaching Groq.
    const { router, created, requests } = routerFor('groq:llama-3.3-70b-versatile', undefined, { env: { GROQ_ENTERPRISE: 'true' } });
    const parseJDText = createParseJDText({ router });
    await parseJDText('Some JD text.');

    assert.equal(created[0].baseUrl, 'https://api.groq.com/openai/v1');
    assert.equal(requests[0].model, 'llama-3.3-70b-versatile');
    assert.equal(requests[0].temperature, 0.1);
});

test('a JD parse failure still returns the documented fallback shape', async () => {
    const router = { chatCompletion: async () => { throw new Error('network down'); } };
    const parseJDText = createParseJDText({ router });

    const result = await parseJDText('Some JD text here.');

    assert.equal(result.jobTitle, null);
    assert.deepEqual(result.requiredSkills, []);
    assert.equal(result.description, 'Some JD text here.');
});

// DeepSeek lists exactly deepseek-flash and deepseek-v4-pro. A stored DeepSeek id
// outside that list would 400 on every JD parse, so the router falls back to the
// default model and warns once.
test('a DeepSeek model id the provider does not list falls back to the default model, with a warning', async () => {
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
        const { router, created, requests } = routerFor('deepseek:deepseek-v5-brand-new', undefined, { env: {} });
        const parseJDText = createParseJDText({ router });
        await parseJDText('We need a backend engineer.');

        assert.equal(created[0].provider, 'groq');
        assert.equal(requests[0].model, 'openai/gpt-oss-120b');
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /deepseek:deepseek-v5-brand-new/);
    } finally {
        console.warn = originalWarn;
    }
});
