const prisma = require('../utils/prismaClient');

/**
 * Permission Guard Middleware Factory
 * Usage: router.get('/jobs', authMiddleware, permissionGuard('jobs', 'view'), handler)
 * Usage: router.post('/jobs', authMiddleware, permissionGuard('jobs', 'edit'), handler)
 */
const permissionGuard = (moduleKey, requiredLevel = 'view') => {
    return async (req, res, next) => {
        try {
            if (!req.user || !req.user.role) {
                return res.status(403).json({ error: 'Access denied. User role not identified.' });
            }

            const userRole = req.user.role;

            // Super Admin and HR Admin always have full unrestricted access
            if (userRole === 'super_admin' || userRole === 'hr_admin') {
                return next();
            }

            // Find role permissions in DB
            const roleObj = await prisma.role.findUnique({
                where: { key: userRole },
                include: {
                    permissions: {
                        where: { moduleKey: moduleKey },
                    },
                },
            });

            // If role not found or permission not defined, default to restricted
            if (!roleObj || !roleObj.permissions || roleObj.permissions.length === 0) {
                return res.status(403).json({
                    error: `Access denied. No permission configuration found for module '${moduleKey}' under role '${userRole}'.`,
                });
            }

            const accessLevel = roleObj.permissions[0].accessLevel; // 'none', 'view', 'edit'

            if (accessLevel === 'none') {
                return res.status(403).json({
                    error: `Access denied. You do not have permission to view or manage module '${moduleKey}'.`,
                    moduleKey,
                    accessLevel: 'none',
                });
            }

            if (requiredLevel === 'edit' && accessLevel === 'view') {
                return res.status(403).json({
                    error: `Access denied. You only have view-only permission for module '${moduleKey}'. Edit operations are restricted.`,
                    moduleKey,
                    accessLevel: 'view',
                });
            }

            next();
        } catch (err) {
            console.error('Error in permissionGuard middleware:', err);
            return res.status(500).json({ error: 'Internal server error while evaluating permissions.' });
        }
    };
};

module.exports = permissionGuard;
