const express = require('express');
const router = express.Router();
const prisma = require('../utils/prismaClient');
const authMiddleware = require('../middleware/auth');
const permissionGuard = require('../middleware/permissionGuard');
const { ALL_MODULES } = require('../prisma/seedRoles');

const ADMIN_ROLES = ['super_admin', 'hr_admin'];

const allowRolesView = (req, res, next) => {
    if (ADMIN_ROLES.includes(req.user?.role)) return next();
    return permissionGuard('roles_permissions', 'view')(req, res, next);
};

const allowRolesEdit = (req, res, next) => {
    if (ADMIN_ROLES.includes(req.user?.role)) return next();
    return permissionGuard('roles_permissions', 'edit')(req, res, next);
};

/**
 * GET /api/roles/my-permissions
 * Returns permissions dictionary for current logged-in user's role
 */
router.get('/my-permissions', authMiddleware, async (req, res) => {
    try {
        const userRole = req.user.role;

        // Super Admin & HR Admin have 'edit' on all modules
        if (ADMIN_ROLES.includes(userRole)) {
            const fullPermissions = {};
            ALL_MODULES.forEach(mod => {
                fullPermissions[mod.key] = 'edit';
            });
            return res.json({
                role: userRole,
                isAdmin: true,
                permissions: fullPermissions,
            });
        }

        const roleObj = await prisma.role.findUnique({
            where: { key: userRole },
            include: { permissions: true },
        });

        if (!roleObj) {
            // Default to view for basic modules if role entry doesn't exist in DB
            const fallbackPermissions = {};
            ALL_MODULES.forEach(mod => {
                fallbackPermissions[mod.key] = ['dashboard', 'jobs', 'applicants'].includes(mod.key) ? 'view' : 'none';
            });
            return res.json({
                role: userRole,
                isAdmin: false,
                permissions: fallbackPermissions,
            });
        }

        const permissions = {};
        ALL_MODULES.forEach(mod => {
            const p = roleObj.permissions.find(item => item.moduleKey === mod.key);
            permissions[mod.key] = p ? p.accessLevel : 'none';
        });

        return res.json({
            role: roleObj.key,
            roleName: roleObj.name,
            isAdmin: false,
            permissions,
        });
    } catch (err) {
        console.error('Error fetching user permissions:', err);
        return res.status(500).json({ error: 'Failed to fetch user permissions' });
    }
});

/**
 * GET /api/roles
 * Returns all roles and their module permissions
 */
router.get('/', authMiddleware, allowRolesView, async (req, res) => {
    try {
        const roles = await prisma.role.findMany({
            include: {
                permissions: true,
            },
            orderBy: {
                createdAt: 'asc',
            },
        });

        const formattedRoles = roles.map(r => {
            const permMap = {};
            ALL_MODULES.forEach(mod => {
                const found = r.permissions.find(p => p.moduleKey === mod.key);
                permMap[mod.key] = found ? found.accessLevel : 'none';
            });

            return {
                id: r.id,
                key: r.key,
                name: r.name,
                description: r.description,
                isSystem: r.isSystem,
                permissions: permMap,
            };
        });

        return res.json({
            modules: ALL_MODULES,
            roles: formattedRoles,
        });
    } catch (err) {
        console.error('Error fetching roles list:', err);
        return res.status(500).json({ error: 'Failed to fetch roles' });
    }
});

/**
 * POST /api/roles
 * Create a new custom role
 */
router.post('/', authMiddleware, allowRolesEdit, async (req, res) => {
    try {
        const { name, description, permissions } = req.body;

        if (!name || !name.trim()) {
            return res.status(400).json({ error: 'Role name is required' });
        }

        // Generate unique key slug
        const key = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

        const existing = await prisma.role.findUnique({ where: { key } });
        if (existing) {
            return res.status(400).json({ error: `A role with key '${key}' already exists.` });
        }

        const newRole = await prisma.role.create({
            data: {
                key,
                name: name.trim(),
                description: description || '',
                isSystem: false,
            },
        });

        // Initialize permissions for all modules
        const permData = ALL_MODULES.map(mod => ({
            roleId: newRole.id,
            moduleKey: mod.key,
            accessLevel: permissions && permissions[mod.key] ? permissions[mod.key] : 'none',
        }));

        await prisma.rolePermission.createMany({
            data: permData,
        });

        const createdRole = await prisma.role.findUnique({
            where: { id: newRole.id },
            include: { permissions: true },
        });

        const permMap = {};
        ALL_MODULES.forEach(mod => {
            const found = createdRole.permissions.find(p => p.moduleKey === mod.key);
            permMap[mod.key] = found ? found.accessLevel : 'none';
        });

        const formattedRole = {
            id: createdRole.id,
            key: createdRole.key,
            name: createdRole.name,
            description: createdRole.description,
            isSystem: createdRole.isSystem,
            permissions: permMap,
        };

        return res.status(201).json({ message: 'Role created successfully', role: formattedRole });
    } catch (err) {
        console.error('Error creating role:', err);
        return res.status(500).json({ error: 'Failed to create role' });
    }
});

/**
 * PUT /api/roles/:id/permissions
 * Update module permissions for a role
 */
router.put('/:id/permissions', authMiddleware, allowRolesEdit, async (req, res) => {
    try {
        const { id } = req.params;
        const { permissions } = req.body;

        if (!permissions || typeof permissions !== 'object') {
            return res.status(400).json({ error: 'Invalid permissions payload' });
        }

        const role = await prisma.role.findUnique({ where: { id } });
        if (!role) {
            return res.status(404).json({ error: 'Role not found' });
        }

        // Update each module permission
        for (const [moduleKey, accessLevel] of Object.entries(permissions)) {
            if (!['none', 'view', 'edit'].includes(accessLevel)) continue;

            await prisma.rolePermission.upsert({
                where: {
                    roleId_moduleKey: {
                        roleId: role.id,
                        moduleKey,
                    },
                },
                update: {
                    accessLevel,
                },
                create: {
                    roleId: role.id,
                    moduleKey,
                    accessLevel,
                },
            });
        }

        return res.json({ message: `Permissions for role '${role.name}' updated successfully!` });
    } catch (err) {
        console.error('Error updating role permissions:', err);
        return res.status(500).json({ error: 'Failed to update permissions' });
    }
});

/**
 * DELETE /api/roles/:id
 * Delete a custom role
 */
router.delete('/:id', authMiddleware, allowRolesEdit, async (req, res) => {
    try {
        const { id } = req.params;
        const role = await prisma.role.findUnique({ where: { id } });

        if (!role) {
            return res.status(404).json({ error: 'Role not found' });
        }

        if (role.isSystem) {
            return res.status(400).json({ error: 'System roles cannot be deleted.' });
        }

        await prisma.role.delete({ where: { id } });
        return res.json({ message: `Role '${role.name}' deleted successfully.` });
    } catch (err) {
        console.error('Error deleting role:', err);
        return res.status(500).json({ error: 'Failed to delete role' });
    }
});

module.exports = router;
