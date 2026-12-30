/**
 * WebRTC Signaling Server using Socket.io
 *
 * Rooms are keyed by roomCode. Each peer announces itself,
 * then peers exchange SDP offers/answers and ICE candidates.
 *
 * Events (client → server):
 *   join-room        { roomCode, userName, role }
 *   offer            { roomCode, to, offer }
 *   answer           { roomCode, to, answer }
 *   ice-candidate    { roomCode, to, candidate }
 *   leave-room       { roomCode }
 *   screen-share-start  { roomCode }
 *   screen-share-stop   { roomCode }
 *   end-room         { roomCode }   (HR/host only)
 *
 * Events (server → client):
 *   room-users       [{ socketId, userName, role }]   — full user list on join
 *   user-joined      { socketId, userName, role }
 *   user-left        { socketId, userName }
 *   offer            { from, offer }
 *   answer           { from, answer }
 *   ice-candidate    { from, candidate }
 *   screen-share-started { fromSocketId, userName }
 *   screen-share-stopped { fromSocketId, userName }
 *   room-ended       {}
 *
 * Candidate discussion (staff only):
 *   join-candidate-chat  { applicationId }, ack → { ok }
 *   leave-candidate-chat { applicationId }
 *   new-note (server → client) reaches only sockets that passed the join check.
 *
 * Who connects (see socketAuth.js): staff and company users with their login
 * JWT, and video guests with no JWT. The video events above need no login, only
 * the code of a room that exists; ending a room needs a staff login; the candidate-chat events need a note role plus access
 * to the application's job, the same rule as the REST notes routes.
 */


const { socketAuth, liveUser, userIdOf } = require('./socketAuth');
const { canReadApplicationNotes, hasInternalNoteRole } = require('../utils/noteAccess');
const { mayRunRoom } = require('../utils/videoRoomAccess');
const { isDemoMode, NO_CAPTURE } = require('../services/demo/config');

// in-memory map: roomCode → Map<socketId, { userName, role }>
const rooms = new Map();

// Guests need no login, so everything one connection or address can hold is capped.
const MAX_VIDEO_ROOMS_PER_SOCKET = 3;
const MAX_ROOM_SIZE = 20;
const MAX_NAME_LENGTH = 80;
const MAX_SOCKETS_PER_ADDRESS = 100;
const MAX_EVENTS = 300;
const EVENT_WINDOW_MS = 10 * 1000;

// The proxy in front appends the address it saw, as Express's `trust proxy: 1` reads it.
const addressOf = ({ headers, address }) => String(headers['x-forwarded-for'] || '').split(',').pop().trim() || address;

function limitConnections(io) {
    const perAddress = new Map();
    io.use((socket, next) => {
        const address = addressOf(socket.handshake);
        const count = (perAddress.get(address) || 0) + 1;
        if (count > MAX_SOCKETS_PER_ADDRESS) return next(new Error('Too many connections.'));
        perAddress.set(address, count);
        socket.conn.once('close', () => {
            const left = perAddress.get(address) - 1;
            if (left > 0) perAddress.set(address, left); else perAddress.delete(address);
        });
        return next();
    });
}

function limitEvents(socket) {
    let count = 0; let since = Date.now();
    socket.use((_event, next) => {
        if (Date.now() - since > EVENT_WINDOW_MS) { count = 0; since = Date.now(); }
        count += 1;
        if (count > MAX_EVENTS) return socket.disconnect(true);
        return next();
    });
}

// Calls and shared screens. The demo relays none: a visitor's picture would reach strangers.
const CAPTURE_EVENTS = new Set(['join-room', 'offer', 'answer', 'ice-candidate', 'screen-share-start']);

function refuseCaptureInDemo(socket) {
    socket.use(([event, ...args], next) => {
        if (!CAPTURE_EVENTS.has(event) || !isDemoMode()) return next();
        const refusal = { ok: false, code: 'DEMO_CAMERA_DISABLED', error: NO_CAPTURE };
        const ack = args[args.length - 1];
        if (typeof ack === 'function') ack(refusal);
        return socket.emit('demo-refused', refusal);
    });
}

const VIDEO_PREFIX = 'video:';
const videoRoom = (roomCode) => `${VIDEO_PREFIX}${roomCode}`;

function getRoomUsers(roomCode) {
    const room = rooms.get(roomCode);
    if (!room) return [];
    return Array.from(room.entries()).map(([socketId, info]) => ({
        socketId,
        ...info
    }));
}

// prisma and jobAccess are injectable so the socket tests run without a
// database; production passes neither and gets the real ones.
module.exports = function attachSignaling(io, {
    prisma = require('../utils/prismaClient'),
    jobAccess = require('../utils/jobAccess'),
} = {}) {
    io.use(socketAuth);
    limitConnections(io);

    io.on('connection', (socket) => {
        limitEvents(socket);
        refuseCaptureInDemo(socket);
        // Per-user room for events meant for one user's own tabs (chat-read).
        const userId = userIdOf(socket.data.user);
        if (userId) socket.join(`user:${userId}`);

        // ── CANDIDATE DISCUSSION ROOMS ─────────────────────────
        socket.on('join-candidate-chat', async (payload, ack) => {
            const reply = typeof ack === 'function' ? ack : () => {};
            const applicationId = payload?.applicationId;
            let ok = false;
            try {
                ok = await canReadApplicationNotes(liveUser(socket), applicationId, jobAccess);
            } catch (err) {
                console.error('[socket] join-candidate-chat access check failed:', err.message);
            }
            if (ok) socket.join(`candidate-chat:${applicationId}`);
            reply({ ok });
        });

        socket.on('leave-candidate-chat', (payload) => {
            const applicationId = payload?.applicationId;
            if (applicationId) {
                socket.leave(`candidate-chat:${applicationId}`);
            }
        });

        // ── JOIN VIDEO ROOM ───────────────────────────────────
        // A room code comes from the client, so its Socket.IO room is
        // namespaced (`video:<code>`): a code like "candidate-chat:<id>",
        // "user:<id>" or another socket's id must never become a way into a
        // room the chat check guards.
        socket.on('join-room', async (payload) => {
            const { roomCode } = payload || {};
            if (!roomCode || typeof roomCode !== 'string') return;
            const videoRooms = [...socket.rooms].filter((r) => r.startsWith(VIDEO_PREFIX));
            if (!socket.rooms.has(videoRoom(roomCode)) && videoRooms.length >= MAX_VIDEO_ROOMS_PER_SOCKET) return;

            // Only a room somebody created and has not ended: a code alone opens nothing.
            let known = null;
            try {
                known = await prisma.videoRoom.findUnique({ where: { roomCode }, select: { status: true } });
            } catch (err) {
                console.error('[socket] join-room check failed:', err.message);
            }
            if (!known || known.status === 'ended' || !socket.connected) return;
            if ((rooms.get(roomCode)?.size || 0) >= MAX_ROOM_SIZE) return;

            const userName = (typeof payload.userName === 'string' && payload.userName.trim().slice(0, MAX_NAME_LENGTH)) || 'Anonymous';
            // "host" is what the others see beside the name, so it takes a staff login.
            const role = payload.role === 'host' && hasInternalNoteRole(liveUser(socket)) ? 'host' : 'guest';

            socket.join(videoRoom(roomCode));

            if (!rooms.has(roomCode)) rooms.set(roomCode, new Map());
            rooms.get(roomCode).set(socket.id, { userName, role });

            // Tell the newcomer who is already in the room
            socket.emit('room-users', getRoomUsers(roomCode).filter(u => u.socketId !== socket.id));

            // Tell everyone else a new peer joined
            socket.to(videoRoom(roomCode)).emit('user-joined', { socketId: socket.id, userName, role });

            // Mark room active in DB
            if (known.status !== 'waiting') return;
            try {
                await prisma.videoRoom.updateMany({
                    where: { roomCode, status: 'waiting' },
                    data:  { status: 'active' }
                });
            } catch { /* non-critical */ }
        });

        // ── OFFER / ANSWER / ICE ──────────────────────────────
        // Relayed only between two peers of the same video room, so `to`
        // cannot name a chat or user room.
        const relay = (event, field) => (payload) => {
            const { roomCode, to } = payload || {};
            const room = rooms.get(roomCode);
            if (!room || !room.has(socket.id) || typeof to !== 'string' || !room.has(to)) return;
            io.to(to).emit(event, { from: socket.id, [field]: payload[field] });
        };
        socket.on('offer', relay('offer', 'offer'));
        socket.on('answer', relay('answer', 'answer'));
        socket.on('ice-candidate', relay('ice-candidate', 'candidate'));

        // ── SCREEN SHARE ──────────────────────────────────────
        const announceShare = (event) => (payload) => {
            const roomCode = payload?.roomCode;
            const info = typeof roomCode === 'string' ? rooms.get(roomCode)?.get(socket.id) : null;
            if (!info) return;
            socket.to(videoRoom(roomCode)).emit(event, {
                fromSocketId: socket.id,
                userName: info.userName
            });
        };
        socket.on('screen-share-start', announceShare('screen-share-started'));
        socket.on('screen-share-stop', announceShare('screen-share-stopped'));

        // ── END ROOM (host) ───────────────────────────────────
        socket.on('end-room', async (payload) => {
            const roomCode = payload?.roomCode;
            if (!roomCode || typeof roomCode !== 'string') return;
            // Guests hold the same code as the host.
            if (!rooms.get(roomCode)?.has(socket.id)) return;
            try {
                const room = await prisma.videoRoom.findUnique({ where: { roomCode }, select: { applicationId: true, createdById: true } });
                if (!await mayRunRoom(liveUser(socket), room, jobAccess)) return;
            } catch (err) {
                console.error('[socket] end-room check failed:', err.message);
                return;
            }
            io.to(videoRoom(roomCode)).emit('room-ended', {});
            rooms.delete(roomCode);
            try {
                await prisma.videoRoom.updateMany({
                    where: { roomCode },
                    data:  { status: 'ended', endedAt: new Date() }
                });
            } catch { /* non-critical */ }
        });

        // ── DISCONNECT ────────────────────────────────────────
        socket.on('disconnecting', () => {
            for (const joined of socket.rooms) {
                if (!joined.startsWith(VIDEO_PREFIX)) continue; // self, user and chat rooms
                const roomCode = joined.slice(VIDEO_PREFIX.length);
                const room = rooms.get(roomCode);
                if (!room) continue;
                const info = room.get(socket.id);
                room.delete(socket.id);
                if (room.size === 0) rooms.delete(roomCode);
                socket.to(joined).emit('user-left', {
                    socketId: socket.id,
                    userName: info?.userName || 'Unknown'
                });
            }
        });
    });
};

module.exports.limits = { MAX_VIDEO_ROOMS_PER_SOCKET, MAX_NAME_LENGTH, MAX_SOCKETS_PER_ADDRESS, MAX_EVENTS };
