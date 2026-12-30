/**
 * The bulk-upload guards.
 *
 * memoryStorage holds every uploaded byte in the process heap, so the caps are
 * what stand between a recruiter's file picker and the server's memory. multer signals
 * a breached cap by throwing; uncaught, that is Express's default HTML 500 after the
 * whole upload has been sent. These tests pin both halves: that a cap exists, and that
 * breaching it produces a sentence naming what to do about it.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const multer = require('multer');

const {
    MAX_FILE_BYTES, BULK_MAX_FILES, BULK_MAX_TOTAL_BYTES,
    rejectOversizedBatch, explainUploadLimits,
} = require('./atsRoutes').uploadLimits;

// Minimal Express req/res doubles: enough to see the status and body a guard
// chose, and whether it passed the request along instead.
const fakeRes = () => {
    const res = {
        statusCode: null,
        body: null,
        status(code) { res.statusCode = code; return res; },
        json(payload) { res.body = payload; return res; },
    };
    return res;
};
const reqWithLength = (bytes) => ({ headers: { 'content-length': String(bytes) } });

const mulErr = (code) => new multer.MulterError(code, 'resumes');

test('every cap is a real number, not an unbounded upload wearing a constant', () => {
    assert.ok(MAX_FILE_BYTES > 0 && Number.isFinite(MAX_FILE_BYTES));
    assert.equal(BULK_MAX_FILES, 100);
    // The per-file cap alone permits BULK_MAX_FILES x MAX_FILE_BYTES in one
    // request, which is why a separate total exists — and why it must be the
    // smaller of the two numbers to mean anything at all.
    assert.ok(BULK_MAX_TOTAL_BYTES < MAX_FILE_BYTES * BULK_MAX_FILES,
        'a total budget at or above files x per-file size would never bind');
});

test('an over-budget batch is refused from Content-Length, before a byte is buffered', () => {
    const res = fakeRes();
    let passedThrough = false;
    rejectOversizedBatch(reqWithLength(BULK_MAX_TOTAL_BYTES + 1), res, () => { passedThrough = true; });

    assert.equal(passedThrough, false, 'an over-budget batch must not reach multer');
    assert.equal(res.statusCode, 413);
    assert.match(res.body.error, /limit for one upload/);
    assert.match(res.body.error, /Split it into smaller batches/, 'say what to do, not just that it failed');
});

test('a batch inside the budget is passed straight through', () => {
    const res = fakeRes();
    let passedThrough = false;
    rejectOversizedBatch(reqWithLength(BULK_MAX_TOTAL_BYTES - 1), res, () => { passedThrough = true; });

    assert.equal(passedThrough, true);
    assert.equal(res.statusCode, null, 'the guard must not answer a request it is letting past');
});

test('a request with no Content-Length is passed through rather than guessed at', () => {
    const res = fakeRes();
    let passedThrough = false;
    rejectOversizedBatch({ headers: {} }, res, () => { passedThrough = true; });

    // A missing or unparseable header is not evidence of anything. multer's own
    // per-file cap still applies downstream, so refusing here would only reject
    // legitimate uploads on a header the client never had to send.
    assert.equal(passedThrough, true);
    assert.equal(res.statusCode, null);
});

test('an oversized single file is a 413 naming the per-file cap', () => {
    const res = fakeRes();
    explainUploadLimits({ maxFiles: BULK_MAX_FILES })(mulErr('LIMIT_FILE_SIZE'), {}, res, () => {});

    assert.equal(res.statusCode, 413);
    assert.match(res.body.error, new RegExp(`${MAX_FILE_BYTES / 1024 / 1024} MB`));
});

test('too many files is a 413 naming the file cap, on the route that has one', () => {
    for (const code of ['LIMIT_UNEXPECTED_FILE', 'LIMIT_FILE_COUNT']) {
        const res = fakeRes();
        explainUploadLimits({ maxFiles: BULK_MAX_FILES })(mulErr(code), {}, res, () => {});
        assert.equal(res.statusCode, 413, code);
        assert.match(res.body.error, new RegExp(String(BULK_MAX_FILES)), code);
    }
});

// multer raises LIMIT_UNEXPECTED_FILE for two different situations, and only one
// of them can happen on a .single() route. Telling someone who attached a file
// to the wrong field that they sent "more than 100 files" sends them hunting for
// a problem they do not have.
test('on a single-file route the same multer code is explained as a wrong field, not a count', () => {
    const res = fakeRes();
    explainUploadLimits()(mulErr('LIMIT_UNEXPECTED_FILE'), {}, res, () => {});

    assert.equal(res.statusCode, 413);
    assert.doesNotMatch(res.body.error, /100 files/);
    assert.match(res.body.error, /does not accept/);
});

test('a non-multer error is handed onward, not swallowed as an upload problem', () => {
    const res = fakeRes();
    let forwarded = null;
    const boom = new Error('database is on fire');
    explainUploadLimits({ maxFiles: BULK_MAX_FILES })(boom, {}, res, (err) => { forwarded = err; });

    assert.equal(forwarded, boom, 'an unrelated failure must reach the real error handler');
    assert.equal(res.statusCode, null, 'and must not be answered as a 4xx upload error');
});

test('an unrecognised multer code still answers in JSON rather than falling through to an HTML 500', () => {
    const res = fakeRes();
    explainUploadLimits({ maxFiles: BULK_MAX_FILES })(mulErr('LIMIT_PART_COUNT'), {}, res, () => {});

    assert.equal(res.statusCode, 400);
    assert.match(res.body.error, /Upload rejected/);
});

// ─── One bad file never rejects a batch ───
const http = require('node:http');
const express = require('express');
const router = require('./atsRoutes');
const { validateResumeMiddleware, validatePdfMiddleware } = require('../utils/pdfValidator');
const { createBudgetedMemoryStorage } = require('../utils/budgetedMemoryStorage');
const { bulkUploadIntake } = router.uploadLimits;

// A multipart body built by hand, so a test can send it with or without a
// Content-Length (Node falls back to chunked transfer when there is none).
const BOUNDARY = '----task30boundary';
const multipartBody = (files) => Buffer.concat([
    ...files.flatMap(({ name, bytes }) => [
        Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="resumes"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
        bytes,
        Buffer.from('\r\n'),
    ]),
    Buffer.from(`--${BOUNDARY}--\r\n`),
]);

// Serve `chain` then a handler that reports what reached it, and POST `files`.
const postThrough = async (chain, files, { chunked = false } = {}) => {
    const app = express();
    app.post('/upload', ...chain, (req, res) => {
        res.json({ files: (req.files || []).map((f) => ({ name: f.originalname, size: f.buffer.length })) });
    });
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    try {
        const body = multipartBody(files);
        return await new Promise((resolve, reject) => {
            const headers = { 'Content-Type': `multipart/form-data; boundary=${BOUNDARY}` };
            if (!chunked) headers['Content-Length'] = body.length;
            const req = http.request({ port: server.address().port, path: '/upload', method: 'POST', headers }, (res) => {
                const chunks = [];
                res.on('data', (c) => chunks.push(c));
                res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
            });
            req.on('error', reject);
            // Several writes, so a chunked request really does arrive in pieces.
            for (let i = 0; i < body.length; i += 64 * 1024) req.write(body.subarray(i, i + 64 * 1024));
            req.end();
        });
    } finally {
        server.close();
    }
};

test('the bulk intake lets an 11 MB file through to the handler instead of aborting the whole batch', async () => {
    const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(11 * 1024 * 1024)]);
    const out = await postThrough(bulkUploadIntake, [
        { name: 'small.pdf', bytes: Buffer.from('%PDF-1.4\nsmall') },
        { name: 'big.pdf', bytes: big },
    ]);
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.deepEqual(out.body.files.map((f) => f.name), ['small.pdf', 'big.pdf']);
    assert.equal(out.body.files[1].size, big.length, 'the big file arrives whole, for the per-file check to refuse by itself');
});

// Raising the per-file cap to the batch cap must not undo the memory bound:
// a request with no Content-Length skips rejectOversizedBatch, so the total is
// also counted as bytes arrive. Exercised with a small budget, the real one is 150 MB.
test('a budgeted memory storage refuses a chunked batch whose files add up past the budget', async () => {
    const small = multer({ storage: createBudgetedMemoryStorage(1000), limits: { fileSize: 1000 } });
    const chain = [small.array('resumes', 10), explainUploadLimits({ maxFiles: 10 })];
    const file = (name) => ({ name, bytes: Buffer.alloc(400, 0x41) });

    const within = await postThrough(chain, [file('a.pdf'), file('b.pdf')], { chunked: true });
    assert.equal(within.status, 200);
    assert.deepEqual(within.body.files.map((f) => f.size), [400, 400]);

    const over = await postThrough(chain, [file('a.pdf'), file('b.pdf'), file('c.pdf')], { chunked: true });
    assert.equal(over.status, 413);
    assert.match(over.body.error, /limit for one upload/);
    assert.match(over.body.error, /Split it into smaller batches/);
});

test('the bulk intake keeps the batch-level refusals: over 150 MB declared is refused before multer', () => {
    assert.equal(bulkUploadIntake[0], rejectOversizedBatch);
    assert.equal(BULK_MAX_TOTAL_BYTES, 150 * 1024 * 1024);
});

const routeHandlers = (path) => {
    const layer = router.stack.find((l) => l.route && l.route.path === path);
    return layer.route.stack.map((s) => s.handle);
};

test('manual upload and parse-resume validate with the resume validator (PDF or DOCX), not the PDF-only one', () => {
    for (const path of ['/manual-upload', '/parse-resume']) {
        const handlers = routeHandlers(path);
        assert.ok(handlers.includes(validateResumeMiddleware), `${path} must use validateResumeMiddleware`);
        assert.ok(!handlers.includes(validatePdfMiddleware), `${path} must not refuse a .docx`);
    }
});

test('the bulk route has no whole-request file-type check: each file is judged on its own', () => {
    const handlers = routeHandlers('/bulk-upload/parse');
    assert.ok(!handlers.includes(validatePdfMiddleware));
    assert.ok(!handlers.includes(validateResumeMiddleware));
});
