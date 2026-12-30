'use strict';
const crypto = require('crypto');
const { isPublicDemoBody } = require('../services/demo/config');
// Controllers return res.status(500).json({ error: err.message }) in ~100 places.
// Rewrite any 5xx body in production to a reference, and log the original with it,
// instead of editing every controller.
module.exports = function sanitizeErrors(req, res, next) {
    if (process.env.NODE_ENV !== 'production') return next();
    const json = res.json.bind(res);
    res.json = (body) => {
        if (res.statusCode >= 500 && body && typeof body === 'object' && 'error' in body && !isPublicDemoBody(body)) {
            const ref = crypto.randomUUID().slice(0, 8);
            console.error(`[5xx ${ref}] ${req.method} ${req.originalUrl}:`, body.error);
            return json({ error: `Something went wrong on our side (ref ${ref}).`, ref });
        }
        return json(body);
    };
    next();
};
