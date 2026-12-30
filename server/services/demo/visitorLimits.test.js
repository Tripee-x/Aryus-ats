'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createVisitorLimits, createAiShare, createCounter, MAX_CANDIDATES } = require('./visitorLimits');
const { createDemoGuard } = require('./guard');
const { createAiGate } = require('./aiGate');

const MB = 1024 * 1024;
const ENV = { DEMO_MODE: 'true', JWT_SECRET: 's' };

/** Sends one request through the middleware; `next` means it was let through. */
function rig({ env = ENV, people = 0, files = [] } = {}) {
    const clock = { at: 0 };
    const reads = { people: 0, files: 0 };
    const limits = createVisitorLimits({
        env, now: () => clock.at,
        getPrisma: () => ({ candidate: { count: async () => { reads.people += 1; return people; } } }),
        getStorage: () => ({ list: async (prefix) => { reads.files += 1; return prefix === 'resumes' ? files : []; } }),
    });
    const send = async (path, { ip = '203.0.113.5', method = 'POST', headers = {} } = {}) => {
        const out = { status: null };
        const res = { status: (s) => { out.status = s; return res; }, json: (b) => { out.body = b; return res; } };
        await limits({ method, path, ip, headers }, res, () => { out.status = 'next'; });
        return out;
    };
    return { send, clock, reads };
}
const upload = (bytes = 1000) => ({ headers: { 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(bytes) } });
const last = async (n, fn) => { let out; for (let i = 0; i < n; i += 1) out = await fn(i); return out; };

test('outside the demo, and for reading, nothing is limited', async () => {
    const off = rig({ env: {}, people: 1e9 });
    assert.equal((await last(200, () => off.send('/auth/register'))).status, 'next');
    const on = rig({ people: 1e9 });
    assert.equal((await last(500, () => on.send('/auth/register', { method: 'GET' }))).status, 'next');
});

test('new accounts, imports and uploads stop per address, and start again after the window', async () => {
    for (const [path, options, limit, windowMs] of [['/auth/register/', {}, 30, 9e5], ['/volume-hiring/commit-import', {}, 10, 36e5], ['/user/resume', upload(), 120, 36e5]]) {
        const { send, clock } = rig();
        assert.equal((await last(limit, () => send(path, options))).status, 'next', path);
        const refused = await send(path, options);
        assert.equal(refused.status, 429, path);
        assert.match(refused.body.error, /try again/);
        assert.equal((await send(path, { ...options, ip: '198.51.100.7' })).status, 'next', 'another visitor is not affected');
        clock.at = windowMs;
        assert.equal((await send(path, options)).status, 'next', path);
    }
});

test('one address cannot send more than 200 MB in an hour, whatever the route', async () => {
    const { send } = rig();
    const note = { headers: { 'content-type': 'application/json', 'content-length': String(2 * MB) } };
    assert.equal((await last(100, () => send('/applications/a/note', note))).status, 'next');
    assert.equal((await send('/applications/a/note', note)).status, 429);
    const chunked = rig();
    assert.equal((await last(41, () => chunked.send('/x', { headers: { 'transfer-encoding': 'chunked' } }))).status, 429);
});

test('a full demo takes no new people until the reset, and stays usable', async () => {
    const { send, reads } = rig({ people: MAX_CANDIDATES });
    for (const path of ['/auth/register', '/ats/manual-upload', '/ats/bulk-upload/b1/commit']) {
        const res = await send(path);
        assert.deepEqual([res.status, res.body.code], [403, 'DEMO_READONLY'], path);
    }
    assert.equal(reads.people, 1, 'counted once a minute, not on every request');
    assert.equal((await send('/auth/login')).status, 'next');
});

test('uploads stop at the storage limit, counting those since the last reading', async () => {
    const { send } = rig({ env: { ...ENV, DEMO_STORAGE_MAX_MB: '10' }, files: [{ key: 'resumes/a', bytes: 5 * MB }] });
    assert.equal((await send('/user/resume', upload(4 * MB))).status, 'next');
    assert.equal((await send('/user/resume', upload(4 * MB))).body.code, 'DEMO_READONLY');
});

test('a storage that cannot be read does not close the demo', async () => {
    const limits = createVisitorLimits({ env: ENV, getStorage: () => { throw new Error('down'); } });
    const saved = console.error; console.error = () => {};
    let passed = false;
    try { await limits({ method: 'POST', path: '/user/resume', ip: '::1', ...upload() }, {}, () => { passed = true; }); } finally { console.error = saved; }
    assert.ok(passed);
});

test('one visitor uses at most their share of the AI allowance', async () => {
    const env = { ...ENV, DEMO_AI_CALLS_PER_VISITOR: '3' };
    const app = express();
    app.use('/api', createDemoGuard({ env, aiGate: { assertAvailable: async () => {} }, aiShare: createAiShare({ env }) }));
    app.use('/api', (req, res) => res.json({ reached: true }));
    const server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    const chat = async () => { const res = await fetch(`http://127.0.0.1:${server.address().port}/api/chat`, { method: 'POST' }); return { status: res.status, body: await res.json() }; };
    try {
        assert.equal((await last(3, chat)).status, 200);
        const refused = await chat();
        assert.deepEqual([refused.status, refused.body.code], [429, 'DEMO_AI_BUDGET_REACHED']);
    } finally { server.close(); }
});

test('the queue knows whose request it works for, also after an upload was read', async () => {
    const env = { ...ENV, DEMO_AI_CALLS_PER_VISITOR: '1' };
    const aiShare = createAiShare({ env });
    const app = express();
    app.use('/api', createDemoGuard({ env, aiGate: { assertAvailable: async () => {} }, aiShare }));
    app.post('/api/ats/manual-upload', require('../../utils/uploads').memoryUpload().single('resume'), async (req, res) => {
        await new Promise((r) => { setTimeout(r, 5); });
        try { aiShare.takeForCurrent(); res.json({ queued: true }); } catch (err) { res.json({ queued: false, code: err.code }); }
    });
    const server = app.listen(0);
    await new Promise((r) => { server.once('listening', r); });
    const send = async () => {
        const form = new FormData();
        form.append('resume', new Blob([Buffer.alloc(300 * 1024)]), 'cv.pdf');
        return (await fetch(`http://127.0.0.1:${server.address().port}/api/ats/manual-upload`, { method: 'POST', body: form })).json();
    };
    try {
        assert.deepEqual(await send(), { queued: true });
        assert.deepEqual(await send(), { queued: false, code: 'DEMO_AI_BUDGET_REACHED' });
    } finally { server.close(); }
});

test('the counter forgets addresses instead of growing without end', () => {
    const counter = createCounter({ limit: 1, windowMs: 1000, now: () => 0 });
    for (let i = 0; i < 50000; i += 1) counter.take(`k${i}`);
    assert.ok(counter.take('one-more'));
});

test('a request that reached no model gives its share back; one that did, or succeeded, does not', async () => {
    const env = { ...ENV, DEMO_AI_CALLS_PER_VISITOR: '1' };
    const attempt = async (status, reachesModel) => {
        const aiShare = createAiShare({ env });
        const app = express();
        app.use('/api', createDemoGuard({ env, aiGate: { assertAvailable: async () => {} }, aiShare }));
        app.post('/api/jobs/parse-jd', require('../../utils/uploads').memoryUpload().single('file'), (req, res) => {
            if (reachesModel) aiShare.noteModelCall();
            res.status(status).json({});
        });
        const server = app.listen(0);
        await new Promise((r) => { server.once('listening', r); });
        const send = async () => {
            const form = new FormData();
            form.append('file', new Blob([Buffer.alloc(300 * 1024)]), 'jd.pdf');
            const res = await fetch(`http://127.0.0.1:${server.address().port}/api/jobs/parse-jd`, { method: 'POST', body: form });
            await res.arrayBuffer();
            return res.status;
        };
        try { await send(); return await send(); } finally { server.close(); }
    };
    for (const status of [400, 429, 500, 503]) assert.equal(await attempt(status, false), status);
    assert.equal(await attempt(422, true), 429);
    assert.equal(await attempt(200, false), 429);
});

test('a route that only sometimes needs AI counts once per request, and only when a model is really called', async () => {
    const env = { ...ENV, DEEPSEEK_API_KEY: 'sk-test', DEMO_AI_DAILY_BUDGET_USD: '1', DEMO_AI_CALLS_PER_VISITOR: '2' };
    const aiShare = createAiShare({ env });
    let budgetGone = false;
    const none = { aggregate: async () => ({ _sum: { estimatedCostUsd: budgetGone ? 5 : 0 } }), count: async () => 0, create: async () => ({ id: 'r' }), deleteMany: async () => {} };
    const db = { aiUsageLog: none, aILog: none, $executeRaw: async () => 1, $transaction: (fn) => fn(db) };
    const gate = createAiGate({ env, aiShare, getPrisma: () => db, schedule: () => {} });
    const app = express();
    app.use('/api', createDemoGuard({ env, aiGate: gate, aiShare }));
    const read = async (req, res) => {
        const outcomes = [];
        for (let i = 0; i < Number(req.query.calls); i += 1) {
            await gate.run({ provider: 'deepseek', model: 'deepseek-flash', usd: 0.01 }, async () => 'read').then((r) => outcomes.push(r), (e) => outcomes.push(e.code));
        }
        res.json(outcomes);
    };
    for (const path of ['/applications/parse-resume', '/applications/parse-saved-resume', '/ats/parse-resume']) app.post(`/api${path}`, read);
    const server = app.listen(0);
    await new Promise((r) => { server.once('listening', r); });
    const send = async (path, calls) => (await fetch(`http://127.0.0.1:${server.address().port}/api${path}?calls=${calls}`, { method: 'POST' })).json();
    try {
        for (let i = 0; i < 5; i += 1) assert.deepEqual(await send('/applications/parse-saved-resume', 0), []);
        budgetGone = true;
        assert.deepEqual(await send('/ats/parse-resume', 1), ['DEMO_AI_BUDGET_REACHED'], 'a call the budget refuses costs no share');
        budgetGone = false;
        assert.deepEqual(await send('/applications/parse-resume', 3), ['read', 'read', 'read']);
        assert.deepEqual(await send('/applications/parse-saved-resume', 1), ['read']);
        assert.deepEqual(await send('/ats/parse-resume', 1), ['DEMO_AI_BUDGET_REACHED']);
    } finally { server.close(); }
});
