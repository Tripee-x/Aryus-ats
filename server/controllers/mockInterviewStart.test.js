'use strict';
/** Starting a mock interview takes several model calls: once per mock, and only the calls its rounds need. */
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    const mod = new Module(filename);
    Object.assign(mod, { filename, loaded: true, exports });
    require.cache[filename] = mod;
};
const db = {};
stub('../utils/prismaClient', db);
const calls = [];
let work = async () => {};
stub('../services/jdParserService', { parseJDText: async (text, options) => { calls.push(['jd', options]); await work(); return { interviewQuestions: ['A?', 'B?', 'C?', 'D?'] }; } });
stub('../utils/encryption', { decrypt: () => 'k' });
stub('../services/multiAiProviderService', {
    generateMockMCQs: async () => { calls.push(['mcq']); return []; },
    parseMockJDText: async () => { calls.push(['jd']); return { interviewQuestions: ['A?'] }; },
    isRateLimitError: () => false,
});
const ctrl = require('./mockInterviewController');

let mock;
let interviews;
let deleted;
const reset = (over = {}) => {
    calls.length = 0; interviews = []; deleted = []; work = async () => {};
    mock = { id: 'm1', candidateId: 'c1', customJdText: 'Node.js engineer', jobTitle: 'Engineer', techStack: '[]', rounds: '["chat"]', chatCount: 4, status: 'pending_payment', isFreeTrial: true, mcqQuestions: '[]', ...over };
};
Object.assign(db, {
    mockInterview: {
        findUnique: async () => ({ ...mock }),
        update: async ({ data }) => Object.assign(mock, data),
        count: async () => 0,
        deleteMany: async (query) => { deleted.push(query); return { count: 0 }; },
        create: async ({ data }) => ({ id: 'm2', ...data }),
    },
    candidate: { findUnique: async () => ({ resumeText: '' }) },
    candidateAICredential: { findFirst: async () => ({ provider: 'deepseek', encryptedApiKey: 'x' }) },
    interview: { create: async ({ data }) => { interviews.push(data); return { id: `i${interviews.length}`, ...data }; } },
});
const start = async (userId = 'c1') => {
    const out = { status: 200 };
    const res = { status(s) { out.status = s; return this; }, json(b) { out.body = b; return this; } };
    await ctrl.payMockInterview({ params: { id: 'm1' }, user: { userId } }, res);
    return out;
};

test('two starts at once make one interview, and both get it', async () => {
    reset();
    const waiting = [];
    work = () => new Promise((r) => { waiting.push(r); });
    const both = [start(), start()];
    const stranger = await start('someone-else');
    assert.equal(stranger.status, 403, 'another person never joins a start');
    await new Promise((r) => { setTimeout(r, 20); });
    waiting.forEach((release) => release());
    const [a, b] = await Promise.all(both);
    assert.deepEqual([a.status, b.status, a.body.interviewId, b.body.interviewId], [200, 200, 'i1', 'i1']);
    assert.equal(interviews.length, 1);
    assert.equal(calls.length, 1);
    assert.equal((await start()).status, 400, 'afterwards it is already started');
});

test('a start that failed can be tried again', async () => {
    reset();
    work = async () => { throw new Error('model down'); };
    assert.equal((await start()).status, 500);
    work = async () => {};
    assert.equal((await start()).status, 200);
});

test('chat questions are written only for a chat round, and only as many as it asks', async () => {
    reset();
    await start();
    assert.deepEqual(calls, [['jd', { maxQuestions: 4 }]]);
    for (const isFreeTrial of [true, false]) {
        reset({ rounds: '["video"]', isFreeTrial });
        assert.equal((await start()).status, 200);
        assert.deepEqual(calls, [], 'no chat round, no questions to write');
    }
});

test('in the demo, one visitor\'s new mock does not delete the one another is starting', async () => {
    const create = async () => {
        const res = { status() { return this; }, json() { return this; } };
        await ctrl.createMockInterview({ user: { userId: 'c1' }, body: { customJdText: 'x', rounds: ['chat'] } }, res);
    };
    reset();
    const saved = process.env.DEMO_MODE;
    try {
        process.env.DEMO_MODE = 'true';
        await create();
        assert.equal(deleted.length, 0);
        process.env.DEMO_MODE = '';
        await create();
        assert.equal(deleted.length, 1);
    } finally { if (saved === undefined) delete process.env.DEMO_MODE; else process.env.DEMO_MODE = saved; }
});
