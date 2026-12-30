/**
 * Socket.IO handshake authentication.
 *
 * The client sends its login JWT as `io(url, { auth: { token } })`. It is
 * verified with the same secret authMiddleware uses and the decoded claims go
 * on socket.data.user. A missing or invalid token does not refuse the
 * connection: video-interview guests join a room from a link and hold no JWT,
 * and a host whose stored token went stale must still reach the call. Such a
 * socket gets socket.data.user = null, and every non-video handler refuses it.
 *
 * A password-reset token is signed with the same secret but is not a login;
 * it is treated as anonymous.
 */

'use strict';

const jwt = require('jsonwebtoken');

function tokenFrom(handshake) {
    const raw = handshake?.auth?.token;
    if (typeof raw !== 'string' || !raw) return null;
    return raw.startsWith('Bearer ') ? raw.slice(7) : raw;
}

function socketAuth(socket, next) {
    socket.data.user = null;
    const token = tokenFrom(socket.handshake);
    const secret = process.env.JWT_SECRET;
    if (token && secret) {
        try {
            const decoded = jwt.verify(token, secret);
            if (decoded && typeof decoded === 'object' && decoded.type !== 'password_reset') {
                socket.data.user = decoded;
            }
        } catch { /* anonymous */ }
    }
    next();
}

// The handshake runs once; a connection can outlive its token. Handlers read
// the user through this, so an expired token counts as anonymous from then on,
// as authMiddleware would refuse it on the next REST call.
function liveUser(socket) {
    const user = socket?.data?.user;
    if (!user) return null;
    if (typeof user.exp === 'number' && user.exp * 1000 <= Date.now()) return null;
    return user;
}

function userIdOf(user) {
    return user ? (user.userId || user.id || null) : null;
}

module.exports = { socketAuth, liveUser, userIdOf };
