/**
 * What a candidate is sent about their own applications and interviews: the fields
 * the candidate pages show, and nothing the hiring team wrote or calculated.
 *
 * Every column of a row is filled with a marker, so a new column cannot slip into a
 * response unnoticed.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const jwt = require('jsonwebtoken');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
};
const db = {};
stub('../utils/prismaClient', db);
stub('../services/screeningBridge', { getServices: () => ({ db: {} }), parseApplicantResume: async () => null });
stub('../services/ragService', { getOrCreateVectorStore: async () => null });

const applications = require('./applicationController');
const { getProfile } = require('./userController');
const { verifyAssignmentAccess } = require('./candidateController');

const schema = fs.readFileSync(path.join(__dirname, '../prisma/schema.prisma'), 'utf8');
// Every scalar column of a model holds "secret:<column>", whatever its type.
const markedRow = (model) => Object.fromEntries(
    new RegExp(`^model ${model} \\{([\\s\\S]*?)^\\}`, 'm').exec(schema)[1].split('\n')
        .map((line) => /^\s+(\w+)\s+(String|Int|Float|Boolean|DateTime|Json)\b/.exec(line)).filter(Boolean)
        .map(([, name]) => [name, `secret:${name}`]),
);
const secretsIn = (body) => [...new Set(JSON.stringify(body).match(/secret:\w+/g) || [])].map((s) => s.slice(7)).sort();

const ROUND = {
    roundNumber: 1, roundName: 'Technical', roundType: 'Technical', schedulingMethod: 'direct', status: 'completed', scheduledAt: '2026-01-05T10:00:00Z',
    interviewDate: null, interviewStartTime: null, interviewEndTime: null, scheduledEndTime: null, meetingLink: 'https://meet.example.com/a', location: null,
    proposedSlots: [], candidateSelectedSlot: null, notes: 'Bring your laptop',
};
const STAFF_ROUND_FIELDS = { feedback: 'secret:feedback', ratings: { depth: 'secret:ratings' }, pros: ['secret:pros'], cons: ['secret:cons'], overallScore: 'secret:score' };
const SETTINGS = { workflow: 'ai_round', requireCamera: true, videoRoundEnabled: true, mcqQuestions: 1, chatQuestions: 1, completeBy: '2030-01-01T00:00:00.000Z', reassignReason: 'secret:reason', videoEnabledBy: 'secret:staff', jobDescription: 'secret:jd' };

const user = { userId: 'cand-1', role: 'candidate' };
let application;
let assignment;
test.beforeEach(() => {
    application = {
        ...markedRow('Application'), id: 'app-1', candidateId: 'cand-1', interviewAssignmentId: 'as-1', status: 'on_hold', pipelineStage: 'real_interview',
        companyRounds: JSON.stringify([{ ...ROUND, ...STAFF_ROUND_FIELDS }]),
        interviewResults: JSON.stringify({ aiInterviewHistory: [{ reassignedBy: 'secret:staff', archivedInterview: { aiReport: 'secret:report' } }] }),
        parsedResume: JSON.stringify({ name: 'Priya Sample', education: [{ degree: 'BE' }], timeline_ambiguities: ['secret:timeline'], education_to_career_gap_months: 'secret:gap' }),
        experienceDetails: '[]', educationDetails: '[]', projectDetails: '[]',
        notes: [{ content: 'secret:note' }], clientFeedback: { rejectionReason: 'secret:clientReason' },
        job: { id: 'job-1', title: 'Engineer', createdBy: { companyName: 'Sample Co' }, company: { name: 'Sample Co' } },
    };
    assignment = {
        ...markedRow('InterviewAssignment'), id: 'as-1', applicationId: 'app-1', interviewId: 'int-1', status: 'PENDING', scheduledAt: null, durationMinutes: null,
        questionCount: 1, videoQuestionCount: 1, settings: JSON.stringify(SETTINGS),
        sampleQuestions: JSON.stringify([{ question: 'secret:question', category: 'technical' }]), techStack: '["Java"]', experienceYears: 3, candidateEmail: 'priya.sample@example.com',
        mcqQuestions: JSON.stringify([{ question: 'Q', options: ['a', 'b'], correctOption: 1, explanation: 'secret:explanation' }]),
        interview: { ...markedRow('Interview'), id: 'int-1', questionCount: 1, videoQuestionCount: 1, chatTranscript: '[]', videoRounds: '[]', mcqResults: '[]' },
        recruiter: { id: 'secret:recruiterId', name: 'Sample Recruiter', companyName: 'Sample Co' },
    };
    db.application = { findMany: async () => [application], findUnique: async () => application, findFirst: async () => application, update: async () => application };
    db.interviewAssignment = { findUnique: async () => assignment, findFirst: async () => assignment };
    db.note = { create: async () => ({}) };
    db.staff = { findMany: async () => [] };
});

const call = async (handler, req = {}) => {
    const out = { status: 200 };
    const res = { status(code) { out.status = code; return this; }, json(body) { out.body = JSON.parse(JSON.stringify(body)); return this; } };
    await handler({ user, params: { id: 'app-1' }, body: {}, headers: {}, ...req }, res);
    assert.equal(out.status, 200, JSON.stringify(out.body));
    return out.body;
};

// What the candidate typed or uploaded themselves, and the state of the application.
const OWN = ['companySelectionStatus', 'createdAt', 'currentCTC', 'currentCompany', 'expectedCTC', 'jobId', 'noticePeriod', 'offerStatus',
    'resumeFileName', 'resumeText', 'resumeUrl', 'totalExperience', 'workAuthorization'];

test('the candidate\'s applications carry their own details and nothing from the hiring team', async () => {
    const [listed] = await call(applications.getMyApplications);
    const detail = await call(applications.getMyCandidateApplication);
    for (const body of [listed, detail]) {
        assert.deepEqual(secretsIn(body), OWN);
        assert.equal(body.id, 'app-1');
        assert.equal(body.job.company.name, 'Sample Co');
        assert.deepEqual(JSON.parse(body.companyRounds), [ROUND]);
        assert.equal(body.interviewResults, '[]');
        assert.deepEqual(JSON.parse(body.parsedResume), { name: 'Priya Sample', education: [{ degree: 'BE' }] });
    }
    assert.equal(listed.assignmentSummary.status, 'PENDING');
    assert.deepEqual(detail.interviewAssignment, {
        id: 'as-1', status: 'PENDING', interviewId: 'int-1', scheduledAt: null, completeBy: SETTINGS.completeBy,
        mcqCompleted: false, chatCompleted: false, videoCompleted: false, videoRoundEnabled: true,
    });
});

test('rounds kept only in the interview results still reach the candidate', async () => {
    application.companyRounds = '[]';
    application.interviewResults = JSON.stringify([{ ...ROUND, ...STAFF_ROUND_FIELDS }]);
    assert.deepEqual(JSON.parse((await call(applications.getMyCandidateApplication)).companyRounds), [ROUND]);
});

test('an interview invitation carries no staff settings', async () => {
    const body = await call(applications.getCandidateInterviewInvite);
    assert.deepEqual(secretsIn(body), ['createdAt']);
    assert.equal(body.assignment.settings.requireCamera, true);
    assert.equal(body.assignment.recruiterName, 'Sample Recruiter');
});

test('an interview link shows no questions of an application interview', async () => {
    db.candidate = { findUnique: async () => ({ id: 'cand-1', email: 'priya.sample@example.com' }) };
    const headers = { authorization: `Bearer ${jwt.sign({ userId: 'cand-1', portal: 'candidate', role: 'candidate' }, process.env.JWT_SECRET)}` };
    const body = await call(verifyAssignmentAccess, { body: { accessKey: 'k' }, headers });
    assert.deepEqual(secretsIn(body), ['jobRole']);
    assert.deepEqual(body.sampleQuestions, []);
    assert.equal(body.settings.requireCamera, true);
});

test('an interview link answers only the candidate it was sent to', async () => {
    const open = async (userId, account) => {
        db.candidate = { findUnique: async () => account };
        const out = { status: 200 };
        const res = { status(code) { out.status = code; return this; }, json(body) { out.body = body; return this; } };
        const token = jwt.sign({ userId, role: account ? 'candidate' : 'recruiter' }, process.env.JWT_SECRET);
        await verifyAssignmentAccess({ body: { accessKey: 'k' }, headers: { authorization: `Bearer ${token}` } }, res);
        return out;
    };
    for (const [userId, account] of [['staff-1', null], ['cand-2', { id: 'cand-2', email: 'second@example.com' }]]) {
        assert.deepEqual(await open(userId, account), { status: 403, body: { error: 'not_intended' } }, userId);
    }
    assert.equal((await open('cand-1', { id: 'cand-1', email: 'priya.sample@example.com' })).status, 200);
});

test('answering an interview proposal returns the rounds without the interviewers\' notes', async () => {
    application.interviewResults = null;
    const body = await call(applications.candidateRespondInterview, { body: { roundNumber: 1, selectedDateTime: '2026-01-06T10:00:00Z' } });
    assert.deepEqual(secretsIn(body), []);
    assert.equal(body.companyRounds[0].status, 'scheduled');
});

test('the profile lists interviews by role and date, with a report only for a mock', async () => {
    const interview = (id) => ({ ...markedRow('Interview'), id, jobRole: 'Engineer', createdAt: '2026-01-01T00:00:00.000Z', aiReport: '{"overallScore":7}' });
    db.candidate = { findUnique: async () => ({ id: 'cand-1', name: 'Priya Sample', password: 'x', interviews: [interview('int-1'), interview('mock-1')] }) };
    db.mockInterview = { findMany: async () => [{ interviewId: 'mock-1' }] };
    const { interviews } = await call(getProfile);
    const row = { jobRole: 'Engineer', createdAt: '2026-01-01T00:00:00.000Z' };
    assert.deepEqual(interviews, [{ id: 'int-1', ...row, aiReport: null }, { id: 'mock-1', ...row, aiReport: '{"overallScore":7}' }]);
});
