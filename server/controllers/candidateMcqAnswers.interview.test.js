/**
 * Two routes where a candidate could meet the MCQ answer key of an assigned interview:
 *   - POST /api/start (interviewController.startInterview) returns the assignment's MCQ
 *     bank as the candidate starts it.
 *   - GET /api/user (userController.getProfile) lists the candidate's interviews; the
 *     graded mcqResults, which carry correctOption, are not part of that list.
 *
 * prismaClient and the RAG service are replaced in the require cache before the
 * controllers load, so no DB or model call is involved.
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
    { question: 'Which index type suits range queries?', options: ['Hash', 'B-tree', 'Bitmap', 'None'], correctOption: 1, explanation: 'B-tree keeps order, so option B is correct.', type: 'mcq' },
];
const GRADED = [{ question: BANK[0].question, selectedOption: 0, correctOption: 1, isCorrect: false }];

const db = {};
stub('../utils/prismaClient', db);
stub('../services/ragService', { getOrCreateVectorStore: async () => null });

const interviewCtrl = require('./interviewController');
const userCtrl = require('./userController');

const call = async (handler, req) => {
    const out = { statusCode: 200, body: null };
    const res = {
        status(c) { out.statusCode = c; return this; },
        json(b) { out.body = b; return this; },
    };
    await handler(req, res);
    return out;
};

test('starting an assigned interview through /api/start returns the bank without the answer key', async () => {
    db.interviewAssignment = {
        findUnique: async () => ({
            id: 'asg-1', candidateEmail: 'priya.sample@example.com', interviewId: null, jobRole: 'Backend Engineer',
            settings: JSON.stringify({ mcqQuestions: 1 }), mcqQuestions: JSON.stringify(BANK),
            sampleQuestions: '[]', techStack: null, experienceYears: null, questionCount: 3, videoQuestionCount: 0,
        }),
        update: async () => ({}),
    };
    db.candidate = { findUnique: async () => ({ id: 'cand-1', email: 'priya.sample@example.com', resumeText: 'Synthetic resume.' }) };
    db.interview = { create: async ({ data }) => ({ id: 'int-1', ...data }) };

    const out = await call(interviewCtrl.startInterview, {
        body: { assignmentId: 'asg-1' }, userId: 'cand-1', user: { userId: 'cand-1', role: 'candidate' },
    });

    assert.equal(out.statusCode, 200);
    assert.equal(out.body.interviewId, 'int-1');
    assert.equal(typeof out.body.mcqQuestions, 'string', 'the client JSON.parses this field');
    const questions = JSON.parse(out.body.mcqQuestions);
    assert.deepEqual(questions, [{ question: BANK[0].question, options: BANK[0].options, type: 'mcq' }]);
    assert.equal(JSON.stringify(out.body).includes('correctOption'), false);
});

test('a candidate\'s own profile carries no graded MCQ results', async () => {
    db.candidate = {
        findUnique: async () => ({
            id: 'cand-1', name: 'Priya Sample', email: 'priya.sample@example.com', password: 'hash',
            interviews: [
                { id: 'int-assigned', mcqResults: JSON.stringify(GRADED), aiReport: '{"x":1}' },
                { id: 'int-mock', mcqResults: JSON.stringify(GRADED), aiReport: '{"x":2}' },
            ],
            experiences: [], educations: [], projects: [],
        }),
    };
    db.mockInterview = { findMany: async () => [{ interviewId: 'int-mock' }] };

    const out = await call(userCtrl.getProfile, { user: { userId: 'cand-1', role: 'candidate' } });

    assert.equal(out.statusCode, 200);
    assert.equal('password' in out.body, false);
    const [assigned, mock] = out.body.interviews;
    assert.equal(assigned.aiReport, null);
    assert.equal(mock.aiReport, '{"x":2}');
    assert.equal(JSON.stringify(out.body).includes('correctOption'), false);
});
