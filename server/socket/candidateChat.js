'use strict';

const { canReadJobNotes, hasInternalNoteRole } = require('../utils/noteAccess');
const { liveUser } = require('./socketAuth');

// Sends `event` to every connected socket (or every socket in `room`) whose
// user may read this job's notes right now (note role + assertJobAccess, the
// REST notes rule). Decided per socket, not per user id, because two tabs may
// hold different tokens; one check per distinct set of claims (`decided` can
// be shared across sends of the same note).
async function emitToNoteReaders(io, jobId, event, payload, jobAccess, { room = null, decided = new Map(), onlyIf = null } = {}) {
    if (!jobId) return;
    const sockets = await (room ? io.in(room) : io).fetchSockets();
    const allowed = [];
    for (const s of sockets) {
        const user = liveUser(s);
        if (!user) continue;
        if (onlyIf && !onlyIf(user)) continue;
        const key = JSON.stringify([user.userId || user.id, user.role, user.roles, user.companyId, user.companyIds, user.groupId]);
        if (!decided.has(key)) decided.set(key, canReadJobNotes(user, jobId, jobAccess).catch(() => false));
        if (await decided.get(key)) allowed.push(s.id);
    }
    if (allowed.length) io.to(allowed).emit(event, payload);
}

// ─── Broadcast Candidate Discussion Note (Socket & Real-time Notifications) ───
// Callers pass the application with its jobId (every caller loads it with
// findUnique + include, which keeps scalar columns). jobAccess is injectable
// for tests; production uses the real one.
const broadcastCandidateDiscussionNote = (io, {
    application,
    note,
    authorId = null,
    authorName = null,
    authorRole = null,
    authorType = 'staff',
    companyName = null,
    content = null
}, { jobAccess = require('../utils/jobAccess') } = {}) => {
    if (!io) return;
    const appId = application?.id || note?.applicationId;
    const resolvedContent = content || note?.content || '';
    const resolvedAuthorId = authorId || note?.authorId || null;
    const resolvedAuthorName = authorName || note?.authorName || note?.author?.name || 'Team Member';
    const resolvedAuthorRole = authorRole || note?.authorRole || note?.author?.role || 'staff';
    const resolvedAuthorType = authorType || note?.authorType || 'staff';
    const resolvedCompanyName = companyName || note?.companyName || null;
    const resolvedCreatedAt = note?.createdAt || new Date();

    const formatted = {
        id: note?.id || `note-${Date.now()}`,
        content: resolvedContent,
        createdAt: resolvedCreatedAt,
        authorId: resolvedAuthorId,
        authorName: resolvedAuthorName,
        authorRole: resolvedAuthorRole,
        authorType: resolvedAuthorType,
        companyName: resolvedCompanyName,
        applicationId: appId
    };


    // Real-time chat notification: only to staff who may read this job's notes.
    const notification = {
        id: formatted.id,
        applicationId: appId,
        candidateId: application?.candidate?.id,
        candidateName: application?.candidate?.name || 'Candidate',
        candidateEmail: application?.candidate?.email,
        jobTitle: application?.job?.title || 'Job Application',
        authorId: resolvedAuthorId,
        authorName: resolvedAuthorName,
        authorRole: resolvedAuthorRole,
        authorType: resolvedAuthorType,
        companyName: resolvedCompanyName,
        content: resolvedContent,
        createdAt: resolvedCreatedAt
    };
    // The chat room only holds sockets that passed the join check; the send
    // re-checks each one so an expired token or a revoked allocation stops
    // receiving notes without a reconnect.
    Promise.resolve(application?.jobId || application?.job?.id || jobAccess.jobIdOfApplication(appId))
        .then((jobId) => {
            const decided = new Map();
            return Promise.all([
                emitToNoteReaders(io, jobId, 'new-note', formatted, jobAccess, { room: `candidate-chat:${appId}`, decided }),
                emitToNoteReaders(io, jobId, 'chat-notification', notification, jobAccess, { decided }),
            ]);
        })
        .catch((err) => console.error('[socket] note fan-out failed:', err.message));
};

// ─── Broadcast an internal (staff-only) note ───
// The candidate-chat room also holds the owning company's users (they may read
// the discussion notes), so a plain io.to(room) would hand them internal notes.
// Same rule as GET /applications/:id/internal-notes: an internal-note role plus
// job access, decided per socket.
const broadcastInternalNote = (io, { applicationId, jobId = null, note }, { jobAccess = require('../utils/jobAccess') } = {}) => {
    if (!io || !applicationId || !note) return Promise.resolve();
    return Promise.resolve(jobId || jobAccess.jobIdOfApplication(applicationId))
        .then((resolvedJobId) => emitToNoteReaders(io, resolvedJobId, 'new-internal-note', note, jobAccess, {
            room: `candidate-chat:${applicationId}`,
            onlyIf: hasInternalNoteRole,
        }))
        .catch((err) => console.error('[socket] internal note fan-out failed:', err.message));
};

module.exports = { broadcastCandidateDiscussionNote, broadcastInternalNote, emitToNoteReaders };
