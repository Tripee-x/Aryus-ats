
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { OAuth2Client } = require('google-auth-library');

const prisma = require('../utils/prismaClient');
const emailService = require('../services/emailService');
const { getAllocatedCompanyIds, getAllocatedCompanies } = require('../utils/staffCompanyHelper');
const { contactsByEmail, ownAccounts } = require('../utils/companyAccounts');
const getJwtSecret = () => process.env.JWT_SECRET || 'secret';
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const googleClient = GOOGLE_CLIENT_ID ? new OAuth2Client(GOOGLE_CLIENT_ID) : null;

const issueAuthResponse = (user, portal) => {
    if (!['candidate', 'staff', 'client'].includes(portal)) {
        throw new Error('issueAuthResponse requires a portal: candidate, staff or client.');
    }
    const jwtSecret = getJwtSecret();
    if (!jwtSecret) {
        throw new Error('FATAL ERROR: JWT_SECRET is not defined.');
    }
    const parseCompanyIds = (val) => {
        if (!val) return [];
        if (Array.isArray(val)) return val;
        try {
            const p = JSON.parse(val);
            return Array.isArray(p) ? p : [];
        } catch {
            return [];
        }
    };

    const companyIdsList = parseCompanyIds(user.companyIds);
    if (user.companyId && !companyIdsList.includes(user.companyId)) {
        companyIdsList.push(user.companyId);
    }

    // A Candidate row has no role column; without one here a signed-in candidate failed
    // every check for the role 'candidate' (their video room, erasing their own data).
    const role = user.role || (portal === 'candidate' ? 'candidate' : undefined);
    const roles = user.roles || [role];

    const token = jwt.sign({
        userId: user.id,
        portal,
        name: user.name,
        email: user.email,
        role,
        roles,
        companyId: user.companyId || (companyIdsList[0] || null),
        companyIds: companyIdsList,
        groupId: user.groupId || null
    }, jwtSecret, { expiresIn: '24h' });

    return {
        token,
        user: {
            id: user.id,
            email: user.email,
            name: user.name,
            role,
            roles,
            companyId: user.companyId || (companyIdsList[0] || null),
            companyIds: companyIdsList,
            companyName: user.companyName || null,
            allocatedCompanies: user.allocatedCompanies || [],
            groupId: user.groupId || null,
            groupName: user.groupName || null,
            groupIdCode: user.groupIdCode || null,
            mustChangePassword: user.mustChangePassword || false
        }
    };
};

const register = async (req, res) => {
    const { email, password, name } = req.body;
    try {
        const normalizedEmail = String(email || '').trim().toLowerCase();
        
        // Prevent duplicate emails across both tables
        const existingStaff = await prisma.staff.findUnique({ where: { email: normalizedEmail } });
        if (existingStaff) {
            return res.status(400).json({ error: "An account already exists with this email address." });
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        const user = await prisma.candidate.create({
            data: {
                email: normalizedEmail,
                password: hashedPassword,
                name
            }
        });

        res.json(issueAuthResponse(user, 'candidate'));
    } catch (err) {
        console.error(err);
        res.status(400).json({ error: "User already exists or invalid data" });
    }
};

const COMPANY_PORTAL_ROLES = ['spoc', 'company_hr', 'company_admin'];
const DEFAULT_STAFF_ROLES = ['super_admin', 'hr_admin', 'recruitment_manager', 'recruiter', 'employee', 'bdm', 'hiring_manager', 'company_onboarder', ...COMPANY_PORTAL_ROLES];

async function isRecognizedStaffRole(role) {
    if (!role || role === 'candidate') return false;
    if (DEFAULT_STAFF_ROLES.includes(role)) return true;
    try {
        const dbRole = await prisma.role.findUnique({ where: { key: role } });
        return Boolean(dbRole);
    } catch {
        return true;
    }
}

// ─── Sessions ─────────────────────────────────────────────────────────────────
// What a successful login answers. The caller has already established who the user is:
// by password below, or as a fixed demo account in routes/demoRoutes.js.
const candidateSession = (user) => issueAuthResponse(user, 'candidate');

const staffSession = async (user) => {
    const allocatedCompanies = await getAllocatedCompanies(user);
    const allocatedCompanyIds = await getAllocatedCompanyIds(user);

    const enrichedUser = {
        ...user,
        companyIds: allocatedCompanyIds || [],
        companyName: user.company?.name || user.companyName || allocatedCompanies.map(c => c.name).join(', ') || null,
        allocatedCompanies
    };

    // Company-side roles live in the Staff table but belong to the client portal.
    return issueAuthResponse(enrichedUser, COMPANY_PORTAL_ROLES.includes(user.role) ? 'client' : 'staff');
};

// ─── Candidate login ──────────────────────────────────────────────────────────
// Candidate table only. Staff use /auth/staff-login and company users use
// /auth/company-spoc-login; there is no fallback across portals.
const login = async (req, res) => {
    const { email, password } = req.body;
    try {
        const normalizedEmail = String(email || '').trim().toLowerCase();
        const user = await prisma.candidate.findUnique({ where: { email: normalizedEmail } });

        if (!user) {
            const staff = await prisma.staff.findUnique({ where: { email: normalizedEmail }, select: { id: true } });
            if (staff) {
                return res.status(403).json({ error: 'This is a staff account. Please use the Staff login.' });
            }
            return res.status(400).json({ error: 'No candidate account found with this email.' });
        }

        const valid = await bcrypt.compare(password, user.password);
        if (!valid) return res.status(400).json({ error: 'Incorrect password.' });

        res.json(candidateSession(user));
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
};

// ─── Staff login ──────────────────────────────────────────────────────────────
const staffLogin = async (req, res) => {
    const { email, password } = req.body;
    try {
        const normalizedEmail = String(email || '').trim().toLowerCase();
        const user = await prisma.staff.findUnique({
            where: { email: normalizedEmail },
            include: { company: true }
        });
        if (!user || !(await isRecognizedStaffRole(user.role))) {
            return res.status(400).json({ error: 'No staff account found with this email.' });
        }

        if (user.isDeactivated) {
            return res.status(403).json({
                error: 'Your account has been deactivated. Please contact an administrator to reactivate your account within 30 days.'
            });
        }

        const valid = await bcrypt.compare(password, user.password);
        if (!valid) return res.status(400).json({ error: 'Incorrect password.' });

        res.json(await staffSession(user));
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
};

const googleLogin = async (req, res) => {
    try {
        if (!googleClient) {
            return res.status(500).json({ error: 'Google authentication is not configured on the server.' });
        }

        const credential = String(req.body?.credential || '').trim();
        if (!credential) {
            return res.status(400).json({ error: 'Google credential is required.' });
        }

        const ticket = await googleClient.verifyIdToken({
            idToken: credential,
            audience: GOOGLE_CLIENT_ID
        });
        const payload = ticket.getPayload();

        if (!payload?.email || !payload.email_verified) {
            return res.status(400).json({ error: 'Google could not verify this email address.' });
        }

        const email = payload.email.trim().toLowerCase();
        
        // Prevent duplicate emails across both tables
        const existingStaff = await prisma.staff.findUnique({ where: { email } });
        if (existingStaff) {
            return res.status(400).json({ error: 'This email is registered as staff and cannot use candidate Google login.' });
        }

        let user = await prisma.candidate.findUnique({ where: { email } });

        if (!user) {
            const generatedPassword = crypto.randomBytes(32).toString('hex');
            const hashedPassword = await bcrypt.hash(generatedPassword, 10);
            user = await prisma.candidate.create({
                data: {
                    email,
                    password: hashedPassword,
                    name: payload.name || email.split('@')[0]
                }
            });
        } else if (!user.name && payload.name) {
            user = await prisma.candidate.update({
                where: { id: user.id },
                data: { name: payload.name }
            });
        }

        res.json(issueAuthResponse(user, 'candidate'));
    } catch (err) {
        console.error('[googleLogin] Error:', err);
        res.status(401).json({ error: 'Google authentication failed.' });
    }
};

// ─── First-login password change ─────────────────────────────────────────────
// User must be authenticated. After success the token is NOT renewed — the
// client must log out and re-login so the new session is clean.
const changePassword = async (req, res) => {
    try {
        const { newPassword } = req.body;
        if (!newPassword || newPassword.length < 6) {
            return res.status(400).json({ error: 'New password must be at least 6 characters.' });
        }

        const targetId = req.user?.id || req.user?.userId;
        const isCompanyUser = !['super_admin', 'hr_admin', 'recruitment_manager', 'recruiter', 'employee', 'bdm', 'hiring_manager'].includes(req.user?.role) && (Boolean(req.user?.companyId) || ['spoc', 'company_hr', 'company_admin'].includes(req.user?.role));
        const isStaff = req.user?.role && req.user?.role !== 'candidate';
        let user;
        let userType = 'candidate';

        if (isCompanyUser) {
            user = await prisma.companySpoc.findUnique({ where: { id: targetId } });
            if (user) userType = 'companySpoc';
        }

        if (!user && isStaff) {
            user = await prisma.staff.findUnique({ where: { id: targetId } });
            if (user) userType = 'staff';
        }

        if (!user) {
            user = await prisma.candidate.findUnique({ where: { id: targetId } });
            if (user) userType = 'candidate';
        }

        if (!user) return res.status(404).json({ error: 'User not found.' });

        // Prevent reusing the old (temporary) password
        const passwordToTest = user.password;

        if (passwordToTest) {
            const isSame = await bcrypt.compare(newPassword, passwordToTest);
            if (isSame) {
                return res.status(400).json({ error: 'New password must be different from your temporary password.' });
            }
        }

        const hashed = await bcrypt.hash(newPassword, 10);

        if (userType === 'companySpoc') {
            await prisma.companySpoc.updateMany({
                where: { id: { in: (await contactsByEmail(user.companyId, user.email)).map((contact) => contact.id) } },
                data:  { password: hashed, mustChangePassword: false }
            });
        } else if (userType === 'staff') {
            await prisma.staff.update({
                where: { id: user.id },
                data:  { password: hashed, mustChangePassword: false }
            });
        } else {
            await prisma.candidate.update({
                where: { id: user.id },
                data:  { password: hashed }
            });
        }

        res.json({ success: true, message: 'Password changed. Please log in again with your new password.' });
    } catch (err) {
        console.error('[changePassword] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// Helper to look up an active company strictly by exact full portalAccessCode
const findActiveCompanyByCode = async (rawCode) => {
    const code = String(rawCode || '').trim();
    if (!code) return null;

    // Strict exact match on portalAccessCode only (case-insensitive)
    const company = await prisma.company.findFirst({
        where: {
            portalAccessCode: { equals: code, mode: 'insensitive' },
            status: 'active'
        }
    });
    return company;
};

// ─── Verify Company Portal Access Code ───────────────────────────────────────
const verifyCompanyAccessCode = async (req, res) => {
    try {
        const accessCode = String(req.body?.accessCode || '').trim();
        if (!accessCode) {
            return res.status(400).json({ error: 'Company portal access code is required.' });
        }

        const company = await findActiveCompanyByCode(accessCode);

        if (!company) {
            return res.status(404).json({ error: 'Invalid or inactive company portal access code.' });
        }

        res.json({
            valid: true,
            companyId: company.id,
            companyName: company.name,
            portalAccessCode: company.portalAccessCode,
            logoUrl: company.logoUrl
        });
    } catch (err) {
        console.error('[verifyCompanyAccessCode] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Dedicated Company SPOC Login ─────────────────────────────────────────────
const rolesListOf = (spoc) => {
    if (spoc.roles) {
        try {
            const parsed = JSON.parse(spoc.roles);
            if (Array.isArray(parsed) && parsed.length > 0) return parsed;
        } catch { /* fall back to the single role */ }
    }
    return [spoc.role || 'spoc'];
};

// Older rows hold the group's code instead of its id, so the relation finds nothing.
const withGroups = async (spocs) => {
    const codes = spocs.filter((s) => !s.group && s.groupId).map((s) => s.groupId);
    const groups = codes.length > 0 ? await prisma.companyGroup.findMany({
        where: { OR: [{ id: { in: codes } }, { groupId: { in: codes } }] }
    }) : [];
    return spocs.map((spoc) => {
        const group = spoc.group || groups.find((g) => g.id === spoc.groupId || g.groupId === spoc.groupId);
        const code = spoc.groupId && !spoc.groupId.includes('-') ? spoc.groupId : null;
        return { ...spoc, groupName: group?.groupName || code, groupIdCode: group?.groupId || code };
    });
};

const accountEntry = (spoc, currentId) => ({
    spocId: spoc.id,
    groupId: spoc.groupId || null,
    groupName: spoc.groupName || spoc.groupIdCode || 'Company Account',
    groupIdCode: spoc.groupIdCode || '',
    companyName: spoc.company?.name || '',
    name: spoc.name,
    email: spoc.email,
    designation: spoc.designation || '',
    role: spoc.role || 'spoc',
    roles: rolesListOf(spoc),
    isCurrent: spoc.id === currentId
});

// The session for one contact, with the accounts the same person can switch to.
const companySession = (spoc, accounts) => {
    const hasMultipleAccounts = accounts.length > 1;
    const authPayload = issueAuthResponse({
        id: spoc.id,
        email: spoc.email,
        name: spoc.name,
        role: spoc.role || 'spoc',
        roles: rolesListOf(spoc),
        groupId: spoc.groupId || null,
        groupName: spoc.groupName,
        groupIdCode: spoc.groupIdCode,
        companyId: spoc.companyId,
        companyName: spoc.company?.name || null,
        mustChangePassword: spoc.mustChangePassword
    }, 'client');
    return {
        ...authPayload,
        user: { ...authPayload.user, hasMultipleAccounts },
        accounts: accounts.map((account) => accountEntry(account, spoc.id))
    };
};

const companySpocLogin = async (req, res) => {
    try {
        const accessCode = String(req.body?.accessCode || '').trim();
        const email = String(req.body?.email || '').trim().toLowerCase();
        const password = String(req.body?.password || '');
        const targetSpocId = String(req.body?.spocId || '').trim();

        if (!accessCode || !email || !password) {
            return res.status(400).json({ error: 'Access code, email, and password are required.' });
        }

        // Find company by access code or name
        const company = await findActiveCompanyByCode(accessCode);

        if (!company) {
            return res.status(404).json({ error: 'Invalid or inactive company portal access code.' });
        }

        const allSpocs = await contactsByEmail(company.id, email);
        if (allSpocs.length === 0) {
            return res.status(400).json({ error: `No account registered for ${company.name} with this email.` });
        }

        const activeSpocs = await withGroups(allSpocs.filter(s => !s.isDeactivated));
        if (activeSpocs.length === 0) {
            return res.status(403).json({ error: 'This account has been deactivated. Please contact your company administrator to reactivate your account.' });
        }

        // The password has to be the one of the account being opened.
        const opened = [];
        for (const spoc of activeSpocs) {
            if (targetSpocId && spoc.id !== targetSpocId) continue;
            if (spoc.password && await bcrypt.compare(password, spoc.password)) opened.push(spoc);
        }

        if (opened.length === 0) {
            return res.status(400).json({ error: 'Incorrect password.' });
        }

        if (opened.length > 1) {
            return res.json({
                multipleAccounts: true,
                message: 'Multiple group accounts found for this email. Please select an account to proceed.',
                accounts: opened.map((spoc) => accountEntry(spoc))
            });
        }

        res.json({
            ...companySession(opened[0], activeSpocs),
            company: {
                id: company.id,
                name: company.name,
                portalAccessCode: company.portalAccessCode
            }
        });
    } catch (err) {
        console.error('[companySpocLogin] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Get all accounts for logged in SPOC/company user ───────────────────────
const getMyAccounts = async (req, res) => {
    try {
        const userId = req.user?.userId || req.user?.id;
        const accounts = await withGroups(await ownAccounts(userId));
        res.json({ accounts: accounts.map((spoc) => accountEntry(spoc, userId)) });
    } catch (err) {
        console.error('[getMyAccounts] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Switch Company Account ───
const switchAccount = async (req, res) => {
    try {
        const { targetSpocId } = req.body;
        if (!targetSpocId) {
            return res.status(400).json({ error: 'Target account ID is required.' });
        }

        // One answer for every account that is not the caller's, existing or not.
        const accounts = await withGroups(await ownAccounts(req.user?.userId || req.user?.id));
        const target = accounts.find((spoc) => spoc.id === targetSpocId);
        if (!target) {
            return res.status(404).json({ error: 'Selected account not found or deactivated.' });
        }

        res.json(companySession(target, accounts));
    } catch (err) {
        console.error('[switchAccount] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Forgot Password ────────────────────────────────────────────────────────
// Answers before looking anything up: neither the text nor the time tells whether the
// address belongs to a candidate, a staff member, a company contact or nobody.
const forgotPassword = async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email) {
        return res.status(400).json({ error: 'Please enter your email address.' });
    }
    res.json({ message: 'If an account with that email exists, a password reset link has been sent.' });
    try {
        await sendResetLink(email);
    } catch (err) {
        console.error('[forgotPassword] Error:', err);
    }
};

const sendResetLink = async (email) => {
    let userType = 'candidate';
    let user = await prisma.candidate.findUnique({ where: { email } });
    if (!user) {
        userType = 'staff';
        user = await prisma.staff.findUnique({ where: { email } });
    }
    if (!user) {
        userType = 'companySpoc';
        user = await prisma.companySpoc.findFirst({ where: { email } });
    }
    if (!user) return;

    // Valid for an hour, and only until the password changes.
    const pwdVersion = user.password ? user.password.slice(-12) : '';
    const resetToken = jwt.sign(
        { userId: user.id, email: user.email, userType, pwdVersion, type: 'password_reset' },
        getJwtSecret(),
        { expiresIn: '1h' }
    );
    const clientUrl = process.env.CLIENT_URL || 'http://localhost:5173';
    const resetUrl = `${clientUrl}/reset-password?token=${resetToken}&email=${encodeURIComponent(user.email)}`;
    await emailService.sendPasswordResetEmail(user.name || user.email, user.email, resetUrl);
};

// ─── Validate Reset Token ───────────────────────────────────────────────────
const validateResetToken = async (req, res) => {
    try {
        const { token } = req.body;
        if (!token) return res.status(400).json({ valid: false, error: 'Token missing.' });

        let decoded;
        try {
            decoded = jwt.verify(token, getJwtSecret());
        } catch (err) {
            return res.status(400).json({
                valid: false,
                expired: true,
                error: 'Password reset link is invalid or has expired. Please request a new link.'
            });
        }

        if (decoded.type !== 'password_reset') {
            return res.status(400).json({ valid: false, error: 'Invalid token type.' });
        }

        const { userId, email, userType, pwdVersion } = decoded;
        let user;
        if (userType === 'candidate') {
            user = await prisma.candidate.findUnique({ where: { id: userId } });
        } else if (userType === 'staff') {
            user = await prisma.staff.findUnique({ where: { id: userId } });
        } else if (userType === 'companySpoc') {
            user = await prisma.companySpoc.findFirst({ where: { email } });
        }

        if (!user) {
            return res.status(400).json({ valid: false, error: 'User account not found.' });
        }

        // Check if password was already changed (one-time link check)
        const currentVersion = user.password ? user.password.slice(-12) : '';
        if (pwdVersion && currentVersion !== pwdVersion) {
            return res.status(400).json({
                valid: false,
                alreadyUsed: true,
                error: 'You have already reset your password using this link. Please log in with your new password.'
            });
        }

        res.json({ valid: true, email: user.email });
    } catch (err) {
        console.error('[validateResetToken] Error:', err);
        res.status(500).json({ valid: false, error: err.message });
    }
};

// ─── Reset Password ─────────────────────────────────────────────────────────
const resetPassword = async (req, res) => {
    try {
        const { token, newPassword } = req.body;
        if (!token) {
            return res.status(400).json({ error: 'Invalid or missing reset token.' });
        }
        if (!newPassword || newPassword.length < 6) {
            return res.status(400).json({ error: 'New password must be at least 6 characters long.' });
        }

        let decoded;
        try {
            decoded = jwt.verify(token, getJwtSecret());
        } catch (err) {
            return res.status(400).json({ error: 'Password reset link is invalid or has expired. Please request a new link.' });
        }

        if (decoded.type !== 'password_reset') {
            return res.status(400).json({ error: 'Invalid token type.' });
        }

        const { userId, email, userType, pwdVersion } = decoded;
        let user;

        if (userType === 'candidate') {
            user = await prisma.candidate.findUnique({ where: { id: userId } });
        } else if (userType === 'staff') {
            user = await prisma.staff.findUnique({ where: { id: userId } });
        } else if (userType === 'companySpoc') {
            user = await prisma.companySpoc.findFirst({ where: { email } });
        }

        if (!user) {
            return res.status(404).json({ error: 'User account not found.' });
        }

        // 1. One-Time Link Check: Ensure password was not already changed
        const currentVersion = user.password ? user.password.slice(-12) : '';
        if (pwdVersion && currentVersion !== pwdVersion) {
            return res.status(400).json({
                alreadyUsed: true,
                error: 'You have already reset your password using this link. Please log in with your new password.'
            });
        }

        // 2. Prevent Reusing Same Password Check
        if (user.password) {
            const isSamePassword = await bcrypt.compare(newPassword, user.password);
            if (isSamePassword) {
                return res.status(400).json({
                    error: 'Your new password cannot be the same as your current password. Please enter a different password.'
                });
            }
        }

        const hashedPassword = await bcrypt.hash(newPassword, 10);

        if (userType === 'candidate') {
            await prisma.candidate.update({
                where: { id: user.id },
                data: { password: hashedPassword }
            });
        } else if (userType === 'staff') {
            await prisma.staff.update({
                where: { id: user.id },
                data: { password: hashedPassword, mustChangePassword: false }
            });
        } else if (userType === 'companySpoc') {
            await prisma.companySpoc.updateMany({
                where: { email: user.email },
                data: { password: hashedPassword, mustChangePassword: false }
            });
        }

        res.json({ message: 'Your password has been successfully reset. You can now log in with your new password.' });
    } catch (err) {
        console.error('[resetPassword] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const getPlatformStats = async (req, res) => {
    try {
        const startOfMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);

        const [activeJobs, inPipeline, placedThisMonth, totalPlaced] = await Promise.all([
            prisma.job.count({
                where: { status: { not: 'closed' } }
            }),
            prisma.application.count({
                where: {
                    status: { notIn: ['rejected'] }
                }
            }),
            prisma.application.count({
                where: {
                    OR: [
                        { status: 'hired' },
                        { offerStatus: 'accepted' },
                        { offerStatus: 'admin_confirmed' },
                        { pipelineStage: 'closing' }
                    ],
                    updatedAt: { gte: startOfMonth }
                }
            }),
            prisma.application.count({
                where: {
                    OR: [
                        { status: 'hired' },
                        { offerStatus: 'accepted' },
                        { offerStatus: 'admin_confirmed' },
                        { pipelineStage: 'closing' }
                    ]
                }
            })
        ]);

        res.json({
            activeJobs,
            inPipeline,
            placedThisMonth: placedThisMonth || totalPlaced || 0,
            totalPlaced
        });
    } catch (err) {
        console.error('[getPlatformStats] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

module.exports = {
    candidateSession,
    staffSession,
    register,
    login,
    staffLogin,
    googleLogin,
    changePassword,
    verifyCompanyAccessCode,
    companySpocLogin,
    getMyAccounts,
    switchAccount,
    forgotPassword,
    validateResetToken,
    resetPassword,
    getPlatformStats
};
