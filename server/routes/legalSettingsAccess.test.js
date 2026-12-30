/**
 * Only managers publish the terms candidates accept.
 *
 * PUT /api/candidate-ai/legal-settings rewrites the Terms & Conditions and
 * Privacy Policy text and versions that a candidate accepts before a BYOK AI
 * unlock, so being signed in is not enough to call it. The settings page that holds
 * the editor is open to every internal staff role, so the route has its own, narrower
 * list. Reading stays open to every signed-in user.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const calls = { upsert: 0 };
const fakePrisma = {
    legalSetting: {
        findUnique: async () => ({ key: 'LEGAL_VERSIONS', termsVersion: 'v1.0', privacyVersion: 'v1.0' }),
        upsert: async ({ create }) => { calls.upsert += 1; return { key: 'LEGAL_VERSIONS', ...create }; },
    },
};

const stub = (relative, exports) => {
    const filename = require.resolve(relative);
    const mod = new Module(filename, null);
    mod.filename = filename;
    mod.loaded = true;
    mod.exports = exports;
    require.cache[filename] = mod;
};
stub('../utils/prismaClient', fakePrisma);

const router = require('./candidateAiRoutes');
const authMiddleware = require('../middleware/auth');

const layerFor = (method, path) => router.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);

async function drive(method, path, { user, body }) {
    const handlers = layerFor(method, path).route.stack.map((s) => s.handle).filter((h) => h !== authMiddleware);
    const req = { method: method.toUpperCase(), params: {}, body: body || {}, user, headers: {} };
    const res = {
        statusCode: 200,
        body: undefined,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; },
    };
    for (const handle of handlers) {
        let nextCalled = false;
        await handle(req, res, (err) => { if (err) throw err; nextCalled = true; });
        if (!nextCalled) break;
    }
    return res;
}

const EDIT = { termsVersion: 'v9.9', termsContent: 'Replaced terms.' };

for (const role of ['candidate', 'recruiter', 'employee', 'bdm', 'hiring_manager', 'company_onboarder', 'company_hr', 'spoc']) {
    test(`PUT /legal-settings: ${role} gets 403 and nothing is written`, async () => {
        calls.upsert = 0;
        const res = await drive('put', '/legal-settings', { user: { userId: `u-${role}`, role, roles: [role] }, body: EDIT });
        assert.equal(res.statusCode, 403);
        assert.equal(calls.upsert, 0);
    });
}

for (const role of ['super_admin', 'hr_admin', 'recruitment_manager']) {
    test(`PUT /legal-settings: ${role} publishes`, async () => {
        calls.upsert = 0;
        const res = await drive('put', '/legal-settings', { user: { userId: `u-${role}`, role, roles: [role], email: `${role}@example.com` }, body: EDIT });
        assert.equal(res.statusCode, 200, JSON.stringify(res.body));
        assert.equal(calls.upsert, 1);
    });
}

test('GET /legal-settings stays readable by a candidate', async () => {
    calls.upsert = 0;
    const res = await drive('get', '/legal-settings', { user: { userId: 'cand-1', role: 'candidate', roles: ['candidate'] } });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(calls.upsert, 0);
});
