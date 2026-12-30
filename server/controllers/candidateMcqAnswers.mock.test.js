/**
 * The MCQ answer key in mock interviews. A mock's MCQ bank is stored with correctOption
 * (and usually an explanation that names the right choice). A candidate may see that key
 * only in their own mock report once their MCQ submission is graded
 * (canRevealMcqAnswers). Starting, resuming, listing or fetching the mock happens
 * before that, so none of those responses may carry the key.
 *
 * prismaClient and the BYOK provider module are replaced in the require cache before the
 * controller loads, so no DB, key decryption or model call is involved.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    const mod = new Module(filename);
    mod.filename = filename;
    mod.loaded = true;
    mod.exports = exports;
    require.cache[filename] = mod;
    return exports;
};

const BANK = [
    { question: 'What does a closure capture?', options: ['Only globals', 'Its lexical scope', 'Nothing', 'The call stack'], correctOption: 1, explanation: 'A closure keeps its lexical scope, so option B is correct.' },
    { question: 'Is JavaScript single-threaded?', options: ['Yes', 'No'], correctOption: 0, explanation: 'Yes, one event loop.' },
];

const db = {};
stub('../utils/prismaClient', db);
stub('../utils/encryption', { decrypt: () => 'synthetic-key' });
stub('../services/multiAiProviderService', {
    generateMockMCQs: async () => BANK.map((q) => ({ ...q })),
    parseMockJDText: async () => ({ interviewQuestions: [] }),
    isRateLimitError: () => false,
    QUOTA_LIMIT_MESSAGE: 'quota',
    INVALID_KEY_MESSAGE: 'invalid key',
});

const ctrl = require('./mockInterviewController');

const call = async (handler, req) => {
    const out = { statusCode: 200, body: null };
    const res = {
        status(c) { out.statusCode = c; return this; },
        json(b) { out.body = b; return this; },
    };
    await handler(req, res);
    return out;
};

const candidate = { userId: 'cand-1', role: 'candidate' };

const assertMasked = (questions) => {
    assert.equal(questions.length, BANK.length);
    questions.forEach((q, i) => {
        assert.equal(q.question, BANK[i].question);
        assert.deepEqual(q.options, BANK[i].options);
        assert.equal('correctOption' in q, false, `correctOption leaked on question ${i}`);
        assert.equal('explanation' in q, false, `explanation leaked on question ${i}`);
    });
};
const assertNoKeyAnywhere = (body) => {
    const wire = JSON.stringify(body);
    assert.equal(wire.includes('correctOption'), false, 'correctOption is on the wire');
    assert.equal(wire.includes('option B is correct'), false, 'an explanation is on the wire');
};

const mockRow = (over = {}) => ({
    id: 'mock-1',
    candidateId: 'cand-1',
    jobId: null,
    customJdText: 'Synthetic JD: Node.js backend engineer.',
    jobTitle: 'Backend Engineer',
    techStack: '[]',
    rounds: JSON.stringify(['mcq', 'chat']),
    mcqCount: 5,
    chatCount: 3,
    videoCount: 0,
    status: 'active',
    interviewId: 'int-1',
    isFreeTrial: false,
    mcqQuestions: JSON.stringify(BANK),
    ...over,
});

test('starting a mock returns its freshly generated bank without the answer key', async () => {
    let storedBank = null;
    db.mockInterview = {
        findUnique: async () => mockRow({ status: 'pending_payment', interviewId: null, mcqQuestions: '[]' }),
        update: async ({ data }) => { storedBank = data.mcqQuestions; return mockRow({ ...data }); },
    };
    db.candidateAICredential = { findFirst: async () => ({ provider: 'deepseek', encryptedApiKey: 'enc' }) };
    db.candidate = { findUnique: async () => ({ resumeText: '' }) };
    db.interview = { create: async () => ({ id: 'int-1' }) };

    const out = await call(ctrl.payMockInterview, { params: { id: 'mock-1' }, user: candidate });

    assert.equal(out.statusCode, 200);
    assert.equal(out.body.nextRoute, '/mcq/int-1');
    assertMasked(out.body.mcqQuestions);
    assertMasked(JSON.parse(out.body.mock.mcqQuestions));
    assertNoKeyAnywhere(out.body);
    // Grading still needs the key: stored server-side, never sent.
    assert.equal(JSON.parse(storedBank)[1].correctOption, 0);
});

test('resuming a mock before the MCQ is submitted returns the bank without the answer key', async () => {
    db.mockInterview = { findUnique: async () => mockRow({ rounds: JSON.stringify(['mcq']) }) };
    db.interview = { findUnique: async () => ({ id: 'int-1', mcqResults: '[]', chatTranscript: '[]', videoRounds: '[]' }) };

    const out = await call(ctrl.continueMockInterview, { params: { id: 'mock-1' }, user: candidate });

    assert.equal(out.statusCode, 200);
    assert.equal(out.body.nextRoute, '/mcq/int-1');
    assertMasked(out.body.mcqQuestions);
    assertNoKeyAnywhere(out.body);
});

test('the candidate\'s mock list carries no answer key', async () => {
    db.mockInterview = { findMany: async () => [mockRow(), mockRow({ id: 'mock-2', mcqQuestions: '[]' })] };

    const out = await call(ctrl.getMyMockInterviews, { user: candidate });

    assert.equal(out.statusCode, 200);
    assert.equal(out.body.length, 2);
    assertMasked(JSON.parse(out.body[0].mcqQuestions));
    assert.equal(out.body[1].mcqQuestions, '[]');
    assert.equal(out.body[0].jobTitle, 'Backend Engineer');
    assertNoKeyAnywhere(out.body);
});

test('fetching one mock carries no answer key', async () => {
    db.mockInterview = { findUnique: async () => mockRow() };

    const out = await call(ctrl.getMockInterview, { params: { id: 'mock-1' }, user: candidate });

    assert.equal(out.statusCode, 200);
    assert.equal(out.body.id, 'mock-1');
    assertMasked(JSON.parse(out.body.mcqQuestions));
    assertNoKeyAnywhere(out.body);
});
