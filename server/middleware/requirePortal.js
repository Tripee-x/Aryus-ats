/**
 * Portal boundary. Tokens carry a `portal` claim ('candidate' | 'staff' |
 * 'client') set by the login endpoint that issued them. Mount after
 * authMiddleware; roleGuard / permission guards still apply on top.
 *
 * Usage: router.use(authMiddleware, requirePortal('staff'))
 */
const PORTALS = ['candidate', 'staff', 'client'];

const requirePortal = (...allowed) => {
    const bad = allowed.filter((p) => !PORTALS.includes(p));
    if (allowed.length === 0 || bad.length) {
        throw new Error(`requirePortal: unknown portal(s) ${bad.join(', ') || '(none given)'}`);
    }
    return function requirePortalMiddleware(req, res, next) {
        const portal = req.user?.portal;
        if (!portal) {
            // A token without a portal claim: force a fresh login.
            return res.status(401).json({ error: 'Session out of date. Please sign in again.' });
        }
        if (!allowed.includes(portal)) {
            return res.status(403).json({ error: 'Access denied. This area is not available to your portal.' });
        }
        next();
    };
};

module.exports = requirePortal;
