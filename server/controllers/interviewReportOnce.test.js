/**
 * GET /api/report/:id generates the interview report at most once per request, with the
 * MCQ score included, and retries a failed report only when the viewer asks for it
 * (?retry=1), because every generation is a paid model call.
 *
 * prismaClient, the RAG service and the model wrapper are replaced in the require cache
 * before the controller loads, so no DB or model call is involved.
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

const calls = [];
let nextReport = null;
const db = {};
stub('../utils/prismaClient', db);
stub('../services/ragService', { getOrCreateVectorStore: async () => null });
stub('../services/groq', {
    generateReport: async (...args) => {
        calls.push(args);
        return nextReport;
    },
});

const interviewCtrl = require('./interviewController');

const call = async (req) => {
    const out = { statusCode: 200, body: null };
    const res = {
        status(c) { out.statusCode = c; return this; },
        json(b) { out.body = b; return this; },
    };
    await interviewCtrl.getReport(req, res);
    return out;
};

const staff = { userId: 'rm-1', role: 'recruitment_manager' };
const GRADED = [{ question: 'Q1', selectedOption: 1, correctOption: 1, isCorrect: true }];
const TRANSCRIPT = [
    { sender: 'ai', text: 'Tell me about a service you built.' },
    { sender: 'user', text: 'I built a payments API.' },
];

const setup = ({ aiReport = null, mcqResults = GRADED } = {}) => {
    const row = {
        id: 'int-1',
        jobRole: 'Backend Engineer',
        aiReport,
        chatTranscript: JSON.stringify(TRANSCRIPT),
        videoRounds: '[]',
        mcqResults: JSON.stringify(mcqResults),
        questionCount: 2,
        sampleQuestions: null,
    };
    const writes = [];
    db.interview = {
        findUnique: async ({ select }) => (select ? { proctoringSnapshots: [] } : row),
        update: async ({ data }) => { writes.push(data); row.aiReport = data.aiReport; return row; },
    };
    db.mockInterview = { findFirst: async () => null };
    db.interviewAssignment = { findFirst: async () => ({ id: 'as-1', applicationId: null, recruiterId: staff.userId, status: 'COMPLETED', mcqQuestions: '[]' }) };
    calls.length = 0;
    return { row, writes };
};

const GOOD = { score: 80, summary: 'Solid.', strengths: ['APIs'], areas_for_improvement: [], video_round_ratings: [], mcq_score: 100 };
// A failed generation stores no score. A placeholder would be counted by the
// dashboard averages as a real result.
const FAILED = { score: null, summary: 'AI analysis failed.', strengths: [], areas_for_improvement: [], video_round_ratings: [], generation_failed: true };

test('a first view with MCQ results generates the report once, with the MCQ score folded in', async () => {
    const { writes } = setup();
    nextReport = GOOD;

    const out = await call({ params: { id: 'int-1' }, query: {}, user: staff });

    assert.equal(out.statusCode, 200);
    assert.equal(calls.length, 1, 'generateReport ran more than once in one request');
    const options = calls[0][3];
    assert.equal(options.mcqScore, 100);
    assert.deepEqual(options.mcqResults, GRADED);
    assert.equal(options.includeChatScore, true);
    assert.equal(writes.length, 1);
    assert.equal(out.body.report.summary, 'Solid.');
});

test('a stored report that already has everything is served without a model call', async () => {
    setup({ aiReport: JSON.stringify(GOOD) });

    const out = await call({ params: { id: 'int-1' }, query: {}, user: staff });

    assert.equal(out.statusCode, 200);
    assert.equal(calls.length, 0);
    assert.equal(out.body.report.summary, 'Solid.');
});

test('a stored report without the MCQ score is regenerated once to fold it in', async () => {
    const { mcq_score: _dropped, ...noMcq } = GOOD;
    setup({ aiReport: JSON.stringify(noMcq) });
    nextReport = GOOD;

    await call({ params: { id: 'int-1' }, query: {}, user: staff });

    assert.equal(calls.length, 1);
});

test('a report whose generation failed is not regenerated on a plain view', async () => {
    const { writes } = setup({ aiReport: JSON.stringify(FAILED) });
    nextReport = GOOD;

    const out = await call({ params: { id: 'int-1' }, query: {}, user: staff });

    assert.equal(out.statusCode, 200);
    assert.equal(calls.length, 0, 'a view after a failure paid for another generation');
    assert.equal(writes.length, 0);
    assert.equal(out.body.report.generation_failed, true);
});

test('a failed report stored before the flag existed is recognised by its fallback summary', async () => {
    const { generation_failed: _flag, ...legacy } = FAILED;
    setup({ aiReport: JSON.stringify({ ...legacy, score: 75, summary: 'AI analysis failed. Defaulting to passing score due to technical issues.' }) });

    const out = await call({ params: { id: 'int-1' }, query: {}, user: staff });

    assert.equal(calls.length, 0);
    assert.equal(out.body.report.generation_failed, true, 'the page needs the flag to offer a retry');
    assert.equal(out.body.report.score, null, 'the legacy fallback 75 was never a real score');
});

test('an explicit retry regenerates a failed report once', async () => {
    const { writes } = setup({ aiReport: JSON.stringify(FAILED) });
    nextReport = GOOD;

    const out = await call({ params: { id: 'int-1' }, query: { retry: '1' }, user: staff });

    assert.equal(calls.length, 1);
    assert.equal(writes.length, 1);
    assert.equal(out.body.report.summary, 'Solid.');
});

test('retry on a report that did not fail makes no model call', async () => {
    setup({ aiReport: JSON.stringify(GOOD) });

    await call({ params: { id: 'int-1' }, query: { retry: '1' }, user: staff });

    assert.equal(calls.length, 0);
});
