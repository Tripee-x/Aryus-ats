/**
 * The company's interview rounds after an AI interview was given again. The results
 * column then holds the archive of the earlier attempts instead of a list of rounds:
 * every round action still works, and the archive is kept.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
};
const db = {};
stub('../utils/prismaClient', db);
stub('../services/screeningBridge', { getServices: () => ({ db: {} }), parseApplicantResume: async () => null });
stub('../services/ragService', { getOrCreateVectorStore: async () => null });
stub('../services/emailService', new Proxy({}, { get: () => async () => ({}) }));

const ctrl = require('./applicationController');

const ROUND = { roundNumber: 1, roundName: 'Technical', status: 'scheduled' };
const ARCHIVE = JSON.stringify({ aiInterviewHistory: [{ interviewId: 'int-0', archivedInterview: { aiReport: 'first attempt' } }] });
let application;
let saved;
test.beforeEach(() => {
    saved = null;
    application = {
        id: 'app-1', candidateId: 'cand-1', status: 'interview_assigned', companyRounds: '[]', interviewResults: ARCHIVE,
        candidate: { id: 'cand-1', name: 'Sample', email: 'sample@example.com' },
        job: { id: 'job-1', title: 'Engineer', companyId: 'co-1', company: { name: 'Sample Co' }, group: null },
    };
    db.application = { findUnique: async () => application, update: async ({ data }) => { saved = { ...saved, ...data }; return { ...application, ...data }; } };
    db.note = { create: async () => ({}) };
    db.staff = { findUnique: async () => null, findMany: async () => [] };
    db.activityLog = { create: async () => ({}) };
});

const call = async (name, body, user = { userId: 'root', role: 'super_admin', roles: ['super_admin'] }) => {
    const out = { status: 200 };
    const res = { status(code) { out.status = code; return this; }, json(payload) { out.body = payload; return this; } };
    await ctrl[name]({ user, params: { id: 'app-1' }, body }, res);
    return out;
};
const candidate = { userId: 'cand-1', role: 'candidate' };
const ACTIONS = [
    ['companyScheduleRound', { roundNumber: 2, roundName: 'Final', schedulingMethod: 'direct', scheduledAt: '2030-01-05T10:00:00Z' }],
    ['candidateRespondInterview', { roundNumber: 1, selectedDateTime: '2030-01-05T10:00:00Z' }, candidate],
    ['advanceCompanyRound', { completedRoundNumber: 1, nextRoundName: 'Final' }],
    ['completeCompanyRound', { roundNumber: 1, feedback: 'Good' }],
    ['companySelectCandidate', { remarks: 'Good' }],
    ['companyRejectCandidate', { reason: 'Not a match' }],
    ['companyHoldCandidate', { reason: 'Budget' }],
    ['companyUpdateMeetingLink', { roundNumber: 1, meetingLink: 'https://meet.example.com/a' }],
];

test('every round action works on the stored rounds and keeps the earlier attempts', async () => {
    for (const [name, body, user] of ACTIONS) {
        saved = null;
        application.companyRounds = JSON.stringify([ROUND]);
        const out = await call(name, body, user);
        assert.equal(out.status, 200, `${name}: ${JSON.stringify(out.body)}`);
        assert.equal(JSON.parse(saved.companyRounds)[0].roundName, 'Technical', name);
        assert.equal(saved.interviewResults ?? ARCHIVE, ARCHIVE, `${name} keeps the archive`);
    }
});

test('the first round can be scheduled after a reassigned interview', async () => {
    const out = await call(...ACTIONS[0]);
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.deepEqual(JSON.parse(saved.companyRounds).map((r) => r.roundName), ['Final']);
    assert.equal(saved.interviewResults ?? ARCHIVE, ARCHIVE);
});

test('without an archive both columns hold the rounds, and rounds kept only in the results are found', async () => {
    application.interviewResults = JSON.stringify([ROUND]);
    assert.equal((await call('completeCompanyRound', { roundNumber: 1, feedback: 'Good' })).status, 200);
    assert.equal(JSON.parse(saved.companyRounds)[0].roundName, 'Technical');
    assert.equal(saved.interviewResults, saved.companyRounds);
});
