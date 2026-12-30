/**
 * Who may read or write a candidate's notes.
 *
 * The first test below only reads the router stack: it proves the two notes
 * routes carry a role guard and requireApplicationJobAccess, not that those
 * guards refuse anyone. The behavioural tests after it run the real handler chain of
 * each route (roleGuard, requireApplicationJobAccess, the controller) with a
 * mocked req/res, the same way controllers/screeningAccessScope.test.js drives
 * the screening handlers: an outsider gets a 404/403 and the notes are
 * never read or written, while same-company allocated staff and the owning
 * company's user get through.
 *
 * Only the database is replaced (in the require cache, before the routes
 * load). utils/jobAccess and utils/staffCompanyHelper are the real ones.
 * authMiddleware is skipped: req.user is what it would have decoded.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const JOBS = {
    'job-a': { id: 'job-a', companyId: 'company-a', groupId: 'group-1' },
};
const APPLICATIONS = {
    'app-a': { id: 'app-a', jobId: 'job-a', job: JOBS['job-a'], candidate: { id: 'cand-1', name: 'Priya Sample', email: 'priya.sample@example.com' } },
};
// Staff rows getAllocatedCompanyIds reads: which companies each is allocated to.
const STAFF = {
    'staff-a': { id: 'staff-a', name: 'Recruiter A', role: 'recruiter', companyId: 'company-a', companyIds: JSON.stringify(['company-a']), companyName: null },
    'staff-b': { id: 'staff-b', name: 'Recruiter B', role: 'recruiter', companyId: 'company-b', companyIds: JSON.stringify(['company-b']), companyName: null },
};

// What reached the notes table past the guards: a refused request leaves both at 0.
const calls = { noteFindMany: 0, noteCreate: 0, internalRead: 0, internalWrite: 0 };

const fakePrisma = {
    job: { findUnique: async ({ where }) => JOBS[where.id] || null },
    application: {
        // jobAccess asks for { jobId } only; addNote asks for the row with its
        // job and candidate. One object answers both.
        findUnique: async ({ where }) => APPLICATIONS[where.id] || null,
    },
    staff: {
        findUnique: async ({ where }) => STAFF[where.id] || null,
        update: async () => ({}),
    },
    company: { findMany: async () => [] },
    companySpoc: { findUnique: async () => null },
    note: {
        findMany: async ({ where }) => {
            calls.noteFindMany += 1;
            return [{ id: 'note-1', applicationId: where.applicationId, content: 'Strong systems background.', createdAt: new Date('2026-09-27T10:00:00Z'), authorId: 'staff-a', authorName: 'Recruiter A', authorRole: 'recruiter', authorType: 'staff', companyName: '' }];
        },
        create: async ({ data }) => {
            calls.noteCreate += 1;
            return { id: 'note-2', createdAt: new Date('2026-09-27T10:05:00Z'), ...data };
        },
    },
    activityLog: { create: async () => ({}) },
    // Internal notes live in a raw table: DDL (CREATE ...) is not a note access.
    // The stored row keeps exactly what the controller wrote, so a read returns
    // whatever is at rest (ciphertext, or a legacy plaintext row).
    $executeRawUnsafe: async (sql, ...params) => {
        if (/INSERT INTO resume_service\.application_internal_notes/.test(sql)) {
            calls.internalWrite += 1;
            internalAtRest.set(params[0], { id: params[0], applicationId: params[1], authorName: params[3], authorRole: params[4], content: params[5], createdAt: new Date('2026-09-27T10:05:00Z') });
        }
        return 1;
    },
    $queryRawUnsafe: async (sql, ...params) => {
        calls.internalRead += 1;
        if (/WHERE id = \$1/.test(sql)) return [internalAtRest.get(params[0])].filter(Boolean);
        return [{ id: 'in-legacy', applicationId: params[0], authorName: 'Recruiter A', authorRole: 'recruiter', content: 'Internal only.', createdAt: new Date('2026-09-27T10:00:00Z') },
            ...[...internalAtRest.values()].filter((r) => r.applicationId === params[0])];
    },
};
const internalAtRest = new Map();

const stub = (relative, exports) => {
    const filename = require.resolve(relative);
    const mod = new Module(filename, null);
    mod.filename = filename;
    mod.loaded = true;
    mod.exports = exports;
    require.cache[filename] = mod;
};
stub('../utils/prismaClient', fakePrisma);

const router = require('./applicationRoutes');
const authMiddleware = require('../middleware/auth');

const layerFor = (method, path) => router.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);

test('notes routes carry a role guard and an application job-access guard', () => {
    for (const [m, p] of [['get', '/:id/notes'], ['post', '/:id/note']]) {
        const names = layerFor(m, p).route.stack.map((s) => s.name);
        assert.ok(names.includes('requireApplicationJobAccess'), `${m} ${p} missing job-access guard: ${names}`);
        assert.ok(names.some((n) => /roleGuard|guard/i.test(n) && n !== 'requireApplicationJobAccess'), `${m} ${p} missing role guard: ${names}`);
    }
});

function fakeRes() {
    return {
        statusCode: 200,
        body: undefined,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
    };
}

// Runs the route's own handler chain after authMiddleware, in order, stopping
// when a handler answers without calling next().
async function drive(method, path, { user, id, body }) {
    const handlers = layerFor(method, path).route.stack.map((s) => s.handle).filter((h) => h !== authMiddleware);
    const req = { method: method.toUpperCase(), params: { id }, body: body || {}, user, headers: {}, app: { get: () => null } };
    const res = fakeRes();
    for (const handle of handlers) {
        let nextCalled = false;
        await handle(req, res, (err) => { if (err) throw err; nextCalled = true; });
        if (!nextCalled) break;
    }
    return res;
}

const ROUTES = [
    ['get', '/:id/notes', undefined],
    ['post', '/:id/note', { content: 'Worth a second interview.' }],
];

const PERSONAS = {
    allocatedStaff: { userId: 'staff-a', role: 'recruiter', roles: ['recruiter'], name: 'Recruiter A' },
    otherCompanyStaff: { userId: 'staff-b', role: 'recruiter', roles: ['recruiter'], name: 'Recruiter B' },
    ownCompanyUser: { userId: 'spoc-a', role: 'company_hr', roles: ['company_hr'], companyId: 'company-a', groupId: 'group-1', name: 'Company A HR' },
    otherCompanyUser: { userId: 'spoc-b', role: 'company_hr', roles: ['company_hr'], companyId: 'company-b', groupId: 'group-9', name: 'Company B HR' },
    candidate: { userId: 'cand-1', role: 'candidate', roles: ['candidate'], name: 'Priya Sample' },
};

const reset = () => { for (const k of Object.keys(calls)) calls[k] = 0; };
const touched = () => calls.noteFindMany + calls.noteCreate + calls.internalRead + calls.internalWrite;

for (const [method, path, body] of ROUTES) {
    // The success codes: getNotes answers 200, addNote 201 Created.
    const ok = method === 'get' ? 200 : 201;
    const label = `${method.toUpperCase()} ${path}`;

    test(`${label}: staff allocated to the job's company get ${ok}`, async () => {
        reset();
        const res = await drive(method, path, { user: PERSONAS.allocatedStaff, id: 'app-a', body });
        assert.equal(res.statusCode, ok, JSON.stringify(res.body));
        assert.equal(touched(), 1);
    });

    test(`${label}: the owning company's own user gets ${ok}`, async () => {
        reset();
        const res = await drive(method, path, { user: PERSONAS.ownCompanyUser, id: 'app-a', body });
        assert.equal(res.statusCode, ok, JSON.stringify(res.body));
        assert.equal(touched(), 1);
    });

    test(`${label}: staff allocated only to another company get 403, notes untouched`, async () => {
        reset();
        const res = await drive(method, path, { user: PERSONAS.otherCompanyStaff, id: 'app-a', body });
        assert.equal(res.statusCode, 403);
        assert.match(res.body.error, /company you are not allocated to/);
        assert.equal(touched(), 0);
    });

    test(`${label}: another company's user gets 403, notes untouched`, async () => {
        reset();
        const res = await drive(method, path, { user: PERSONAS.otherCompanyUser, id: 'app-a', body });
        assert.equal(res.statusCode, 403);
        assert.match(res.body.error, /company you are not allocated to/);
        assert.equal(touched(), 0);
    });

    test(`${label}: a role the route does not admit gets 403, notes untouched`, async () => {
        reset();
        const res = await drive(method, path, { user: PERSONAS.candidate, id: 'app-a', body });
        assert.equal(res.statusCode, 403);
        assert.equal(touched(), 0);
    });

    test(`${label}: an unknown application is 404, notes untouched`, async () => {
        reset();
        const res = await drive(method, path, { user: PERSONAS.allocatedStaff, id: 'app-missing', body });
        assert.equal(res.statusCode, 404);
        assert.equal(res.body.error, 'Application not found');
        assert.equal(touched(), 0);
    });
}

// ── Internal (staff-only) notes ─────────────────────────────────────────────
// Same job-access rule as the discussion notes, and no company role at all:
// the owning company's user may read the discussion, never the internal notes.
test('internal-notes routes carry a role guard and an application job-access guard', () => {
    for (const [m, p] of [['get', '/:id/internal-notes'], ['post', '/:id/internal-notes']]) {
        const names = layerFor(m, p).route.stack.map((s) => s.name);
        assert.ok(names.includes('requireApplicationJobAccess'), `${m} ${p} missing job-access guard: ${names}`);
    }
});

for (const [method, body] of [['get', undefined], ['post', { content: 'Salary expectation is firm.' }]]) {
    const path = '/:id/internal-notes';
    const label = `${method.toUpperCase()} ${path}`;
    const ok = method === 'get' ? 200 : 201;

    test(`${label}: staff allocated to the job's company get ${ok}`, async () => {
        reset();
        const res = await drive(method, path, { user: PERSONAS.allocatedStaff, id: 'app-a', body });
        assert.equal(res.statusCode, ok, JSON.stringify(res.body));
        assert.ok(touched() >= 1);
    });

    for (const persona of ['ownCompanyUser', 'otherCompanyUser', 'candidate', 'otherCompanyStaff']) {
        test(`${label}: ${persona} gets 403, internal notes untouched`, async () => {
            reset();
            const res = await drive(method, path, { user: PERSONAS[persona], id: 'app-a', body });
            assert.equal(res.statusCode, 403, JSON.stringify(res.body));
            assert.equal(touched(), 0);
        });
    }

    test(`${label}: an unknown application is 404, internal notes untouched`, async () => {
        reset();
        const res = await drive(method, path, { user: PERSONAS.allocatedStaff, id: 'app-missing', body });
        assert.equal(res.statusCode, 404);
        assert.equal(touched(), 0);
    });
}

test('internal notes are encrypted at rest and read back as plaintext', async () => {
    reset();
    internalAtRest.clear();
    const secret = 'Candidate disclosed a notice-period buyout.';
    const posted = await drive('post', '/:id/internal-notes', { user: PERSONAS.allocatedStaff, id: 'app-a', body: { content: secret } });
    assert.equal(posted.statusCode, 201, JSON.stringify(posted.body));
    const [row] = [...internalAtRest.values()];
    assert.match(row.content, /^enc:/, 'the INSERT carries ciphertext');
    assert.ok(!row.content.includes('notice-period'));
    assert.equal(posted.body.content, secret, 'the 201 body is the plaintext note');

    const listed = await drive('get', '/:id/internal-notes', { user: PERSONAS.allocatedStaff, id: 'app-a' });
    assert.equal(listed.statusCode, 200);
    // A row stored as plain text reads back unchanged.
    assert.deepEqual(listed.body.map((n) => n.content), ['Internal only.', secret]);
});
