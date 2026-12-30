/**
 * Every role-guarded /applications/:id route checks job access.
 *
 * The pipeline routes (activities, assign and advance, meeting link, documents, client
 * feedback, offer, status...) admit recruiter, bdm and hiring_manager as well as the
 * manager roles. Those roles are allocation-scoped (utils/staffCompanyHelper): a
 * recruiter allocated to company B must not read or move company A's candidates by
 * guessing an application id. The handlers only check checkCompanyAccess, which lets
 * any staff member without a companyId in the token through, so the route itself
 * carries requireApplicationJobAccess.
 *
 * The first test reads the router stack; the rest run the real handler chain
 * (roleGuard, the job-access guard, the controller) with only the database
 * replaced, the same way notesAccess.test.js does.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const JOBS = { 'job-a': { id: 'job-a', companyId: 'company-a', groupId: 'group-1' } };
const APPLICATIONS = {
    'app-a': { id: 'app-a', jobId: 'job-a', candidateId: 'cand-1', job: JOBS['job-a'], reviewerAssignments: '[]', candidate: { id: 'cand-1', name: 'Priya Sample', email: 'priya.sample@example.com' } },
};
const STAFF = {
    'staff-a': { id: 'staff-a', name: 'Recruiter A', role: 'recruiter', companyId: 'company-a', companyIds: JSON.stringify(['company-a']), companyName: null },
    'staff-b': { id: 'staff-b', name: 'Recruiter B', role: 'recruiter', companyId: 'company-b', companyIds: JSON.stringify(['company-b']), companyName: null },
};

const calls = { activityRead: 0 };
const fakePrisma = {
    job: { findUnique: async ({ where }) => JOBS[where.id] || null },
    application: { findUnique: async ({ where }) => APPLICATIONS[where.id] || null },
    staff: { findUnique: async ({ where }) => STAFF[where.id] || null },
    company: { findMany: async () => [] },
    companySpoc: { findUnique: async () => null },
    activityLog: {
        findMany: async () => { calls.activityRead += 1; return []; },
        create: async () => ({}),
    },
};

const stub = (relative, exports) => {
    const filename = require.resolve(relative);
    const mod = new Module(filename, null);
    mod.filename = filename;
    mod.loaded = true;
    mod.exports = exports;
    require.cache[filename] = mod;
};
stub('../utils/prismaClient', fakePrisma);

const router = require('./applicationRoutes');
const authMiddleware = require('../middleware/auth');

const layerFor = (method, path) => router.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);

test('every role-guarded /:id route resolves the application to its job and checks access', () => {
    const JOB_ACCESS = ['requireApplicationJobAccess', 'jobAccessUnlessAssignedReviewer'];
    const checked = [];
    for (const layer of router.stack) {
        if (!layer.route || !layer.route.path.startsWith('/:id')) continue;
        const names = layer.route.stack.map((s) => s.name);
        if (!names.includes('roleGuardMiddleware')) continue;
        const label = `${Object.keys(layer.route.methods).join(',')} ${layer.route.path}`;
        assert.ok(names.some((n) => JOB_ACCESS.includes(n)), `${label} has a role guard but no job-access guard: ${names}`);
        // The role guard runs first, so a refused role never costs a lookup.
        assert.ok(names.indexOf('roleGuardMiddleware') < names.findIndex((n) => JOB_ACCESS.includes(n)), `${label}: guard order`);
        checked.push(label);
    }
    // The pipeline routes open to the allocation-scoped roles are all in the set.
    for (const path of ['/:id/activities', '/:id/assign-interview', '/:id/advance', '/:id/offer', '/:id/status', '/:id/documents', '/:id/client-feedback', '/:id/voice-screenings', '/:id/reviewer-feedback', '/:id']) {
        assert.ok(checked.some((c) => c.endsWith(` ${path}`)), `${path} not checked`);
    }
});

function fakeRes() {
    return {
        statusCode: 200,
        body: undefined,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
    };
}

async function drive(method, path, { user, id, body }) {
    const handlers = layerFor(method, path).route.stack.map((s) => s.handle).filter((h) => h !== authMiddleware);
    const req = { method: method.toUpperCase(), params: { id }, body: body || {}, user, headers: {}, app: { get: () => null } };
    const res = fakeRes();
    for (const handle of handlers) {
        let nextCalled = false;
        await handle(req, res, (err) => { if (err) throw err; nextCalled = true; });
        if (!nextCalled) break;
    }
    return res;
}

const PERSONAS = {
    allocatedRecruiter: { userId: 'staff-a', role: 'recruiter', roles: ['recruiter'], name: 'Recruiter A' },
    otherCompanyRecruiter: { userId: 'staff-b', role: 'recruiter', roles: ['recruiter'], name: 'Recruiter B' },
    otherCompanyUser: { userId: 'spoc-b', role: 'company_hr', roles: ['company_hr'], companyId: 'company-b', name: 'Company B HR' },
    unassignedEmployee: { userId: 'emp-1', role: 'employee', roles: ['employee'], name: 'Reviewer' },
};

test('GET /:id/activities: a recruiter allocated to the job\'s company reads the log', async () => {
    calls.activityRead = 0;
    const res = await drive('get', '/:id/activities', { user: PERSONAS.allocatedRecruiter, id: 'app-a' });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(calls.activityRead, 1);
});

test('GET /:id/activities: a recruiter allocated only to another company gets 403, log unread', async () => {
    calls.activityRead = 0;
    const res = await drive('get', '/:id/activities', { user: PERSONAS.otherCompanyRecruiter, id: 'app-a' });
    assert.equal(res.statusCode, 403);
    assert.match(res.body.error, /company you are not allocated to/);
    assert.equal(calls.activityRead, 0);
});

test('GET /:id/activities: an unknown application is 404 before the handler', async () => {
    calls.activityRead = 0;
    const res = await drive('get', '/:id/activities', { user: PERSONAS.allocatedRecruiter, id: 'app-missing' });
    assert.equal(res.statusCode, 404);
    assert.equal(calls.activityRead, 0);
});

test('PATCH /:id/status: another company\'s user is refused by the job-access guard', async () => {
    const res = await drive('patch', '/:id/status', { user: PERSONAS.otherCompanyUser, id: 'app-a', body: { status: 'hired' } });
    assert.equal(res.statusCode, 403);
    assert.match(res.body.error, /company you are not allocated to/);
});

test('POST /:id/reviewer-feedback: an out-of-company recruiter is refused; an employee reviewer is left to the assignment check', async () => {
    const outsider = await drive('post', '/:id/reviewer-feedback', { user: PERSONAS.otherCompanyRecruiter, id: 'app-a', body: { stage: 'technical_review' } });
    assert.equal(outsider.statusCode, 403);
    assert.match(outsider.body.error, /company you are not allocated to/);

    const reviewer = await drive('post', '/:id/reviewer-feedback', { user: PERSONAS.unassignedEmployee, id: 'app-a', body: { stage: 'technical_review' } });
    assert.equal(reviewer.statusCode, 403);
    assert.equal(reviewer.body.error, 'This review task is not assigned to you.');
});

const COMPANY_ROUND_ROUTES = [
    '/:id/company-schedule-round', '/:id/company-update-meeting-link', '/:id/advance-company-round', '/:id/complete-company-round',
    '/:id/company-select-candidate', '/:id/company-reject-candidate', '/:id/company-hold-candidate', '/:id/admin-confirm-selection',
];
const CANDIDATE = { userId: 'cand-1', portal: 'candidate', role: 'candidate', roles: ['candidate'] };

test('company round actions are for staff and company users with access to the job', async () => {
    for (const path of COMPANY_ROUND_ROUTES) {
        for (const user of [CANDIDATE, PERSONAS.otherCompanyRecruiter, PERSONAS.otherCompanyUser, PERSONAS.unassignedEmployee]) {
            const res = await drive('post', path, { user, id: 'app-a', body: { roundNumber: 1 } });
            assert.equal(res.statusCode, 403, `${path} ${user.role}`);
        }
        assert.equal((await drive('post', path, { user: PERSONAS.allocatedRecruiter, id: 'app-missing' })).statusCode, 404, path);
    }
    // The company proposes a selection; staff confirm it.
    const ownCompany = { userId: 'spoc-a', role: 'company_hr', roles: ['company_hr'], companyId: 'company-a' };
    assert.equal((await drive('post', '/:id/admin-confirm-selection', { user: ownCompany, id: 'app-a' })).statusCode, 403);
});

test('only the candidate of an application answers its interview proposal', async () => {
    const respond = (user, id = 'app-a') => drive('post', '/:id/candidate-respond-interview', { user, id, body: { roundNumber: 1 } });
    const missing = await respond(CANDIDATE, 'app-missing');
    assert.equal(missing.statusCode, 404);
    for (const user of [{ ...CANDIDATE, userId: 'cand-2' }, PERSONAS.allocatedRecruiter]) {
        const res = await respond(user);
        assert.deepEqual([res.statusCode, res.body], [404, missing.body]);
    }
    // Their own application gets as far as looking for the round.
    assert.equal((await respond(CANDIDATE)).body.error, 'Interview round not found');
});
