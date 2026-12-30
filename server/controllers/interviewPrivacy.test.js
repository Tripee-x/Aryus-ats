'use strict';
/**
 * What the interview and phone-screening prompts may contain of a resume: the work and the
 * first name, never contact details. And a demo refusal is answered as one, instead of
 * being replaced by a canned question. The network call, the database and embeddings are
 * replaced; the prompts are the app's own.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    const mod = new Module(filename);
    Object.assign(mod, { filename, loaded: true, exports });
    require.cache[filename] = mod;
};

const RESUME = 'Priya Sharma\npriya.sharma@example.com | +91 98765 43210 | linkedin.com/in/priyasharma\nPAN: ABCDE1234F\nEXPERIENCE\nZenith Payments, Backend Engineer (Jan 2020 - Present)\nPriya built the settlement service in Node.js.';
const SECRETS = ['Sharma', 'example.com', '98765', 'linkedin.com', 'ABCDE1234F'];

const db = {
    aIConfig: { findUnique: async () => ({ value: 'deepseek:deepseek-flash' }), findFirst: async () => ({ value: 'deepseek:deepseek-flash' }) },
    aILog: { create: async () => ({}) },
    candidate: { findUnique: async () => ({ id: 'c1', name: 'Priya Sharma' }) },
    mockInterview: { findFirst: async () => null },
    interviewAssignment: { findFirst: async () => null, findUnique: async () => null },
    application: { findFirst: async () => null },
};
stub('../utils/prismaClient', db);

const prompts = [];
let answer = async () => '{}';
const { DemoError } = require('../services/demo/config');
const { aiGate } = require('../services/demo/aiGate');
process.env.DEEPSEEK_API_KEY = 'test-key';
const OpenAI = require('openai');
const Completions = Object.getPrototypeOf(new OpenAI({ apiKey: 'x' }).chat.completions);
Completions.create = async (params) => {
    prompts.push(JSON.stringify(params.messages));
    return { choices: [{ message: { content: await answer() } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
};

const interviews = require('./interviewController');
const { generateMcqQuestions, generateReport, createModelRouter } = require('../services/groq');
const { prepareVoiceQuestions, evaluateAnswer } = require('../services/voiceScreeningAIService');

const call = async (handler, req) => {
    const out = { status: 200 };
    const res = { status(s) { out.status = s; return this; }, json(b) { out.body = b; return this; } };
    await handler(req, res);
    return out;
};
const interview = (over = {}) => ({
    id: 'i1', candidateId: 'c1', jobRole: 'Backend Engineer', resumeText: RESUME, questionCount: 4, videoQuestionCount: 0,
    chatTranscript: JSON.stringify([{ sender: 'ai', text: 'Introduce yourself.' }]), sampleQuestions: null, techStack: null, ...over,
});
const assertPrivate = () => {
    assert.ok(prompts.length > 0);
    for (const prompt of prompts) for (const secret of SECRETS) assert.equal(prompt.includes(secret), false, secret);
};

test('chat and video topics see the work and the first name only', async () => {
    db.interview = { findUnique: async () => interview(), update: async () => ({}) };
    prompts.length = 0;
    answer = async () => 'How did you design the settlement service?';
    const chat = await call(interviews.chat, { user: { userId: 'c1' }, body: { interviewId: 'i1', message: 'I build backends.' } });
    assert.equal(chat.body.reply, 'How did you design the settlement service?');
    answer = async () => '["One?"]';
    assert.deepEqual((await call(interviews.getTopics, { user: { userId: 'c1' }, params: { id: 'i1' } })).body, { topics: ['One?'] });
    assert.equal(prompts.length, 2);
    assertPrivate();
    assert.ok(prompts[0].includes('settlement service in Node.js') && prompts[0].includes('Priya'));
});

test('questions made when an interview starts are written from the masked resume', async () => {
    prompts.length = 0;
    answer = async () => JSON.stringify({ questions: [{ question: 'Q?', options: ['a', 'b', 'c', 'd'], correctOption: 0 }] });
    db.candidate.findUnique = async () => ({ id: 'c1', name: 'Priya Sharma', email: 'priya.sharma@example.com', resumeText: RESUME });
    db.interviewAssignment.findUnique = async () => ({ id: 'a1', candidateEmail: 'priya.sharma@example.com', jobRole: 'Backend Engineer', settings: '{"mcqQuestions":1}', mcqQuestions: '[]', sampleQuestions: '[]', questionCount: 2, videoQuestionCount: 0 });
    db.interviewAssignment.update = async () => ({});
    let stored;
    db.interview = { create: async ({ data }) => { stored = data; return { id: 'i2', ...data }; } };
    assert.equal((await call(interviews.startInterview, { body: { assignmentId: 'a1' }, userId: 'c1' })).status, 200);
    assertPrivate();
    assert.equal(stored.resumeText, RESUME, 'the stored resume is not changed');
});

test('phone screening sees the first name and no contact details', async () => {
    prompts.length = 0;
    answer = async () => '{}';
    await prepareVoiceQuestions({ rawQuestions: ['Notice period?'], candidateName: 'Priya Sharma', jobTitle: 'Engineer', resumeText: RESUME });
    await evaluateAnswer({ question: { question: 'Notice period?' }, answer: '30 days', candidateName: 'Priya Sharma', jobTitle: 'Engineer', resumeText: RESUME });
    assert.equal(prompts.length, 2);
    assertPrivate();
});

test('a demo refusal is answered as a refusal, not covered by a canned reply', async (t) => {
    t.mock.method(aiGate, 'run', async () => { throw new DemoError('DEMO_AI_BUDGET_REACHED'); });
    let saved = 0;
    db.interview = { findUnique: async () => interview(), update: async () => { saved += 1; } };
    for (const [handler, req] of [[interviews.chat, { user: { userId: 'c1' }, body: { interviewId: 'i1', message: 'Hi' } }], [interviews.getTopics, { user: { userId: 'c1' }, params: { id: 'i1' } }]]) {
        const { status, body } = await call(handler, req);
        assert.deepEqual([status, body.code], [429, 'DEMO_AI_BUDGET_REACHED']);
    }
    assert.equal(saved, 0, 'the question can be asked again later');
    await assert.rejects(generateMcqQuestions('Engineer', 'JD', 3), { code: 'DEMO_AI_BUDGET_REACHED' });
    await assert.rejects(require('./mockInterviewController').createGenerateMCQs({ router: createModelRouter({ readActiveValue: async () => 'deepseek:deepseek-flash' }) })('JD', 'Engineer', 3), { code: 'DEMO_AI_BUDGET_REACHED' });
});

test('a report is asked about the text of an assigned question, stored as text or as an object', async () => {
    prompts.length = 0;
    answer = async () => '{}';
    await generateReport('Engineer', [{ sender: 'user', text: 'Hello' }], [], { hrQuestions: ['Why this role?', { question: 'How do you test?', category: 'technical' }] });
    assert.ok(prompts[0].includes('1. Why this role?') && prompts[0].includes('2. How do you test?'));
});
