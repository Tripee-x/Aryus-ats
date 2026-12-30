/**
 * Whose notes the notification bell may show.
 *
 * GET /api/notifications/unread-chat-counts returns recentNotifications: the
 * note content, candidate name and email and job title of the newest unread
 * discussion notes. It is the REST twin of the chat-notification socket event, so it
 * must apply the same rule (utils/noteAccess + utils/jobAccess): a note role,
 * allocated staff only their companies' jobs (plus internal jobs), a company user
 * only their own company and group.
 *
 * This test runs the real route handler chain against a fake database whose
 * note.findMany applies the where filter the controller builds, so a missing or wrong
 * filter shows up as a leaked note. utils/staffCompanyHelper is the real one;
 * authMiddleware is skipped.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const JOBS = {
    'job-a': { id: 'job-a', title: 'Job at A', companyId: 'company-a', groupId: 'group-1' },
    'job-a2': { id: 'job-a2', title: 'Job at A, group 2', companyId: 'company-a', groupId: 'group-2' },
    'job-b': { id: 'job-b', title: 'Job at B', companyId: 'company-b', groupId: null },
    'job-i': { id: 'job-i', title: 'Internal job', companyId: null, groupId: null },
};
const APP_JOB = { 'app-a': 'job-a', 'app-a2': 'job-a2', 'app-b': 'job-b', 'app-i': 'job-i' };
const NOTES = Object.keys(APP_JOB).map((appId, i) => ({
    id: `note-${appId}`,
    applicationId: appId,
    authorId: 'someone-else',
    content: `Discussion about ${appId}`,
    createdAt: new Date(Date.UTC(2026, 8, 27, 10, i)),
}));

const STAFF = {
    'staff-b': { id: 'staff-b', companyId: 'company-b', companyIds: JSON.stringify(['company-b']), companyName: null },
    'staff-ab': { id: 'staff-ab', companyId: 'company-a', companyIds: JSON.stringify(['company-a', 'company-b']), companyName: null },
    'staff-none': { id: 'staff-none', companyId: null, companyIds: null, companyName: null },
};

// Evaluates the subset of Prisma's job filter the controller may build.
function jobMatches(job, where) {
    if (!where) return true;
    for (const [key, cond] of Object.entries(where)) {
        if (key === 'OR') { if (!cond.some((w) => jobMatches(job, w))) return false; continue; }
        if (key === 'AND') { if (!cond.every((w) => jobMatches(job, w))) return false; continue; }
        const value = job[key];
        if (cond === null || typeof cond !== 'object') { if (value !== cond) return false; continue; }
        if ('in' in cond) { if (!cond.in.includes(value)) return false; continue; }
        if ('equals' in cond) { if (value !== cond.equals) return false; continue; }
        throw new Error(`fake prisma: unsupported job filter ${key}: ${JSON.stringify(cond)}`);
    }
    return true;
}

const calls = { noteFindMany: 0 };
const fakePrisma = {
    applicationChatRead: { findMany: async () => [] },
    staff: { findUnique: async ({ where }) => STAFF[where.id] || null, update: async () => ({}) },
    company: { findMany: async () => [] },
    note: {
        findMany: async ({ where }) => {
            calls.noteFindMany += 1;
            const extra = Object.keys(where).filter((k) => !['application', 'OR'].includes(k));
            if (extra.length) throw new Error(`fake prisma: unexpected note filter ${extra}`);
            const appWhere = where.application;
            if (appWhere && Object.keys(appWhere).some((k) => k !== 'job')) throw new Error('fake prisma: only application.job filters are modelled');
            return NOTES
                .filter((n) => !appWhere || jobMatches(JOBS[APP_JOB[n.applicationId]], appWhere.job))
                .map((n) => ({
                    ...n,
                    application: {
                        id: n.applicationId,
                        candidate: { id: `cand-${n.applicationId}`, name: `Cand ${n.applicationId}`, email: `${n.applicationId}@example.com` },
                        job: { id: APP_JOB[n.applicationId], title: JOBS[APP_JOB[n.applicationId]].title },
                    },
                }));
        },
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

const router = require('./notificationRoutes');
const authMiddleware = require('../middleware/auth');

async function bell(user) {
    const layer = router.stack.find((l) => l.route && l.route.path === '/unread-chat-counts' && l.route.methods.get);
    const handlers = layer.route.stack.map((s) => s.handle).filter((h) => h !== authMiddleware);
    const req = { method: 'GET', params: {}, body: {}, user, headers: {}, app: { get: () => null } };
    const res = {
        statusCode: 200, body: undefined,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
    };
    for (const handle of handlers) {
        let nextCalled = false;
        await handle(req, res, (err) => { if (err) throw err; nextCalled = true; });
        if (!nextCalled) break;
    }
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    return res.body;
}

const apps = (body) => body.recentNotifications.map((n) => n.applicationId).sort();
const reset = () => { calls.noteFindMany = 0; };

test('a recruiter allocated to company B does not receive company A notes', async () => {
    // Token companyId is what authController puts in a staff token (companyIds[0]).
    const body = await bell({ userId: 'staff-b', role: 'recruiter', roles: ['recruiter'], companyId: 'company-b' });
    assert.deepEqual(apps(body), ['app-b', 'app-i']);
    const text = JSON.stringify(body);
    assert.ok(!text.includes('app-a@example.com'), 'company A candidate email leaked');
    assert.ok(!text.includes('Discussion about app-a'), 'company A note content leaked');
    assert.deepEqual(Object.keys(body.candidateUnreadMap).sort(), ['app-b', 'app-i']);
    assert.equal(body.totalUnread, 2);
});

test('a bdm allocated to company B is held to company B too', async () => {
    const body = await bell({ userId: 'staff-b', role: 'bdm', roles: ['bdm'], companyId: 'company-b' });
    assert.deepEqual(apps(body), ['app-b', 'app-i']);
});

test('staff allocated to two companies see both, from the staff row, not only the token companyId', async () => {
    const body = await bell({ userId: 'staff-ab', role: 'recruiter', roles: ['recruiter'], companyId: 'company-a' });
    assert.deepEqual(apps(body), ['app-a', 'app-a2', 'app-b', 'app-i']);
});

test('a recruiter allocated to no company sees only internal-job notes', async () => {
    const body = await bell({ userId: 'staff-none', role: 'recruiter', roles: ['recruiter'] });
    assert.deepEqual(apps(body), ['app-i']);
});

test('super_admin and an unallocated hr_admin are unrestricted', async () => {
    for (const user of [
        { userId: 'sa', role: 'super_admin', roles: ['super_admin'] },
        { userId: 'staff-none', role: 'hr_admin', roles: ['hr_admin'] },
    ]) {
        const body = await bell(user);
        assert.deepEqual(apps(body), ['app-a', 'app-a2', 'app-b', 'app-i'], user.role);
    }
});

test('a company user sees only their own company, and within it only their group', async () => {
    const body = await bell({ userId: 'spoc-a', role: 'company_hr', roles: ['company_hr'], companyId: 'company-a', groupId: 'group-1' });
    assert.deepEqual(apps(body), ['app-a']);
    const noGroup = await bell({ userId: 'spoc-a0', role: 'company_admin', roles: ['company_admin'], companyId: 'company-a' });
    assert.deepEqual(apps(noGroup), ['app-a', 'app-a2']);
});

test('a company user without a companyId receives nothing, and notes are never read', async () => {
    reset();
    const body = await bell({ userId: 'spoc-x', role: 'spoc', roles: ['spoc'] });
    assert.deepEqual(body, { totalUnread: 0, candidateUnreadMap: {}, recentNotifications: [] });
    assert.equal(calls.noteFindMany, 0);
});

test('a role outside NOTE_ROLES and a candidate receive nothing, and notes are never read', async () => {
    for (const user of [
        { userId: 'onb', role: 'company_onboarder', roles: ['company_onboarder'] },
        { userId: 'cand', role: 'candidate', roles: ['candidate'] },
    ]) {
        reset();
        const body = await bell(user);
        assert.deepEqual(body, { totalUnread: 0, candidateUnreadMap: {}, recentNotifications: [] }, user.role);
        assert.equal(calls.noteFindMany, 0, user.role);
    }
});
