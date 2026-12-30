const test = require('node:test');
const assert = require('node:assert/strict');

const { createModelRouter } = require('../services/groq');
const { resolveProviderConfig } = require('../services/ai/providers');
const { createGenerateMCQs } = require('./mockInterviewController');

// The admin AI Usage screen's model pick applies to free-trial MCQ generation too. These
// tests prove the call reaches the selected endpoint and key, the same way groq.test.js
// proves it for the interview chat.
const ENV = { GROQ_API_KEY: 'groq-key', DEEPSEEK_API_KEY: 'deepseek-key' };

function routerFor(storedValue, completionContent, { env } = {}) {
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
                                usage: { prompt_tokens: 30, completion_tokens: 15, total_tokens: 45 },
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

const SAMPLE_MCQS = JSON.stringify([
    { question: 'What is a closure?', options: ['A', 'B', 'C', 'D'], correctOption: 0, type: 'mcq' },
]);

test('an admin\'s DeepSeek selection is what free-trial MCQ generation actually calls', async () => {
    const { router, created, requests } = routerFor('deepseek:deepseek-v4-pro', SAMPLE_MCQS);
    const generateMCQs = createGenerateMCQs({ router });

    const result = await generateMCQs('Node.js JD text', 'Backend Engineer', 5);

    assert.deepEqual(created, [{
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'deepseek-key',
    }]);
    assert.equal(requests[0].model, 'deepseek-v4-pro');
    assert.equal(result.length, 1);
    assert.equal(result[0].question, 'What is a closure?');
});

test('a legacy stored value or a never-touched admin selection still resolves to Groq\'s default model', async () => {
    for (const stored of [null, '', 'openai/gpt-oss-120b']) {
        const { router, created, requests } = routerFor(stored, SAMPLE_MCQS);
        const generateMCQs = createGenerateMCQs({ router });
        await generateMCQs('Some JD text', 'Some Role', 5);
        assert.equal(created[0].baseUrl, 'https://api.groq.com/openai/v1', String(stored));
        assert.equal(requests[0].model, 'openai/gpt-oss-120b', String(stored));
    }
});

test('an explicit Groq selection reaches Groq\'s endpoint', async () => {
    // llama-3.3-70b-versatile is enterprise-gated; opened here since this test is
    // about the request shape reaching Groq, not the gate.
    const { router, created, requests } = routerFor('groq:llama-3.3-70b-versatile', SAMPLE_MCQS, { env: { GROQ_ENTERPRISE: 'true' } });
    const generateMCQs = createGenerateMCQs({ router });
    await generateMCQs('Some JD text', 'Some Role', 5);

    assert.equal(created[0].baseUrl, 'https://api.groq.com/openai/v1');
    assert.equal(requests[0].model, 'llama-3.3-70b-versatile');
    assert.equal(requests[0].temperature, 0.2);
});

test('an MCQ generation failure returns an empty array, not a thrown error', async () => {
    const router = { chatCompletion: async () => { throw new Error('network down'); } };
    const generateMCQs = createGenerateMCQs({ router });

    const result = await generateMCQs('Some JD text', 'Some Role', 5);

    assert.deepEqual(result, []);
});

// DeepSeek lists exactly deepseek-flash and deepseek-v4-pro. A stored DeepSeek id
// outside that list would 400 on every MCQ call, so the router falls back to the
// default model and warns once.
test('a DeepSeek model id the provider does not list falls back to the default model, with a warning', async () => {
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
        const { router, created, requests } = routerFor('deepseek:deepseek-v5-brand-new', SAMPLE_MCQS, { env: {} });
        const generateMCQs = createGenerateMCQs({ router });
        await generateMCQs('Some JD text', 'Some Role', 1);

        assert.equal(created[0].provider, 'groq');
        assert.equal(requests[0].model, 'openai/gpt-oss-120b');
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /deepseek:deepseek-v5-brand-new/);
    } finally {
        console.warn = originalWarn;
    }
});

test('deepseek-v4-pro stays a selectable model for MCQ generation', async () => {
    const { router, created, requests } = routerFor('deepseek:deepseek-v4-pro', SAMPLE_MCQS, { env: {} });
    const generateMCQs = createGenerateMCQs({ router });
    await generateMCQs('Some JD text', 'Some Role', 1);
    assert.equal(created[0].provider, 'deepseek');
    assert.equal(requests[0].model, 'deepseek-v4-pro');
});
