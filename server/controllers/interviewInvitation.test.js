/**
 * An interview stays with the candidate it was assigned to when they change their email
 * address, and nobody who takes over the old address gets in.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
};
const OLD = 'old@example.com';
const NEW = 'new@example.com';
let candidates;
let assignments;
const STOP = 'stop after the profile is saved';
const matches = (row, where) => Object.entries(where).every(([key, want]) => {
    if (key === 'OR') return want.some((w) => matches(row, w));
    if (want?.in) return want.in.includes(row[key]);
    if (want?.notIn) return !want.notIn.includes(row[key]);
    if (want?.mode) return row[key].toLowerCase() === want.equals.toLowerCase();
    return row[key] === want;
});
const applications = [{ id: 'app-1', candidateId: 'cand-1', interviewAssignmentId: 'linked' }];
stub('../utils/prismaClient', {
    candidate: {
        findUnique: async ({ where }) => { const row = candidates.find((c) => matches(c, where)); return row ? { ...row } : null; },
        findFirst: async ({ where }) => candidates.find((c) => matches(c, where)) || null,
        update: async ({ where, data }) => Object.assign(candidates.find((c) => matches(c, where)), data),
    },
    staff: { findUnique: async () => null, findFirst: async () => null },
    companySpoc: { findUnique: async () => null, findFirst: async () => null },
    job: { findUnique: async () => ({ id: 'job-2', status: 'published' }) },
    application: {
        findFirst: async () => null,
        findUnique: async ({ where }) => applications.find((a) => a.id === where.id) || null,
        findMany: async ({ where, select }) => {
            if (select?.resumeText) throw new Error(STOP);
            return applications.filter((a) => a.candidateId === where.candidateId);
        },
    },
    interviewAssignment: {
        findUnique: async ({ where }) => assignments.find((a) => matches(a, where)) || null,
        update: async ({ where, data }) => Object.assign(assignments.find((a) => matches(a, where)), data),
        updateMany: async ({ where, data }) => { assignments.filter((a) => matches(a, where)).forEach((a) => Object.assign(a, data)); },
    },
});
stub('../services/screeningBridge', { getServices: () => ({ db: {} }), parseApplicantResume: async () => null });
stub('../services/ragService', { getOrCreateVectorStore: async () => null });
stub('../services/emailService', new Proxy({}, { get: () => async () => ({}) }));

const { submitApplication } = require('./applicationController');
const { updateProfile } = require('./userController');
const { verifyAssignmentAccess } = require('./candidateController');
const { startInterview } = require('./interviewController');

test.beforeEach(() => {
    candidates = [{ id: 'cand-1', email: OLD, name: 'Sample' }];
    const assignment = (id, over) => ({
        id, accessKey: id, applicationId: null, interviewId: `int-${id}`, candidateEmail: OLD, status: 'PENDING',
        jobRole: 'Engineer', settings: '{}', recruiter: { name: 'R', companyName: 'Sample Co' }, ...over,
    });
    assignments = [
        assignment('linked', { applicationId: 'app-1' }), assignment('direct', { candidateEmail: 'Old@example.com' }),
        assignment('finished', { status: 'COMPLETED' }), assignment('someone-else', { candidateEmail: 'other@example.com' }),
    ];
});

const call = async (handler, req) => {
    const out = { status: 200 };
    const res = { status(code) { out.status = code; return this; }, json(body) { out.body = body; return this; } };
    await handler({ headers: {}, params: {}, body: {}, ...req }, res);
    return out;
};
const session = (userId) => ({ userId, user: { userId, role: 'candidate' } });
const open = async (userId, id) => {
    const token = jwt.sign({ userId, role: 'candidate' }, process.env.JWT_SECRET);
    const link = await call(verifyAssignmentAccess, { body: { accessKey: id }, headers: { authorization: `Bearer ${token}` } });
    const start = await call(startInterview, { ...session(userId), body: { assignmentId: id } });
    return [link.status, start.status];
};
const CHANGES = {
    'the application form': () => call(submitApplication, { ...session('cand-1'), body: { jobId: 'job-2', fullName: 'Sample', email: NEW } }),
    'the profile page': () => call(updateProfile, { ...session('cand-1'), body: { email: NEW } }),
};

for (const [where, change] of Object.entries(CHANGES)) {
    test(`after an email change in ${where} the candidate still opens their interviews, and only those`, async () => {
        await change();
        assert.equal(candidates[0].email, NEW);
        for (const id of ['linked', 'direct']) assert.deepEqual(await open('cand-1', id), [200, 200], id);
        assert.deepEqual(await open('cand-1', 'someone-else'), [403, 403]);
        assert.equal(assignments.find((a) => a.id === 'finished').candidateEmail, OLD);

        candidates.push({ id: 'cand-2', email: OLD, name: 'Second' });
        for (const id of ['linked', 'direct']) assert.deepEqual(await open('cand-2', id), [403, 403], `${id}, new holder of the old address`);
    });
}

test('an interview of an application opens for its candidate whatever address it was sent to', async () => {
    candidates = [{ id: 'cand-1', email: NEW }, { id: 'cand-2', email: OLD }];
    assert.deepEqual(await open('cand-1', 'linked'), [200, 200]);
    assert.deepEqual(await open('cand-2', 'linked'), [403, 403]);
});

test('keeping the address leaves the assignments alone', async () => {
    await call(submitApplication, { ...session('cand-1'), body: { jobId: 'job-2', fullName: 'Sample', email: 'OLD@example.com' } });
    assert.deepEqual(assignments.map((a) => a.candidateEmail), [OLD, 'Old@example.com', OLD, 'other@example.com']);
});
