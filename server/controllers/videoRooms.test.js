/**
 * Live interview rooms: what an anonymous lookup shows, and who may create, end
 * or share a room. Drives the real handlers of each route over a stubbed database.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

let rooms;
let writes;
const jobs = {
    'job-1': { id: 'job-1', companyId: 'co-1', groupId: null },
    'job-2': { id: 'job-2', companyId: 'co-2', groupId: null },
};
const applications = {
    'app-1': { id: 'app-1', jobId: 'job-1', candidateId: 'cand-1', candidate: { name: 'Sample Person' } },
    'app-2': { id: 'app-2', jobId: 'job-2', candidateId: 'cand-2', candidate: { name: 'Another Person' } },
};
const stub = (request, exports) => {
    const path = require.resolve(request);
    require.cache[path] = { id: path, filename: path, loaded: true, exports };
};
stub('../utils/prismaClient', {
    videoRoom: {
        findUnique: async ({ where }) => rooms[where.roomCode] || null,
        create: async ({ data }) => { writes.push(data); return { id: 'room-new', ...data }; },
        update: async ({ where, data }) => { writes.push(data); return { ...rooms[where.roomCode], ...data }; },
    },
    application: { findUnique: async ({ where }) => applications[where.id] || null },
    job: { findUnique: async ({ where }) => jobs[where.id] || null },
    staff: { findUnique: async () => null },
    company: { findMany: async () => [], findUnique: async () => null },
});

const router = require('../routes/videoRoomRoutes');
const authMiddleware = require('../middleware/auth');
const optionalAuth = require('../middleware/optionalAuth');

test.beforeEach(() => {
    writes = [];
    const room = (roomCode, applicationId, createdById) => ({
        id: `id-${roomCode}`, roomCode, applicationId, createdById, title: 'Interview – Sample Person – Engineer',
        candidateName: 'Sample Person', guestToken: `token-${roomCode}`, status: 'waiting', scheduledAt: null, createdAt: new Date(0),
    });
    rooms = { linked: room('linked', 'app-1', 'manager-1'), foreign: room('foreign', 'app-2', 'manager-2'), loose: room('loose', null, 'manager-1') };
});

const drive = async (method, url, { user, roomCode, body = {} }) => {
    const layer = router.stack.find((l) => l.route && l.route.path === url && l.route.methods[method]);
    const out = { status: 200 };
    const req = { user, params: { roomCode }, body, query: {}, headers: {} };
    const res = { status(code) { out.status = code; return this; }, json(payload) { out.body = payload; return this; } };
    for (const { handle } of layer.route.stack) {
        if (handle === authMiddleware || handle === optionalAuth) continue;
        let next = false;
        await handle(req, res, () => { next = true; });
        if (!next) break;
    }
    return out;
};
const manager = (n) => ({ userId: `manager-${n}`, role: 'recruitment_manager', roles: ['recruitment_manager'], companyIds: [`co-${n}`] });
const admin = { userId: 'root', role: 'super_admin', roles: ['super_admin'] };
const candidate = (n) => ({ userId: `cand-${n}`, role: 'candidate', roles: ['candidate'] });

test('the public lookup of a room names nobody', async () => {
    for (const user of [undefined, candidate(2), manager(2)]) {
        const { status, body } = await drive('get', '/:roomCode', { user, roomCode: 'linked' });
        assert.equal(status, 200);
        assert.ok(!JSON.stringify(body).includes('Sample Person'), 'no name');
        assert.ok(!JSON.stringify(body).includes('token-linked'), 'no token');
        assert.equal(body.room.title, 'Video Interview');
        assert.equal(body.room.candidateName, 'Candidate');
        assert.equal(body.room.status, 'waiting');
    }
});

test('the people of an interview see its own title and name', async () => {
    for (const user of [candidate(1), manager(1), admin]) {
        const { body } = await drive('get', '/:roomCode', { user, roomCode: 'linked' });
        assert.equal(body.room.candidateName, 'Sample Person');
        assert.match(body.room.title, /Engineer/);
        assert.equal(body.room.guestToken, undefined);
    }
});

test('a room is created only for an application the caller may work on', async () => {
    const create = (user, applicationId) => drive('post', '/', { user, body: { title: 'Interview', applicationId, candidateName: 'Typed Name' } });
    assert.equal((await create(manager(1), 'app-2')).status, 403);
    assert.equal((await create(manager(1), 'missing')).status, 404);
    assert.equal(writes.length, 0);
    const made = await create(manager(1), 'app-1');
    assert.equal(made.status, 200);
    assert.ok(made.body.hostLink && made.body.guestLink);
    assert.equal((await create(manager(1), undefined)).status, 200);
});

test('ending a room and reading its guest link follow the job of the room', async () => {
    for (const [method, url] of [['patch', '/:roomCode/end'], ['get', '/:roomCode/guest-link']]) {
        for (const [user, roomCode] of [[manager(2), 'linked'], [manager(1), 'foreign'], [manager(2), 'loose'], [candidate(1), 'linked']]) {
            const { status, body } = await drive(method, url, { user, roomCode });
            assert.equal(status, 403, `${method} ${url} ${roomCode} as ${user.userId}`);
            assert.ok(!JSON.stringify(body).includes('token-'));
        }
        assert.equal(writes.length, 0);
        for (const [user, roomCode] of [[manager(1), 'linked'], [manager(1), 'loose'], [admin, 'linked'], [admin, 'loose']]) {
            assert.equal((await drive(method, url, { user, roomCode })).status, 200, `${method} ${url} ${roomCode} as ${user.userId}`);
        }
        writes = [];
    }
});

test('ending a room does not return its guest token', async () => {
    const { body } = await drive('patch', '/:roomCode/end', { user: manager(1), roomCode: 'linked' });
    assert.equal(body.room.status, 'ended');
    assert.ok(!JSON.stringify(body).includes('token-linked'));
});
