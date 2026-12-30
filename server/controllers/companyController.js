
const prisma = require('../utils/prismaClient');
const { uploadBufferAsRaw } = require('../utils/uploadToCloudinary');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { sendWelcomeStaffEmail } = require('../services/emailService');
const { mailOutcome } = require('../utils/mailOutcome');
const { getAllocatedCompanyIds, COMPANY_PORTAL_ROLES } = require('../utils/staffCompanyHelper');
const { contactsByEmail, normalizeEmail } = require('../utils/companyAccounts');
const { signFileUrl } = require('../utils/signedFileUrl');

// A client contact is a login, so the row holds a password hash.
const withoutPassword = ({ password: _password, ...contact }) => contact;
// The page links to `fileUrl`; the column is `url`.
const withFileUrl = (doc) => ({ ...doc, fileUrl: signFileUrl(doc.url) });

// GET /api/companies
const listCompanies = async (req, res) => {
    try {
        const allocatedIds = await getAllocatedCompanyIds(req.user);
        const where = {};
        if (allocatedIds !== null) {
            where.id = { in: allocatedIds };
        }

        const companies = await prisma.company.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            include: {
                _count: { select: { jobs: true, documents: true, companySpocs: true, groups: true } },
            },
        });
        res.json(companies);
    } catch (err) {
        console.error('[Company] listCompanies error:', err);
        res.status(500).json({ error: 'Failed to fetch companies' });
    }
};

// POST /api/companies
const createCompany = async (req, res) => {
    try {
        const { name, industry, website, logoUrl, address, status, portalAccessCode, rejectionCooldownMonths } = req.body;
        if (!name || !name.trim()) return res.status(400).json({ error: 'Company name is required' });

        const accessCode = (portalAccessCode || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
        if (!accessCode) {
            return res.status(400).json({ error: 'Company portal access code is required (lowercase letters and numbers only).' });
        }

        const cooldown = rejectionCooldownMonths !== undefined && !isNaN(parseInt(rejectionCooldownMonths))
            ? Math.max(0, parseInt(rejectionCooldownMonths))
            : 6;

        const company = await prisma.company.create({
            data: {
                name: name.trim(),
                industry,
                website,
                logoUrl,
                address,
                portalAccessCode: accessCode,
                rejectionCooldownMonths: cooldown,
                status: status || 'active'
            },
        });
        // Staff limited to some companies keep access to the one they just created.
        const allocatedIds = await getAllocatedCompanyIds(req.user);
        if (allocatedIds !== null) {
            await prisma.staff.update({
                where: { id: req.user.userId },
                data: { companyIds: JSON.stringify([...allocatedIds, company.id]) }
            });
        }
        res.status(201).json(company);
    } catch (err) {
        if (err.code === 'P2002') {
            return res.status(400).json({ error: 'Company portal access code must be unique' });
        }
        console.error('[Company] createCompany error:', err);
        res.status(500).json({ error: 'Failed to create company' });
    }
};

// A company user who belongs to a group works with the contacts of that group. A
// company user without one, and our own staff, work with the whole company.
const ownGroupOnly = (user) => (user?.groupId ? { groupId: user.groupId } : undefined);

const findContact = (req) => prisma.companySpoc.findFirst({
    where: { id: req.params.spocId, companyId: req.params.id, ...ownGroupOnly(req.user) },
});

// One email is one login for every group it is listed in, so changing the login takes
// someone who manages all of those groups.
const opensAnotherGroup = async (req, email) => Boolean(req.user?.groupId)
    && (await contactsByEmail(req.params.id, email)).some((contact) => contact.groupId !== req.user.groupId);
const SHARED_LOGIN = 'This email address is also used in another group of your company. Please ask your account manager to change this login.';
const OTHER_GROUP = 'You can only manage the people of your own group.';

// GET /api/companies/:id
const getCompany = async (req, res) => {
    try {
        const company = await prisma.company.findUnique({
            where: { id: req.params.id },
            include: {
                documents: { orderBy: { uploadedAt: 'desc' } },
                companySpocs: { where: ownGroupOnly(req.user), orderBy: { createdAt: 'asc' }, include: { group: true } },
                groups: { orderBy: { createdAt: 'asc' }, include: { _count: { select: { spocs: true } } } },
                _count: { select: { jobs: true } },
            },
        });
        if (!company) return res.status(404).json({ error: 'Company not found' });
        res.json({ ...company, companySpocs: company.companySpocs.map(withoutPassword), documents: company.documents.map(withFileUrl) });
    } catch (err) {
        console.error('[Company] getCompany error:', err);
        res.status(500).json({ error: 'Failed to fetch company' });
    }
};

// GET /api/companies/:id/groups
const listCompanyGroups = async (req, res) => {
    try {
        const groups = await prisma.companyGroup.findMany({
            where: { companyId: req.params.id },
            include: {
                _count: { select: { spocs: true } }
            },
            orderBy: { createdAt: 'asc' }
        });
        res.json(groups);
    } catch (err) {
        console.error('[Company] listCompanyGroups error:', err);
        res.status(500).json({ error: 'Failed to fetch company groups' });
    }
};

// POST /api/companies/:id/groups
const createCompanyGroup = async (req, res) => {
    try {
        const { groupName } = req.body;
        const name = (groupName || '').trim();
        if (!name) {
            return res.status(400).json({ error: 'Group name is required' });
        }

        const company = await prisma.company.findUnique({ where: { id: req.params.id } });
        if (!company) return res.status(404).json({ error: 'Company not found' });

        const existingGroup = await prisma.companyGroup.findFirst({
            where: {
                groupName: { equals: name, mode: 'insensitive' }
            }
        });
        if (existingGroup) {
            return res.status(400).json({ error: 'A group with this name already exists.' });
        }

        let accessCode = (company.portalAccessCode || company.name || 'comp').toLowerCase().replace(/[^a-z0-9]/g, '');
        if (!accessCode) accessCode = 'comp';

        let counter = company.nextGroupCounter || 1;
        let createdGroup = null;

        while (!createdGroup) {
            const counterStr = String(counter).padStart(5, '0');
            const groupIdCode = `grp_${accessCode}_${counterStr}`;
            try {
                createdGroup = await prisma.companyGroup.create({
                    data: {
                        companyId: company.id,
                        groupName: name,
                        groupId: groupIdCode,
                        counter: counter
                    }
                });
            } catch (err) {
                if (err.code === 'P2002' && (err.meta?.target?.includes('groupId') || String(err).includes('groupId'))) {
                    counter++;
                } else {
                    throw err;
                }
            }
        }

        await prisma.company.update({
            where: { id: company.id },
            data: { nextGroupCounter: counter + 1 }
        });

        res.status(201).json(createdGroup);
    } catch (err) {
        if (err.code === 'P2002') {
            return res.status(400).json({ error: 'Group name or Group ID must be unique.' });
        }
        console.error('[Company] createCompanyGroup error:', err);
        res.status(500).json({ error: err.message || 'Failed to create group' });
    }
};

// PUT /api/companies/:id
const updateCompany = async (req, res) => {
    try {
        const { name, industry, website, logoUrl, address, portalAccessCode, rejectionCooldownMonths } = req.body;
        const updateData = { name, industry, website, logoUrl, address };
        if (rejectionCooldownMonths !== undefined && !isNaN(parseInt(rejectionCooldownMonths))) {
            updateData.rejectionCooldownMonths = Math.max(0, parseInt(rejectionCooldownMonths));
        }
        if (portalAccessCode !== undefined) {
            const code = (portalAccessCode || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
            if (code) {
                updateData.portalAccessCode = code;
            }
        }
        const company = await prisma.company.update({
            where: { id: req.params.id },
            data: updateData,
        });
        res.json(company);
    } catch (err) {
        if (err.code === 'P2002') return res.status(400).json({ error: 'Company portal access code must be unique' });
        if (err.code === 'P2025') return res.status(404).json({ error: 'Company not found' });
        console.error('[Company] updateCompany error:', err);
        res.status(500).json({ error: 'Failed to update company' });
    }
};

// PATCH /api/companies/:id/status
const updateCompanyStatus = async (req, res) => {
    try {
        const { status } = req.body;
        if (!['active', 'inactive'].includes(status)) {
            return res.status(400).json({ error: 'Status must be "active" or "inactive"' });
        }
        const company = await prisma.company.update({
            where: { id: req.params.id },
            data: { status },
        });
        res.json(company);
    } catch (err) {
        if (err.code === 'P2025') return res.status(404).json({ error: 'Company not found' });
        console.error('[Company] updateCompanyStatus error:', err);
        res.status(500).json({ error: 'Failed to update company status' });
    }
};

// POST /api/companies/:id/documents
const uploadDocument = async (req, res) => {
    try {
        const { type, name, expiryDate } = req.body;
        if (!type || !['msa', 'compliance', 'insurance'].includes(type)) {
            return res.status(400).json({ error: 'Valid document type is required' });
        }
        if (!req.file) return res.status(400).json({ error: 'File is required' });

        const company = await prisma.company.findUnique({ where: { id: req.params.id } });
        if (!company) return res.status(404).json({ error: 'Company not found' });

        // Calculate version
        const latestDoc = await prisma.companyDocument.findFirst({
            where: { companyId: req.params.id, type },
            orderBy: { version: 'desc' },
        });
        const nextVersion = latestDoc ? latestDoc.version + 1 : 1;

        const uploadRes = await uploadBufferAsRaw({
            buffer: req.file.buffer,
            folder: `ats/companies/${company.id}/${type}`,
            originalName: req.file.originalname,
            publicIdPrefix: type,
        });

        // Only once the new file is stored: a failed upload must not retire the current one.
        await prisma.companyDocument.updateMany({
            where: { companyId: req.params.id, type, status: 'active' },
            data: { status: 'superseded' },
        });

        const doc = await prisma.companyDocument.create({
            data: {
                companyId: req.params.id,
                type,
                name: name ? name.trim() : req.file.originalname,
                url: uploadRes.secure_url,
                version: nextVersion,
                status: 'active',
                expiryDate: expiryDate ? new Date(expiryDate) : null,
                uploadedById: req.user?.id || req.user?.userId || 'system',
            },
        });
        res.status(201).json(withFileUrl(doc));
    } catch (err) {
        console.error('[Company] uploadDocument error:', err);
        res.status(500).json({ error: 'Failed to upload document' });
    }
};

// DELETE /api/companies/:id/documents/:docId
const deleteDocument = async (req, res) => {
    try {
        const { count } = await prisma.companyDocument.deleteMany({ where: { id: req.params.docId, companyId: req.params.id } });
        if (count === 0) return res.status(404).json({ error: 'Document not found' });
        res.json({ message: 'Document deleted' });
    } catch (err) {
        console.error('[Company] deleteDocument error:', err);
        res.status(500).json({ error: 'Failed to delete document' });
    }
};

// Helper: Archival processor for SPOCs deactivated for more than 30 days
const processArchivalOfExpiredDeactivatedSpocs = async (companyId = null) => {
    try {
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const where = {
            isDeactivated: true,
            deactivatedAt: { lte: thirtyDaysAgo }
        };
        if (companyId) where.companyId = companyId;

        const expiredSpocs = await prisma.companySpoc.findMany({ where });

        for (const spoc of expiredSpocs) {
            await prisma.archivedCompanySpoc.create({
                data: {
                    originalId: spoc.id,
                    companyId: spoc.companyId,
                    groupId: spoc.groupId || null,
                    name: spoc.name,
                    email: spoc.email,
                    role: spoc.role || 'spoc',
                    roles: spoc.roles || '["spoc"]',
                    phone: spoc.phone || null,
                    alternatePhone: spoc.alternatePhone || null,
                    designation: spoc.designation || null,
                    password: spoc.password || null,
                    mustChangePassword: spoc.mustChangePassword,
                    deactivatedAt: spoc.deactivatedAt,
                    archivedAt: new Date(),
                    createdAt: spoc.createdAt,
                    updatedAt: spoc.updatedAt
                }
            });
            await prisma.companySpoc.delete({ where: { id: spoc.id } });
        }
    } catch (err) {
        console.error('[processArchivalOfExpiredDeactivatedSpocs] Error:', err);
    }
};

// GET /api/companies/:id/spocs
const listSpocs = async (req, res) => {
    try {
        // Move any SPOCs deactivated > 30 days ago to archival table
        await processArchivalOfExpiredDeactivatedSpocs(req.params.id);

        const where = { companyId: req.params.id };

        // Group isolation filter (strictly enforce logged-in user's assigned group first)
        const targetGroupId = req.user?.groupId || req.query?.groupId || null;
        if (targetGroupId) {
            where.groupId = targetGroupId;
        }

        const spocs = await prisma.companySpoc.findMany({
            where,
            include: { group: true },
            orderBy: { createdAt: 'asc' },
        });
        res.json(spocs.map(withoutPassword));
    } catch (err) {
        console.error('[Company] listSpocs error:', err);
        res.status(500).json({ error: 'Failed to fetch SPOCs' });
    }
};

const groupOfCompany = (groupId, companyId) => prisma.companyGroup.findFirst({ where: { id: String(groupId), companyId }, select: { id: true } });
const WRONG_GROUP = 'Please choose a group of this company.';

// POST /api/companies/:id/spocs
const createSpoc = async (req, res) => {
    try {
        const { name, email, phone, alternatePhone, designation, role, roles, groupId } = req.body;
        if (!name || !email) return res.status(400).json({ error: 'Name and email are required' });

        const company = await prisma.company.findUnique({ where: { id: req.params.id } });
        if (!company) return res.status(404).json({ error: 'Company not found' });

        const normalizedEmail = email.toLowerCase().trim();

        // Multi-role handling
        let rolesList = Array.isArray(roles) && roles.length > 0 ? roles : (role ? [role] : ['spoc']);
        rolesList = rolesList.filter(r => COMPANY_PORTAL_ROLES.includes(r));
        if (rolesList.length === 0) rolesList = ['spoc'];

        const primaryRole = rolesList[0];

        // Group assignment (Mandatory)
        let assignedGroupId = groupId || null;
        if (!assignedGroupId && req.user?.groupId) {
            assignedGroupId = req.user.groupId;
        }

        if (!assignedGroupId) {
            return res.status(400).json({ error: 'Assigned Group is required. Please create or select a group first.' });
        }
        if (req.user?.groupId && assignedGroupId !== req.user.groupId) return res.status(403).json({ error: OTHER_GROUP });
        if (!await groupOfCompany(assignedGroupId, req.params.id)) return res.status(400).json({ error: WRONG_GROUP });

        // Check if user already exists under this email in the company (to reuse credentials)
        const existingSpoc = await prisma.companySpoc.findFirst({
            where: {
                companyId: req.params.id,
                email: normalizedEmail,
                password: { not: null }
            },
            orderBy: { createdAt: 'asc' }
        });

        let hashedPassword = null;
        let tempPassword = null;
        let mustChangePassword = true;

        if (existingSpoc && existingSpoc.password) {
            // Reuse existing user's login credentials for multi-group access
            hashedPassword = existingSpoc.password;
            mustChangePassword = existingSpoc.mustChangePassword;
        } else {
            // Generate temp password for new user
            const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
            const rand = crypto.randomBytes(8);
            tempPassword = 'Tmp@' + Array.from(rand).map(b => chars[b % chars.length]).join('').slice(0, 6);
            hashedPassword = await bcrypt.hash(tempPassword, 10);
        }

        const spoc = await prisma.companySpoc.create({
            data: {
                companyId: req.params.id,
                groupId: assignedGroupId || undefined,
                name: name.trim(),
                email: normalizedEmail,
                role: primaryRole,
                roles: JSON.stringify(rolesList),
                phone: phone || null,
                alternatePhone: alternatePhone || null,
                designation: designation || null,
                password: hashedPassword,
                mustChangePassword: mustChangePassword
            },
            include: { group: true }
        });

        const { emailSent, mailError } = await mailOutcome('[Company] createSpoc', () => sendWelcomeStaffEmail({
            name: name.trim(),
            email: normalizedEmail,
            role: rolesList.join(', '),
            temporaryPassword: tempPassword || 'Use your existing account password',
            companyName: company.name,
            portalAccessCode: company.portalAccessCode,
            loginUrl: `${process.env.CLIENT_URL || 'http://localhost:5173'}/company-login/${company.portalAccessCode}`
        }));

        res.status(201).json({
            ...withoutPassword(spoc),
            temporaryPassword: tempPassword,
            passwordRevealExpiresAt: tempPassword ? new Date(Date.now() + 5 * 60 * 1000).toISOString() : null,
            isExistingUser: Boolean(existingSpoc),
            emailSent,
            mailError
        });
    } catch (err) {
        console.error('[Company] createSpoc error:', err);
        res.status(500).json({ error: 'Failed to create SPOC' });
    }
};

// PUT /api/companies/:id/spocs/:spocId
const updateSpoc = async (req, res) => {
    try {
        const { name, email, phone, alternatePhone, designation, role, roles, groupId, resetPassword } = req.body;
        const normalizedEmail = email ? email.toLowerCase().trim() : undefined;

        const existingSpoc = await findContact(req);
        if (!existingSpoc) return res.status(404).json({ error: 'SPOC not found' });

        let rolesList = undefined;
        let primaryRole = undefined;
        const requestedRoles = (Array.isArray(roles) && roles.length > 0 ? roles : [role]).filter((r) => COMPANY_PORTAL_ROLES.includes(r));
        if (requestedRoles.length > 0) {
            rolesList = requestedRoles;
            primaryRole = requestedRoles[0];
        }

        if (groupId !== undefined && !groupId) {
            return res.status(400).json({ error: 'Assigned Group is required.' });
        }
        if (groupId && req.user?.groupId && groupId !== req.user.groupId) return res.status(403).json({ error: OTHER_GROUP });
        if (groupId && !await groupOfCompany(groupId, req.params.id)) return res.status(400).json({ error: WRONG_GROUP });
        const emailChanges = Boolean(normalizedEmail) && normalizedEmail !== normalizeEmail(existingSpoc.email);
        if (((resetPassword || emailChanges) && await opensAnotherGroup(req, existingSpoc.email))
            || (emailChanges && await opensAnotherGroup(req, normalizedEmail))) {
            return res.status(403).json({ error: SHARED_LOGIN });
        }

        let updateData = {
            name: name ? name.trim() : undefined,
            email: normalizedEmail,
            role: primaryRole || undefined,
            roles: rolesList ? JSON.stringify(rolesList) : undefined,
            groupId: groupId || undefined,
            phone: phone !== undefined ? (phone || null) : undefined,
            alternatePhone: alternatePhone !== undefined ? (alternatePhone || null) : undefined,
            designation: designation !== undefined ? (designation || null) : undefined,
        };

        let tempPassword = null;

        if (resetPassword) {
            const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
            const rand = crypto.randomBytes(8);
            tempPassword = 'Tmp@' + Array.from(rand).map(b => chars[b % chars.length]).join('').slice(0, 6);
            updateData.password = await bcrypt.hash(tempPassword, 10);
            updateData.mustChangePassword = true;
        }

        const spoc = await prisma.companySpoc.update({
            where: { id: req.params.spocId },
            data: updateData,
            include: { group: true }
        });

        res.json({
            ...withoutPassword(spoc),
            temporaryPassword: tempPassword,
            passwordRevealExpiresAt: tempPassword ? new Date(Date.now() + 5 * 60 * 1000).toISOString() : null,
            // An edit sends nothing, so a new password has to be passed on by hand.
            emailSent: false,
            mailError: null
        });
    } catch (err) {
        console.error('[Company] updateSpoc error:', err);
        res.status(500).json({ error: 'Failed to update SPOC' });
    }
};

// POST /api/companies/:id/spocs/:spocId/resend-credentials
const resendSpocCredentials = async (req, res) => {
    try {
        const { id: companyId, spocId } = req.params;
        const company = await prisma.company.findUnique({ where: { id: companyId } });
        if (!company) return res.status(404).json({ error: 'Company not found' });

        const spoc = await findContact(req);

        if (!spoc) return res.status(404).json({ error: 'SPOC not found under this company' });
        if (await opensAnotherGroup(req, spoc.email)) return res.status(403).json({ error: SHARED_LOGIN });

        if (spoc.mustChangePassword === false) {
            return res.status(400).json({ error: 'User has already completed initial login and activated their account.' });
        }

        // Generate fresh temporary password
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
        const rand = crypto.randomBytes(8);
        const tempPassword = 'Tmp@' + Array.from(rand).map(b => chars[b % chars.length]).join('').slice(0, 6);
        const hashedPassword = await bcrypt.hash(tempPassword, 10);

        // Update all SPOC records for this email within the company
        await prisma.companySpoc.updateMany({
            where: { companyId: company.id, email: spoc.email },
            data: {
                password: hashedPassword,
                mustChangePassword: true
            }
        });

        const updatedSpoc = await prisma.companySpoc.findUnique({
            where: { id: spocId },
            include: { group: true }
        });

        // Some contacts also have a Staff row with a company role; keep its password the
        // same. An internal staff account with this email is a different login.
        await prisma.staff.updateMany({
            where: { email: spoc.email, companyId: company.id, role: { in: COMPANY_PORTAL_ROLES } },
            data: { password: hashedPassword, mustChangePassword: true }
        });

        // Send welcome email with credentials
        const { emailSent, mailError } = await mailOutcome('[Company] resendSpocCredentials', () => sendWelcomeStaffEmail({
            name: spoc.name,
            email: spoc.email,
            role: spoc.role || 'spoc',
            temporaryPassword: tempPassword,
            companyName: company?.name,
            portalAccessCode: company?.portalAccessCode,
            loginUrl: `${process.env.CLIENT_URL || 'http://localhost:5173'}/company-login/${company?.portalAccessCode || ''}`
        }));

        res.json({
            ...withoutPassword(updatedSpoc),
            temporaryPassword: tempPassword,
            passwordRevealExpiresAt: tempPassword ? new Date(Date.now() + 5 * 60 * 1000).toISOString() : null,
            emailSent,
            mailError,
            message: emailSent ? `Credentials email resent to ${spoc.email}` : `New password set for ${spoc.email}, but no email was sent.`
        });
    } catch (err) {
        console.error('[Company] resendSpocCredentials error:', err);
        res.status(500).json({ error: 'Failed to resend SPOC credentials' });
    }
};

// PATCH /api/companies/:id/spocs/:spocId/deactivate
const deactivateSpoc = async (req, res) => {
    try {
        const spoc = await findContact(req);
        if (!spoc) return res.status(404).json({ error: 'User not found' });

        const activeCount = await prisma.companySpoc.count({
            where: {
                companyId: req.params.id,
                isDeactivated: false,
                ...(spoc.groupId ? { groupId: spoc.groupId } : {})
            }
        });

        if (activeCount <= 1) {
            return res.status(400).json({
                error: spoc.groupId
                    ? 'Cannot deactivate the last active user of a group. Each group must have at least one active user.'
                    : 'Cannot deactivate the last active user of a company.'
            });
        }

        const updated = await prisma.companySpoc.update({
            where: { id: req.params.spocId },
            data: {
                isDeactivated: true,
                deactivatedAt: new Date()
            },
            include: { group: true }
        });

        res.json({
            ...withoutPassword(updated),
            message: 'User deactivated successfully. User can be reactivated within 30 days before archival.'
        });
    } catch (err) {
        console.error('[Company] deactivateSpoc error:', err);
        res.status(500).json({ error: 'Failed to deactivate user' });
    }
};

// PATCH /api/companies/:id/spocs/:spocId/activate
const activateSpoc = async (req, res) => {
    try {
        const spoc = await findContact(req);
        if (!spoc) return res.status(404).json({ error: 'User not found' });

        const updated = await prisma.companySpoc.update({
            where: { id: req.params.spocId },
            data: {
                isDeactivated: false,
                deactivatedAt: null
            },
            include: { group: true }
        });

        res.json({
            ...withoutPassword(updated),
            message: 'User reactivated successfully.'
        });
    } catch (err) {
        console.error('[Company] activateSpoc error:', err);
        res.status(500).json({ error: 'Failed to activate user' });
    }
};

// DELETE /api/companies/:id/spocs/:spocId (alias to deactivate)
const deleteSpoc = async (req, res) => {
    return deactivateSpoc(req, res);
};

module.exports = {
    listCompanies,
    createCompany,
    getCompany,
    listCompanyGroups,
    createCompanyGroup,
    updateCompany,
    updateCompanyStatus,
    uploadDocument,
    deleteDocument,
    listSpocs,
    createSpoc,
    updateSpoc,
    deleteSpoc,
    deactivateSpoc,
    activateSpoc,
    resendSpocCredentials,
};
