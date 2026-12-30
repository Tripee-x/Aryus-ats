// The real-time socket carries candidate discussion notes. The REST notes routes
// require a note role plus job access; these tests hold the socket to the same rule,
// end to end, with a real Socket.IO server and client in-process. Job access runs the
// real createJobAccess rules over a fake prisma, so no database is touched.
//
// Video interview signaling must work for both ways a person joins a room: staff hosts
// (JWT in localStorage) and guests who arrive with only a room link (no JWT at all).

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const { io: connectClient } = require('socket.io-client');

const SECRET = 'socket-test-secret';
process.env.JWT_SECRET = SECRET;

const attachSignaling = require('./signalingServer');
const { broadcastCandidateDiscussionNote, broadcastInternalNote } = require('./candidateChat');
const { createJobAccess } = require('../utils/jobAccess');

// ── Synthetic world: one job at company A, one application on it ──────────
const JOBS = { 'job-A': { id: 'job-A', companyId: 'co-A', groupId: null } };
const APPLICATIONS = { 'app-A': { jobId: 'job-A' } };
const ALLOCATED = { 'manager-a': ['co-A'], 'manager-b': ['co-B'], 'staff-a': ['co-A'], 'staff-b': ['co-B'], 'spoc-a': ['co-A'], 'spoc-b': ['co-B'] };

const fakePrisma = {
    job: { findUnique: async ({ where }) => JOBS[where.id] || null },
    application: { findUnique: async ({ where }) => APPLICATIONS[where.id] || null },
    videoRoom: {
        findUnique: async ({ where }) => (/^ROOM-\d+$/.test(where.roomCode) ? { status: where.roomCode === 'ROOM-9' ? 'ended' : 'waiting', applicationId: 'app-A', createdById: 'manager-a' } : null),
        updateMany: async () => ({ count: 0 }),
    },
};
const jobAccess = createJobAccess({
    prisma: fakePrisma,
    getAllocatedCompanyIds: async (u) => ALLOCATED[u?.userId] || [],
});

const sign = (claims, secret = SECRET) => jwt.sign(claims, secret, { expiresIn: '1h' });
const TOKENS = {
    staffA: sign({ userId: 'staff-a', role: 'recruiter', roles: ['recruiter'] }),
    staffB: sign({ userId: 'staff-b', role: 'recruiter', roles: ['recruiter'] }),
    managerA: sign({ userId: 'manager-a', role: 'recruitment_manager', roles: ['recruitment_manager'] }),
    managerB: sign({ userId: 'manager-b', role: 'recruitment_manager', roles: ['recruitment_manager'] }),
    spocA: sign({ userId: 'spoc-a', role: 'spoc', roles: ['spoc'], companyId: 'co-A' }),
    spocB: sign({ userId: 'spoc-b', role: 'company_hr', roles: ['company_hr'], companyId: 'co-B' }),
    candidate: sign({ userId: 'cand-1', role: 'candidate' }),
    forged: sign({ userId: 'staff-a', role: 'super_admin', roles: ['super_admin'] }, 'not-the-secret'),
    passwordReset: sign({ userId: 'staff-a', email: 'sam.staff@example.test', userType: 'staff', type: 'password_reset' }),
};

const APPLICATION = {
    id: 'app-A',
    jobId: 'job-A',
    candidate: { id: 'cand-1', name: 'Priya Sample', email: 'priya.sample@example.test' },
    job: { id: 'job-A', title: 'Sample Analyst' },
};

async function startServer() {
    const httpServer = http.createServer();
    const io = new Server(httpServer);
    attachSignaling(io, { prisma: fakePrisma, jobAccess });
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${httpServer.address().port}`;
    const clients = [];
    return {
        io,
        async connect(token) {
            const opts = { transports: ['websocket'], forceNew: true, reconnection: false };
            if (token !== undefined) opts.auth = { token };
            const socket = connectClient(url, opts);
            clients.push(socket);
            await new Promise((resolve, reject) => {
                socket.once('connect', resolve);
                socket.once('connect_error', reject);
            });
            return socket;
        },
        async close() {
            for (const c of clients) c.disconnect();
            await new Promise((resolve) => io.close(() => resolve()));
        },
    };
}

// Emits with an ack; resolves the ack's reply, or null when none came back.
function emitWithAck(socket, event, payload, ms = 400) {
    return new Promise((resolve) => {
        socket.timeout(ms).emit(event, payload, (err, reply) => resolve(err ? null : reply));
    });
}

function collect(socket, event) {
    const got = [];
    socket.on(event, (payload) => got.push(payload));
    return got;
}

const settle = (ms = 250) => new Promise((r) => setTimeout(r, ms));

async function waitFor(predicate, ms = 1500) {
    const start = Date.now();
    while (!predicate()) {
        if (Date.now() - start > ms) return false;
        await settle(20);
    }
    return true;
}

function broadcastNote(io) {
    broadcastCandidateDiscussionNote(io, {
        application: APPLICATION,
        note: { id: 'note-1', content: 'synthetic discussion note', applicationId: 'app-A' },
        authorId: 'staff-a',
        authorName: 'Sam Staff',
        authorRole: 'recruiter',
    }, { jobAccess });
}

test('only staff who can access the job may join a candidate chat and receive its notes', async (t) => {
    const srv = await startServer();
    t.after(() => srv.close());

    const who = {
        anonymous: await srv.connect(),
        candidate: await srv.connect(TOKENS.candidate),
        staffB: await srv.connect(TOKENS.staffB),
        spocB: await srv.connect(TOKENS.spocB),
        forged: await srv.connect(TOKENS.forged),
        passwordReset: await srv.connect(TOKENS.passwordReset),
        staffA: await srv.connect(TOKENS.staffA),
        spocA: await srv.connect(TOKENS.spocA),
    };
    const notes = {};
    const acks = {};
    for (const [name, socket] of Object.entries(who)) {
        notes[name] = collect(socket, 'new-note');
        acks[name] = await emitWithAck(socket, 'join-candidate-chat', { applicationId: 'app-A' });
    }

    assert.deepEqual(acks.staffA, { ok: true });
    assert.deepEqual(acks.spocA, { ok: true });
    for (const name of ['anonymous', 'candidate', 'staffB', 'spocB', 'forged', 'passwordReset']) {
        assert.deepEqual(acks[name], { ok: false }, `${name} should be refused`);
    }

    broadcastNote(srv.io);
    assert.ok(await waitFor(() => notes.staffA.length === 1 && notes.spocA.length === 1), 'allowed sockets receive the note');
    assert.equal(notes.staffA[0].content, 'synthetic discussion note');
    await settle();
    for (const name of ['anonymous', 'candidate', 'staffB', 'spocB', 'forged', 'passwordReset']) {
        assert.equal(notes[name].length, 0, `${name} must not receive new-note`);
    }
});

test('an internal note reaches allocated staff in the chat room, never the company user beside them', async (t) => {
    const srv = await startServer();
    t.after(() => srv.close());

    const names = ['candidate', 'staffB', 'spocB', 'staffA', 'spocA'];
    const got = {};
    for (const name of names) {
        const socket = await srv.connect(TOKENS[name]);
        got[name] = collect(socket, 'new-internal-note');
        await emitWithAck(socket, 'join-candidate-chat', { applicationId: 'app-A' });
    }

    await broadcastInternalNote(srv.io, { applicationId: 'app-A', note: { id: 'in-1', applicationId: 'app-A', content: 'synthetic internal note' } }, { jobAccess });
    assert.ok(await waitFor(() => got.staffA.length === 1), 'allocated staff receive the internal note');
    await settle();
    // spocA joined the room (it may read the discussion) and still gets nothing.
    for (const name of ['candidate', 'staffB', 'spocB', 'spocA']) {
        assert.equal(got[name].length, 0, `${name} must not receive new-internal-note`);
    }
});

test('a join for an unknown application or with no id is refused', async (t) => {
    const srv = await startServer();
    t.after(() => srv.close());
    const staffA = await srv.connect(TOKENS.staffA);
    assert.deepEqual(await emitWithAck(staffA, 'join-candidate-chat', { applicationId: 'app-missing' }), { ok: false });
    assert.deepEqual(await emitWithAck(staffA, 'join-candidate-chat', {}), { ok: false });
    assert.deepEqual(await emitWithAck(staffA, 'join-candidate-chat', null), { ok: false });
});

test('chat-notification reaches only staff who can access the job, never every socket', async (t) => {
    const srv = await startServer();
    t.after(() => srv.close());

    const names = ['anonymous', 'candidate', 'staffB', 'spocB', 'forged', 'passwordReset', 'staffA', 'spocA'];
    const got = {};
    for (const name of names) {
        const socket = await srv.connect(name === 'anonymous' ? undefined : TOKENS[name]);
        got[name] = collect(socket, 'chat-notification');
    }

    broadcastNote(srv.io);
    assert.ok(await waitFor(() => got.staffA.length === 1 && got.spocA.length === 1), 'allocated staff and own-company user notified');
    assert.equal(got.staffA[0].candidateName, 'Priya Sample');
    await settle();
    for (const name of ['anonymous', 'candidate', 'staffB', 'spocB', 'forged', 'passwordReset']) {
        assert.equal(got[name].length, 0, `${name} must not receive chat-notification`);
    }
});

test('an authenticated socket sits in its own user room, so per-user events stay per-user', async (t) => {
    const srv = await startServer();
    t.after(() => srv.close());
    const staffA = await srv.connect(TOKENS.staffA);
    const staffB = await srv.connect(TOKENS.staffB);
    const anonymous = await srv.connect();
    const a = collect(staffA, 'chat-read');
    const b = collect(staffB, 'chat-read');
    const anon = collect(anonymous, 'chat-read');

    srv.io.to('user:staff-a').emit('chat-read', { applicationId: 'app-A', userId: 'staff-a' });
    assert.ok(await waitFor(() => a.length === 1), 'owner receives its chat-read');
    await settle();
    assert.equal(b.length, 0);
    assert.equal(anon.length, 0);
});

test('video signaling still works between a staff host and a guest with no JWT', async (t) => {
    const srv = await startServer();
    t.after(() => srv.close());

    const host = await srv.connect(TOKENS.managerA);
    const hostJoined = collect(host, 'user-joined');
    const hostAnswers = collect(host, 'answer');
    const hostIce = collect(host, 'ice-candidate');
    host.emit('join-room', { roomCode: 'ROOM-1', userName: 'Sam Staff', role: 'host' });
    await settle(100);

    const guest = await srv.connect(); // guest link: no JWT
    const guestUsers = collect(guest, 'room-users');
    const guestOffers = collect(guest, 'offer');
    const guestShare = collect(guest, 'screen-share-started');
    const guestEnded = collect(guest, 'room-ended');
    guest.emit('join-room', { roomCode: 'ROOM-1', userName: 'Priya Sample', role: 'guest' });

    assert.ok(await waitFor(() => guestUsers.length === 1 && hostJoined.length === 1), 'both sides see each other');
    assert.equal(guestUsers[0][0].socketId, host.id);
    assert.equal(hostJoined[0].socketId, guest.id);

    host.emit('offer', { roomCode: 'ROOM-1', to: guest.id, offer: { type: 'offer', sdp: 'x' } });
    assert.ok(await waitFor(() => guestOffers.length === 1), 'offer relayed to guest');
    assert.equal(guestOffers[0].from, host.id);

    guest.emit('answer', { roomCode: 'ROOM-1', to: host.id, answer: { type: 'answer', sdp: 'y' } });
    guest.emit('ice-candidate', { roomCode: 'ROOM-1', to: host.id, candidate: { candidate: 'c' } });
    assert.ok(await waitFor(() => hostAnswers.length === 1 && hostIce.length === 1), 'answer and ICE relayed to host');

    host.emit('screen-share-start', { roomCode: 'ROOM-1' });
    assert.ok(await waitFor(() => guestShare.length === 1), 'screen share announced');

    host.emit('end-room', { roomCode: 'ROOM-1' });
    assert.ok(await waitFor(() => guestEnded.length === 1), 'room end reaches guest');
});

test('a host whose stored token is stale still reaches the video room', async (t) => {
    const srv = await startServer();
    t.after(() => srv.close());
    const staleHost = await srv.connect(TOKENS.forged);
    const guest = await srv.connect();
    const joined = collect(staleHost, 'user-joined');
    staleHost.emit('join-room', { roomCode: 'ROOM-2', userName: 'Sam Staff', role: 'host' });
    await settle(100);
    guest.emit('join-room', { roomCode: 'ROOM-2', userName: 'Guest', role: 'guest' });
    assert.ok(await waitFor(() => joined.length === 1), 'stale-token host still sees the guest join');
});

test('a video room code cannot be used to enter a chat, user or socket room', async (t) => {
    const srv = await startServer();
    t.after(() => srv.close());
    const staffA = await srv.connect(TOKENS.staffA);
    assert.deepEqual(await emitWithAck(staffA, 'join-candidate-chat', { applicationId: 'app-A' }), { ok: true });

    const intruder = await srv.connect();
    const notes = collect(intruder, 'new-note');
    const reads = collect(intruder, 'chat-read');
    const notifs = collect(intruder, 'chat-notification');
    for (const roomCode of ['candidate-chat:app-A', 'user:staff-a', staffA.id]) {
        intruder.emit('join-room', { roomCode, userName: 'x', role: 'guest' });
    }
    await settle(100);

    broadcastNote(srv.io);
    srv.io.to('user:staff-a').emit('chat-read', { applicationId: 'app-A', userId: 'staff-a' });
    await settle(400);
    assert.equal(notes.length, 0, 'no new-note via a room code');
    assert.equal(reads.length, 0, 'no chat-read via a room code');
    assert.equal(notifs.length, 0, 'no chat-notification via a socket-id room code');
});

test('offer/answer/ICE are relayed only to a peer in the same video room', async (t) => {
    const srv = await startServer();
    t.after(() => srv.close());
    const staffA = await srv.connect(TOKENS.staffA);
    assert.deepEqual(await emitWithAck(staffA, 'join-candidate-chat', { applicationId: 'app-A' }), { ok: true });
    const offers = collect(staffA, 'offer');

    const outsider = await srv.connect();
    outsider.emit('join-room', { roomCode: 'ROOM-3', userName: 'x', role: 'guest' });
    await settle(100);
    // Neither a named room nor a socket outside the sender's video room is a target.
    outsider.emit('offer', { roomCode: 'ROOM-3', to: 'candidate-chat:app-A', offer: { sdp: 'x' } });
    outsider.emit('offer', { roomCode: 'ROOM-3', to: staffA.id, offer: { sdp: 'x' } });
    await settle(300);
    assert.equal(offers.length, 0);
});

test('malformed payloads do not crash the server', async (t) => {
    const srv = await startServer();
    t.after(() => srv.close());
    const s = await srv.connect();
    for (const ev of ['join-room', 'offer', 'answer', 'ice-candidate', 'screen-share-start', 'screen-share-stop', 'end-room', 'leave-candidate-chat']) {
        s.emit(ev, null);
    }
    assert.deepEqual(await emitWithAck(s, 'join-candidate-chat', null), { ok: false });
    assert.ok(s.connected);
});

test('a socket whose token expires after connecting loses chat access', async (t) => {
    const srv = await startServer();
    t.after(() => srv.close());
    const shortLived = jwt.sign({ userId: 'staff-a', role: 'recruiter', roles: ['recruiter'] }, SECRET, { expiresIn: '2s' });
    const s = await srv.connect(shortLived);
    const notes = collect(s, 'new-note');
    const notifs = collect(s, 'chat-notification');
    assert.deepEqual(await emitWithAck(s, 'join-candidate-chat', { applicationId: 'app-A' }), { ok: true });
    await settle(2100);
    assert.deepEqual(await emitWithAck(s, 'join-candidate-chat', { applicationId: 'app-A' }), { ok: false });
    broadcastNote(srv.io);
    await settle(300);
    assert.equal(notes.length, 0, 'already in the chat room, but the send re-checks');
    assert.equal(notifs.length, 0);
});

test('an anonymous guest cannot pose as the host, end the room or join a room that does not exist', async (t) => {
    const srv = await startServer();
    t.after(() => srv.close());
    const host = await srv.connect(TOKENS.staffA);
    const joined = collect(host, 'user-joined'); const ended = collect(host, 'room-ended'); const shares = collect(host, 'screen-share-started');
    host.emit('join-room', { roomCode: 'ROOM-4', userName: 'Sam Staff', role: 'host' });
    await settle(100);

    const stranger = await srv.connect();
    const users = collect(stranger, 'room-users');
    stranger.emit('screen-share-start', { roomCode: 'ROOM-4' });
    for (const roomCode of ['made-up', 'ROOM-9']) stranger.emit('join-room', { roomCode, userName: 'x' });
    await settle(150);
    assert.equal(users.length, 0);
    assert.equal(shares.length, 0, 'not in the room');

    stranger.emit('join-room', { roomCode: 'ROOM-4', userName: `Interviewer${'x'.repeat(5000)}`, role: 'host' });
    assert.ok(await waitFor(() => joined.length === 1));
    assert.equal(joined[0].role, 'guest');
    assert.equal(joined[0].userName.length, attachSignaling.limits.MAX_NAME_LENGTH);
    stranger.emit('end-room', { roomCode: 'ROOM-4' });
    await settle(150);
    assert.equal(ended.length, 0);
});

test('a manager without access to the job cannot end its room', async (t) => {
    const srv = await startServer();
    t.after(() => srv.close());
    const host = await srv.connect(TOKENS.managerA);
    const outsider = await srv.connect(TOKENS.managerB);
    const ended = collect(host, 'room-ended');
    for (const s of [host, outsider]) { s.emit('join-room', { roomCode: 'ROOM-5', userName: 'Staff', role: 'host' }); await settle(50); }
    outsider.emit('end-room', { roomCode: 'ROOM-5' });
    await settle(150);
    assert.equal(ended.length, 0);
    host.emit('end-room', { roomCode: 'ROOM-5' });
    assert.ok(await waitFor(() => ended.length === 1));
});

test('one connection holds a few rooms, and a flood of events ends it', async (t) => {
    const srv = await startServer();
    t.after(() => srv.close());
    const s = await srv.connect();
    const users = collect(s, 'room-users');
    for (let i = 20; i < 30; i += 1) { s.emit('join-room', { roomCode: `ROOM-${i}` }); await settle(15); }
    await settle(100);
    assert.equal(users.length, attachSignaling.limits.MAX_VIDEO_ROOMS_PER_SOCKET);
    for (let i = 0; i <= attachSignaling.limits.MAX_EVENTS; i += 1) s.emit('offer', {});
    assert.ok(await waitFor(() => !s.connected));
});

test('in the demo no call can be joined and nothing is relayed, and the page is told why', async (t) => {
    process.env.DEMO_MODE = 'true';
    const srv = await startServer();
    t.after(async () => { delete process.env.DEMO_MODE; await srv.close(); });
    const [host, guest] = [await srv.connect(TOKENS.managerA), await srv.connect()];
    const refused = collect(guest, 'demo-refused');
    const joined = collect(host, 'user-joined');
    host.emit('join-room', { roomCode: 'ROOM-7', userName: 'Staff' });
    assert.equal((await emitWithAck(guest, 'join-room', { roomCode: 'ROOM-7', userName: 'Guest' })).code, 'DEMO_CAMERA_DISABLED');
    for (const event of ['offer', 'answer', 'ice-candidate', 'screen-share-start']) guest.emit(event, { roomCode: 'ROOM-7', to: host.id });
    assert.ok(await waitFor(() => refused.length === 5));
    assert.match(refused[0].error, /camera, microphone or screen/);
    assert.deepEqual(joined, []);
    assert.equal(srv.io.sockets.adapter.rooms.has('video:ROOM-7'), false);
    assert.equal((await emitWithAck(host, 'join-candidate-chat', { applicationId: 'app-A' })).ok, true, 'the discussion chat still works');
});
