'use strict';
// Entering the demo without signing in, and the limits on password logins.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

// The stubs below keep .env from being read.
process.env.JWT_SECRET ||= 'test-secret';

const stub = (request, exports) => {
    const filename = require.resolve(request);
    require.cache[filename] = Object.assign(new Module(filename), { filename, loaded: true, exports });
};
const { DEMO_ACCOUNT_IDS, DEMO_ACCOUNTS } = require('../services/demo/config');
const PASSWORD = 'a-test-password';
const hash = bcrypt.hashSync(PASSWORD, 4);
const rows = { staff: [], candidate: [] };
const table = (name) => ({
    findUnique: async ({ where }) => {
        if (rows.failure) throw new Error('database unavailable');
        return rows[name].find((r) => (where.id ? r.id === where.id : r.email === where.email)) || null;
    },
});
stub('../utils/prismaClient', {
    staff: table('staff'), candidate: table('candidate'),
    company: { findMany: async () => [], findUnique: async () => null, findFirst: async () => null },
    companySpoc: { findMany: async () => [], findFirst: async () => null },
    role: { findUnique: async () => null },
});
const mailed = [];
stub('../services/emailService', { sendPasswordResetEmail: async (...args) => { mailed.push(args); } });
stub('../utils/staffCompanyHelper', { getAllocatedCompanyIds: async () => ['company-1'], getAllocatedCompanies: async () => [{ id: 'company-1', name: 'Example Ltd' }] });

const { buildDemoRouter } = require('./demoRoutes');
const auth = require('../controllers/authController');
const { createLoginLimits } = require('../middleware/loginLimits');

const seed = () => {
    rows.failure = false;
    rows.staff = DEMO_ACCOUNTS.filter((a) => a.role !== 'candidate').map((a) => ({ id: DEMO_ACCOUNT_IDS[a.key], email: a.email, name: a.label, role: a.role, password: hash, companyIds: '[]' }));
    rows.staff.push({ id: 'admin-1', email: 'admin@example.com', name: 'Admin', role: 'super_admin', password: hash, companyIds: '[]' });
    rows.candidate = [{ id: DEMO_ACCOUNT_IDS.candidate, email: 'candidate@ats.demo', name: 'Candidate', password: hash }];
};
test.beforeEach(seed);

/** A fresh app, so every test starts with unused limits. The address comes from X-Forwarded-For. */
async function serve(env, run) {
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    app.use('/demo', buildDemoRouter({ env, aiGate: { isLive: () => false }, resetDemo: async () => ({}) }));
    const limits = createLoginLimits();
    app.post('/login', limits.failedLogins, auth.login);
    app.post('/staff-login', limits.failedLogins, auth.staffLogin);
    app.post('/forgot', limits.forgotPassword, auth.forgotPassword);
    app.post('/reset-password', limits.resetPassword, auth.resetPassword);
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => { server.once('listening', resolve); });
    const post = async (path, body, ip = '203.0.113.5') => {
        const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify(body) });
        return { status: res.status, headers: res.headers, body: await res.json() };
    };
    const { error } = console;
    console.error = () => {};
    try { return await run(post); } finally {
        console.error = error;
        await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
    }
}
const DEMO = { DEMO_MODE: 'true' };
const enter = (post, role, ip) => post('/demo/session', { role }, ip);
const claimsOf = (body) => {
    const { iat, exp, ...claims } = jwt.verify(body.token, process.env.JWT_SECRET);
    assert.equal(exp - iat, 24 * 60 * 60);
    return claims;
};
const assertRefused = (out, message) => {
    assert.equal(out.status, 429);
    assert.match(out.body.error, message);
    assert.ok(Number(out.headers.get('retry-after')) > 0, 'Retry-After');
};

test('each role gets in with exactly what its password login answers', async () => {
    await serve(DEMO, async (post) => {
        for (const { key, role, email } of DEMO_ACCOUNTS) {
            const entered = await enter(post, key);
            const signedIn = await post(role === 'candidate' ? '/login' : '/staff-login', { email, password: PASSWORD });
            assert.equal(entered.status, 200, key);
            assert.equal(signedIn.status, 200, key);
            assert.deepEqual(entered.body.user, signedIn.body.user);
            assert.deepEqual(Object.keys(entered.body), Object.keys(signedIn.body));
            assert.deepEqual(claimsOf(entered.body), claimsOf(signedIn.body));
            assert.equal(entered.headers.get('set-cookie'), signedIn.headers.get('set-cookie'));
            assert.deepEqual([entered.body.user.id, entered.body.user.role], [DEMO_ACCOUNT_IDS[key], role]);
        }
    });
});

test('outside the demo the route does not exist', async () => {
    for (const DEMO_MODE of [undefined, 'false', '1']) {
        await serve({ DEMO_MODE }, async (post) => { assert.equal((await enter(post, 'manager')).status, 404); });
    }
});

test('unknown roles, privileged roles and ids are refused', async () => {
    await serve(DEMO, async (post) => {
        for (const role of ['super_admin', 'hr_admin', 'admin', 'recruitment_manager', 'Manager', 'admin-1', DEMO_ACCOUNT_IDS.manager, '__proto__', 'constructor', '', null, 0, ['manager'], { key: 'manager' }]) {
            const out = await enter(post, role);
            assert.equal(out.status, 400, JSON.stringify(role));
            assert.equal(out.body.token, undefined);
        }
        assert.equal((await post('/demo/session', {})).status, 400);
        const extra = await post('/demo/session', { role: 'recruiter', id: 'admin-1', userId: 'admin-1', email: 'admin@example.com' });
        assert.equal(extra.body.user.id, DEMO_ACCOUNT_IDS.recruiter);
    });
});

test('a demo account that was given a stronger role cannot be entered', async () => {
    rows.staff[0].role = 'super_admin';
    await serve(DEMO, async (post) => {
        const out = await enter(post, 'manager');
        assert.equal(out.status, 503);
        assert.equal(out.body.token, undefined);
    });
});

test('a missing account, or a database that does not answer, is a readable 503', async () => {
    await serve(DEMO, async (post) => {
        rows.staff = []; rows.candidate = [];
        for (const role of ['manager', 'candidate']) {
            const out = await enter(post, role);
            assert.equal(out.status, 503);
            assert.match(out.body.error, /being refreshed.*try again/);
        }
        rows.failure = true;
        assert.match((await enter(post, 'manager')).body.error, /being refreshed/);
    });
});

test('one address can enter 30 times in 15 minutes, and another is not affected', async () => {
    await serve(DEMO, async (post) => {
        for (let i = 0; i < 30; i += 1) assert.equal((await enter(post, 'recruiter')).status, 200);
        assertRefused(await enter(post, 'recruiter'), /Too many demo sessions.*15 minutes/);
        assert.equal((await enter(post, 'recruiter', '198.51.100.7')).status, 200);
    });
});

const wrong = { email: 'candidate@ats.demo', password: 'wrong' };
const right = { email: 'candidate@ats.demo', password: PASSWORD };

test('ten failed logins stop the address on every password login, but not the account owner elsewhere', async () => {
    await serve({}, async (post) => {
        for (let i = 0; i < 5; i += 1) {
            assert.equal((await post('/login', wrong)).status, 400);
            assert.equal((await post('/staff-login', { email: 'admin@example.com', password: 'wrong' })).status, 400);
        }
        assertRefused(await post('/login', wrong), /Too many failed sign-in attempts/);
        assertRefused(await post('/staff-login', wrong), /Too many failed sign-in attempts/);
        assert.equal((await post('/login', right, '198.51.100.7')).status, 200, 'the owner signs in from another address');
    });
});

test('successful logins and our own errors are not counted', async () => {
    await serve({}, async (post) => {
        for (let i = 0; i < 15; i += 1) assert.equal((await post('/login', right)).status, 200);
        rows.failure = true;
        for (let i = 0; i < 12; i += 1) assert.equal((await post('/login', right)).status, 500);
        rows.failure = false;
        for (let i = 0; i < 10; i += 1) assert.equal((await post('/login', wrong)).status, 400);
        assert.equal((await post('/login', wrong)).status, 429);
    });
});

test('password reset requests and failed resets are limited per address', async () => {
    await serve({}, async (post) => {
        for (let i = 0; i < 10; i += 1) assert.equal((await post('/forgot', { email: 'candidate@ats.demo' })).status, 200);
        assertRefused(await post('/forgot', { email: 'candidate@ats.demo' }), /Too many password reset requests/);
        assert.equal(mailed.length, 10);
        assert.equal((await post('/forgot', { email: 'candidate@ats.demo' }, '198.51.100.7')).status, 200);
        for (let i = 0; i < 10; i += 1) assert.equal((await post('/reset-password', { token: 'bad', newPassword: 'long-enough' })).status, 400);
        assertRefused(await post('/reset-password', { token: 'bad', newPassword: 'long-enough' }), /Too many failed password resets/);
    });
});

test('the real API puts the limits on every password route', () => {
    const router = require('./api');
    const handlers = (path) => router.stack.find((l) => l.route && l.route.path === path).route.stack.map((s) => s.handle);
    const [login, staff, company] = ['/auth/login', '/auth/staff-login', '/auth/company-spoc-login'].map((path) => handlers(path));
    assert.deepEqual([login, staff, company].map((h) => h.length), [2, 2, 2]);
    assert.ok(login[0] === staff[0] && staff[0] === company[0], 'one shared count');
    assert.equal(handlers('/auth/forgot-password').length, 2);
    assert.equal(handlers('/auth/reset-password').length, 2);
});
