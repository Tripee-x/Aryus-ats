'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { parseBody, jsonReplacer, plainQuery, signedInNotStored, apiNotFound, errorHandler } = require('./httpEdge');
const { memoryUpload } = require('../utils/uploads');

let base;
let server;
test.before(async () => {
    const app = express();
    app.set('json replacer', jsonReplacer({}));
    app.use('/api', plainQuery, signedInNotStored);
    app.use(parseBody());
    app.get('/api/search', (req, res) => res.json({ search: req.query.search?.trim(), again: req.query.search }));
    app.get('/api/own-rule', (req, res) => { res.setHeader('Cache-Control', 'private, max-age=60'); res.json({}); });
    app.post('/api/echo', (req, res) => res.json({ rows: req.body.rows.length }));
    app.get('/api/item/:id', (req, res) => res.json({ id: req.params.id }));
    app.get('/api/leak', (req, res) => res.json({ user: { name: 'A', password: '$2b$10$abcdefghijklmnopqrstuv' }, temporaryPassword: 'x', form: { password: 'typed' } }));
    app.get('/api/boom', () => { throw new Error('secret detail'); });
    app.post('/api/file', memoryUpload().single('resume'), (req, res) => res.json({ size: req.file.size }));
    app.use('/api', apiNotFound);
    app.use(errorHandler);
    server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}/api`;
});
test.after(() => server.close());

const call = async (url, options) => { const res = await fetch(base + url, options); return { status: res.status, body: await res.json() }; };
const post = (url, body) => call(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
const upload = (field, bytes) => { const form = new FormData(); form.append(field, new Blob([Buffer.alloc(bytes)]), 'cv.pdf'); return call('/file', { method: 'POST', body: form }); };

test('a bulk commit of 5,000 rows fits, and 3 MB is refused with a sentence', async () => {
    const rows = Array.from({ length: 5000 }, (_, i) => ({ itemId: `item-${i}-${'x'.repeat(100)}` }));
    assert.deepEqual(await post('/echo', JSON.stringify({ rows })), { status: 200, body: { rows: 5000 } });
    const res = await post('/echo', JSON.stringify({ rows: ['x'.repeat(3e6)] }));
    assert.equal(res.status, 413);
    assert.match(res.body.error, /too much data/);
});

test('an unknown address, broken JSON and a broken URL are answered in JSON, as the fault of the request', async () => {
    assert.equal((await call('/nothing/here')).status, 404);
    assert.equal((await post('/echo', '{"rows":')).status, 400);
    assert.equal((await call('/item/%E0%A4%A')).status, 400);
});

test('an upload over 10 MB or on the wrong field is refused with a sentence', async () => {
    assert.equal((await upload('resume', 1000)).status, 200);
    const large = await upload('resume', 10 * 1024 * 1024 + 1);
    assert.equal(large.status, 413);
    assert.match(large.body.error, /10 MB/);
    assert.equal((await upload('other', 10)).status, 400);
});

test('a password hash never leaves, whatever a route returns', async () => {
    const { body } = await call('/leak');
    assert.deepEqual(body, { user: { name: 'A' }, temporaryPassword: 'x', form: { password: 'typed' } });
});

test('a repeated query name is read once and a zero byte is refused, both without a server error', async () => {
    assert.deepEqual(await call('/search?search=a&search=b'), { status: 200, body: { search: 'b', again: 'b' } });
    assert.deepEqual(await call('/search?search=100%25'), { status: 200, body: { search: '100%', again: '100%' } });
    for (const url of ['/search?search=%00', '/item/a%00b']) {
        const { status, body } = await call(url);
        assert.equal(status, 400, url);
        assert.match(body.error, /cannot be used/);
    }
});

test('an answer to a signed-in person is not stored, whatever its status; a public one is left alone', async () => {
    const cache = async (url, headers) => (await fetch(base + url, { headers })).headers.get('cache-control');
    const signedIn = { authorization: 'Bearer x' };
    assert.equal(await cache('/search?search=a', signedIn), 'private, no-store');
    assert.equal(await cache('/nothing/here', signedIn), 'private, no-store');
    assert.equal(await cache('/search?search=a'), null);
    assert.equal(await cache('/own-rule', signedIn), 'private, max-age=60');
});

test('our own fault is a 500 without the detail in production', async () => {
    const [env, log] = [process.env.NODE_ENV, console.error];
    process.env.NODE_ENV = 'production';
    console.error = () => {};
    try { assert.deepEqual(await call('/boom'), { status: 500, body: { error: 'Something went wrong on our side.' } }); }
    finally { process.env.NODE_ENV = env; console.error = log; }
});

test('no route file takes an upload without a size limit', () => {
    const dir = path.join(__dirname, '..', 'routes');
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.js') && !f.endsWith('.test.js'))) {
        const source = fs.readFileSync(path.join(dir, file), 'utf8');
        for (const [, options] of source.matchAll(/multer\((\{[\s\S]*?\n\}|\{.*\})\)/g)) assert.match(options, /limits:/, file);
    }
});

test('the server mounts these ends', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
    const at = (text) => { const i = source.indexOf(text); assert.ok(i > 0, text); return i; };
    assert.ok(at('app.use(parseBody())') < at("app.use('/api', apiRoutes)"));
    assert.ok(at("app.use('/api', apiRoutes)") < at("app.use('/api', apiNotFound)"));
    assert.ok(at("app.use('/api', apiNotFound)") < at('app.use(errorHandler)'));
    at("app.set('json replacer', jsonReplacer())");
    assert.ok(at("app.use('/api', plainQuery, signedInNotStored)") < at("app.use('/api/files'"));
    at('maxHttpBufferSize: 128 * 1024');
});
