const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const sanitizeErrors = require('./sanitizeErrors');

// A real Express app on an ephemeral port, so res.json is Express's own and the
// patch is exercised the way index.js mounts it.
async function withApp(nodeEnv, fn) {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = nodeEnv;
    const app = express();
    app.use(sanitizeErrors);
    app.get('/boom', (req, res) => res.status(500).json({ error: 'relation "Application" does not exist' }));
    app.get('/bad', (req, res) => res.status(400).json({ error: 'Job not found' }));
    app.get('/ok', (req, res) => res.json({ ok: true }));
    const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        return await fn(base);
    } finally {
        await new Promise((resolve) => server.close(resolve));
        if (previous === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous;
    }
}

test('in production a 5xx body becomes a reference and the original is logged with it', async () => {
    const logged = [];
    const originalError = console.error;
    console.error = (...args) => logged.push(args.join(' '));
    try {
        await withApp('production', async (base) => {
            const res = await fetch(`${base}/boom`);
            assert.equal(res.status, 500);
            const body = await res.json();
            assert.match(body.ref, /^[0-9a-f]{8}$/);
            assert.equal(body.error, `Something went wrong on our side (ref ${body.ref}).`);
            assert.doesNotMatch(JSON.stringify(body), /relation/);
            assert.ok(
                logged.some((line) => line.includes(`[5xx ${body.ref}] GET /boom`) && line.includes('relation "Application" does not exist')),
                'the original error is logged under the same ref',
            );
        });
    } finally {
        console.error = originalError;
    }
});

test('in production a 4xx body and a success body pass through unchanged', async () => {
    await withApp('production', async (base) => {
        const bad = await fetch(`${base}/bad`);
        assert.equal(bad.status, 400);
        assert.deepEqual(await bad.json(), { error: 'Job not found' });
        const ok = await fetch(`${base}/ok`);
        assert.deepEqual(await ok.json(), { ok: true });
    });
});

test('outside production a 5xx body is left alone for debugging', async () => {
    await withApp('development', async (base) => {
        const res = await fetch(`${base}/boom`);
        assert.equal(res.status, 500);
        assert.deepEqual(await res.json(), { error: 'relation "Application" does not exist' });
    });
});

test('a demo refusal keeps its sentence and code in production, but only in demo mode', async () => {
    const { DemoError, sendDemoError } = require('../services/demo/config');
    const ask = async () => {
        process.env.NODE_ENV = 'production';
        const app = express();
        app.use(sanitizeErrors);
        app.get('/x', (req, res) => sendDemoError(res, new DemoError('DEMO_AI_DISABLED')));
        const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
        const res = await fetch(`http://127.0.0.1:${server.address().port}/x`);
        const out = { status: res.status, body: await res.json() };
        await new Promise((resolve) => server.close(resolve));
        return out;
    };
    const saved = [process.env.NODE_ENV, console.error];
    console.error = () => {};
    try {
        process.env.DEMO_MODE = 'true';
        const inDemo = await ask();
        assert.equal(inDemo.status, 503);
        assert.equal(inDemo.body.code, 'DEMO_AI_DISABLED');
        assert.match(inDemo.body.error, /Live AI is turned off/);
        delete process.env.DEMO_MODE;
        assert.match((await ask()).body.error, /Something went wrong on our side/);
    } finally {
        delete process.env.DEMO_MODE;
        [process.env.NODE_ENV, console.error] = saved;
    }
});
