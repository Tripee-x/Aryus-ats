
const prisma = require('../utils/prismaClient');
const {
    syncJobCatalogOptions,
    uniqueSkillLabels,
    canonicalSkill
} = require('../utils/jobOptions');
const { validatePipelineConfig, ALL_PIPELINE_STAGES } = require('../utils/pipelineConfig');
const { generateMcqQuestions } = require('../services/groq');
const { sendJobCreatedSpocEmail } = require('../services/emailService');
const { getAllocatedCompanyIds } = require('../utils/staffCompanyHelper');
const { preservePool } = require('../utils/clientPoolJob');
const { isStaffUser, PUBLIC_JOB_SELECT, toPublicJob } = require('../utils/publicJob');
const { assertJobAccess } = require('../utils/jobAccess');
const { scanTextForProxies } = require('../services/compliance/proxyScanner');
const { experienceYears } = require('../utils/experienceYears');
const { isDemoError, sendDemoError } = require('../services/demo/config');
const { fitVideoRound } = require('../services/demo/videoRound');
const { companyInDescription } = require('../services/job/jdCompany');

// ─── Helper ───
const safeParseJSON = (str, fallback = []) => {
    if (!str) return fallback;
    try { return JSON.parse(str); } catch { return fallback; }
};

const parseNonNegativeInt = (value, fallback) => {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

const normalizeInterviewSettings = (settings = {}) => ({
    ...settings,
    mcqQuestions: parseNonNegativeInt(settings.mcqQuestions ?? settings.mcqCount, 0),
    chatQuestions: parseNonNegativeInt(settings.chatQuestions, 10),
    videoQuestions: parseNonNegativeInt(settings.videoQuestions, 5),
    difficulty: settings.difficulty || 'intermediate'
});

const validateAiRoundConfiguration = (pipelineConfig, settings) => {
    if (!pipelineConfig?.stages?.includes('ai_round')) return null;
    const totalQuestions = settings.mcqQuestions + settings.chatQuestions + settings.videoQuestions;
    if (totalQuestions > 0) return null;
    return 'AI Round is selected, but all AI question counts are 0. Add MCQ, chat, or video questions, or remove AI Round. AI Round will not happen without questions.';
};

// ─── Company Scoping Helper ───
const COMPANY_ROLES = ['spoc', 'company_hr', 'company_admin'];
const getUserRoles = (user) => {
    if (!user) return [];
    let roles = [];
    if (user.roles) {
        if (Array.isArray(user.roles)) roles = [...user.roles];
        else if (typeof user.roles === 'string') {
            try {
                const parsed = JSON.parse(user.roles);
                if (Array.isArray(parsed)) roles = parsed;
                else roles = [user.roles];
            } catch {
                roles = user.roles.split(',').map(r => r.trim());
            }
        }
    }
    if (user.role && !roles.includes(user.role)) roles.push(user.role);
    return roles;
};

const isCompanyPortalUser = (user) => {
    const roles = getUserRoles(user);
    const isStaff = roles.some(r => ['super_admin', 'hr_admin', 'recruitment_manager', 'recruiter', 'employee', 'bdm', 'hiring_manager'].includes(r));
    if (isStaff) return false;
    return roles.some(r => COMPANY_ROLES.includes(r));
};

const getCompanyIdFilter = (user) => {
    if (isCompanyPortalUser(user)) {
        return user?.companyId || null;
    }
    return null;
};

// ─── Create Job ───
const createJob = async (req, res) => {
    try {
        let {
            title, department, location, jobType, workMode, description,
            jdFileUrl, requiredSkills, preferredSkills,
            minExperience, maxExperience, salaryMin, salaryMax,
            joiningDate, industryType, numberOfOpenings, educationQualification,
            screeningQuestions, interviewQuestions, mcqQuestions, questionTaskAssigneeId,
            interviewSettings, companyId, groupId, spocId, screeningEngine
        } = req.body;

        // A JD publishing with a discriminatory line (age/gender/institution-tier/
        // employer-prestige gates) is caught here, at the point the recruiter actually
        // acts, not only later on the compiled rubric. Publishing is the only
        // status createJob guards; an ordinary draft carries no such gate.
        const jdWarnings = scanTextForProxies(description);
        if (req.body.status === 'published' && jdWarnings.length && !req.body.acknowledgedJdWarnings) {
            return res.status(409).json({
                error: 'This job description was flagged for discriminatory language. Acknowledge the findings to publish.',
                jdWarnings
            });
        }

        const isCompanyUser = isCompanyPortalUser(req.user);

        if (isCompanyUser) {
            companyId = req.user?.companyId || companyId;
            groupId = req.user?.groupId || groupId;
        }

        if (req.body.creationMode === 'client_pool') {
            // The pool holds candidates across companies, so only staff may start a job from it.
            if (isCompanyUser) return res.status(403).json({ error: 'Client pool jobs are not available for company accounts.' });
            companyId = null;
            groupId = null;
            spocId = null;
        }

        // Staff post only for companies they are allocated to (null = all).
        if (!isCompanyUser && companyId) {
            const allocatedIds = await getAllocatedCompanyIds(req.user);
            if (allocatedIds !== null && !allocatedIds.includes(companyId)) {
                return res.status(403).json({ error: 'Access denied: this job belongs to a company you are not allocated to.' });
            }
        }

        const sanitized = await syncJobCatalogOptions(prisma, {
            department,
            location,
            requiredSkills,
            preferredSkills
        });

        const validPipelineConfig = validatePipelineConfig(req.body.pipelineConfig);
        if (req.body.creationMode === 'client_pool') validPipelineConfig.recommendationPool = 'client_pool';
        const { settings: normalizedInterviewSettings, notice } = fitVideoRound(normalizeInterviewSettings(interviewSettings || {}));
        const aiConfigurationError = validateAiRoundConfiguration(validPipelineConfig, normalizedInterviewSettings);
        if (aiConfigurationError) return res.status(400).json({ error: aiConfigurationError });

        const isInternalStaff = !isCompanyUser;

        let resolvedGroupId = groupId || null;
        if (companyId && !resolvedGroupId) {
            const firstGroup = await prisma.companyGroup.findFirst({
                where: { companyId },
                orderBy: { counter: 'asc' }
            });
            if (firstGroup) resolvedGroupId = firstGroup.id;
        }

        const job = await prisma.job.create({
            data: {
                title,
                department: sanitized.department,
                location: sanitized.location,
                jobType: jobType || 'full_time',
                workMode: workMode || 'onsite',
                description,
                jdFileUrl: jdFileUrl || null,
                requiredSkills: JSON.stringify(sanitized.requiredSkills),
                preferredSkills: JSON.stringify(sanitized.preferredSkills),
                minExperience: experienceYears(minExperience),
                maxExperience: experienceYears(maxExperience),
                salaryMin: salaryMin ? parseInt(salaryMin) : null,
                salaryMax: salaryMax ? parseInt(salaryMax) : null,
                joiningDate: joiningDate || null,
                industryType: industryType || null,
                numberOfOpenings: numberOfOpenings ? parseInt(numberOfOpenings) : null,
                educationQualification: educationQualification || null,
                screeningQuestions: JSON.stringify(screeningQuestions || []),
                interviewQuestions: JSON.stringify(interviewQuestions || []),
                mcqQuestions: JSON.stringify(mcqQuestions || []),
                questionTaskAssigneeId: questionTaskAssigneeId || null,
                interviewSettings: JSON.stringify(normalizedInterviewSettings),
                pipelineConfig: JSON.stringify(validPipelineConfig),
                companyId: companyId || null,
                groupId: resolvedGroupId,
                vendorId: null,
                spocId: spocId || null,
                createdById: isInternalStaff ? (req.user.userId || req.user.id) : null,
                // Historical marker only: every job is scored by the rubric-based
                // engine regardless of this value (schema.prisma's own comment on
                // Job.screeningEngine). Preserved so an explicit 'legacy' request
                // still records as such rather than being silently overwritten.
                screeningEngine: screeningEngine === 'legacy' ? 'legacy' : 'advanced'
            },
            include: { company: true, group: true, spoc: true }
        });

        if (job.spoc && job.spoc.email) {
            const createdByUser = await prisma.staff.findUnique({ where: { id: req.user.userId }, select: { name: true } });
            sendJobCreatedSpocEmail({
                spocName: job.spoc.name,
                spocEmail: job.spoc.email,
                jobTitle: job.title,
                companyName: job.company?.name || '',
                department: job.department || '',
                location: job.location || '',
                jobType: job.jobType || '',
                numberOfOpenings: job.numberOfOpenings || null,
                createdByName: createdByUser?.name || ''
            }).catch(err => console.error('[createJob] SPOC email error:', err));
        }

        res.status(201).json({ ...job, jdWarnings, notice: interviewSettings?.videoQuestions ? notice : undefined });
    } catch (err) {
        if (isDemoError(err)) return sendDemoError(res, err);
        console.error('[createJob] Error:', err);
        res.status(err.status || 500).json({ error: err.message });
    }
};

// ─── List Jobs (Admin / Company - with filters) ───
const listJobs = async (req, res) => {
    try {
        const { status, department, location, search, companyId: queryCompanyId } = req.query;
        const where = {};

        const isCompanyUser = isCompanyPortalUser(req.user);

        const allocatedIds = await getAllocatedCompanyIds(req.user);
        if (allocatedIds !== null) {
            if (queryCompanyId && allocatedIds.includes(queryCompanyId)) {
                where.companyId = queryCompanyId;
            } else {
                where.AND = [{ OR: [
                    { companyId: { in: allocatedIds } },
                    ...(!isCompanyUser ? [{ createdById: req.user.userId || req.user.id || '',
                        pipelineConfig: { contains: '"recommendationPool":"client_pool"' } }] : [])
                ] }];
            }
            if (req.user?.groupId) {
                where.OR = [
                    { groupId: req.user.groupId },
                    { group: { id: req.user.groupId } },
                    { group: { groupId: req.user.groupId } }
                ];
            }
        } else if (queryCompanyId) {
            where.companyId = queryCompanyId;
        }

        if (status) where.status = status;
        if (department) where.department = department;
        if (location) where.location = location;
        if (search) {
            where.OR = [
                { title: { contains: search, mode: 'insensitive' } },
                { description: { contains: search, mode: 'insensitive' } }
            ];
        }

        const applicationCountFilter = isCompanyUser ? {
            where: {
                OR: [
                    { clientSubmission: { isNot: null } },
                    { pipelineStage: 'client_submission' }
                ]
            }
        } : true;

        const jobs = await prisma.job.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            include: {
                _count: { select: { applications: applicationCountFilter } },
                createdBy: { select: { name: true, email: true } },
                company: { select: { id: true, name: true } },
                group: { select: { id: true, groupName: true, groupId: true } },
                // Whether this job can actually screen anyone yet. No candidate is
                // scored until a person finalises the rubric, so a job with none is
                // quietly stacking up applicants nobody has read — the list is where
                // that has to be visible, not a page you only open if you suspect it.
                rubricVersions: { select: { status: true }, orderBy: { version: 'desc' }, take: 1 }
            }
        });

        const userRoles = Array.isArray(req.user?.roles) ? req.user.roles : (req.user?.role ? [req.user.role] : []);
        const canViewApplicants = ['hr_admin', 'super_admin', 'recruitment_manager', 'recruiter', 'bdm', 'hiring_manager', 'spoc', 'company_hr', 'company_admin'].some(r => userRoles.includes(r));
        const withRubricState = jobs.map(({ rubricVersions, ...job }) => ({
            ...job,
            rubricState: rubricVersions?.[0]?.status === 'frozen' ? 'live'
                : rubricVersions?.[0] ? 'draft'
                : 'none',
        }));
        res.json(canViewApplicants ? withRubricState : withRubricState.map(({ _count, ...job }) => job));
    } catch (err) {
        console.error('[listJobs] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── List Published Jobs (Public / Candidate) ───
const listPublicJobs = async (req, res) => {
    try {
        const { location, department, jobType, workMode, industry, minExp, maxExp, experienceLevel, datePosted, skills, search, sort } = req.query;
        const where = { status: 'published' };

        if (location) where.location = location;
        if (department) where.department = department;
        if (jobType) where.jobType = jobType;
        if (workMode) where.workMode = workMode;
        if (industry) where.industryType = industry;

        if (datePosted) {
            const now = new Date();
            if (datePosted === '24h') {
                where.createdAt = { gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) };
            } else if (datePosted === '7d') {
                where.createdAt = { gte: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000) };
            } else if (datePosted === '30d') {
                where.createdAt = { gte: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000) };
            }
        }

        if (search) {
            where.OR = [
                { title: { contains: search, mode: 'insensitive' } },
                { description: { contains: search, mode: 'insensitive' } },
                { department: { contains: search, mode: 'insensitive' } },
                { location: { contains: search, mode: 'insensitive' } },
                { requiredSkills: { contains: search, mode: 'insensitive' } },
                { preferredSkills: { contains: search, mode: 'insensitive' } }
            ];
        }

        let jobs = await prisma.job.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            select: {
                id: true, title: true, department: true, location: true,
                jobType: true, workMode: true, industryType: true,
                numberOfOpenings: true, educationQualification: true, joiningDate: true,
                description: true, requiredSkills: true,
                preferredSkills: true, minExperience: true, maxExperience: true,
                createdAt: true,
                company: { select: { id: true, name: true, logoUrl: true } }
            }
        });

        // Client-side experience filter
        if (experienceLevel) {
            const expRanges = {
                entry: { min: 0, max: 1 },
                junior: { min: 1, max: 3 },
                mid: { min: 3, max: 5 },
                senior: { min: 5, max: 8 },
                lead: { min: 8, max: 99 }
            };
            const range = expRanges[experienceLevel];
            if (range) {
                jobs = jobs.filter(j => {
                    const min = j.minExperience != null ? j.minExperience : 0;
                    const max = j.maxExperience != null ? j.maxExperience : (min || 99);
                    return min <= range.max && max >= range.min;
                });
            }
        } else {
            if (minExp) {
                jobs = jobs.filter(j => !j.maxExperience || j.maxExperience >= parseInt(minExp));
            }
            if (maxExp) {
                jobs = jobs.filter(j => !j.minExperience || j.minExperience <= parseInt(maxExp));
            }
        }

        // Skill filter
        if (skills) {
            // Both sides go through the canonical name so "k8s" finds a job that lists
            // "Kubernetes" and "Golang" finds "Go"; an unknown skill is compared as typed.
            const lower = (s) => String(s).toLowerCase();
            const searchSkills = skills.split(',').map(s => s.trim()).filter(Boolean);
            // Two skills the table knows are the same only when their canonical names are
            // equal ("Golang" must not match "MongoDB" through the letters "go"); the
            // substring test is kept when neither is known, and one known side matches whole words.
            const sameSkill = (a, b) => {
                const ca = canonicalSkill(a);
                const cb = canonicalSkill(b);
                if (ca && cb) return ca === cb;
                const la = lower(ca || a);
                const lb = lower(cb || b);
                if (!ca && !cb) return lb.includes(la) || la.includes(lb);
                // Exactly one side is known: whole words only, or "Golang" (go) would
                // match "MongoDB Atlas" and "Google Ads" through the letters "go".
                const asWord = (needle, hay) => new RegExp(`(^|[^a-z0-9+#])${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9+#])`).test(hay);
                return asWord(la, lb) || asWord(lb, la);
            };
            if (searchSkills.length > 0) {
                jobs = jobs.filter(j => {
                    const jobSkills = [
                        ...safeParseJSON(j.requiredSkills, []),
                        ...safeParseJSON(j.preferredSkills, [])
                    ];
                    return searchSkills.some(s => jobSkills.some(js => sameSkill(s, js)));
                });
            }
        }

        // Sorting
        if (sort === 'exp_low') {
            jobs.sort((a, b) => (a.minExperience || 0) - (b.minExperience || 0));
        } else if (sort === 'exp_high') {
            jobs.sort((a, b) => (b.minExperience || 0) - (a.minExperience || 0));
        } else if (sort === 'title_asc') {
            jobs.sort((a, b) => a.title.localeCompare(b.title));
        } else {
            jobs.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        }

        res.json(jobs);
    } catch (err) {
        console.error('[listPublicJobs] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Get Job by ID ───
const getJob = async (req, res) => {
    try {
        if (!isStaffUser(req.user)) {
            const publicJob = await prisma.job.findFirst({
                where: { id: req.params.id, status: 'published' },
                select: PUBLIC_JOB_SELECT,
            });
            if (!publicJob) return res.status(404).json({ error: 'Job not found' });
            return res.json(toPublicJob(publicJob));
        }
        const denied = await assertJobAccess(req.user, req.params.id);
        if (denied) return res.status(denied.status).json({ error: denied.error });
        const isCompanyUser = isCompanyPortalUser(req.user);

        const applicationCountFilter = isCompanyUser ? {
            where: {
                OR: [
                    { clientSubmission: { isNot: null } },
                    { pipelineStage: 'client_submission' }
                ]
            }
        } : true;

        const job = await prisma.job.findUnique({
            where: { id: req.params.id },
            include: {
                _count: { select: { applications: applicationCountFilter } },
                createdBy: { select: { name: true, email: true } },
                company: { select: { id: true, name: true, industry: true, logoUrl: true, rejectionCooldownMonths: true } },
                group: { select: { id: true, groupName: true, groupId: true } },
                spoc: { select: { id: true, name: true, email: true, phone: true } }
            }
        });

        if (!job) return res.status(404).json({ error: 'Job not found' });

        // If company portal user, restrict to their own company/group
        if (isCompanyUser && req.user?.companyId && job.companyId && job.companyId !== req.user.companyId) {
            return res.status(403).json({ error: 'You do not have permission to view jobs for another company' });
        }
        if (isCompanyUser && req.user?.groupId && job.groupId && job.groupId !== req.user.groupId) {
            return res.status(403).json({ error: 'You do not have permission to view jobs for another group' });
        }

        res.json(job);
    } catch (err) {
        console.error('[getJob] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Update Job ───
const updateJob = async (req, res) => {
    try {
        const existingJob = await prisma.job.findUnique({ where: { id: req.params.id } });
        if (!existingJob) return res.status(404).json({ error: 'Job not found' });

        const companyIdFilter = getCompanyIdFilter(req.user);
        if (companyIdFilter && existingJob.companyId && existingJob.companyId !== companyIdFilter) {
            return res.status(403).json({ error: 'Access denied: You can only update jobs for your company' });
        }

        const {
            title, department, location, jobType, workMode, description,
            jdFileUrl, requiredSkills, preferredSkills,
            minExperience, maxExperience, salaryMin, salaryMax,
            joiningDate, industryType, numberOfOpenings, educationQualification,
            screeningQuestions, interviewQuestions, mcqQuestions, questionTaskAssigneeId, interviewSettings, pipelineConfig,
            screeningEngine
        } = req.body;

        const data = {};
        let notice;
        if (interviewSettings !== undefined || pipelineConfig !== undefined) {
            const effectivePipelineConfig = pipelineConfig !== undefined
                ? validatePipelineConfig(pipelineConfig)
                : validatePipelineConfig(safeParseJSON(existingJob.pipelineConfig, { stages: [] }));
            const asked = interviewSettings !== undefined ? interviewSettings : safeParseJSON(existingJob.interviewSettings, {});
            const { settings: effectiveInterviewSettings, notice: videoNotice } = fitVideoRound(normalizeInterviewSettings(asked));
            if (interviewSettings !== undefined) {
                data.interviewSettings = JSON.stringify(effectiveInterviewSettings);
                notice = videoNotice;
            }
            const aiConfigurationError = validateAiRoundConfiguration(effectivePipelineConfig, effectiveInterviewSettings);
            if (aiConfigurationError) return res.status(400).json({ error: aiConfigurationError });
        }

        if (title !== undefined) data.title = title;
        if (jobType !== undefined) data.jobType = jobType;
        if (workMode !== undefined) data.workMode = workMode;
        if (description !== undefined) data.description = description;
        if (jdFileUrl !== undefined) data.jdFileUrl = jdFileUrl;
        if (minExperience !== undefined) data.minExperience = experienceYears(minExperience);
        if (maxExperience !== undefined) data.maxExperience = experienceYears(maxExperience);
        if (salaryMin !== undefined) data.salaryMin = salaryMin ? parseInt(salaryMin) : null;
        if (salaryMax !== undefined) data.salaryMax = salaryMax ? parseInt(salaryMax) : null;
        if (joiningDate !== undefined) data.joiningDate = joiningDate || null;
        if (industryType !== undefined) data.industryType = industryType || null;
        if (numberOfOpenings !== undefined) data.numberOfOpenings = numberOfOpenings ? parseInt(numberOfOpenings) : null;
        if (educationQualification !== undefined) data.educationQualification = educationQualification || null;
        if (screeningQuestions !== undefined) data.screeningQuestions = JSON.stringify(screeningQuestions);
        if (interviewQuestions !== undefined) data.interviewQuestions = JSON.stringify(interviewQuestions);
        if (mcqQuestions !== undefined) data.mcqQuestions = JSON.stringify(mcqQuestions);
        if (questionTaskAssigneeId !== undefined) data.questionTaskAssigneeId = questionTaskAssigneeId || null;
        if (pipelineConfig !== undefined) data.pipelineConfig = JSON.stringify(preservePool(existingJob, validatePipelineConfig(pipelineConfig)));
        if (req.body.companyId !== undefined) data.companyId = req.body.companyId || null;
        if (req.body.groupId !== undefined) data.groupId = req.body.groupId || null;
        // Historical marker only; see createJob's screeningEngine comment above.
        if (screeningEngine !== undefined) data.screeningEngine = screeningEngine === 'legacy' ? 'legacy' : 'advanced';
        const targetCompanyId = data.companyId !== undefined ? data.companyId : existingJob.companyId;
        if (targetCompanyId && !data.groupId) {
            const firstGroup = await prisma.companyGroup.findFirst({
                where: { companyId: targetCompanyId },
                orderBy: { counter: 'asc' }
            });
            if (firstGroup) data.groupId = firstGroup.id;
        }
        data.vendorId = null;
        data.spocId = null;

        if (
            department !== undefined ||
            location !== undefined ||
            requiredSkills !== undefined ||
            preferredSkills !== undefined
        ) {
            const sanitized = await syncJobCatalogOptions(prisma, {
                department: department !== undefined ? department : existingJob.department,
                location: location !== undefined ? location : existingJob.location,
                requiredSkills: requiredSkills !== undefined ? requiredSkills : safeParseJSON(existingJob.requiredSkills, []),
                preferredSkills: preferredSkills !== undefined ? preferredSkills : safeParseJSON(existingJob.preferredSkills, [])
            });

            if (department !== undefined) data.department = sanitized.department;
            if (location !== undefined) data.location = sanitized.location;
            if (requiredSkills !== undefined) data.requiredSkills = JSON.stringify(sanitized.requiredSkills);
            if (preferredSkills !== undefined) data.preferredSkills = JSON.stringify(sanitized.preferredSkills);
        }

        const job = await prisma.job.update({
            where: { id: req.params.id },
            data
        });

        res.json({ ...job, notice });
    } catch (err) {
        if (isDemoError(err)) return sendDemoError(res, err);
        console.error('[updateJob] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Duplicate Job ───
const duplicateJob = async (req, res) => {
    try {
        const original = await prisma.job.findUnique({ where: { id: req.params.id } });
        if (!original) return res.status(404).json({ error: 'Job not found' });

        const companyIdFilter = getCompanyIdFilter(req.user);
        if (companyIdFilter && original.companyId && original.companyId !== companyIdFilter) {
            return res.status(403).json({ error: 'Access denied: You can only duplicate jobs for your company' });
        }

        const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, companyId, ...rest } = original;
        const duplicate = await prisma.job.create({
            data: {
                ...rest,
                title: `${original.title} (Copy)`,
                status: 'draft',
                companyId: companyId || null,
                vendorId: null,
                spocId: original.spocId || null,
                createdById: req.user.userId
            }
        });

        res.status(201).json(duplicate);
    } catch (err) {
        console.error('[duplicateJob] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Update Job Status ───
const updateJobStatus = async (req, res) => {
    try {
        const { status } = req.body;
        const validStatuses = ['draft', 'published', 'closed'];
        if (!validStatuses.includes(status)) {
            return res.status(400).json({ error: `Invalid status. Must be one of: ${validStatuses.join(', ')}` });
        }

        const existingJob = await prisma.job.findUnique({ where: { id: req.params.id } });
        if (!existingJob) return res.status(404).json({ error: 'Job not found' });

        const companyIdFilter = getCompanyIdFilter(req.user);
        if (companyIdFilter && existingJob.companyId && existingJob.companyId !== companyIdFilter) {
            return res.status(403).json({ error: 'Access denied: You can only update jobs for your company' });
        }

        // The JD is scanned again here, because this is the actual path a job goes
        // live through (createJob always lands as a draft; see its own comment).
        // Blocking a hard filter is proxyScanner's job at the rubric level; this is
        // the warn-and-acknowledge half, at the point publishing actually happens.
        let jdWarnings = [];
        if (status === 'published') {
            jdWarnings = scanTextForProxies(existingJob.description);
            if (jdWarnings.length && !req.body.acknowledgedJdWarnings) {
                return res.status(409).json({
                    error: 'This job description was flagged for discriminatory language. Acknowledge the findings to publish.',
                    jdWarnings
                });
            }
        }

        const job = await prisma.job.update({
            where: { id: req.params.id },
            data: { status }
        });

        res.json({ ...job, jdWarnings });
    } catch (err) {
        console.error('[updateJobStatus] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// Delete unused draft/closed jobs without orphaning candidate records.
const deleteJob = async (req, res) => {
    try {
        const job = await prisma.job.findUnique({
            where: { id: req.params.id },
            include: { _count: { select: { applications: true } } }
        });
        if (!job) return res.status(404).json({ error: 'Job not found' });

        const companyIdFilter = getCompanyIdFilter(req.user);
        if (companyIdFilter && job.companyId && job.companyId !== companyIdFilter) {
            return res.status(403).json({ error: 'Access denied: You can only delete jobs for your company' });
        }

        if (job._count.applications > 0) {
            return res.status(409).json({ error: 'This job has applicants and cannot be deleted. Close it instead.' });
        }

        await prisma.job.delete({ where: { id: req.params.id } });
        res.json({ message: 'Job deleted' });
    } catch (err) {
        console.error('[deleteJob] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const unreadableJd = (message) => Object.assign(new Error(message), { status: 422 });

// The kind is read from the bytes: browsers name Word files differently, and a
// zipped document must never be decoded as text and sent to the model.
const readJdFile = async (file) => {
    const { KIND, detectKind } = require('../services/ingestion/triage');
    switch (detectKind(file.buffer, file.originalname)) {
        case KIND.PDF: {
            const { parsePDF } = require('../services/pdfService');
            return (await parsePDF(file.buffer)).text || '';
        }
        case KIND.DOCX: {
            const { extractDocument } = require('../services/ingestion/extract');
            const result = await extractDocument(file.buffer, { fileName: file.originalname });
            if (!result.ok) throw unreadableJd(result.reason);
            return result.text;
        }
        case KIND.DOC:
            throw unreadableJd('Old Word files (.doc) are not supported. Please save the job description as .docx or PDF and upload it again.');
        case KIND.TEXT:
            return file.buffer.toString('utf-8');
        default:
            throw unreadableJd('This file could not be read. Please upload the job description as PDF, .docx, .txt or .md, or paste its text.');
    }
};

// ─── Parse JD with AI ───
// Accepts either:
//   • multipart file upload  (req.file: PDF, .docx or plain text)
//   • JSON body              { description: "..." }
/** The company the text names, and its id when this user may post for it. The fields are filled in either way. */
const companyOfDescription = async (user, jdText) => {
    try {
        const allowed = await getAllocatedCompanyIds(user);
        const companies = await prisma.company.findMany({ where: allowed === null ? {} : { id: { in: allowed } }, select: { id: true, name: true } });
        return companyInDescription(jdText, companies);
    } catch (err) {
        console.error('[parseJD] could not look up the company:', err.message);
        return { companyName: null, companyId: null };
    }
};

const parseJD = async (req, res) => {
    try {
        let jdText = req.body?.description || '';

        // File upload path — extract raw text
        if (req.file) jdText = await readJdFile(req.file);

        if (!jdText.trim()) return res.status(400).json({ error: 'JD text is required' });

        // The screening pipeline's own JD extraction (services/screeningBridge.js).
        const { parseJobDescription } = require('../services/screeningBridge');
        const parsed = await parseJobDescription(jdText);

        // Optionally save to job
        if (req.params.id) {
            const sanitized = await syncJobCatalogOptions(prisma, {
                department: parsed.department,
                location: parsed.location,
                requiredSkills: parsed.requiredSkills || [],
                preferredSkills: parsed.preferredSkills || []
            });

            await prisma.job.update({
                where: { id: req.params.id },
                data: {
                    parsedJD: JSON.stringify(parsed),
                    department: sanitized.department,
                    location: sanitized.location,
                    requiredSkills: JSON.stringify(sanitized.requiredSkills),
                    preferredSkills: JSON.stringify(sanitized.preferredSkills),
                    interviewQuestions: JSON.stringify(parsed.interviewQuestions || [])
                }
            });
        }

        res.json({ ...parsed, ...await companyOfDescription(req.user, jdText) });
    } catch (err) {
        if (err.status === 422) return res.status(422).json({ error: err.message });
        if (isDemoError(err)) return sendDemoError(res, err);
        console.error('[parseJD] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

/** The filters of the public job list: only values that a published job has, so each finds something. */
const publicJobOptions = async () => {
    const jobs = await prisma.job.findMany({
        where: { status: 'published' },
        select: { location: true, department: true, industryType: true, workMode: true, jobType: true, requiredSkills: true }
    });
    const sorted = (values) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b));
    return {
        cities: sorted(jobs.map((j) => j.location)),
        departments: sorted(jobs.map((j) => j.department)),
        skills: sorted(uniqueSkillLabels(jobs.flatMap((j) => safeParseJSON(j.requiredSkills)))),
        workModes: sorted(jobs.map((j) => j.workMode)),
        jobTypes: sorted(jobs.map((j) => j.jobType)),
        industries: sorted(jobs.map((j) => j.industryType))
    };
};

// Staff fill in the job form from the whole catalogue, which drafts add to.
const PUBLIC_OPTION_LISTS = { city: 'cities', department: 'departments', skill: 'skills' };
const getJobOptions = async (req, res) => {
    try {
        const { type } = req.query;
        if (!isStaffUser(req.user)) {
            const options = await publicJobOptions();
            return res.json(type ? options[PUBLIC_OPTION_LISTS[type]] || [] : options);
        }
        const where = type ? { type } : {};
        const options = await prisma.jobOption.findMany({
            where,
            orderBy: [
                { type: 'asc' },
                { label: 'asc' }
            ]
        });

        // Skills are shown with synonyms folded ("Go" and "Golang" are one entry) even
        // when the stored rows predate the folding; the rows themselves are not rewritten.
        const bySkillName = (a, b) => a.localeCompare(b);
        if (type) {
            const labels = options.map((option) => option.label);
            return res.json(type === 'skill' ? uniqueSkillLabels(labels).sort(bySkillName) : labels);
        }

        const grouped = {
            cities: [],
            departments: [],
            skills: [],
            workModes: ['onsite', 'remote', 'hybrid'],
            jobTypes: ['full_time', 'part_time', 'contract', 'remote', 'internship'],
            industries: ['Software & IT', 'Finance & Banking', 'Healthcare & Life Sciences', 'E-Commerce', 'Manufacturing', 'Automotive', 'Consulting']
        };

        for (const option of options) {
            if (option.type === 'city') grouped.cities.push(option.label);
            if (option.type === 'department') grouped.departments.push(option.label);
            if (option.type === 'skill') grouped.skills.push(option.label);
        }
        grouped.skills = uniqueSkillLabels(grouped.skills).sort(bySkillName);

        try {
            const publishedJobs = await prisma.job.findMany({
                where: { status: 'published' },
                select: { industryType: true, location: true, workMode: true, department: true }
            });
            publishedJobs.forEach(j => {
                if (j.industryType && !grouped.industries.includes(j.industryType)) grouped.industries.push(j.industryType);
                if (j.location && !grouped.cities.includes(j.location)) grouped.cities.push(j.location);
                if (j.department && !grouped.departments.includes(j.department)) grouped.departments.push(j.department);
                if (j.workMode && !grouped.workModes.includes(j.workMode)) grouped.workModes.push(j.workMode);
            });
        } catch (jobErr) {
            console.error('[getJobOptions] Distinct jobs error:', jobErr);
        }

        res.json(grouped);
    } catch (err) {
        console.error('[getJobOptions] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const getAvailablePipelineStages = async (req, res) => {
    try {
        res.json({ stages: ALL_PIPELINE_STAGES });
    } catch (err) {
        console.error('[getAvailablePipelineStages] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Get jobs where I'm assigned to add interview questions ───
const getMyQuestionTasks = async (req, res) => {
    try {
        const jobs = await prisma.job.findMany({
            where: { questionTaskAssigneeId: req.user.userId },
            select: {
                id: true, title: true, department: true, status: true,
                interviewQuestions: true, createdAt: true,
                createdBy: { select: { name: true, email: true } }
            },
            orderBy: { createdAt: 'desc' }
        });
        res.json(jobs);
    } catch (err) {
        console.error('[getMyQuestionTasks] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const updateInterviewQuestions = async (req, res) => {
    try {
        const { id } = req.params;
        const { interviewQuestions } = req.body;

        if (!Array.isArray(interviewQuestions)) {
            return res.status(400).json({ error: 'interviewQuestions must be an array' });
        }

        // Access check for employee role: must be assigned as reviewer to at least one application for this job
        if (req.user.role === 'employee') {
            const applications = await prisma.application.findMany({
                where: { jobId: id }
            });

            let isAssigned = false;
            for (const app of applications) {
                const reviewerList = safeParseJSON(app.reviewerAssignments, []);
                if (reviewerList.some(r => r.reviewerId === req.user.userId)) {
                    isAssigned = true;
                    break;
                }
            }

            if (!isAssigned) {
                return res.status(403).json({ error: 'You are not assigned as a reviewer for this job.' });
            }
        }

        const job = await prisma.job.update({
            where: { id },
            data: { interviewQuestions: JSON.stringify(interviewQuestions) }
        });

        res.json(job);
    } catch (err) {
        console.error('[updateInterviewQuestions] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const generateJobMcqs = async (req, res) => {
    try {
        const { jobRole, jdText, count } = req.body;
        if (!jobRole) return res.status(400).json({ error: 'jobRole is required' });

        const mcqs = await generateMcqQuestions(jobRole, jdText || "", count || 5);
        res.json({ mcqs });
    } catch (err) {
        if (isDemoError(err)) return sendDemoError(res, err);
        console.error('[generateJobMcqs] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const classifyQuestionsHandler = async (req, res) => {
    try {
        const questions = Array.isArray(req.body.questions) ? req.body.questions.filter(q => typeof q === 'string' && q.trim()) : [];
        if (questions.length === 0) return res.json({ classified: [] });
        // Deterministic and in-process: no model call, so it needs no API key and an
        // outage cannot leave every question stamped 'personal' by the client's catch.
        const { classifyQuestions } = require('../services/job/questionClassifier');
        const classified = classifyQuestions(questions);
        res.json({ classified });
    } catch (err) {
        console.error('classifyQuestionsHandler error:', err);
        res.status(500).json({ error: 'Classification failed' });
    }
};

module.exports = {
    createJob, listJobs, listPublicJobs, getJob,
    updateJob, duplicateJob, updateJobStatus, deleteJob, parseJD, getJobOptions,
    getAvailablePipelineStages, updateInterviewQuestions, getMyQuestionTasks,
    generateJobMcqs, classifyQuestionsHandler
};
