const test = require('node:test');
const assert = require('node:assert/strict');
const { isPdfFile, validatePdfMiddleware } = require('./pdfValidator');

test('isPdfFile recognizes a PDF by extension', () => {
    const file = {
        originalname: 'resume.pdf',
        mimetype: 'application/pdf',
        buffer: Buffer.from('%PDF'),
    };
    assert.equal(isPdfFile(file), true);
});

test('isPdfFile rejects a non-PDF by extension', () => {
    const file = {
        originalname: 'resume.txt',
        mimetype: 'text/plain',
        buffer: Buffer.from('plain text'),
    };
    assert.equal(isPdfFile(file), false);
});

test('isPdfFile rejects a file with PDF extension but wrong magic header', () => {
    const file = {
        originalname: 'resume.pdf',
        mimetype: 'application/pdf',
        buffer: Buffer.from('XXXX other data'),
    };
    assert.equal(isPdfFile(file), false);
});

test('validatePdfMiddleware passes through for a valid single file', () => {
    const req = {
        file: {
            fieldname: 'resume',
            originalname: 'resume.pdf',
            mimetype: 'application/pdf',
            buffer: Buffer.from('%PDF'),
        },
    };
    const res = {
        status: () => res,
        json: () => res,
    };
    const nextCalled = { value: false };
    const next = () => { nextCalled.value = true; };

    validatePdfMiddleware(req, res, next);
    assert.equal(nextCalled.value, true, 'next should be called for valid PDF');
});

test('validatePdfMiddleware rejects a non-PDF single file', () => {
    const req = {
        file: {
            fieldname: 'resume',
            originalname: 'resume.txt',
            mimetype: 'text/plain',
            buffer: Buffer.from('plain text'),
        },
    };
    const res = {
        statusCode: null,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        },
    };
    const next = () => { throw new Error('next should not be called'); };

    validatePdfMiddleware(req, res, next);
    assert.equal(res.statusCode, 400, 'should reject with 400');
    assert.match(res.body.error, /PDF/i, 'error should mention PDF');
});

test('validatePdfMiddleware passes through for valid array of PDFs', () => {
    const req = {
        files: [
            {
                fieldname: 'resumes',
                originalname: 'resume1.pdf',
                mimetype: 'application/pdf',
                buffer: Buffer.from('%PDF'),
            },
            {
                fieldname: 'resumes',
                originalname: 'resume2.pdf',
                mimetype: 'application/pdf',
                buffer: Buffer.from('%PDF'),
            },
        ],
    };
    const res = {
        status: () => res,
        json: () => res,
    };
    const nextCalled = { value: false };
    const next = () => { nextCalled.value = true; };

    validatePdfMiddleware(req, res, next);
    assert.equal(nextCalled.value, true, 'next should be called for valid PDFs');
});

test('validatePdfMiddleware rejects when a non-PDF is in position 3 of 5', () => {
    const req = {
        files: [
            {
                fieldname: 'resumes',
                originalname: 'resume1.pdf',
                mimetype: 'application/pdf',
                buffer: Buffer.from('%PDF'),
            },
            {
                fieldname: 'resumes',
                originalname: 'resume2.pdf',
                mimetype: 'application/pdf',
                buffer: Buffer.from('%PDF'),
            },
            {
                fieldname: 'resumes',
                originalname: 'resume3.txt',
                mimetype: 'text/plain',
                buffer: Buffer.from('plain text'),
            },
            {
                fieldname: 'resumes',
                originalname: 'resume4.pdf',
                mimetype: 'application/pdf',
                buffer: Buffer.from('%PDF'),
            },
            {
                fieldname: 'resumes',
                originalname: 'resume5.pdf',
                mimetype: 'application/pdf',
                buffer: Buffer.from('%PDF'),
            },
        ],
    };
    const res = {
        statusCode: null,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        },
    };
    const next = () => { throw new Error('next should not be called'); };

    validatePdfMiddleware(req, res, next);
    assert.equal(res.statusCode, 400, 'should reject with 400');
    assert.match(res.body.error, /PDF/i, 'error should mention PDF');
});

test('validatePdfMiddleware does not call next when rejecting', () => {
    const req = {
        files: [
            {
                fieldname: 'resumes',
                originalname: 'bad.txt',
                mimetype: 'text/plain',
                buffer: Buffer.from('not pdf'),
            },
        ],
    };
    const res = {
        statusCode: null,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        },
    };
    let nextCalled = false;
    const next = () => { nextCalled = true; };

    validatePdfMiddleware(req, res, next);
    assert.equal(nextCalled, false, 'next should not be called when rejecting');
    assert.equal(res.statusCode, 400);
});

// ─── Word resumes are accepted, and each file is judged on its own ───
const { validateResumeFile, validateResumeMiddleware, MAX_RESUME_BYTES } = require('./pdfValidator');

const pdfBytes = () => Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\n%%EOF\n');
// A .docx is a ZIP whose entries include word/document.xml; detectKind reads
// exactly that, so the smallest honest stand-in is the ZIP magic plus that name.
const docxBytes = () => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('\x14\x00\x00\x00word/document.xml')]);
// A Windows executable: "MZ" header and NUL padding, so it is neither a
// document nor text, whatever its name says.
const exeBytes = () => Buffer.concat([Buffer.from('MZ'), Buffer.alloc(256)]);
const SIZE_REASON = 'This file is over the 10 MB limit per resume.';
const KIND_REASON = 'Only PDF or Word (.docx) resumes can be read.';

test('validateResumeFile accepts a PDF and a Word .docx by their bytes', () => {
    assert.deepEqual(validateResumeFile(pdfBytes(), 'cv.pdf'), { ok: true, reason: null });
    assert.deepEqual(validateResumeFile(docxBytes(), 'cv.docx'), { ok: true, reason: null });
});

test('validateResumeFile refuses an executable renamed .pdf, by its bytes and not its name', () => {
    assert.deepEqual(validateResumeFile(exeBytes(), 'cv.pdf'), { ok: false, reason: KIND_REASON });
});

test('validateResumeFile refuses the formats it cannot read as resumes: legacy .doc, plain text, empty', () => {
    const doc = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64)]);
    assert.equal(validateResumeFile(doc, 'cv.doc').reason, KIND_REASON);
    assert.equal(validateResumeFile(Buffer.from('just some words'), 'cv.txt').reason, KIND_REASON);
    assert.equal(validateResumeFile(Buffer.alloc(0), 'cv.pdf').reason, KIND_REASON);
    assert.equal(validateResumeFile(undefined, 'cv.pdf').reason, KIND_REASON);
});

test('validateResumeFile checks size first: an 11 MB PDF is refused for its size', () => {
    assert.equal(MAX_RESUME_BYTES, 10 * 1024 * 1024);
    const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(11 * 1024 * 1024)]);
    assert.deepEqual(validateResumeFile(big, 'big.pdf'), { ok: false, reason: SIZE_REASON });
    // Exactly at the limit is still allowed.
    const atLimit = Buffer.concat([Buffer.from('%PDF'), Buffer.alloc(MAX_RESUME_BYTES - 4)]);
    assert.equal(validateResumeFile(atLimit, 'edge.pdf').ok, true);
});

const middlewareRun = (file) => {
    const res = { statusCode: null, body: null, status(c) { res.statusCode = c; return res; }, json(b) { res.body = b; return res; } };
    let nextCalled = false;
    validateResumeMiddleware(file === undefined ? {} : { file }, res, () => { nextCalled = true; });
    return { res, nextCalled };
};

test('validateResumeMiddleware lets a Word resume through to the single-file routes', () => {
    const { res, nextCalled } = middlewareRun({ fieldname: 'resume', originalname: 'cv.docx', buffer: docxBytes() });
    assert.equal(nextCalled, true);
    assert.equal(res.statusCode, null);
});

test('validateResumeMiddleware answers 400 with the reason for a file it cannot read', () => {
    const { res, nextCalled } = middlewareRun({ fieldname: 'resume', originalname: 'cv.pdf', buffer: exeBytes() });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.error, KIND_REASON);
});

test('validateResumeMiddleware passes a request with no file (manual upload allows one without a resume)', () => {
    const { nextCalled } = middlewareRun(undefined);
    assert.equal(nextCalled, true);
});
