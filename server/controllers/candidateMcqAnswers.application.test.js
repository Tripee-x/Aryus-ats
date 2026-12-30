/**
 * A candidate must never read an MCQ answer key before their own graded submission, on
 * any route. This file covers the candidate routes in applicationController that return
 * the stored bank early in the flow: correctOption and explanation must not be in them.
 *
 * Every lookup these handlers make goes through utils/prismaClient, which is replaced
 * in the require cache before the controller loads (the same pattern as
 * syncApplicationWithLatestScore.test.js), so no live DB or model call is involved.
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
    { question: 'Which HTTP verb is idempotent?', options: ['POST', 'PUT', 'PATCH', 'CONNECT'], correctOption: 1, explanation: 'PUT is idempotent, so option B is correct.', type: 'mcq' },
    { question: 'Have you shipped a REST API?', options: ['Yes', 'No'], correctOption: 0, explanation: 'Yes is expected.', type: 'yes_no' },
];
const GRADED = [
    { question: BANK[0].question, selectedOption: 1, correctOption: 1, isCorrect: true },
    { question: BANK[1].question, selectedOption: 1, correctOption: 0, isCorrect: false },
];

const db = {};
stub('../utils/prismaClient', db);
stub('../services/screeningBridge', { getServices: () => ({ db: {} }) });
stub('../services/ragService', { getOrCreateVectorStore: async () => null });
stub('../services/groq', {
    generateMcqQuestions: async () => BANK.map((q) => ({ ...q })),
    generateReport: async () => null,
});

const ctrl = require('./applicationController');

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

// Question text and options survive; correctOption and explanation never do.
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

const assignmentRow = (over = {}) => ({
    id: 'asg-1',
    applicationId: 'app-1',
    status: 'PENDING',
    settings: JSON.stringify({ mcqQuestions: 2 }),
    mcqQuestions: JSON.stringify(BANK),
    questionCount: 3,
    videoQuestionCount: 0,
    scheduledAt: null,
    durationMinutes: null,
    interviewId: null,
    interview: null,
    recruiter: { id: 'r-1', name: 'Sample Recruiter', companyName: 'Example Hiring Co' },
    ...over,
});

const applicationRow = (over = {}) => ({
    id: 'app-1',
    candidateId: 'cand-1',
    interviewAssignmentId: 'asg-1',
    status: 'interview_assigned',
    pipelineStage: 'ai_round',
    createdAt: new Date(0),
    job: { id: 'job-1', title: 'Backend Engineer' },
    candidate: { id: 'cand-1', name: 'Priya Sample', email: 'priya.sample@example.com', resumeText: '' },
    interviewResults: null,
    ...over,
});

test('the interview invite a candidate opens carries no answer key', async () => {
    db.application = { findFirst: async () => applicationRow() };
    db.interviewAssignment = { findUnique: async () => assignmentRow() };

    const out = await call(ctrl.getCandidateInterviewInvite, { params: { id: 'app-1' }, user: candidate });

    assert.equal(out.statusCode, 200);
    assertMasked(out.body.assignment.mcqQuestions);
    assert.equal(out.body.assignment.mcqQuestionCount, 2);
    assertNoKeyAnywhere(out.body);
});

test('resuming an already-started assigned interview returns the bank without its answer key', async () => {
    db.application = { findFirst: async () => applicationRow() };
    db.interviewAssignment = {
        findUnique: async () => assignmentRow({
            interviewId: 'int-1',
            interview: { id: 'int-1', questionCount: 3, videoQuestionCount: 0, chatTranscript: '[]', videoRounds: '[]', mcqResults: '[]' },
        }),
    };

    const out = await call(ctrl.startCandidateAssignedInterview, { params: { id: 'app-1' }, body: {}, user: candidate });

    assert.equal(out.statusCode, 200);
    assert.equal(out.body.nextRoute, '/mcq/int-1');
    assert.equal(typeof out.body.mcqQuestions, 'string', 'the client JSON.parses this field');
    assertMasked(JSON.parse(out.body.mcqQuestions));
    assertNoKeyAnywhere(out.body);
});

test('starting a fresh assigned interview returns the newly generated bank without its answer key', async () => {
    let storedBank = null;
    db.application = { findFirst: async () => applicationRow(), update: async () => ({}) };
    db.interviewAssignment = {
        findUnique: async () => assignmentRow(),
        update: async ({ data }) => { storedBank = data.mcqQuestions; return {}; },
    };
    db.interview = { create: async () => ({ id: 'int-2', resumeText: 'x' }) };

    const out = await call(ctrl.startCandidateAssignedInterview, { params: { id: 'app-1' }, body: {}, user: candidate });

    assert.equal(out.statusCode, 200);
    assert.equal(out.body.nextRoute, '/mcq/int-2');
    assert.equal(typeof out.body.mcqQuestions, 'string');
    assertMasked(JSON.parse(out.body.mcqQuestions));
    assertNoKeyAnywhere(out.body);
    // Grading still needs the key: it is stored server-side, just never sent.
    assert.equal(JSON.parse(storedBank)[0].correctOption, 1);
});

test('a candidate reading their own application sees neither the live bank key nor graded correctOption', async () => {
    db.application = { findUnique: async () => applicationRow() };
    db.interviewAssignment = {
        findUnique: async () => assignmentRow({
            interviewId: 'int-1',
            interview: { id: 'int-1', questionCount: 3, videoQuestionCount: 0, chatTranscript: '[]', videoRounds: '[]', mcqResults: JSON.stringify(GRADED) },
        }),
    };

    const out = await call(ctrl.getMyCandidateApplication, { params: { id: 'app-1' }, user: candidate });

    assert.equal(out.statusCode, 200);
    assert.equal('mcqQuestions' in out.body.interviewAssignment, false);
    assert.equal(out.body.interviewAssignment.mcqCompleted, true);
    assertNoKeyAnywhere(out.body);
});

test('an archived earlier attempt stays with the hiring team', async () => {
    // Reassignment archives the previous attempt, bank and graded results included, on the row.
    const interviewResults = JSON.stringify({ aiInterviewHistory: [{ archivedInterview: { id: 'int-0', mcqQuestions: JSON.stringify(BANK), mcqResults: JSON.stringify(GRADED) } }] });
    const row = applicationRow({ interviewAssignmentId: null, interviewResults });
    db.application = { findUnique: async () => row, findMany: async () => [row] };

    const detail = await call(ctrl.getMyCandidateApplication, { params: { id: 'app-1' }, user: candidate });
    const list = await call(ctrl.getMyApplications, { user: candidate });

    for (const body of [detail.body, list.body[0]]) {
        assert.equal(body.interviewResults, '[]');
        assertNoKeyAnywhere(body);
    }
});
