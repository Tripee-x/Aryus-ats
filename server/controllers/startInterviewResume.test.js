'use strict';
/**
 * Starting an interview with a resume file: the stored resume changes only when the
 * interview can start, and never on the account that all visitors of the demo share.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
};
let stored;
let interviews;
stub('../utils/prismaClient', {
    candidate: { findUnique: async ({ where }) => ({ id: where.id, name: 'Sample Person', resumeText: 'stored text' }), update: async ({ where, data }) => { stored.push({ id: where.id, ...data }); } },
    interview: { create: async ({ data }) => { interviews.push(data); return { id: 'i1', ...data }; } },
    interviewAssignment: { findUnique: async () => null },
});
let read = async () => ({ text: 'uploaded text' });
stub('../services/pdfService', { parsePDF: (...args) => read(...args) });
stub('../services/ragService', { getOrCreateVectorStore: async () => null });

const { startInterview } = require('./interviewController');
const { DEMO_ACCOUNT_IDS } = require('../services/demo/config');

const start = async (body, userId = 'cand-1') => {
    const out = { status: 200 };
    const res = { status(code) { out.status = code; return this; }, json(answer) { out.body = answer; return this; } };
    const file = { originalname: 'new.pdf', buffer: Buffer.from('%PDF-1.4') };
    await startInterview({ body, file, userId, user: { userId, role: 'candidate' } }, res);
    return out;
};
const inDemo = async (fn) => {
    const before = process.env.DEMO_MODE;
    process.env.DEMO_MODE = 'true';
    try { return await fn(); } finally { if (before === undefined) delete process.env.DEMO_MODE; else process.env.DEMO_MODE = before; }
};
test.beforeEach(() => { stored = []; interviews = []; read = async () => ({ text: 'uploaded text' }); });

test('without a job role nothing is stored', async () => {
    const { status, body } = await start({});
    assert.equal(status, 400);
    assert.match(body.error, /job role/i);
    assert.deepEqual(stored, []);
});

test('a file without text does not replace the stored resume', async () => {
    read = async () => ({ text: '' });
    assert.equal((await start({ jobRole: 'Backend Engineer' })).status, 400);
    assert.deepEqual(stored, []);
});

test('a file that cannot be opened is the sender\'s to fix, in plain words', async () => {
    read = async () => { throw new Error('Failed to parse PDF: Invalid PDF structure.'); };
    const { status, body } = await start({ jobRole: 'Backend Engineer' });
    assert.equal(status, 422);
    assert.match(body.error, /could not be opened/);
    assert.deepEqual(stored, []);
});

test('an interview that starts stores the uploaded resume', async () => {
    assert.equal((await start({ jobRole: 'Backend Engineer' })).status, 200);
    assert.deepEqual(stored, [{ id: 'cand-1', resumeText: 'uploaded text', resumeFileName: 'new.pdf' }]);
});

test('the shared demo account keeps its resume, and the interview uses the uploaded one', () => inDemo(async () => {
    assert.equal((await start({ jobRole: 'Backend Engineer' }, DEMO_ACCOUNT_IDS.candidate)).status, 200);
    assert.deepEqual(stored, []);
    assert.equal(interviews[0].resumeText, 'uploaded text');
    await start({ jobRole: 'Backend Engineer' }, 'visitor-1');
    assert.equal(stored.length, 1, 'a visitor\'s own account works as usual');
}));
