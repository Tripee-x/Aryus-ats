/**
 * An interview is taken by its own candidate, and read by staff with access to
 * the job it belongs to. Everybody else is told it does not exist.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const stub = (request, exports) => {
    const path = require.resolve(request);
    require.cache[path] = { id: path, filename: path, loaded: true, exports };
};
let writes = 0;
let interview;
let assignment;
let mock;
const write = async () => { writes += 1; return {}; };
const STAFF = {
    'staff-a': { id: 'staff-a', companyId: 'company-a', companyIds: '["company-a"]' },
    'staff-b': { id: 'staff-b', companyId: 'company-b', companyIds: '["company-b"]' },
};
stub('../utils/prismaClient', {
    interview: { findUnique: async ({ where }) => (where.id === 'int-1' ? interview : null), update: write },
    interviewAssignment: { findFirst: async () => assignment, update: write, updateMany: write },
    mockInterview: { findFirst: async () => mock },
    application: { findUnique: async () => ({ id: 'app-1', jobId: 'job-1', pipelineStage: 'ai_round', reviewerAssignments: '[]' }), update: write },
    job: { findUnique: async () => ({ id: 'job-1', companyId: 'company-a', groupId: null }) },
    staff: { findUnique: async ({ where }) => STAFF[where.id] || null },
    company: { findMany: async () => [] },
    candidate: { findUnique: async () => null },
    activityLog: { create: write },
    $transaction: async (work) => (typeof work === 'function' ? work({}) : Promise.all(work)),
    $executeRaw: write,
});

const ctrl = require('./interviewController');

test.beforeEach(() => {
    writes = 0;
    mock = null;
    interview = { id: 'int-1', candidateId: 'cand-1', jobRole: 'Test Engineer', questionCount: 0, videoQuestionCount: 1, chatTranscript: '[]', videoRounds: '[]', mcqResults: '[]', aiReport: null };
    assignment = { id: 'as-1', interviewId: 'int-1', applicationId: 'app-1', status: 'PENDING', mcqQuestions: '[]', settings: '{}' };
});

const call = async (name, user, id = 'int-1') => {
    const out = { status: 200 };
    const res = { status(code) { out.status = code; return this; }, json(body) { out.body = body; return this; } };
    await ctrl[name]({
        user,
        params: { id },
        body: { interviewId: id, message: 'Hello', roundNumber: '1', reason: 'Tab hidden', round: 'chat', imageData: 'data:image/jpeg;base64,AAAA', results: [] },
        query: {},
        file: { size: 5000, path: '/nonexistent/answer.webm' },
    }, res);
    return out;
};

const owner = { userId: 'cand-1', role: 'candidate', roles: ['candidate'] };
const otherCandidate = { userId: 'cand-2', role: 'candidate', roles: ['candidate'] };
const recruiter = (id) => ({ userId: id, role: 'recruiter', roles: ['recruiter'] });
const manager = (id) => ({ userId: id, role: 'recruitment_manager', roles: ['recruitment_manager'] });

const TAKING = ['chat', 'getTopics', 'initVideoRound', 'submitVideoRound', 'abandonVideoInterview', 'recordCheatWarning', 'recordProctoringSnapshot', 'submitMcqResults'];

test('only the candidate of an interview takes part in it', async () => {
    for (const name of TAKING) {
        const missing = await call(name, otherCandidate, 'int-missing');
        assert.equal(missing.status, 404, name);
        for (const user of [otherCandidate, recruiter('staff-a')]) assert.deepEqual(await call(name, user), missing, `${name} ${user.role}`);
        interview.candidateId = null;
        assert.deepEqual(await call(name, otherCandidate), missing, `${name}, interview without a candidate`);
        interview.candidateId = 'cand-1';
    }
    assert.equal(writes, 0);
    assert.equal((await call('recordCheatWarning', owner)).status, 200);
    assert.equal((await call('recordProctoringSnapshot', owner)).status, 200);
    assert.equal(writes, 2);
});

test('an interview is read or skipped by its candidate and by staff with access to the job', async () => {
    for (const name of ['getInterviewDetails', 'skipInterview']) {
        const missing = await call(name, otherCandidate, 'int-missing');
        assert.equal(missing.status, 404, name);
        for (const user of [otherCandidate, recruiter('staff-b')]) assert.deepEqual(await call(name, user), missing, `${name} ${user.userId}`);
    }
    assert.equal(writes, 0);
    assert.equal((await call('getInterviewDetails', owner)).status, 200);
    assert.equal((await call('getInterviewDetails', recruiter('staff-a'))).status, 200);
    assignment.status = 'SKIPPED';
    assert.equal((await call('skipInterview', recruiter('staff-a'))).status, 200);
});

test('an interview report needs access to the job of its application', async () => {
    assignment.status = 'COMPLETED';
    interview.aiReport = JSON.stringify({ summary: 'Good', overallScore: 7 });
    assert.equal((await call('getReport', manager('staff-b'))).status, 403);
    assert.equal((await call('getReport', manager('staff-a'))).status, 200);
});

test('an interview without an application is read by the person who assigned it', async () => {
    assignment = { ...assignment, applicationId: null, recruiterId: 'staff-a', status: 'COMPLETED' };
    interview.aiReport = JSON.stringify({ summary: 'Good', overallScore: 7 });
    const root = { userId: 'root', role: 'super_admin', roles: ['super_admin'] };
    for (const user of [manager('staff-a'), root]) {
        assert.equal((await call('getReport', user)).status, 200, user.userId);
        assert.equal((await call('getInterviewDetails', user)).status, 200, user.userId);
    }
    assert.equal((await call('getReport', manager('staff-b'))).status, 403);
    assert.equal((await call('getInterviewDetails', manager('staff-b'))).status, 404);
});

test('a practice interview is private to its candidate', async () => {
    assignment = null;
    mock = { id: 'mock-1', interviewId: 'int-1', candidateId: 'cand-1', mcqQuestions: '[]' };
    interview.aiReport = JSON.stringify({ summary: 'Good', overallScore: 7 });
    for (const user of [manager('staff-a'), { userId: 'root', role: 'super_admin', roles: ['super_admin'] }]) {
        assert.equal((await call('getReport', user)).status, 403);
        assert.equal((await call('getInterviewDetails', user)).status, 404);
    }
    assert.equal((await call('getReport', owner)).status, 200);
    assert.equal((await call('getInterviewDetails', owner)).status, 200);
});
