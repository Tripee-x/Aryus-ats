const test = require('node:test');
const assert = require('node:assert/strict');
const { createResumeExtractor } = require('./fallback');

const data = { candidateName: null, email: null, phoneNumber: null,
    currentOrPrimaryJobTitle: 'Engineer', normalizedRole: 'Java Developer',
    workSummary: 'Develops backend services.', primarySkills: ['Java'], technologies: ['Java'],
    domainKeywords: ['software'], yearsOfExperience: 5, location: null, currentEmployer: null };
const response = { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(data) } }] };
function fixture() {
    const calls = { groq: 0, openai: 0 };
    const provider = (name, key) => ({ name, maxRetries: 0,
        getActiveModel: async () => `${key}-model`, logUsage: async () => {},
        client: { chat: { completions: { create: async () => { calls[key]++; return response; } } } } });
    return { calls, groq: provider('GROQ', 'groq'), openai: provider('OPENAI', 'openai'), report: () => {} };
}

test('successful Groq extraction does not call OpenAI', async () => {
    const deps = fixture();
    assert.equal((await createResumeExtractor(deps)('resume')).extractionModel, 'groq-model');
    assert.deepEqual(deps.calls, { groq: 1, openai: 0 });
});

for (const status of [429, 500, 503, 401, 403, 404, undefined]) {
    test(`Groq ${status || 'connection error'} falls back to OpenAI`, async () => {
        const deps = fixture();
        deps.groq.client.chat.completions.create = async () => { throw Object.assign(new Error('private details'), { status }); };
        const events = [];
        deps.report = event => events.push(event);
        const result = await createResumeExtractor(deps)('resume');
        assert.equal(result.extractionModel, 'openai-model');
        assert.equal(deps.calls.openai, 1);
        assert.equal(events[0].status, status || null);
        assert.ok(!JSON.stringify(events).includes('private details'));
    });
}

test('Groq cooldown respects retry-after and probes again after expiry', async () => {
    const deps = fixture();
    let clock = 100;
    let attempts = 0;
    deps.now = () => clock;
    deps.groq.client.chat.completions.create = async () => {
        attempts++;
        if (attempts === 1) throw Object.assign(new Error('quota'), { status: 429, headers: new Headers({ 'retry-after': '120' }) });
        return response;
    };
    const extract = createResumeExtractor(deps);
    await extract('resume');
    clock += 61000;
    await extract('resume');
    assert.equal(attempts, 1);
    clock += 60000;
    assert.equal((await extract('resume')).extractionModel, 'groq-model');
    assert.equal(attempts, 2);
});

test('missing Groq key uses OpenAI directly', async () => {
    const deps = fixture();
    deps.groq.client = null;
    assert.equal((await createResumeExtractor(deps)('resume')).extractionModel, 'openai-model');
});

test('bad requests and malformed output do not silently switch providers', async () => {
    for (const malformed of [false, true]) {
        const deps = fixture();
        deps.groq.client.chat.completions.create = async () => {
            if (malformed) return { choices: [{ finish_reason: 'stop', message: { content: '{bad' } }] };
            throw Object.assign(new Error('bad request'), { status: 400 });
        };
        await assert.rejects(createResumeExtractor(deps)('resume'), { code: malformed ? 'INVALID_LLM_JSON' : 'GROQ_REQUEST_FAILED' });
        assert.equal(deps.calls.openai, 0);
    }
});

test('OpenAI failure retains its provider and retryability', async () => {
    const deps = fixture();
    deps.groq.client = null;
    deps.openai.client.chat.completions.create = async () => { throw Object.assign(new Error('quota'), { status: 429 }); };
    await assert.rejects(createResumeExtractor(deps)('resume'), { code: 'OPENAI_REQUEST_FAILED', retryable: true, status: 429 });
});

test('Groq outage falls back to DeepSeek before OpenAI', async () => {
    const deps = fixture();
    deps.calls.deepseek = 0;
    deps.deepseek = { ...deps.openai, name: 'DEEPSEEK', getActiveModel: async () => 'deepseek-model',
        client: { chat: { completions: { create: async () => { deps.calls.deepseek++; return response; } } } } };
    deps.groq.client.chat.completions.create = async () => { throw Object.assign(new Error('quota'), { status: 429 }); };
    assert.equal((await createResumeExtractor(deps)('resume')).extractionModel, 'deepseek-model');
    assert.deepEqual(deps.calls, { groq: 0, openai: 0, deepseek: 1 });
});

test('DeepSeek out of balance falls back to OpenAI', async () => {
    const deps = fixture();
    deps.deepseek = { ...deps.openai, name: 'DEEPSEEK',
        client: { chat: { completions: { create: async () => { throw Object.assign(new Error('balance'), { status: 402 }); } } } } };
    deps.groq.client.chat.completions.create = async () => { throw Object.assign(new Error('down'), { status: 503 }); };
    const events = [];
    deps.report = event => events.push(event);
    assert.equal((await createResumeExtractor(deps)('resume')).extractionModel, 'openai-model');
    assert.deepEqual(events.map(event => `${event.from}>${event.to}`), ['groq>deepseek', 'deepseek>openai']);
});
