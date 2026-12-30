
const crypto = require('crypto');

const prisma = require('../utils/prismaClient');
const { isDemoMode } = require('../services/demo/config');
const { guardJob } = require('../utils/jobAccess');
const { mayRunRoom } = require('../utils/videoRoomAccess');

function generateRoomCode() {
    const part = () => crypto.randomBytes(2).toString('hex').slice(0, 3);
    return `${part()}-${part()}-${part()}`;
}

function generateGuestToken() {
    return crypto.randomBytes(32).toString('hex');
}

// POST /api/video-rooms
// Staff creates a room (optionally linked to an ATS application/candidate)
async function createRoom(req, res) {
    const { title, applicationId, scheduledAt, candidateName } = req.body;
    const createdById = req.user.userId;

    let resolvedCandidateName = candidateName || null;
    if (applicationId) {
        const application = await prisma.application.findUnique({
            where: { id: applicationId },
            select: { jobId: true, candidate: { select: { name: true } } }
        });
        if (!application) return res.status(404).json({ error: 'Application not found' });
        if (!await guardJob(req, res, application.jobId)) return;
        resolvedCandidateName = resolvedCandidateName || application.candidate?.name || null;
    }

    const roomCode  = generateRoomCode();
    const guestToken = generateGuestToken();

    const room = await prisma.videoRoom.create({
        data: {
            roomCode,
            title: title || 'Video Interview',
            createdById,
            applicationId: applicationId || null,
            candidateName: resolvedCandidateName,
            guestToken,
            scheduledAt: scheduledAt ? new Date(scheduledAt) : null,
            status: 'waiting'
        }
    });

    const clientUrl = process.env.CLIENT_URL || 'http://localhost:5173';
    // Host link — staff must be logged in (JWT checked by frontend)
    const hostLink  = `${clientUrl}/video-room/${room.roomCode}?role=host`;
    // Guest link — token embedded, no account login needed
    const guestLink = `${clientUrl}/video-room/${room.roomCode}?token=${guestToken}`;

    res.json({ room, hostLink, guestLink });
}

// GET /api/video-rooms/:roomCode/guest-link  (staff only — returns guest invite URL)
async function getGuestLink(req, res) {
    const { roomCode } = req.params;
    const room = await prisma.videoRoom.findUnique({
        where: { roomCode },
        select: { guestToken: true, status: true, applicationId: true, createdById: true }
    });
    if (!room) return res.status(404).json({ error: 'Room not found' });
    if (!await mayRunRoom(req.user, room)) return res.status(403).json({ error: 'Forbidden' });
    if (room.status === 'ended') return res.status(410).json({ error: 'Room has ended' });

    const clientUrl = process.env.CLIENT_URL || 'http://localhost:5173';
    const guestLink = `${clientUrl}/video-room/${roomCode}?token=${room.guestToken}`;
    res.json({ guestLink });
}

async function isRoomCandidate(user, room) {
    if (user?.role !== 'candidate' || !user.userId || !room.applicationId) return false;
    const application = await prisma.application.findUnique({
        where: { id: room.applicationId },
        select: { candidateId: true }
    });
    return application?.candidateId === user.userId;
}

// GET /api/video-rooms/:roomCode
// Public. Anyone with the code sees the state of the room. The title and the name
// go only to the interview's staff and its candidate; a guest gets both from
// verify-guest.
async function getRoom(req, res) {
    const { roomCode } = req.params;
    const room = await prisma.videoRoom.findUnique({
        where: { roomCode },
        select: {
            roomCode:      true,
            title:         true,
            status:        true,
            scheduledAt:   true,
            candidateName: true,
            createdAt:     true,
            applicationId: true,
            createdById:   true
        }
    });
    if (!room) return res.status(404).json({ error: 'Room not found' });
    const participant = await isRoomCandidate(req.user, room) || await mayRunRoom(req.user, room);
    res.json({
        room: {
            roomCode:      room.roomCode,
            title:         participant ? room.title : 'Video Interview',
            status:        room.status,
            scheduledAt:   room.scheduledAt,
            candidateName: participant ? room.candidateName : 'Candidate',
            createdAt:     room.createdAt
        }
    });
}

// POST /api/video-rooms/:roomCode/verify-guest
// Candidate hits this with their token — server confirms it is valid and returns display name
async function verifyGuest(req, res) {
    const { roomCode } = req.params;
    const { token }    = req.body;

    if (!token) return res.status(400).json({ error: 'Token required' });

    const room = await prisma.videoRoom.findUnique({
        where: { roomCode },
        select: { guestToken: true, candidateName: true, status: true, title: true }
    });

    if (!room)                        return res.status(404).json({ error: 'Room not found' });
    if (room.status === 'ended')      return res.status(410).json({ error: 'This meeting has ended' });
    if (room.guestToken !== token)    return res.status(403).json({ error: 'Invalid or expired invite link' });

    res.json({
        valid:         true,
        candidateName: room.candidateName || null,
        roomTitle:     room.title
    });
}

// GET /api/video-rooms — list rooms created by caller (staff only)
async function listRooms(req, res) {
    const rooms = await prisma.videoRoom.findMany({
        where:   { createdById: req.user.userId },
        orderBy: { createdAt: 'desc' },
        take:    50,
        select: {
            roomCode:      true,
            title:         true,
            status:        true,
            candidateName: true,
            scheduledAt:   true,
            createdAt:     true
        }
    });
    res.json({ rooms });
}

// PATCH /api/video-rooms/:roomCode/end
async function endRoom(req, res) {
    const { roomCode } = req.params;
    const room = await prisma.videoRoom.findUnique({ where: { roomCode } });
    if (!room)                        return res.status(404).json({ error: 'Room not found' });
    if (!await mayRunRoom(req.user, room)) return res.status(403).json({ error: 'Forbidden' });

    const updated = await prisma.videoRoom.update({
        where: { roomCode },
        data:  { status: 'ended', endedAt: new Date() }
    });
    res.json({ room: { roomCode: updated.roomCode, status: updated.status, endedAt: updated.endedAt } });
}

// GET /api/video-rooms/:roomCode/ice-servers
// Fetches temporary ICE credentials from Metered API — secret key never sent to client
async function getIceServers(_req, res) {
    const domain    = process.env.METERED_DOMAIN;
    const secretKey = process.env.METERED_SECRET_KEY;

    if (domain && secretKey && !isDemoMode()) {
        try {
            const response = await fetch(
                `https://${domain}/api/v1/turn/credentials?apiKey=${secretKey}`
            );
            if (response.ok) {
                const iceServers = await response.json();
                return res.json({ iceServers });
            }
        } catch (err) {
            console.error('Failed to fetch Metered ICE servers:', err.message);
        }
    }

    // Fallback to public STUN only
    res.json({
        iceServers: [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: 'stun:stun1.l.google.com:19302' }
        ]
    });
}

// GET /api/video-rooms/my-room/:applicationId
// Candidate fetches the scheduled video room for their own application
async function getCandidateRoom(req, res) {
    const { applicationId } = req.params;
    const candidateId = req.user.userId;

    // Verify the application belongs to this candidate
    const application = await prisma.application.findUnique({
        where: { id: applicationId },
        select: { candidateId: true }
    });
    if (!application) return res.status(404).json({ error: 'Application not found' });
    if (application.candidateId !== candidateId) return res.status(403).json({ error: 'Forbidden' });

    const room = await prisma.videoRoom.findFirst({
        where: { applicationId, status: { not: 'ended' } },
        orderBy: { createdAt: 'desc' },
        select: {
            roomCode:      true,
            title:         true,
            status:        true,
            scheduledAt:   true,
            guestToken:    true,
        }
    });
    if (!room) return res.status(404).json({ error: 'No video room scheduled yet' });

    const clientUrl = process.env.CLIENT_URL || 'http://localhost:5173';
    const guestLink = `${clientUrl}/video-room/${room.roomCode}?token=${room.guestToken}`;

    res.json({
        roomCode:    room.roomCode,
        title:       room.title,
        status:      room.status,
        scheduledAt: room.scheduledAt,
        guestLink,
    });
}

module.exports = { createRoom, getRoom, getGuestLink, verifyGuest, getIceServers, listRooms, endRoom, getCandidateRoom };
