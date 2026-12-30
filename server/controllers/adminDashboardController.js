const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const prisma = require('../utils/prismaClient');
const { getResumeViewerUrl } = require('../utils/resumeViewerUrl');
const { canAccessApplicationAiReport, redactInterviewAssessment } = require('../utils/aiReportAccess');
const { sendWelcomeStaffEmail } = require('../services/emailService');
const { mailOutcome } = require('../utils/mailOutcome');
const { APPLICANT_LIST_SELECT, applicantListRow } = require('../utils/applicationListRow');
const { getAllocatedCompanyIds, getAllocatedCompanies } = require('../utils/staffCompanyHelper');

// Generates a human-readable temporary password: e.g. "Tmp@xK9mQ3"
function generateTempPassword() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
    const rand = crypto.randomBytes(8);
    return 'Tmp@' + Array.from(rand).map(b => chars[b % chars.length]).join('').slice(0, 6);
}

const COMPANY_PORTAL_ROLES = ['spoc', 'company_hr', 'company_admin', 'candidate'];
const DEFAULT_STAFF_ROLES = ['hr_admin', 'super_admin', 'employee', 'recruiter', 'recruitment_manager', 'bdm', 'hiring_manager', 'company_onboarder'];

async function isValidStaffRole(role) {
    if (!role || typeof role !== 'string') return false;
    if (COMPANY_PORTAL_ROLES.includes(role)) return false;
    if (DEFAULT_STAFF_ROLES.includes(role)) return true;
    const dbRole = await prisma.role.findUnique({ where: { key: role } });
    return Boolean(dbRole);
}

// ─── Shared: attach assignmentSummary to applications ───
async function enrichWithAssignmentSummary(applications) {
    const now = new Date();
    return Promise.all(applications.map(async (app) => {
        if (!app.interviewAssignmentId) return app;
        try {
            const assignment = await prisma.interviewAssignment.findUnique({
                where: { id: app.interviewAssignmentId },
                select: { status: true, settings: true, scheduledAt: true }
            });
            if (!assignment) return app;
            let settings = {};
            try { settings = JSON.parse(assignment.settings || '{}'); } catch { /* ignore */ }
            const completeBy = settings.completeBy || null;
            const isCompleted = assignment.status === 'COMPLETED';
            const expired = (!isCompleted && completeBy) ? new Date(completeBy) < now : false;
            return {
                ...app,
                assignmentSummary: { status: assignment.status, expired, completeBy, scheduledAt: assignment.scheduledAt, aiCompleted: isCompleted }
            };
        } catch { return app; }
    }));
}

const sanitizeStaffUser = (user) => {
    if (!user) return null;
    const { password, ...userData } = user;
    return userData;
};

// Returns the application-level where clause scoped to the requesting user.
//   null  -> no scope (hr_admin / super_admin see everything)
//   obj   -> scoped to allocated companies
const getScopedAppWhere = async (user) => {
    const allocatedIds = await getAllocatedCompanyIds(user);
    if (allocatedIds === null) return null;
    const isCompanyUser = Boolean(user?.companyId && ['spoc', 'company_hr', 'company_admin'].includes(user?.role));
    const jobWhere = { companyId: { in: allocatedIds } };
    if (user?.groupId) {
        jobWhere.OR = [
            { groupId: user.groupId },
            { group: { id: user.groupId } },
            { group: { groupId: user.groupId } }
        ];
    }
    if (isCompanyUser) {
        return {
            job: jobWhere,
            OR: [
                { clientSubmission: { isNot: null } },
                { pipelineStage: 'client_submission' }
            ]
        };
    }
    return { job: jobWhere };
};

// ─── Dashboard Stats ───
const getDashboardStats = async (req, res) => {
    try {
        const allocatedIds = await getAllocatedCompanyIds(req.user);
        const scopeWhere = await getScopedAppWhere(req.user);
        const appWhere = scopeWhere || {};

        const [
            totalApplicants,
            interviewAssigned,
            interviewCompleted,
            shortlisted,
            rejected,
            hired,
            selectedCandidates,
            recentApplications
        ] = await Promise.all([
            prisma.application.count({ where: appWhere }),
            prisma.application.count({ where: { status: 'interview_assigned',  ...appWhere } }),
            prisma.application.count({ where: { status: 'interview_completed', ...appWhere } }),
            prisma.application.count({ where: { status: 'shortlisted',         ...appWhere } }),
            prisma.application.count({ where: { status: 'rejected',            ...appWhere } }),
            prisma.application.count({ where: { status: 'hired',               ...appWhere } }),
            prisma.application.count({
                // AND, because a company user's scope has an OR of its own.
                where: {
                    AND: [appWhere, {
                        OR: [
                            { offerStatus: { in: ['selected_by_company', 'admin_confirmed'] } },
                            { status: 'hired' }
                        ]
                    }]
                }
            }),
            prisma.application.findMany({
                take: 10,
                orderBy: { createdAt: 'desc' },
                where: appWhere,
                select: APPLICANT_LIST_SELECT
            })
        ]);

        // Job counts scoped to allocated companies
        const jobWhere = {};
        if (allocatedIds !== null) {
            jobWhere.companyId = { in: allocatedIds };
            if (req.user?.groupId) {
                jobWhere.OR = [
                    { groupId: req.user.groupId },
                    { group: { id: req.user.groupId } },
                    { group: { groupId: req.user.groupId } }
                ];
            }
        }
        const openJobs = await prisma.job.count({ where: { ...jobWhere, status: 'published' } });
        const totalJobs = await prisma.job.count({ where: jobWhere });

        // One count per status that occurs, so the counts always add up to the applicants in scope.
        const { jobId } = req.query;
        const byStatus = await prisma.application.groupBy({
            by: ['status'],
            where: { ...appWhere, ...(jobId ? { jobId } : {}) },
            _count: { _all: true }
        });

        res.json({
            stats: {
                totalApplicants,
                interviewAssigned,
                interviewCompleted,
                shortlisted,
                rejected,
                hired,
                selectedCandidates,
                openJobs,
                totalJobs
            },
            pipeline: Object.fromEntries(byStatus.map((row) => [row.status, row._count._all])),
            recentApplications: (await enrichWithAssignmentSummary(recentApplications)).map(applicantListRow)
        });
    } catch (err) {
        console.error('[getDashboardStats] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Recent Activity Log ───
const getRecentActivity = async (req, res) => {
    try {
        const scopeWhere = getScopedAppWhere(req.user.userId, req.user.role, req.user.companyId);
        const isCompanyUser = Boolean(req.user?.companyId && ['spoc', 'company_hr', 'company_admin'].includes(req.user?.role));

        let activities = await prisma.activityLog.findMany({
            take: 100,
            orderBy: { createdAt: 'desc' },
            include: {
                application: {
                    select: {
                        id: true, status: true, pipelineStage: true,
                        candidate: { select: { name: true } },
                        job: { select: { title: true, id: true, companyId: true } }
                    }
                }
            }
        });

        const allocatedIds = await getAllocatedCompanyIds(req.user);
        if (allocatedIds !== null) {
            activities = activities.filter(a =>
                a.application?.job?.companyId && allocatedIds.includes(a.application.job.companyId)
            );
        }

        res.json(activities.slice(0, 30));
    } catch (err) {
        console.error('[getRecentActivity] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── All Interviews (for Interview Management page) ───
const getAllInterviews = async (req, res) => {
    try {
        const allocatedIds = await getAllocatedCompanyIds(req.user);

        const assignments = await prisma.interviewAssignment.findMany({
            orderBy: { createdAt: 'desc' },
            include: {
                interview: { select: { id: true, aiReport: true, createdAt: true } },
                recruiter: { select: { name: true } }
            }
        });

        const enriched = (await Promise.all(assignments.map(async (a) => {
            let application = null;
            if (a.applicationId) {
                application = await prisma.application.findUnique({
                    where: { interviewAssignmentId: a.id },
                    select: {
                        id: true, atsScore: true, status: true, pipelineStage: true, reviewerAssignments: true,
                        jobId: true, submittedById: true,
                        candidate: { select: { name: true, email: true } },
                        job: { select: { title: true, companyId: true } }
                    }
                });
            }
            const canAccessAiReport = !application || canAccessApplicationAiReport(req.user, application);
            return {
                ...a,
                interview: canAccessAiReport ? a.interview : redactInterviewAssessment(a.interview),
                canAccessAiReport,
                application
            };
        }))).filter(a => {
            if (allocatedIds !== null) {
                return a.application?.job?.companyId && allocatedIds.includes(a.application.job.companyId);
            }
            return true;
        });

        res.json(enriched);
    } catch (err) {
        console.error('[getAllInterviews] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Candidate Full Profile (for admin view) ───
const getCandidateProfile = async (req, res) => {
    try {
        const { userId } = req.params;

        const user = await prisma.candidate.findUnique({
            where: { id: userId },
            select: {
                id: true, name: true, email: true, phone: true,
                location: true, linkedIn: true, github: true,
                resumeUrl: true, resumeFileName: true, photoUrl: true, createdAt: true
            }
        });

        if (!user) return res.status(404).json({ error: 'Candidate not found' });

        // Staff also see internal jobs, which belong to no company (utils/jobAccess).
        const scope = await getScopedAppWhere(req.user);
        const visible = scope && !COMPANY_PORTAL_ROLES.includes(req.user.role) ? { OR: [scope, { job: { companyId: null } }] } : scope;
        const applications = await prisma.application.findMany({
            where: { ...visible, candidateId: userId },
            orderBy: { createdAt: 'desc' },
            include: {
                job: { select: { id: true, title: true, department: true, location: true } }
            }
        });

        if (scope && applications.length === 0) return res.status(404).json({ error: 'Candidate not found' });

        const interviewAssignmentIds = [...new Set(
            applications
                .map((application) => application.interviewAssignmentId)
                .filter(Boolean)
        )];

        let assignmentsById = new Map();
        if (interviewAssignmentIds.length > 0) {
            const assignments = await prisma.interviewAssignment.findMany({
                where: { id: { in: interviewAssignmentIds } },
                include: {
                    interview: {
                        select: {
                            id: true,
                            chatTranscript: true,
                            aiReport: true,
                            videoRounds: true
                        }
                    }
                }
            });

            assignmentsById = new Map(assignments.map((assignment) => [assignment.id, assignment]));
        }

        user.resumeViewerUrl = getResumeViewerUrl(user.resumeUrl);
        const decoratedApplications = applications.map((application) => {
            const assignment = application.interviewAssignmentId
                ? assignmentsById.get(application.interviewAssignmentId) || null
                : null;
            const canAccessAiReport = canAccessApplicationAiReport(req.user, application);
            return {
                ...application,
                interviewAssignment: assignment
                    ? {
                        ...assignment,
                        interview: canAccessAiReport ? assignment.interview : redactInterviewAssessment(assignment.interview),
                        canAccessAiReport
                    }
                    : null,
                resumeViewerUrl: getResumeViewerUrl(application.resumeUrl)
            };
        });

        res.json({ user, applications: decoratedApplications });
    } catch (err) {
        console.error('[getCandidateProfile] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const parseIds = (raw) => {
    if (!raw) return [];
    if (Array.isArray(raw)) return raw;
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
};

// ─── Staff Archival Processor (30-day window) ───
const processArchivalOfExpiredDeactivatedStaff = async () => {
    try {
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const expiredStaff = await prisma.staff.findMany({
            where: {
                isDeactivated: true,
                deactivatedAt: { lte: thirtyDaysAgo }
            }
        });

        for (const s of expiredStaff) {
            await prisma.archivedStaff.create({
                data: {
                    originalId: s.id,
                    email: s.email,
                    name: s.name,
                    role: s.role,
                    companyId: s.companyId,
                    companyName: s.companyName,
                    phone: s.phone,
                    location: s.location,
                    deactivatedAt: s.deactivatedAt,
                    archivedAt: new Date(),
                    createdAt: s.createdAt,
                    updatedAt: s.updatedAt
                }
            });
            await prisma.staff.delete({ where: { id: s.id } });
        }
    } catch (err) {
        console.error('[processArchivalOfExpiredDeactivatedStaff] Error:', err);
    }
};

// ─── Create Staff User ───
const createStaff = async (req, res) => {
    try {
        const email = req.body.email?.trim().toLowerCase();
        const name  = req.body.name?.trim();
        const role  = req.body.role;
        const phone = req.body.phone?.trim() || null;

        if (!email || !name) {
            return res.status(400).json({ error: 'Name and email are required' });
        }
        if (COMPANY_PORTAL_ROLES.includes(role)) {
            return res.status(400).json({ error: 'Company roles (Company Admin, Company HR, SPOC) cannot be assigned to staff members. Please manage company personnel under the Companies section.' });
        }
        const validRole = await isValidStaffRole(role);
        if (!validRole) {
            return res.status(400).json({ error: 'Invalid staff role' });
        }

        // Check email uniqueness across both tables
        const existingStaff = await prisma.staff.findUnique({ where: { email } });
        const existingCandidate = await prisma.candidate.findUnique({ where: { email } });
        if (existingStaff || existingCandidate) return res.status(400).json({ error: 'Email already in use' });

        // Multi-company allocation support
        const rawCompanyIds = req.body.companyIds || (req.body.companyId ? [req.body.companyId] : []);
        const companyIdArray = Array.isArray(rawCompanyIds) ? rawCompanyIds.filter(Boolean) : parseIds(rawCompanyIds);

        let allocatedCompanyName = null;
        let matchingCompanies = [];
        if (companyIdArray.length > 0) {
            matchingCompanies = await prisma.company.findMany({
                where: { id: { in: companyIdArray } },
                select: { id: true, name: true, portalAccessCode: true }
            });
            allocatedCompanyName = matchingCompanies.map(c => c.name).join(', ');
        }

        const tempPassword   = generateTempPassword();
        const hashedPassword = await bcrypt.hash(tempPassword, 10);

        const user = await prisma.staff.create({
            data: {
                email,
                password: hashedPassword,
                name,
                role,
                phone,
                companyId: matchingCompanies[0]?.id || null,
                companyIds: JSON.stringify(matchingCompanies.map(c => c.id)),
                companyName: allocatedCompanyName,
                mustChangePassword: true,
                isDeactivated: false
            },
            include: { company: true }
        });

        const { emailSent, mailError } = await mailOutcome('[createStaff]', () => sendWelcomeStaffEmail({
            name,
            email,
            role,
            temporaryPassword: tempPassword,
            companyName: allocatedCompanyName
        }));

        res.status(201).json({
            ...sanitizeStaffUser(user),
            companyIds: matchingCompanies.map(c => c.id),
            allocatedCompanies: matchingCompanies,
            temporaryPassword: tempPassword,
            passwordRevealExpiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
            emailSent,
            mailError
        });
    } catch (err) {
        console.error('[createStaff] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const listStaff = async (req, res) => {
    try {
        // Run archival cleanup for staff deactivated > 30 days
        await processArchivalOfExpiredDeactivatedStaff();

        const [staffUsers, allCompanies] = await Promise.all([
            prisma.staff.findMany({
                where: {
                    role: { notIn: ['spoc', 'company_hr', 'company_admin', 'candidate'] }
                },
                select: {
                    id: true,
                    name: true,
                    email: true,
                    role: true,
                    companyId: true,
                    companyName: true,
                    phone: true,
                    location: true,
                    mustChangePassword: true,
                    isDeactivated: true,
                    deactivatedAt: true,
                    createdAt: true,
                    company: {
                        select: { id: true, name: true, portalAccessCode: true }
                    }
                },
                orderBy: [
                    { createdAt: 'desc' }
                ]
            }),
            prisma.company.findMany({
                select: { id: true, name: true, portalAccessCode: true }
            })
        ]);

        const companyMap = new Map(allCompanies.map(c => [c.id, c]));
        const companyNameMap = new Map(allCompanies.map(c => [c.name.toLowerCase().trim(), c]));

        const decoratedStaff = staffUsers.map(s => {
            const allocatedCompanies = [];
            if (s.companyName) {
                const names = s.companyName.split(',').map(n => n.trim().toLowerCase()).filter(Boolean);
                for (const name of names) {
                    const found = companyNameMap.get(name);
                    if (found && !allocatedCompanies.some(ac => ac.id === found.id)) {
                        allocatedCompanies.push(found);
                    }
                }
            }
            if (allocatedCompanies.length === 0 && s.companyId) {
                const found = companyMap.get(s.companyId) || s.company;
                if (found && !allocatedCompanies.some(ac => ac.id === found.id)) {
                    allocatedCompanies.push(found);
                }
            }

            return {
                ...s,
                companyIds: allocatedCompanies.map(c => c.id),
                allocatedCompanies
            };
        });

        res.json(decoratedStaff);
    } catch (err) {
        console.error('[listStaff] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const updateStaff = async (req, res) => {
    try {
        const { userId } = req.params;
        const existingUser = await prisma.staff.findUnique({ where: { id: userId } });

        if (!existingUser || COMPANY_PORTAL_ROLES.includes(existingUser.role)) {
            return res.status(404).json({ error: 'Staff member not found' });
        }

        const name = req.body.name?.trim();
        const email = req.body.email?.trim().toLowerCase();
        const password = req.body.password?.trim();
        const role = req.body.role;
        const phone = req.body.phone !== undefined ? (req.body.phone?.trim() || null) : existingUser.phone;

        if (!name || !email) {
            return res.status(400).json({ error: 'Name and email are required' });
        }

        if (COMPANY_PORTAL_ROLES.includes(role)) {
            return res.status(400).json({ error: 'Company roles (Company Admin, Company HR, SPOC) cannot be assigned to staff members. Please manage company personnel under the Companies section.' });
        }
        const validRole = await isValidStaffRole(role);
        if (!validRole) {
            return res.status(400).json({ error: 'Invalid staff role' });
        }

        if (email !== existingUser.email) {
            const existingStaff = await prisma.staff.findUnique({ where: { email } });
            const existingCandidate = await prisma.candidate.findUnique({ where: { email } });
            if ((existingStaff && existingStaff.id !== userId) || existingCandidate) {
                return res.status(400).json({ error: 'Email already in use' });
            }
        }

        const data = {
            name,
            email,
            role,
            phone
        };

        if (req.body.companyIds !== undefined || req.body.companyId !== undefined) {
            const rawCompanyIds = req.body.companyIds !== undefined ? req.body.companyIds : (req.body.companyId ? [req.body.companyId] : []);
            const companyIdArray = Array.isArray(rawCompanyIds) ? rawCompanyIds.filter(Boolean) : parseIds(rawCompanyIds);

            let allocatedCompanyName = null;
            let matchingCompanies = [];
            if (companyIdArray.length > 0) {
                matchingCompanies = await prisma.company.findMany({
                    where: { id: { in: companyIdArray } },
                    select: { id: true, name: true, portalAccessCode: true }
                });
                allocatedCompanyName = matchingCompanies.map(c => c.name).join(', ');
            }

            data.companyId = matchingCompanies[0]?.id || null;
            data.companyIds = JSON.stringify(matchingCompanies.map(c => c.id));
            data.companyName = allocatedCompanyName;
        }

        if (password) {
            data.password = await bcrypt.hash(password, 10);
        }

        const updatedUser = await prisma.staff.update({
            where: { id: userId },
            data,
            include: { company: true }
        });

        res.json(sanitizeStaffUser(updatedUser));
    } catch (err) {
        console.error('[updateStaff] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const deactivateStaff = async (req, res) => {
    try {
        const { userId } = req.params;
        const existingUser = await prisma.staff.findUnique({ where: { id: userId } });

        if (!existingUser) {
            return res.status(404).json({ error: 'Staff member not found' });
        }

        if (existingUser.id === req.user?.userId) {
            return res.status(400).json({ error: 'You cannot deactivate your own account.' });
        }

        if (existingUser.role === 'super_admin') {
            const activeSuperAdminCount = await prisma.staff.count({
                where: { role: 'super_admin', isDeactivated: false }
            });
            if (activeSuperAdminCount <= 1) {
                return res.status(400).json({ error: 'Cannot deactivate the last active Super Admin.' });
            }
        }

        const updatedUser = await prisma.staff.update({
            where: { id: userId },
            data: {
                isDeactivated: true,
                deactivatedAt: new Date()
            },
            include: { company: true }
        });

        res.json({
            ...sanitizeStaffUser(updatedUser),
            message: 'Staff member deactivated successfully. Account can be reactivated within 30 days before permanent archival.'
        });
    } catch (err) {
        console.error('[deactivateStaff] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const activateStaff = async (req, res) => {
    try {
        const { userId } = req.params;
        const existingUser = await prisma.staff.findUnique({ where: { id: userId } });

        if (!existingUser) {
            return res.status(404).json({ error: 'Staff member not found' });
        }

        const updatedUser = await prisma.staff.update({
            where: { id: userId },
            data: {
                isDeactivated: false,
                deactivatedAt: null
            },
            include: { company: true }
        });

        res.json({
            ...sanitizeStaffUser(updatedUser),
            message: 'Staff member reactivated successfully.'
        });
    } catch (err) {
        console.error('[activateStaff] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const resendStaffWelcomeEmail = async (req, res) => {
    try {
        const { userId } = req.params;
        const user = await prisma.staff.findUnique({ where: { id: userId }, include: { company: true } });

        if (!user || !(await isValidStaffRole(user.role))) {
            return res.status(404).json({ error: 'Staff member not found' });
        }

        const tempPassword = generateTempPassword();
        const hashedPassword = await bcrypt.hash(tempPassword, 10);
        const updatedUser = await prisma.staff.update({
            where: { id: userId },
            data: { password: hashedPassword, mustChangePassword: true },
            include: { company: true }
        });

        const { emailSent, mailError } = await mailOutcome('[resendStaffWelcomeEmail]', () => sendWelcomeStaffEmail({
            name: updatedUser.name,
            email: updatedUser.email,
            role: updatedUser.role,
            temporaryPassword: tempPassword,
            companyName: updatedUser.company?.name || updatedUser.companyName
        }));

        res.json({
            ...sanitizeStaffUser(updatedUser),
            temporaryPassword: tempPassword,
            passwordRevealExpiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
            emailSent,
            mailError
        });
    } catch (err) {
        console.error('[resendStaffWelcomeEmail] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Analytics: Revenue / Company Activity / Interview Funnel ───
const getAnalytics = async (req, res) => {
    try {
        const allocatedIds = await getAllocatedCompanyIds(req.user);
        const scopeWhere = await getScopedAppWhere(req.user);
        const appWhere = scopeWhere || {};

        const companyWhere = { status: 'active' };
        if (allocatedIds !== null) {
            companyWhere.id = { in: allocatedIds };
        }
        const workOrderWhere = allocatedIds !== null ? { companyId: { in: allocatedIds } } : {};

        const [
            workOrderStats,
            interviewFunnel,
            companies
        ] = await Promise.all([
            prisma.workOrder.groupBy({ by: ['status'], where: workOrderWhere, _count: { _all: true } }),
            Promise.all([
                prisma.application.count({ where: { status: 'interview_assigned',  ...appWhere } }),
                prisma.application.count({ where: { status: 'interview_completed', ...appWhere } }),
                prisma.application.count({ where: { status: 'shortlisted',         ...appWhere } }),
                prisma.application.count({ where: { status: 'hired',               ...appWhere } }),
            ]),
            prisma.company.findMany({
                where: companyWhere,
                select: {
                    id: true,
                    name: true,
                    _count: { select: { jobs: true } },
                    jobs: {
                        select: {
                            status: true,
                            _count: { select: { applications: true } }
                        }
                    }
                }
            }),
        ]);

        const workOrders = {
            draft: 0, sent: 0, signed: 0, active: 0
        };
        for (const g of workOrderStats) {
            workOrders[g.status] = g._count._all;
        }

        const [assigned, completed, shortlisted, hired] = interviewFunnel;
        // Each count is of where people stand now, so whoever moved on has left the earlier count:
        // a rate adds them back, or it could pass 100%.
        const percentOf = (part, whole) => (whole > 0 ? Math.round((part / whole) * 100) : 0);
        const passed = shortlisted + hired;
        const aiPassRate = percentOf(passed, completed + passed);
        const hireRate = percentOf(hired, passed);

        const companyBreakdown = companies.map(c => ({
            id: c.id,
            name: c.name,
            totalJobs: c._count.jobs,
            openJobs: c.jobs.filter(j => j.status === 'published').length,
            totalApplications: c.jobs.reduce((sum, j) => sum + j._count.applications, 0),
        }));

        res.json({
            workOrders,
            interviewFunnel: { assigned, completed, shortlisted, hired, aiPassRate, hireRate },
            companyBreakdown,
        });
    } catch (err) {
        console.error('[getAnalytics] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

module.exports = {
    getDashboardStats,
    getRecentActivity,
    getAllInterviews,
    getCandidateProfile,
    createStaff,
    listStaff,
    updateStaff,
    deactivateStaff,
    activateStaff,
    resendStaffWelcomeEmail,
    getAnalytics
};
