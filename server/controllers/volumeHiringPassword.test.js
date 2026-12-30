'use strict';
// An imported candidate must not get a password that anyone else could know or share.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    const mod = new Module(filename);
    Object.assign(mod, { filename, loaded: true, exports });
    require.cache[filename] = mod;
};
const created = []; const hashed = []; const panLookups = [];
let existing = null;
stub('bcryptjs', { hash: async (plain) => { hashed.push(plain); return `hash${hashed.length}`; } });
stub('../utils/prismaClient', {
    company: { findMany: async () => [] },
    job: { findMany: async () => [{ id: 'job', companyId: 'c', company: {} }] },
    staff: { findUnique: async () => null },
    candidate: { findUnique: async () => existing, findFirst: async ({ where }) => { panLookups.push(where.pan); return existing; }, create: async ({ data }) => { created.push(data); return { id: `c${created.length}`, ...data }; }, update: async () => assert.fail('updated an existing candidate') },
    application: { findFirst: async () => null, create: async () => ({ id: 'a' }) },
    clientSubmission: { create: async () => ({}) },
});
stub('../utils/staffCompanyHelper', { getAllocatedCompanyIds: async () => null });
const { commitVolumeImport } = require('./volumeHiringController');

const run = async (records) => {
    const out = {};
    const res = { status: (s) => { out.status = s; return res; }, json: (b) => { out.body = b; return res; } };
    const saved = console.error; console.error = () => {};
    try { await commitVolumeImport({ body: { jobId: 'job', records }, user: { id: 's' } }, res); } finally { console.error = saved; }
    return out;
};

test('every imported account gets its own random password', async () => {
    const out = await run([{ candidateName: 'A', email: 'a@example.com' }, { candidateName: 'B', email: 'b@example.com' }]);
    assert.equal(out.status, 201);
    assert.equal(out.body.insertedCount, 2);
    assert.equal(new Set(hashed).size, 2);
    assert.ok(hashed.every((p) => p.length >= 32));
    assert.deepEqual(created.map((c) => c.password), ['hash1', 'hash2']);
});

test('in the demo an import cannot rewrite the shared candidate account', async () => {
    existing = { id: 'demo', email: 'candidate@ats.demo' };
    process.env.DEMO_MODE = 'true';
    try {
        const out = await run([{ candidateName: 'X', email: 'candidate@ats.demo' }]);
        assert.equal(out.body.insertedCount, 0);
        assert.match(out.body.errors[0].error, /shared demo account/);
    } finally {
        delete process.env.DEMO_MODE;
    }
});

test('a row that fails is reported in plain words, without the query or its values', async (t) => {
    existing = null;
    const { candidate } = require('../utils/prismaClient');
    const query = 'Invalid `prisma.candidate.create()` invocation: { data: { name: "Private Person", password: "$2b$10$abcdefghijklmnopqrstuv" } }';
    const failures = [
        [Object.assign(new Error(query), { name: 'PrismaClientValidationError' }), /not in the expected form/],
        [Object.assign(new Error(query), { name: 'PrismaClientKnownRequestError', code: 'P2002' }), /already uses/],
        [Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432'), { name: 'PrismaClientInitializationError' }), /could not be saved/],
    ];
    let failure;
    t.mock.method(candidate, 'create', async () => { throw failure; });
    for (const [error, expected] of failures) {
        failure = error;
        const { status, body } = await run([{ candidateName: 'A', email: 'a@example.com', excelRowNum: 4 }]);
        assert.equal(status, 201);
        assert.equal(body.errors[0].rowNumber, 4);
        assert.match(body.errors[0].error, expected);
        assert.doesNotMatch(JSON.stringify(body), /prisma|\$2b|Private Person|ECONN/i);
    }
    const { body } = await run([null, { candidateName: 'B', email: { not: 'text' } }]);
    assert.deepEqual(body.errors.map((e) => e.rowNumber), [1, 2]);
    for (const { error } of body.errors) assert.match(error, /not in the expected form/);
});

test('people with a placeholder instead of a PAN are imported as separate candidates', async () => {
    existing = null; created.length = 0; panLookups.length = 0;
    const out = await run([{ candidateName: 'A', email: 'a@example.com', pan: 'NA' }, { candidateName: 'B', email: 'b@example.com', pan: 'n/a' }, { candidateName: 'C', email: 'c@example.com', pan: 'abcde1234f' }]);
    assert.equal(out.body.insertedCount, 3);
    assert.deepEqual(panLookups, ['ABCDE1234F']);
    assert.deepEqual(created.map((c) => c.pan), [null, null, 'ABCDE1234F']);
});
