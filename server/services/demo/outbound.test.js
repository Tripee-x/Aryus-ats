'use strict';
// In demo mode nothing leaves the process, even with every key configured. fetch,
// the mail transport and the Twilio client are replaced by ones that fail the test.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

Object.assign(process.env, {
    DATABASE_URL: process.env.DATABASE_URL || 'postgresql://ci:ci@localhost:5432/ci',
    BREVO_API_KEY: 'key', SMTP_HOST: 'smtp.example.com', SMTP_USER: 'u', SMTP_PASS: 'p', PUBLIC_BASE_URL: 'https://demo.example.com',
    TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', TWILIO_PHONE_NUMBER: '+15005550006', DEEPSEEK_API_KEY: 'key', GROQ_API_KEY: 'key', OPENAI_API_KEY: 'key',
});
delete process.env.DEMO_AI_DAILY_BUDGET_USD;

const sent = [];
const load = Module._load;
Module._load = function patched(request, ...rest) {
    if (request === 'nodemailer') return { createTransport: () => ({ sendMail: async () => sent.push('smtp'), verify: async () => true }) };
    if (request === 'twilio') return Object.assign(() => ({ calls: { create: async () => sent.push('call') } }), { default: null });
    return load.call(this, request, ...rest);
};
globalThis.fetch = async (url) => { sent.push(String(url)); throw new Error('network used'); };

const { sendEmail } = require('../emailService');
const { createOutboundCall } = require('../voiceScreeningService');
const ai = require('../multiAiProviderService');
const groq = require('../groq');
const { createAiGateway } = require('../ai/gateway');

test.beforeEach(() => { process.env.DEMO_MODE = 'true'; sent.length = 0; });
test.after(() => { delete process.env.DEMO_MODE; });
const refusedWith = (code) => (err) => err.code === code;

test('email is skipped quietly, whichever transport is configured', async () => {
    const result = await sendEmail('visitor@example.com', 'Subject', '<p>Hello</p>');
    assert.equal(result.suppressed, true);
    assert.deepEqual(sent, []);
});

test('phone calls are refused before Twilio is reached', async () => {
    await assert.rejects(createOutboundCall({ id: 's', phone: '+919999999999' }), refusedWith('DEMO_EXTERNAL_DISABLED'));
    assert.deepEqual(sent, []);
});

test('a visitor\'s own AI key is never validated or used', async () => {
    const key = 'sk-visitor-0123456789abcdef';
    await assert.rejects(async () => ai.validateApiKey('openai', key), refusedWith('DEMO_EXTERNAL_DISABLED'));
    await assert.rejects(async () => ai.checkKeyHealth('openai', key), refusedWith('DEMO_EXTERNAL_DISABLED'));
    await assert.rejects(async () => ai.callAiProvider({ provider: 'openai', apiKey: key, messages: [] }), refusedWith('DEMO_EXTERNAL_DISABLED'));
    assert.deepEqual(sent, []);
});

test('model calls are refused before any network use: screening gateway, interview chat, audio', async () => {
    const gateway = createAiGateway({ clientFactory: () => { sent.push('client'); return {}; } });
    await assert.rejects(gateway.runStructuredCall({ provider: 'deepseek', feature: 'JD_ANALYSIS', system: 's', prompt: 'p' }), refusedWith('DEMO_AI_DISABLED'));
    const router = groq.createModelRouter({ readActiveValue: async () => 'deepseek:deepseek-flash', createClient: () => { sent.push('client'); return {}; } });
    await assert.rejects(router.chatCompletion({ messages: [] }), refusedWith('DEMO_AI_DISABLED'));
    const report = await groq.generateReport('Engineer', [{ sender: 'user', text: 'hello' }], []);
    assert.equal(report.generation_failed, true, 'a refused report is a failed one, never an invented one');
    assert.deepEqual(sent, []);
});
