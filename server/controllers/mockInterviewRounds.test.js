/**
 * A mock interview with several rounds, from the server's side: the details name every
 * round, "Continue" opens the first unfinished one, the last round completes the mock, and
 * the report is written again when a round was added after it.
 * prismaClient, the model wrapper and the RAG service are replaced: no DB, no model call.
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
const db = {};
const reports = [];
stub('../utils/prismaClient', db);
stub('../services/ragService', { getOrCreateVectorStore: async () => null });
stub('../services/groq', {
    createModelRouter: () => ({}), logUsage: () => {},
    generateReport: async (_role, transcript, _videos, options) => {
        reports.push(options);
        return { score: 70, summary: 'ok', video_round_ratings: [], mcq_score: options.mcqScore, chat_score: options.includeChatScore ? 60 : null };
    },
});
const interviews = require('./interviewController');
const mocks = require('./mockInterviewController');

const user = { userId: 'c1', role: 'candidate' };
const DONE = 'Thanks for your responses. Your AI assessment has been submitted for review.';
const WELCOME = { sender: 'ai', text: 'Welcome.' };
const BANK = [{ question: 'Q1', options: ['a', 'b'], correctOption: 0 }];
let interview, mock;

const setup = (rounds) => {
    reports.length = 0;
    interview = {
        id: 'i1', candidateId: 'c1', jobRole: 'Dev', mcqResults: '[]', videoRounds: null, aiReport: null, sampleQuestions: null,
        questionCount: rounds.includes('chat') ? 2 : 0, videoQuestionCount: 0,
        chatTranscript: JSON.stringify(rounds.includes('chat') ? [WELCOME] : []),
    };
    mock = { id: 'm1', candidateId: 'c1', interviewId: 'i1', status: 'active', isFreeTrial: true, rounds: JSON.stringify(rounds), mcqQuestions: JSON.stringify(rounds.includes('mcq') ? BANK : []) };
    db.interview = {
        findUnique: async ({ select }) => (select ? { proctoringSnapshots: [] } : { ...interview }),
        update: async ({ data }) => Object.assign(interview, data),
    };
    db.mockInterview = {
        findFirst: async () => ({ ...mock }), findUnique: async () => ({ ...mock }),
        update: async ({ data }) => Object.assign(mock, data),
        updateMany: async ({ data }) => { Object.assign(mock, data); return { count: 1 }; },
    };
    db.interviewAssignment = { findFirst: async () => null };
};
const call = async (handler, req) => {
    const out = { status: 200 };
    await handler({ user, query: {}, params: {}, body: {}, ...req }, { status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    return out.body;
};
const details = () => call(interviews.getInterviewDetails, { params: { id: 'i1' } });
const next = async () => (await call(mocks.continueMockInterview, { params: { id: 'm1' } })).nextRoute;
const report = () => call(interviews.getReport, { params: { id: 'i1' } });
const submitMcq = () => call(interviews.submitMcqResults, { body: { interviewId: 'i1', selectedOptions: [0] } });
const finishChat = () => {
    interview.chatTranscript = JSON.stringify([WELCOME, { sender: 'user', text: 'one' }, { sender: 'ai', text: 'And?' }]);
    return call(interviews.chat, { body: { interviewId: 'i1', message: 'two' } });
};

test('MCQ and chat: each round in turn, one report with both, then completed', async () => {
    setup(['mcq', 'chat']);
    const first = (await details()).assignment;
    assert.equal(first.questionCount, 2);
    assert.equal(first.videoQuestionCount, 0);
    assert.equal(first.chatCompleted, false);
    assert.equal(await next(), '/mcq/i1');

    await submitMcq();
    assert.equal(mock.status, 'active');
    assert.equal(await next(), '/chat/i1');
    assert.equal((await report()).report.chat_score, null);

    await finishChat();
    assert.equal(mock.status, 'completed');
    assert.equal((await details()).assignment.chatCompleted, true);
    assert.equal(await next(), '/report/i1');
    assert.equal((await report()).report.chat_score, 60);
    await report();
    assert.equal(reports.length, 2, 'an unchanged interview is not graded again');
    assert.equal(reports[1].mcqScore, 100);
});

test('a report opened halfway through the chat is written again when it is finished', async () => {
    setup(['chat']);
    interview.chatTranscript = JSON.stringify([WELCOME, { sender: 'user', text: 'one' }, { sender: 'ai', text: 'And?' }]);
    await report();
    await finishChat();
    await report();
    assert.equal(reports.length, 2);
});

test('a single round completes the mock, and an early look does not freeze the report', async () => {
    setup(['mcq']);
    await report();
    await submitMcq();
    assert.equal(mock.status, 'completed');
    assert.equal((await report()).report.mcq_score, 100);

    setup(['chat']);
    assert.equal(await next(), '/chat/i1');
    await finishChat();
    assert.equal(mock.status, 'completed');
});

test('a mock finished before this was recorded is completed when its report is opened', async () => {
    setup(['mcq']);
    interview.mcqResults = JSON.stringify([{ question: 'Q1', isCorrect: true }]);
    await report();
    assert.equal(mock.status, 'completed');
});

test('a completed mock cannot be started a second time', async () => {
    setup(['mcq']);
    mock.status = 'completed';
    const out = {};
    await mocks.payMockInterview({ user, params: { id: 'm1' }, body: {} }, { status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } });
    assert.equal(out.status, 400);
    assert.equal(out.body.interviewId, 'i1');
});
