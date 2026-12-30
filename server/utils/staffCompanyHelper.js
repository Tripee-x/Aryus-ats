const prisma = require('./prismaClient');

const COMPANY_PORTAL_ROLES = ['spoc', 'company_hr', 'company_admin'];
const MASTER_ADMIN_ROLES = ['super_admin'];

const parseRawIds = (val) => {
    if (!val) return [];
    if (Array.isArray(val)) return val.filter(Boolean);
    try {
        const parsed = JSON.parse(val);
        return Array.isArray(parsed) ? parsed.filter(Boolean) : [];
    } catch {
        return [];
    }
};

/**
 * Returns array of company IDs allocated to the user.
 * - If user is super_admin: returns null (meaning unrestricted / all companies).
 * - If user is company portal user (spoc/company_hr/company_admin): returns [user.companyId].
 * - If user is hr_admin:
 *   If specific companies are assigned, returns string[] of company UUIDs.
 *   If no companies are assigned, returns null (unrestricted global access).
 * - If user is recruitment_manager, recruiter, employee, bdm, hiring_manager (or other staff):
 *   Resolves all allocated company IDs and returns string[] of company UUIDs.
 *
 * @param {Object} user - Decoded JWT or user object
 * @returns {Promise<string[]|null>}
 */
async function getAllocatedCompanyIds(user) {
    if (!user) return [];
    const role = user.role;
    const roles = Array.isArray(user.roles) ? user.roles : (role ? [role] : []);

    // Super admin is always unrestricted
    if (MASTER_ADMIN_ROLES.includes(role) || roles.some(r => MASTER_ADMIN_ROLES.includes(r))) {
        return null;
    }

    // Company portal users
    if (COMPANY_PORTAL_ROLES.includes(role) || roles.some(r => COMPANY_PORTAL_ROLES.includes(r))) {
        if (user.companyId) return [user.companyId];
        return [];
    }

    const idSet = new Set();

    // 1. Add raw companyIds from user object if provided
    const userCompanyIds = parseRawIds(user.companyIds);
    for (const id of userCompanyIds) idSet.add(id);
    if (user.companyId) idSet.add(user.companyId);

    // 2. Query Staff record from DB to get the most accurate and complete data
    const userId = user.userId || user.id;
    let staffRecord = null;
    if (userId) {
        try {
            staffRecord = await prisma.staff.findUnique({
                where: { id: userId },
                select: { id: true, companyId: true, companyIds: true, companyName: true }
            });
        } catch (err) {
            console.error('[getAllocatedCompanyIds] DB Error:', err.message);
        }
    } else if (user.email) {
        try {
            staffRecord = await prisma.staff.findUnique({
                where: { email: String(user.email).trim().toLowerCase() },
                select: { id: true, companyId: true, companyIds: true, companyName: true }
            });
        } catch (err) {
            console.error('[getAllocatedCompanyIds] DB Error:', err.message);
        }
    }

    const companySource = staffRecord || user;

    if (companySource) {
        const rawIds = parseRawIds(companySource.companyIds);
        for (const id of rawIds) idSet.add(id);
        if (companySource.companyId) idSet.add(companySource.companyId);

        // ALWAYS match names in companyName if present
        if (companySource.companyName) {
            const names = String(companySource.companyName)
                .split(',')
                .map(n => n.trim().toLowerCase())
                .filter(Boolean);

            if (names.length > 0) {
                try {
                    const allCompanies = await prisma.company.findMany({
                        select: { id: true, name: true }
                    });
                    for (const c of allCompanies) {
                        if (names.includes(c.name.toLowerCase().trim())) {
                            idSet.add(c.id);
                        }
                    }
                } catch (err) {
                    console.error('[getAllocatedCompanyIds] Error matching companies:', err.message);
                }
            }
        }
    }

    const finalIds = Array.from(idSet);

    // HR Admin and Company Onboarder have unrestricted access if no specific companies are assigned
    if ((['hr_admin', 'company_onboarder'].includes(role) || roles.some(r => ['hr_admin', 'company_onboarder'].includes(r))) && finalIds.length === 0) {
        return null;
    }

    // Auto-sync companyIds back to Staff table if missing in DB
    if (staffRecord && finalIds.length > 0) {
        const existingIds = parseRawIds(staffRecord.companyIds);
        const needsSync = finalIds.some(id => !existingIds.includes(id));
        if (needsSync) {
            prisma.staff.update({
                where: { id: staffRecord.id },
                data: {
                    companyIds: JSON.stringify(finalIds),
                    companyId: finalIds[0] || staffRecord.companyId
                }
            }).catch(err => console.error('[getAllocatedCompanyIds] Auto-sync error:', err.message));
        }
    }

    return finalIds;
}

/**
 * Returns full company objects allocated to the user.
 *
 * @param {Object} user
 * @returns {Promise<Array>}
 */
async function getAllocatedCompanies(user) {
    const allocatedIds = await getAllocatedCompanyIds(user);
    if (allocatedIds === null) {
        return prisma.company.findMany({
            where: { status: 'active' },
            orderBy: { name: 'asc' },
            select: { id: true, name: true, industry: true, portalAccessCode: true, logoUrl: true, status: true }
        });
    }
    if (allocatedIds.length === 0) return [];
    return prisma.company.findMany({
        where: { id: { in: allocatedIds } },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, industry: true, portalAccessCode: true, logoUrl: true, status: true }
    });
}

module.exports = {
    getAllocatedCompanyIds,
    getAllocatedCompanies,
    ADMIN_ROLES: ['super_admin', 'hr_admin'],
    MASTER_ADMIN_ROLES,
    COMPANY_PORTAL_ROLES
};
