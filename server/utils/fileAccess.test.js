const test = require('node:test');
const assert = require('node:assert/strict');
const { createFileAccess } = require('./fileAccess');

const prisma = {
    application: { findFirst: async ({ where }) => (where.resumeUrl === '/api/files/resumes/a.pdf' ? { jobId: 'jobA', candidateId: 'cand1' } : null), findMany: async () => [{ jobId: 'jobA' }] },
    candidate: { findFirst: async ({ where }) => (where.resumeUrl === '/api/files/resumes/c.pdf' ? { id: 'cand2' } : null) },
};
const assertJobAccess = async (user, jobId) => (user.companyId === 'A' && jobId === 'jobA' ? null : { status: 403 });
const { canReadFile } = createFileAccess({ prisma, assertJobAccess });

test('owner candidate reads own file, other candidates do not', async () => {
    assert.equal(await canReadFile({ userId: 'cand1', role: 'candidate' }, 'resumes/a.pdf'), true);
    assert.equal(await canReadFile({ userId: 'cand9', role: 'candidate' }, 'resumes/a.pdf'), false);
});
test('staff need access to the job', async () => {
    assert.equal(await canReadFile({ role: 'recruiter', companyId: 'A' }, 'resumes/a.pdf'), true);
    assert.equal(await canReadFile({ role: 'spoc', companyId: 'B' }, 'resumes/a.pdf'), false);
});
test('unknown keys are denied', async () => {
    assert.equal(await canReadFile({ role: 'super_admin' }, 'resumes/zzz.pdf'), false);
});
test('candidate-only key (no application row): owner reads it, other candidates do not', async () => {
    assert.equal(await canReadFile({ userId: 'cand2', role: 'candidate' }, 'resumes/c.pdf'), true);
    assert.equal(await canReadFile({ userId: 'cand9', role: 'candidate' }, 'resumes/c.pdf'), false);
});
test('candidate-only key (no application row): staff need access to one of the candidate\'s applications', async () => {
    assert.equal(await canReadFile({ role: 'recruiter', companyId: 'A' }, 'resumes/c.pdf'), true);
    assert.equal(await canReadFile({ role: 'spoc', companyId: 'B' }, 'resumes/c.pdf'), false);
});
