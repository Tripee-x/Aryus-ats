'use strict';
// The contract routes, the cron check and the guard in front of the API.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const { publicConfig, DemoError, DEMO_ACCOUNT_IDS, DEMO_JOB_IDS } = require('./config');
const { createDemoGuard } = require('./guard');
const { buildDemoRouter, isCronRequest } = require('../../routes/demoRoutes');
const { ALL_MODULES } = require('../../prisma/seedRoles');

const SECRET = 'test-secret';
const DEMO = { DEMO_MODE: 'true', JWT_SECRET: SECRET, CRON_SECRET: 'cron-secret' };
const aiOff = { isLive: () => false, assertAvailable: async () => { throw new DemoError('DEMO_AI_DISABLED'); } };
const aiOn = { isLive: () => true, assertAvailable: async () => {} };

async function serve(app, fn) {
    const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        return await fn(async (method, path, { token, body, authorization } = {}) => {
            const res = await fetch(base + path, {
                method,
                headers: { ...(token || authorization ? { authorization: authorization || `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
                body: body ? JSON.stringify(body) : undefined,
            });
            return { status: res.status, body: await res.json() };
        });
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
}

const guarded = (env, aiGate = aiOff) => {
    const app = express();
    app.use(express.json());
    app.use('/api', createDemoGuard({ env, aiGate }));
    app.use('/api', (req, res) => res.json({ reached: true }));
    return app;
};
const tokenFor = (claims) => jwt.sign(claims, SECRET);
const MANAGER = tokenFor({ userId: DEMO_ACCOUNT_IDS.manager, email: 'manager@ats.demo' });
const VISITOR = tokenFor({ userId: 'someone', email: 'visitor@example.com' });

test('config: only {"demoMode":false} outside the demo', () => {
    for (const DEMO_MODE of [undefined, '', 'false', '1', 'TRUE']) assert.deepEqual(publicConfig({ env: { DEMO_MODE } }), { demoMode: false });
});

test('config: the shape the client relies on, with no administrator login', () => {
    const config = publicConfig({ env: DEMO, liveAi: false });
    assert.equal(config.demoMode, true);
    assert.equal(config.liveAi, false);
    assert.equal(config.cameraDisabled, true);
    assert.equal(typeof config.notice, 'string');
    assert.deepEqual(config.accounts, [
        { key: 'manager', label: 'Recruitment manager', role: 'recruitment_manager' },
        { key: 'recruiter', label: 'Recruiter', role: 'recruiter' },
        { key: 'candidate', label: 'Candidate', role: 'candidate' },
    ]);
    assert.doesNotMatch(JSON.stringify(config), /password|@ats\.demo|ats-demo-/i);
    const modules = ALL_MODULES.map((m) => m.key);
    assert.ok(config.hiddenModules.includes('client_pool'));
    assert.ok(config.hiddenModules.every((key) => modules.includes(key)));
});

test('cron check: exact secret only, and nobody when none is configured', () => {
    assert.equal(isCronRequest('Bearer s', 's'), true);
    for (const header of [undefined, '', 's', 'Bearer', 'Bearer ', 'Bearer S', 'Bearer ss', 'bearer s']) assert.equal(isCronRequest(header, 's'), false, String(header));
    for (const secret of [undefined, '']) for (const header of ['Bearer ', 'Bearer undefined', undefined]) assert.equal(isCronRequest(header, secret), false);
});

test('GET /reset runs only for the cron, only in the demo, and passes a refusal through', async () => {
    let runs = 0;
    const app = (env, resetDemo = async () => { runs += 1; return { ok: true }; }) => express().use('/api/demo', buildDemoRouter({ env, aiGate: aiOff, resetDemo }));
    const cron = { authorization: 'Bearer cron-secret' };
    await serve(app(DEMO), async (call) => {
        assert.equal((await call('GET', '/api/demo/reset')).status, 401);
        assert.equal((await call('GET', '/api/demo/reset', { authorization: 'Bearer wrong' })).status, 401);
        assert.equal(runs, 0);
        assert.deepEqual(await call('GET', '/api/demo/reset', cron), { status: 200, body: { ok: true } });
        assert.equal(runs, 1);
    });
    await serve(app({ ...DEMO, DEMO_MODE: undefined }), async (call) => {
        assert.equal((await call('GET', '/api/demo/reset', cron)).status, 404);
        assert.deepEqual((await call('GET', '/api/demo/config')).body, { demoMode: false });
    });
    await serve(app({ ...DEMO, CRON_SECRET: undefined }), async (call) => assert.equal((await call('GET', '/api/demo/reset', { authorization: 'Bearer undefined' })).status, 401));
    assert.equal(runs, 1);
    const refused = Object.assign(new Error('Refused.'), { status: 403, code: 'NOT_A_DEMO_DATABASE' });
    await serve(app(DEMO, async () => { throw refused; }), async (call) => assert.deepEqual(await call('GET', '/api/demo/reset', cron), { status: 403, body: { error: 'Refused.', code: 'NOT_A_DEMO_DATABASE' } }));
});

test('guard: does nothing outside the demo', async () => {
    await serve(guarded({ JWT_SECRET: SECRET }), async (call) => {
        assert.equal((await call('POST', '/api/auth/change-password', { token: MANAGER, body: {} })).status, 200);
        assert.equal((await call('POST', '/api/ats/score/1', { token: MANAGER })).status, 200);
    });
});

test('guard: the shared accounts and shared configuration are read-only', async () => {
    const seeded = DEMO_JOB_IDS.backend;
    await serve(guarded(DEMO, aiOn), async (call) => {
        for (const [method, path, body] of [
            ['POST', '/auth/change-password', {}], ['PUT', '/user/profile', {}], ['POST', '/user/photo'], ['POST', '/user/resume'],
            ['DELETE', '/candidate/me/data'], ['POST', '/auth/forgot-password', { email: ' Manager@ATS.demo ' }],
            ['PUT', '/roles/recruiter', {}], ['POST', '/roles', {}], ['DELETE', '/roles/recruiter'], ['POST', '/admin/staff', {}], ['DELETE', '/admin/staff/x'], ['PUT', '/admin/staff/x', {}],
            ['PUT', '/ai-usage/config', {}], ['PUT', '/candidate-ai/legal-settings', {}], ['PUT', '/companies/x', {}], ['PATCH', '/companies/x/status', {}], ['DELETE', '/companies/x/spocs/y'],
            ['PUT', `/jobs/${seeded}`, {}], ['DELETE', `/jobs/${seeded}`], ['PATCH', `/jobs/${seeded}/status`, {}], ['POST', `/screening/jobs/${seeded}/rubric/freeze`, {}], ['DELETE', '/screening/candidates/x/data'],
            // The same routes, spelled the other ways Express accepts.
            ['PUT', '/ROLES/recruiter/', {}], ['DELETE', `/jobs/${seeded.replace('0', '%30')}`],
        ]) {
            const res = await call(method, `/api${path}`, { token: MANAGER, body });
            assert.deepEqual([res.status, res.body.code], [403, 'DEMO_READONLY'], `${method} ${path}`);
            assert.match(res.body.error, /\.$/);
        }
    });
});

// Read from the routers, so a new route that writes to a job has to be decided on here.
test('guard: every route that changes a job refuses a shared one', async () => {
    const paths = (file, prefix, wanted) => require(file).stack
        .filter((l) => l.route && wanted.test(l.route.path))
        .flatMap((l) => Object.keys(l.route.methods).filter((m) => m !== 'get').map((m) => [m.toUpperCase(), prefix + l.route.path]));
    const routes = [
        // A copy is the visitor's own, and sending recommendations is refused for every job.
        ...paths('../../routes/jobRoutes', '/jobs', /^\/:id(?!\/duplicate$|.*\/send-mail$)/),
        ...paths('../../routes/screeningRoutes', '/screening', /\/rubric/),
    ];
    assert.ok(routes.length >= 8, `${routes.length} routes`);
    const at = (path, id) => `/api${path.replace(/:(id|jobId)\b/, id).replace(/:\w+/g, 'x')}`;
    await serve(guarded(DEMO, aiOn), async (call) => {
        for (const [method, path] of routes) {
            const res = await call(method, at(path, DEMO_JOB_IDS.backend), { token: MANAGER, body: {} });
            assert.deepEqual([res.status, res.body.code], [403, 'DEMO_READONLY'], `${method} ${path}`);
            assert.equal((await call(method, at(path, 'their-own'), { token: MANAGER, body: {} })).status, 200, `${method} ${path} on an own job`);
        }
    });
});

test('guard: a visitor keeps their own account and their own jobs', async () => {
    await serve(guarded(DEMO, aiOn), async (call) => {
        for (const [method, path, body] of [
            ['POST', '/auth/change-password', {}], ['PUT', '/user/profile', {}], ['DELETE', '/candidate/me/data'], ['PUT', '/jobs/their-own', {}], ['DELETE', '/jobs/their-own'],
            ['POST', `/jobs/${DEMO_JOB_IDS.backend}/duplicate`, {}], ['PATCH', '/applications/x/status', {}], ['GET', '/roles'], ['GET', `/jobs/${DEMO_JOB_IDS.backend}`],
        ]) assert.equal((await call(method, `/api${path}`, { token: VISITOR, body })).status, 200, `${method} ${path}`);
    });
});

test('guard: routes that only exist to send, call or take a key are refused', async () => {
    await serve(guarded(DEMO, aiOn), async (call) => {
        for (const path of [
            '/auth/forgot-password', '/auth/reset-password', '/applications/x/selection-email', '/applications/x/resend-interview-email', '/applications/x/voice-screening/approve-and-call',
            '/jobs/x/recommendations/send-mail', '/companies/x/spocs/y/resend-credentials', '/candidate-ai/credentials', '/candidate-ai/validate-token',
        ]) {
            const res = await call('POST', `/api${path}`, { token: VISITOR, body: { email: 'visitor@example.com' } });
            assert.deepEqual([res.status, res.body.code], [503, 'DEMO_EXTERNAL_DISABLED'], path);
        }
    });
});

test('guard: nothing from a camera, a microphone or a screen is accepted, whatever AI is on', async () => {
    for (const ai of [aiOff, aiOn]) {
        await serve(guarded(DEMO, ai), async (call) => {
            for (const [method, path, body] of [
                ['POST', '/proctoring/snapshot', { imageData: 'data:image/jpeg;base64,AA==' }], ['POST', '/Proctoring/snapshot/', {}], ['POST', '/user/photo'],
                ['POST', '/video/init', {}], ['POST', '/video/check-mic'], ['POST', '/video/submit'], ['POST', '/mock-interviews', { rounds: ['chat', 'video'] }],
                ['POST', '/video-rooms', {}], ['POST', '/video-rooms/abc/verify-guest', {}], ['GET', '/video-rooms/abc/guest-link'], ['GET', '/video-rooms/abc/ice-servers'],
            ]) {
                const res = await call(method, `/api${path}`, { token: VISITOR, body });
                assert.deepEqual([res.status, res.body.code], [403, 'DEMO_CAMERA_DISABLED'], `${method} ${path}`);
                assert.match(res.body.error, /camera, microphone or screen/);
            }
        });
    }
    await serve(guarded(DEMO, aiOn), async (call) => {
        for (const path of ['/start', '/chat', '/mcq/submit', '/cheat-warning', '/interview/x/skip', '/applications/my/x/interview/start']) {
            assert.equal((await call('POST', `/api${path}`, { token: VISITOR, body: {} })).status, 200, `${path} works without them`);
        }
    });
    await serve(guarded({ JWT_SECRET: SECRET }), async (call) => {
        assert.equal((await call('POST', '/api/proctoring/snapshot', { token: VISITOR, body: {} })).status, 200, 'outside the demo nothing changes');
    });
});

// Read from the router, so a new upload has to be decided on here.
test('guard: every upload of the interview and profile routes is either a document or refused', async () => {
    const uploads = require('../../routes/api').stack.filter((l) => l.route && l.route.stack.some((s) => s.name === 'multerMiddleware')).map((l) => l.route.path);
    assert.ok(uploads.length >= 5);
    await serve(guarded(DEMO, aiOn), async (call) => {
        for (const path of uploads) {
            const { status } = await call('POST', `/api${path}`, { token: VISITOR });
            assert.equal(status, ['/user/resume', '/start'].includes(path) ? 200 : 403, path);
        }
    });
});

test('guard: AI routes are refused up front when live AI is off, and open when it is on', async () => {
    const routes = [
        ['POST', '/ats/score/x'], ['POST', '/ats/batch-score/x'], ['POST', '/ats/bulk-upload/x/retry'], ['POST', '/screening/jobs/x/rubric/compile'], ['POST', '/screening/jobs/x/rubric/freeze'],
        ['POST', '/jobs/parse-jd'], ['POST', '/jobs/generate-mcqs'], ['POST', '/start'], ['POST', '/chat'], ['POST', '/mock-interviews'], ['GET', '/report/x?retry=1'],
    ];
    await serve(guarded(DEMO, aiOff), async (call) => {
        for (const [method, path] of routes) {
            const res = await call(method, `/api${path}`, { token: VISITOR });
            assert.deepEqual([res.status, res.body.code], [503, 'DEMO_AI_DISABLED'], path);
        }
        assert.equal((await call('GET', '/api/report/x', { token: VISITOR })).status, 200, 'a stored report still opens');
    });
    await serve(guarded(DEMO, aiOn), async (call) => {
        for (const [method, path] of routes) assert.equal((await call(method, `/api${path}`, { token: VISITOR })).status, 200, path);
    });
});
