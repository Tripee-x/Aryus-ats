'use strict';
// Without a Cloudinary account every upload still has somewhere to go, and a stored
// document can be opened from a plain link by the person it was signed for.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const express = require('express');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    const mod = new Module(filename);
    Object.assign(mod, { filename, loaded: true, exports });
    require.cache[filename] = mod;
};
const puts = [];
stub('../services/screeningBridge', { getServices: () => ({ storage: { put: async (buffer, opts) => { puts.push(opts); return { url: `/api/files/${opts.prefix}/x-${opts.fileName}` }; } } }) });
for (const key of ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']) delete process.env[key];

const { uploadBufferAsRaw, uploadBufferAsImage, cloudinaryConfigured } = require('./uploadToCloudinary');
const { signFileUrl, isValidFileSignature } = require('./signedFileUrl');
const { buildFilesRouter } = require('../routes/files.routes');

test('Cloudinary counts as configured only with all three values', () => {
    assert.equal(cloudinaryConfigured({ CLOUDINARY_CLOUD_NAME: 'a', CLOUDINARY_API_KEY: 'b' }), false);
    assert.equal(cloudinaryConfigured({ CLOUDINARY_CLOUD_NAME: 'a', CLOUDINARY_API_KEY: 'b', CLOUDINARY_API_SECRET: 'c' }), true);
});

test('files go to the storage driver, resumes and other documents under their own prefix', async () => {
    const buffer = Buffer.from('%PDF-');
    assert.equal((await uploadBufferAsRaw({ buffer, folder: 'interview-agent/resumes', originalName: 'cv.pdf' })).secure_url, '/api/files/resumes/x-cv.pdf');
    assert.equal((await uploadBufferAsRaw({ buffer, folder: 'company-documents', originalName: 'nda.pdf' })).secure_url, '/api/files/documents/x-nda.pdf');
    assert.deepEqual(puts.map((p) => p.prefix), ['resumes', 'documents']);
});

test('a photo is kept inline when small, and refused with a clear sentence otherwise', async () => {
    const png = Buffer.concat([Buffer.from('89504e47', 'hex'), Buffer.alloc(20)]);
    assert.match((await uploadBufferAsImage({ buffer: png })).secure_url, /^data:image\/png;base64,/);
    await assert.rejects(uploadBufferAsImage({ buffer: Buffer.concat([png, Buffer.alloc(1024 * 1024)]) }), (e) => e.status === 413 && /under 1 MB/.test(e.message));
    await assert.rejects(uploadBufferAsImage({ buffer: Buffer.from('<svg onload=alert(1)>') }), (e) => e.status === 415);
});

test('a signed link is good for one file, for a while', () => {
    const at = { secret: 's', now: 1000 };
    const url = new URL(signFileUrl('/api/files/documents/a.pdf', at), 'http://x');
    const query = Object.fromEntries(url.searchParams);
    assert.equal(isValidFileSignature('documents/a.pdf', query, { secret: 's', now: 2000 }), true);
    assert.equal(isValidFileSignature('documents/b.pdf', query, { secret: 's', now: 2000 }), false);
    assert.equal(isValidFileSignature('documents/a.pdf', query, { secret: 'other', now: 2000 }), false);
    assert.equal(isValidFileSignature('documents/a.pdf', query, { secret: 's', now: Number(query.exp) }), false);
    assert.equal(isValidFileSignature('documents/a.pdf', { ...query, exp: String(Number(query.exp) + 1) }, { secret: 's', now: 2000 }), false);
    for (const bad of [undefined, {}, { exp: '9e99' }, { ...query, sig: ['x'] }]) assert.equal(isValidFileSignature('documents/a.pdf', bad, { secret: 's', now: 2000 }), false);
    for (const other of [null, 'https://res.cloudinary.com/x.pdf']) assert.equal(signFileUrl(other, at), other);
});

test('GET /api/files opens a signed link without a session and sends everything else to the session check', async () => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'ci';
    const app = express();
    app.use('/api/files', buildFilesRouter({ storage: { get: async () => Buffer.from('%PDF-') }, authMiddleware: (req, res) => res.status(401).json({ error: 'sign in' }) }));
    const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const signed = signFileUrl('/api/files/documents/a.pdf');
        assert.equal((await fetch(base + signed)).status, 200);
        assert.equal((await fetch(`${base}/api/files/documents/a.pdf`)).status, 401);
        assert.equal((await fetch(base + signed.replace('/a.pdf', '/b.pdf'))).status, 401);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});
