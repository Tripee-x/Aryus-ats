// Every role a decoded token carries: `roles` (array, JSON string or comma
// list) plus `role`. Exported so the socket applies the same parsing as REST.
function rolesOf(user) {
    if (!user) return [];
    let userRoles = [];
    if (user.roles) {
        if (Array.isArray(user.roles)) {
            userRoles = [...user.roles];
        } else if (typeof user.roles === 'string') {
            try {
                const parsed = JSON.parse(user.roles);
                if (Array.isArray(parsed)) userRoles = parsed;
                else userRoles = [user.roles];
            } catch {
                userRoles = user.roles.split(',').map(r => r.trim());
            }
        }
    }

    if (user.role && !userRoles.includes(user.role)) {
        userRoles.push(user.role);
    }
    return userRoles;
}

/**
 * Role-based access control middleware factory.
 * Usage: router.get('/admin-only', authMiddleware, roleGuard(['hr_admin', 'super_admin']), handler)
 */
const roleGuard = (allowedRoles) => {
    return function roleGuardMiddleware(req, res, next) {
        if (!req.user) {
            return res.status(403).json({ error: 'Access denied. No user found.' });
        }

        const userRoles = rolesOf(req.user);

        if (userRoles.length === 0) {
            return res.status(403).json({ error: 'Access denied. No role found.' });
        }

        const hasPermission = allowedRoles.some(allowed => userRoles.includes(allowed));

        if (!hasPermission) {
            return res.status(403).json({ 
                error: `Access denied. Required roles: ${allowedRoles.join(', ')}. Your role: ${userRoles.join(', ')}` 
            });
        }

        next();
    };
};

module.exports = roleGuard;
module.exports.rolesOf = rolesOf;

