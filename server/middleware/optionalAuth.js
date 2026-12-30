'use strict';
const jwt = require('jsonwebtoken');

// Decodes a bearer token when one is present and valid; never rejects. Routes that
// serve both the public and staff (GET /jobs/:id) decide what to return from req.user.
module.exports = function optionalAuth(req, _res, next) {
    const header = String(req.headers.authorization || '');
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (token && process.env.JWT_SECRET) {
        try {
            const decoded = jwt.verify(token, process.env.JWT_SECRET);
            req.user = decoded;
            req.userId = decoded.userId;
        } catch { /* treated as anonymous */ }
    }
    next();
};
