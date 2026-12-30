/**
 * The client tracker and the candidate profile show staff only the companies
 * they are allocated to.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const stub = (request, exports) => {
    const path = require.resolve(request);
    require.cache[path] = { id: path, filename: path, loaded: true, exports };
};
const JOBS = {
    'job-a': { id: 'job-a', companyId: 'company-a', groupId: null },
    'job-b': { id: 'job-b', companyId: 'company-b', groupId: null },
    'job-internal': { id: 'job-internal', companyId: null, groupId: null },
};
const APPLICATIONS = [
    { id: 'app-a', candidateId: 'cand-1', jobId: 'job-a', submittedById: 'staff-a' },
    { id: 'app-b', candidateId: 'cand-1', jobId: 'job-b', submittedById: 'staff-b' },
    { id: 'app-b2', candidateId: 'cand-2', jobId: 'job-b', submittedById: 'staff-b' },
    { id: 'app-i', candidateId: 'cand-3', jobId: 'job-internal', submittedById: 'staff-b' },
].map((app) => ({ ...app, job: JOBS[app.jobId], clientSubmission: null, pipelineStage: 'client_submission' }));
const SUBMISSIONS = APPLICATIONS.filter((app) => app.jobId !== 'job-internal').map((app) => ({ id: `sub-${app.id}`, applicationId: app.id, application: app }));

// The part of Prisma's filter language these queries use.
const matches = (row, where = {}) => Object.entries(where).every(([key, want]) => {
    if (key === 'OR') return want.some((w) => matches(row, w));
    if (key === 'AND') return want.every((w) => matches(row, w));
    const have = row?.[key];
    if (want === null || typeof want !== 'object') return want === undefined || have === want;
    if ('in' in want) return want.in.includes(have);
    if ('isNot' in want) return have !== want.isNot;
    return matches(have, want);
});

let writes;
stub('../utils/prismaClient', {
    clientSubmission: {
        findMany: async ({ where }) => SUBMISSIONS.filter((s) => matches(s, where)),
        count: async ({ where }) => SUBMISSIONS.filter((s) => matches(s, where)).length,
        findUnique: async ({ where }) => SUBMISSIONS.find((s) => s.id === where.id) || null,
        update: async ({ where }) => { writes += 1; return SUBMISSIONS.find((s) => s.id === where.id); },
    },
    application: {
        findMany: async ({ where }) => APPLICATIONS.filter((a) => matches(a, where)),
        findUnique: async ({ where }) => APPLICATIONS.find((a) => a.id === where.id) || null,
        update: async () => { writes += 1; return {}; },
    },
    candidate: { findUnique: async ({ where }) => (where.id === 'cand-missing' ? null : { id: where.id, name: 'Sample Candidate', resumeUrl: null }) },
    job: { findUnique: async ({ where }) => JOBS[where.id] || null },
    staff: { findUnique: async ({ where }) => ({ id: where.id, companyId: 'company-a', companyIds: '["company-a"]' }) },
    company: { findMany: async () => [] },
});

const tracker = require('./clientSubmissionController');
const { getCandidateProfile } = require('./adminDashboardController');

test.beforeEach(() => { writes = 0; });
const manager = { userId: 'staff-a', role: 'recruitment_manager', roles: ['recruitment_manager'] };
const admin = { userId: 'root', role: 'super_admin', roles: ['super_admin'] };
const call = async (handler, req) => {
    const out = { status: 200 };
    const res = { status(code) { out.status = code; return this; }, json(body) { out.body = body; return this; }, setHeader() {}, send(body) { out.file = body; return this; } };
    await handler({ user: manager, params: {}, query: {}, body: {}, ...req }, res);
    return out;
};

test('the tracker lists allocated companies only, also when a client is chosen', async () => {
    const list = async (query, user = manager) => (await call(tracker.listClientSubmissions, { query, user })).body.submissions.map((s) => s.id);
    assert.deepEqual(await list({}), ['sub-app-a']);
    assert.deepEqual(await list({ clientId: 'company-a' }), ['sub-app-a']);
    assert.deepEqual(await list({ clientId: 'company-b' }), []);
    assert.deepEqual(await list({ clientId: 'company-b' }, admin), ['sub-app-b', 'sub-app-b2']);
});

test('the tracker export holds the same rows as the list', async () => {
    const ExcelJS = require('exceljs');
    const rows = async (query, user) => {
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load((await call(tracker.exportClientSubmissions, { query, user })).file);
        return workbook.worksheets[0].rowCount - 4;
    };
    assert.equal(await rows({}, manager), 1);
    assert.equal(await rows({ clientId: 'company-b' }, manager), 0);
    assert.equal(await rows({}, admin), 3);
});

test('a submission of another company is not found', async () => {
    for (const handler of [tracker.getClientSubmission, tracker.updateClientSubmission]) {
        const missing = await call(handler, { params: { id: 'sub-missing' } });
        assert.equal(missing.status, 404);
        assert.deepEqual(await call(handler, { params: { id: 'sub-app-b' }, body: { remarks: 'x', currentCTC: '1' } }), missing);
        assert.equal(writes, 0);
        assert.equal((await call(handler, { params: { id: 'sub-app-a' } })).status, 200);
        writes = 0;
    }
});

test('a candidate profile holds the applications the caller may see', async () => {
    const profile = (userId, user = manager) => call(getCandidateProfile, { params: { userId }, user });
    const ids = async (...args) => (await profile(...args)).body.applications.map((a) => a.id);
    assert.deepEqual(await ids('cand-1'), ['app-a']);
    assert.deepEqual(await ids('cand-3'), ['app-i'], 'an internal job is open to staff');
    assert.deepEqual(await ids('cand-1', admin), ['app-a', 'app-b']);
    const contact = { userId: 'spoc-a', role: 'company_hr', roles: ['company_hr'], companyId: 'company-a' };
    assert.deepEqual(await ids('cand-1', contact), ['app-a']);

    const missing = await profile('cand-missing');
    assert.equal(missing.status, 404);
    assert.deepEqual(await profile('cand-2'), missing);
    assert.deepEqual(await profile('cand-3', contact), missing);
});
