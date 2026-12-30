/**
 * The application form can change the candidate's own email address. It follows the
 * rule of the profile page: never to an address that belongs to another account.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
};
const people = {
    candidate: [{ id: 'cand-1', email: 'Me@example.com', name: 'Sample' }, { id: 'cand-2', email: 'Second@example.com' }],
    staff: [{ id: 'staff-1', email: 'Staff@example.com' }],
    companySpoc: [{ id: 'spoc-1', email: 'contact@example.com' }],
};
let saved;
const STOP = 'stop after the profile is saved';
const same = (row, want) => (want?.mode === 'insensitive' ? row.email.toLowerCase() === want.equals.toLowerCase() : row.email === want);
const table = (rows) => ({
    findUnique: async ({ where }) => rows.find((r) => (where.id ? r.id === where.id : same(r, where.email))) || null,
    findFirst: async ({ where }) => rows.find((r) => same(r, where.email)) || null,
    update: async ({ data }) => { saved = data; throw new Error(STOP); },
});
stub('../utils/prismaClient', {
    candidate: table(people.candidate), staff: table(people.staff), companySpoc: table(people.companySpoc),
    application: { findFirst: async () => null },
    job: { findUnique: async () => ({ id: 'job-1', status: 'published' }) },
});
stub('../services/screeningBridge', { getServices: () => ({ db: {} }), parseApplicantResume: async () => null });
stub('../services/ragService', { getOrCreateVectorStore: async () => null });

const { submitApplication } = require('./applicationController');

const apply = async (email) => {
    saved = null;
    const out = { status: 200 };
    const res = { status(code) { out.status = code; return this; }, json(body) { out.body = body; return this; } };
    await submitApplication({ user: { userId: 'cand-1', role: 'candidate' }, body: { jobId: 'job-1', fullName: 'Sample', email } }, res);
    return out;
};

test('an address of another candidate, a staff member or a company contact is refused', async () => {
    for (const email of ['second@example.com', ' SECOND@example.com ', 'staff@example.com', 'contact@example.com']) {
        const out = await apply(email);
        assert.equal(out.status, 400, email);
        assert.equal(out.body.error, 'Email already in use by another account');
        assert.equal(saved, null, email);
    }
});

test('the candidate\'s own address, in any case, and a free one are accepted', async () => {
    for (const email of ['me@example.com', undefined, 'free@example.com']) {
        const out = await apply(email);
        assert.equal(out.body.error, STOP);
        assert.equal(saved.email, email || 'me@example.com');
    }
});
