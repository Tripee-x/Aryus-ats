/**
 * A candidate whose file cannot be used as a resume is told why, in words they can act
 * on, and never the text of an internal error.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
};
const me = { id: 'cand-1', email: 'me@example.com', name: 'Sample' };
stub('../utils/prismaClient', {
    candidate: { findUnique: async () => me, update: async () => me },
    application: { findFirst: async () => null },
    job: { findUnique: async () => ({ id: 'job-1', status: 'published' }) },
});
stub('../services/ragService', { getOrCreateVectorStore: async () => null });
const bridge = require('../services/screeningBridge');
let failure = null;
const readOr = (read) => async (...args) => { if (failure) throw failure; return read(...args); };
stub('../services/screeningBridge', {
    ...bridge, extractResumeText: readOr(bridge.extractResumeText), extractResumeWithStyles: readOr(bridge.extractResumeWithStyles),
});

const { submitApplication, parseResumeForCandidate } = require('./applicationController');
const { updateResume } = require('./userController');

const send = async (handler, file) => {
    const out = { status: 200 };
    const res = { status(code) { out.status = code; return this; }, json(body) { out.body = body; return this; } };
    await handler({ user: { userId: 'cand-1', role: 'candidate' }, body: { jobId: 'job-1', fullName: 'Sample' }, file }, res);
    return out;
};
const file = (originalname, text) => ({ originalname, buffer: Buffer.from(text) });
// The smallest document the reader opens.
const PDF = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF';
const HANDLERS = [[submitApplication, 400], [parseResumeForCandidate, 422]];

test.beforeEach(() => { failure = null; });

test('a readable file that is not a resume is named as such', async () => {
    const menu = 'Lunch menu for the week. Monday tomato soup and bread. Tuesday rice with lentils. Wednesday noodles. Thursday salad with beans and corn. Friday potato curry, yoghurt and fresh fruit for everybody at the canteen.';
    for (const [handler, status] of HANDLERS) {
        const out = await send(handler, file('menu.txt', menu));
        assert.equal(out.status, status);
        assert.match(out.body.error, /does not look like a resume/);
        assert.equal(out.body.code, 'NOT_A_RESUME');
    }
});

test('an unreadable, damaged or scanned file gets advice and no internal text', async () => {
    const cases = { UNREADABLE_FILE: /PDF or Word/, EXTRACTION_FAILED: /could not be opened/, NEEDS_OCR: /scan/ };
    for (const [code, expected] of Object.entries(cases)) {
        failure = Object.assign(new Error('worker 7 failed at /srv/app/pdf.js: tesseract is not installed'), { code });
        for (const [handler, status] of HANDLERS) {
            const out = await send(handler, file('a.pdf', 'x'));
            assert.equal(out.status, status);
            assert.match(out.body.error, expected);
            assert.equal(out.body.code, code);
            assert.doesNotMatch(JSON.stringify(out.body), /worker|srv|tesseract/);
        }
    }
});

test('any other failure asks to try again and says nothing about its cause', async () => {
    failure = Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432'), { code: 'ECONNREFUSED' });
    for (const [handler, status] of [[submitApplication, 400], [parseResumeForCandidate, 500]]) {
        const out = await send(handler, file('a.pdf', 'x'));
        assert.equal(out.status, status);
        assert.deepEqual(out.body, { error: 'We could not process this file. Please try again, or upload your resume as another PDF or Word (.docx) file.' });
    }
});

test('the profile answers a PDF it cannot open, and its own failures, in the same words', async (t) => {
    const damaged = await send(updateResume, file('resume.pdf', '%PDF-1.4 not really a document'));
    assert.equal(damaged.status, 422);
    assert.match(damaged.body.error, /could not be opened/);
    assert.equal(damaged.body.code, 'EXTRACTION_FAILED');
    assert.doesNotMatch(JSON.stringify(damaged.body), /Failed to parse|Invalid PDF/);

    t.mock.method(require('../utils/prismaClient').candidate, 'findUnique', async () => { throw new Error('connect ECONNREFUSED 10.0.0.5:5432'); });
    const { status, body } = await send(updateResume, file('resume.pdf', PDF));
    assert.equal(status, 500);
    assert.match(body.error, /could not process this file/);
    assert.doesNotMatch(JSON.stringify(body), /ECONN/);
});
