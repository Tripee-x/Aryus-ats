const test = require('node:test');
const assert = require('node:assert/strict');
const { createJobAccess } = require('./jobAccess');

const JOB_A = { id: 'job-a', companyId: 'co-a', groupId: 'g1' };
const JOB_B = { id: 'job-b', companyId: 'co-b', groupId: null };
const INTERNAL = { id: 'job-i', companyId: null, groupId: null };

const fakePrisma = {
    job: { findUnique: async ({ where }) => [JOB_A, JOB_B, INTERNAL].find((j) => j.id === where.id) || null },
    application: { findUnique: async ({ where }) => (where.id === 'app-a' ? { jobId: 'job-a' } : null) },
    candidateScore: { findUnique: async ({ where }) => (where.id === 'score-a' ? { application: { jobId: 'job-a' } } : null) },
    bulkUploadBatch: { findUnique: async ({ where }) => (where.id === 'batch-a' ? { jobId: 'job-a' } : null) },
};

// Mirrors staffCompanyHelper: null = unrestricted, [] = nothing, [...] = allocated.
const allocation = {
    super_admin: null,
    recruiter_a: ['co-a'],
    company_a: ['co-a'],
    company_b: ['co-b'],
};
const access = createJobAccess({
    prisma: fakePrisma,
    getAllocatedCompanyIds: async (user) => allocation[user.key],
});

const superAdmin = { key: 'super_admin', role: 'super_admin', roles: ['super_admin'] };
const recruiterA = { key: 'recruiter_a', role: 'recruiter', roles: ['recruiter'] };
const companyA = { key: 'company_a', role: 'company_hr', roles: ['company_hr'], companyId: 'co-a' };
const companyAGroup2 = { ...companyA, groupId: 'g2' };
const companyB = { key: 'company_b', role: 'company_hr', roles: ['company_hr'], companyId: 'co-b' };

test('an internal admin reaches every job', async () => {
    assert.equal(await access.assertJobAccess(superAdmin, 'job-a'), null);
    assert.equal(await access.assertJobAccess(superAdmin, 'job-b'), null);
    assert.equal(await access.assertJobAccess(superAdmin, 'job-i'), null);
});

test('a company user reaches only their own company\'s jobs', async () => {
    assert.equal(await access.assertJobAccess(companyA, 'job-a'), null);
    assert.equal((await access.assertJobAccess(companyA, 'job-b')).status, 403);
    assert.equal((await access.assertJobAccess(companyB, 'job-a')).status, 403);
});

test('within a company, a grouped user is held to their group', async () => {
    assert.equal((await access.assertJobAccess(companyAGroup2, 'job-a')).status, 403, 'job-a is group g1');
});

test('allocated staff are held to their allocation', async () => {
    assert.equal(await access.assertJobAccess(recruiterA, 'job-a'), null);
    assert.equal((await access.assertJobAccess(recruiterA, 'job-b')).status, 403);
});

test('an internal job (no company) is open to any admitted role', async () => {
    assert.equal(await access.assertJobAccess(recruiterA, 'job-i'), null);
});

test('a missing job or id is 404, never a 500', async () => {
    assert.equal((await access.assertJobAccess(superAdmin, 'nope')).status, 404);
    assert.equal((await access.assertJobAccess(superAdmin, null)).status, 404);
});

test('application and score ids resolve up to their job before the rule runs', async () => {
    assert.equal(await access.jobIdOfApplication('app-a'), 'job-a');
    assert.equal(await access.jobIdOfScore('score-a'), 'job-a');
    assert.equal(await access.jobIdOfScore('nope'), null);
    // The resolved job is then judged like any other: company B may not touch A's score.
    assert.equal((await access.assertJobAccess(companyB, await access.jobIdOfScore('score-a'))).status, 403);
});

test('a batch id resolves up to its job before the rule runs', async () => {
    assert.equal(await access.jobIdOfBatch('batch-a'), 'job-a');
    assert.equal(await access.jobIdOfBatch('nope'), null);
    assert.equal(await access.jobIdOfBatch(null), null);
    // The resolved job is then judged like any other: company B may not touch A's batch.
    assert.equal((await access.assertJobAccess(companyB, await access.jobIdOfBatch('batch-a'))).status, 403);
});

test('guardJob answers the request itself on refusal and returns false', async () => {
    let sent = null;
    const res = { status: (s) => ({ json: (b) => { sent = { s, b }; } }) };
    assert.equal(await access.guardJob({ user: companyB }, res, 'job-a'), false);
    assert.equal(sent.s, 403);
    assert.equal(await access.guardJob({ user: companyA }, res, 'job-a'), true);
});
