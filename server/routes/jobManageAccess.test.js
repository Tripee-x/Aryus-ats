/**
 * A job manage role only reaches jobs the user may access.
 *
 * PUT/DELETE /api/jobs/:id, PATCH /:id/status, /:id/duplicate and
 * /:id/parse-jd admit bdm and hiring_manager, who are allocation-scoped
 * (utils/staffCompanyHelper). The handlers only compare a company-portal
 * user's companyId, and a staff member with a companyId in the token is not a
 * company user, so the route carries the job-access rule. createJob refuses a
 * companyId the staff member is not allocated to.
 *
 * Only the database is replaced; roleGuard, utils/jobAccess and
 * staffCompanyHelper are the real ones.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const JOBS = {
    'job-a': { id: 'job-a', companyId: 'company-a', groupId: 'group-1', status: 'draft' },
    'job-internal': { id: 'job-internal', companyId: null, groupId: null, status: 'draft' },
};
const STAFF = {
    'bdm-a': { id: 'bdm-a', name: 'BDM A', role: 'bdm', companyId: 'company-a', companyIds: JSON.stringify(['company-a']), companyName: null },
    'bdm-b': { id: 'bdm-b', name: 'BDM B', role: 'bdm', companyId: 'company-b', companyIds: JSON.stringify(['company-b']), companyName: null },
};
const calls = { jobWrite: 0 };
const fakePrisma = {
    job: {
        findUnique: async ({ where }) => JOBS[where.id] || null,
        update: async () => { calls.jobWrite += 1; return {}; },
        delete: async () => { calls.jobWrite += 1; return {}; },
        create: async () => { calls.jobWrite += 1; return { id: 'job-new' }; },
    },
    staff: { findUnique: async ({ where }) => STAFF[where.id] || null },
    company: { findMany: async () => [], findUnique: async () => null },
    companySpoc: { findUnique: async () => null },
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

const router = require('./jobRoutes');
const authMiddleware = require('../middleware/auth');

const layerFor = (method, path) => router.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);

async function drive(method, path, { user, id, body }) {
    const handlers = layerFor(method, path).route.stack.map((s) => s.handle).filter((h) => h !== authMiddleware);
    const req = { method: method.toUpperCase(), params: { id }, body: body || {}, user, headers: {}, query: {} };
    const res = {
        statusCode: 200,
        body: undefined,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; },
        setHeader() {},
    };
    for (const handle of handlers) {
        let nextCalled = false;
        await handle(req, res, (err) => { if (err) throw err; nextCalled = true; });
        if (!nextCalled) break;
    }
    return res;
}

const BDM_A = { userId: 'bdm-a', role: 'bdm', roles: ['bdm'], companyId: 'company-a', name: 'BDM A' };
const BDM_B = { userId: 'bdm-b', role: 'bdm', roles: ['bdm'], companyId: 'company-b', name: 'BDM B' };

test('every job manage route runs the job-access guard after the role guard', () => {
    for (const [m, p] of [['put', '/:id'], ['post', '/:id/duplicate'], ['post', '/:id/parse-jd'], ['patch', '/:id/status'], ['delete', '/:id']]) {
        const names = layerFor(m, p).route.stack.map((s) => s.name);
        assert.ok(names.indexOf('roleGuardMiddleware') >= 0 && names.indexOf('roleGuardMiddleware') < names.indexOf('requireJobAccess'), `${m} ${p}: ${names}`);
    }
});

for (const [method, path, body] of [['put', '/:id', { title: 'Renamed' }], ['patch', '/:id/status', { status: 'published' }], ['delete', '/:id', undefined], ['post', '/:id/duplicate', undefined], ['post', '/:id/parse-jd', { text: 'Build services.' }]]) {
    test(`${method.toUpperCase()} ${path}: a bdm allocated to another company gets 403 and nothing is written`, async () => {
        calls.jobWrite = 0;
        const res = await drive(method, path, { user: BDM_B, id: 'job-a', body });
        assert.equal(res.statusCode, 403);
        assert.match(res.body.error, /company you are not allocated to/);
        assert.equal(calls.jobWrite, 0);
    });
}

test('PATCH /:id/status: the allocated bdm reaches the handler (its own validation answers)', async () => {
    const res = await drive('patch', '/:id/status', { user: BDM_A, id: 'job-a', body: { status: 'bogus' } });
    assert.equal(res.statusCode, 400);
    assert.match(res.body.error, /Invalid status/);
});

test('PATCH /:id/status: an internal job (no company) stays open to the role', async () => {
    const res = await drive('patch', '/:id/status', { user: BDM_B, id: 'job-internal', body: { status: 'bogus' } });
    assert.equal(res.statusCode, 400);
});

test('PATCH /:id/status: an unknown job is 404', async () => {
    const res = await drive('patch', '/:id/status', { user: BDM_A, id: 'job-missing', body: { status: 'draft' } });
    assert.equal(res.statusCode, 404);
});

test('POST /: a bdm cannot create a job for a company it is not allocated to', async () => {
    calls.jobWrite = 0;
    const res = await drive('post', '/', { user: BDM_B, body: { title: 'Engineer', description: 'Build services.', companyId: 'company-a' } });
    assert.equal(res.statusCode, 403);
    assert.match(res.body.error, /company you are not allocated to/);
    assert.equal(calls.jobWrite, 0);
});

test('PATCH /:id/interview-questions: a user of another company gets 403 and nothing is written', async () => {
    calls.jobWrite = 0;
    const body = { interviewQuestions: ['Why this role?'] };
    const user = (role, companyId) => ({ userId: `${role}-1`, role, roles: [role], companyId });
    for (const outsider of [user('company_hr', 'company-b'), user('recruitment_manager', 'company-b')]) {
        const res = await drive('patch', '/:id/interview-questions', { user: outsider, id: 'job-a', body });
        assert.equal(res.statusCode, 403, outsider.role);
    }
    assert.equal(calls.jobWrite, 0);
    assert.equal((await drive('patch', '/:id/interview-questions', { user: user('company_hr', 'company-a'), id: 'job-a', body })).statusCode, 200);
    assert.equal(calls.jobWrite, 1);
});
