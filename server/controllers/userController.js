
const bcrypt = require('bcryptjs');
const { parsePDF } = require('../services/pdfService');
const { readFileToBuffer, safeUnlink } = require('../utils/fileBuffer');
const { uploadBufferAsRaw } = require('../utils/uploadToCloudinary');
const emailService = require('../services/emailService');
const { getResumeHash, isSameResume } = require('../utils/resumeDeduplication');
const { getAllocatedCompanyIds, getAllocatedCompanies } = require('../utils/staffCompanyHelper');
const { syncCandidateProfileData } = require('../services/candidateProfileService');
const { interviewForCandidate } = require('../utils/candidateView');
const { rolesOf } = require('../middleware/roleGuard');
const { storageKeyOf } = require('../services/compliance/retention');
const { emailInUse } = require('../utils/emailInUse');
const { resumeProblem } = require('../utils/resumeProblem');
const { moveInvitations } = require('../utils/interviewInvitation');
const { photoUrlFrom } = require('../utils/photoUpload');
const { normalizeEmail, contactsByEmail } = require('../utils/companyAccounts');

const prisma = require('../utils/prismaClient');

const getProfile = async (req, res) => {
    try {
        const targetId = req.user?.id || req.user?.userId || req.userId;
        const isStaff = req.user?.role && req.user?.role !== 'candidate';
        let user;

        if (isStaff) {
            user = await prisma.staff.findUnique({
                where: { id: targetId }
            });
        } else {
            user = await prisma.candidate.findUnique({
                where: { id: targetId },
                include: {
                    interviews: {
                        orderBy: { createdAt: 'desc' }
                    },
                    experiences: {
                        orderBy: { createdAt: 'asc' }
                    },
                    educations: {
                        orderBy: { createdAt: 'asc' }
                    },
                    projects: {
                        orderBy: { createdAt: 'asc' }
                    }
                }
            });
        }

        if (!user) {
            user = await prisma.companySpoc.findUnique({
                where: { id: targetId },
                include: { company: true }
            });
        }

        if (!user) return res.status(401).json({ error: "Session expired" });

        // Clean user object
        const { password, ...userData } = user;
        if (isStaff && user) {
            const allocatedCompanies = await getAllocatedCompanies(user);
            const allocatedCompanyIds = await getAllocatedCompanyIds(user);
            userData.allocatedCompanies = allocatedCompanies;
            userData.companyIds = allocatedCompanyIds || [];
            if (!userData.companyName && allocatedCompanies.length > 0) {
                userData.companyName = allocatedCompanies.map(c => c.name).join(', ');
            }
        }
        if (!isStaff && Array.isArray(userData.interviews)) {
            const mockInterviews = await prisma.mockInterview.findMany({
                where: { candidateId: targetId, interviewId: { not: null } },
                select: { interviewId: true }
            });
            const mockInterviewIds = new Set(mockInterviews.map((mock) => mock.interviewId));
            userData.interviews = userData.interviews.map((interview) => interviewForCandidate(interview, { isMock: mockInterviewIds.has(interview.id) }));
        }
        res.json(userData);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
};

const listUsers = async (req, res) => {
    try {
        const managesStaff = rolesOf(req.user).some((r) => ['hr_admin', 'super_admin', 'recruitment_manager'].includes(r));
        const role = managesStaff ? req.query.role : 'staff';
        const where = {};
        if (role === 'staff') {
            where.role = { in: ['hr_admin', 'super_admin', 'recruiter', 'employee', 'recruitment_manager'] };
        } else if (role) {
            where.role = role;
        }

        const users = await prisma.staff.findMany({
            where,
            select: { id: true, name: true, email: true, role: true, companyName: managesStaff },
            orderBy: { name: 'asc' }
        });

        res.json(users);
    } catch (err) {
        console.error('[listUsers] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// The replaced file goes, unless an application still points at it.
const removeReplacedResume = async (url, applications) => {
    const key = storageKeyOf(url);
    if (key && !applications.some((a) => a.resumeUrl === url)) await require('../services/screeningBridge').getServices().storage.remove(key);
};

const updateResume = async (req, res) => {
    if (!req.file) {
        return res.status(400).json({ error: "No PDF file uploaded" });
    }

    try {
        // 1. Parse PDF Text (Memory Buffer)
        const dataBuffer = await readFileToBuffer(req.file);
        const resumeHash = getResumeHash(dataBuffer);
        const pdfData = await parsePDF(dataBuffer).catch((err) => { throw Object.assign(err, { code: 'EXTRACTION_FAILED' }); });
        const resumeText = pdfData.text;
        const candidateResume = { resumeText, resumeHash };
        const existingUser = await prisma.candidate.findUnique({
            where: { id: req.userId },
            select: { resumeText: true, resumeFileName: true, resumeUrl: true, resumeHash: true }
        });
        if (isSameResume(candidateResume, existingUser)) {
            return res.json({
                message: 'This resume is already saved.',
                fileName: existingUser.resumeFileName || req.file.originalname,
                resumeUrl: existingUser.resumeUrl || null,
                reused: true
            });
        }
        const existingApplications = await prisma.application.findMany({
            where: { candidateId: req.userId },
            select: { resumeText: true, resumeFileName: true, resumeUrl: true, resumeHash: true }
        });
        const existingApplicationResume = existingApplications.find((application) => (
            isSameResume(candidateResume, application)
        ));
        if (existingApplicationResume) {
            await prisma.candidate.update({
                where: { id: req.userId },
                data: {
                    resumeText: existingApplicationResume.resumeText || resumeText,
                    resumeFileName: existingApplicationResume.resumeFileName || req.file.originalname,
                    resumeUrl: existingApplicationResume.resumeUrl || null,
                    resumeHash: existingApplicationResume.resumeHash || resumeHash
                }
            });
            return res.json({
                message: 'This resume is already saved from a previous application.',
                fileName: existingApplicationResume.resumeFileName || req.file.originalname,
                resumeUrl: existingApplicationResume.resumeUrl || null,
                reused: true
            });
        }

        // 2. Upload to Cloudinary (Stream)
        const uploadResult = await uploadBufferAsRaw({
            buffer: req.file.buffer,
            folder: 'interview-agent/resumes',
            originalName: req.file.originalname,
            publicIdPrefix: 'resume',
            uniqueKey: `${req.userId}_${Date.now()}`
        });
        const resumeUrl = uploadResult?.secure_url || null;

        // 3. Update DB (Try with resumeUrl, fallback without if schema obsolete)
        try {
            await prisma.candidate.update({
                where: { id: req.userId },
                data: {
                    resumeText,
                    resumeFileName: req.file.originalname,
                    resumeUrl: resumeUrl,
                    resumeHash
                }
            });
        } catch (dbErr) {
            console.warn("DB Update with resumeUrl failed (likely schema mismatch), retrying without URL:", dbErr.message);
            await prisma.candidate.update({
                where: { id: req.userId },
                data: {
                    resumeText,
                    resumeFileName: req.file.originalname,
                    resumeHash
                }
            });
        }

        await removeReplacedResume(existingUser?.resumeUrl, existingApplications).catch((err) => console.error('[updateResume] could not remove the replaced file:', err.message));

        res.json({ message: "Resume updated", fileName: req.file.originalname, resumeUrl });
    } catch (err) {
        if (req.file.path) safeUnlink(req.file.path);
        console.error("Update Resume Error:", err);
        const problem = resumeProblem(err);
        res.status(problem.code ? 422 : 500).json(problem);
    }
};

const updateProfile = async (req, res) => {
    try {
        const userId = req.user?.id || req.user?.userId || req.userId; // user making the request
        const { name, phone, location, linkedIn, github, password, oldPassword, experiences, educations, projects, skills, photo, photoDataUrl, photoUrl } = req.body;

        const isCompanyUser = !['super_admin', 'hr_admin', 'recruitment_manager', 'recruiter', 'employee', 'bdm', 'hiring_manager'].includes(req.user?.role) && (Boolean(req.user?.companyId) || ['spoc', 'company_hr', 'company_admin'].includes(req.user?.role));
        const isStaff = req.user?.role && req.user?.role !== 'candidate';
        let currentUser;
        let isCompanySpoc = false;

        if (isCompanyUser) {
            currentUser = await prisma.companySpoc.findUnique({ where: { id: userId } });
            if (currentUser) isCompanySpoc = true;
        }

        if (!currentUser && isStaff) {
            currentUser = await prisma.staff.findUnique({ where: { id: userId } });
        }

        if (!currentUser) {
            currentUser = await prisma.candidate.findUnique({ where: { id: userId } });
        }

        if (!currentUser) return res.status(404).json({ error: 'User not found' });

        // Left as stored unless it really changes: another case or spaces is the same address.
        const requestedEmail = normalizeEmail(req.body.email);
        const emailChanged = Boolean(requestedEmail) && requestedEmail !== normalizeEmail(currentUser.email);
        const email = emailChanged ? requestedEmail : currentUser.email;

        if (emailChanged) {
            const taken = await emailInUse(email)
                || (isCompanySpoc && (await contactsByEmail(currentUser.companyId, email))[0]);
            if (taken) {
                return res.status(400).json({ error: 'Email already in use by another account' });
            }
        }

        const normalizedPassword = typeof password === 'string' ? password.trim() : '';
        const normalizedOldPassword = typeof oldPassword === 'string' ? oldPassword : '';
        if (normalizedPassword && normalizedPassword.length < 6) {
            return res.status(400).json({ error: 'Password must be at least 6 characters long' });
        }

        if (normalizedPassword && (isStaff || isCompanySpoc)) {
            if (!normalizedOldPassword) {
                return res.status(400).json({ error: 'Current password is required to change password' });
            }

            if (currentUser.password) {
                const validOldPassword = await bcrypt.compare(normalizedOldPassword, currentUser.password);
                if (!validOldPassword) {
                    return res.status(400).json({ error: 'Current password is incorrect' });
                }
            }
        }

        const updateData = {
            name: name !== undefined ? name : currentUser.name,
            email,
            phone: phone !== undefined ? phone : currentUser.phone,
        };

        if (!isStaff && !isCompanySpoc) {
            updateData.location = location !== undefined ? location : currentUser.location;
            updateData.linkedIn = linkedIn !== undefined ? linkedIn : currentUser.linkedIn;
            updateData.github = github !== undefined ? github : currentUser.github;

            const newPhoto = await photoUrlFrom({ dataUrl: photo || photoDataUrl, uniqueKey: `${userId}_${Date.now()}` });
            // The form sends back the photo it was given; any other address would make every
            // viewer's browser fetch it.
            if (newPhoto) updateData.photoUrl = newPhoto;
            else if (photoUrl === null || photoUrl === '') updateData.photoUrl = null;
        }

        if (normalizedPassword) {
            updateData.password = await bcrypt.hash(normalizedPassword, 10);
            if (isStaff || isCompanySpoc) updateData.mustChangePassword = false; // a Candidate has no such column
        }

        let updatedUser;
        if (isCompanySpoc) {
            updatedUser = await prisma.companySpoc.update({
                where: { id: currentUser.id },
                data: updateData
            });
        } else if (isStaff) {
            updatedUser = await prisma.staff.update({
                where: { id: currentUser.id },
                data: updateData
            });
        } else {
            updatedUser = await prisma.candidate.update({
                where: { id: currentUser.id },
                data: updateData
            });

            if (experiences !== undefined || educations !== undefined || projects !== undefined || skills !== undefined) {
                await syncCandidateProfileData(currentUser.id, {
                    experiences: experiences || [],
                    educations: educations || [],
                    projects: projects || [],
                    skills: skills || null
                });
                updatedUser = await prisma.candidate.findUnique({
                    where: { id: currentUser.id },
                    include: {
                        experiences: { orderBy: { createdAt: 'asc' } },
                        educations: { orderBy: { createdAt: 'asc' } },
                        projects: { orderBy: { createdAt: 'asc' } }
                    }
                });
            }
        }

        if (updateData.photoUrl && !isStaff && !isCompanySpoc) {
            await prisma.application.updateMany({
                where: { candidateId: currentUser.id },
                data: { photoUrl: updateData.photoUrl }
            }).catch(err => console.error('[updateProfile] Sync application photo error:', err));
        }

        if (emailChanged && !isStaff) {
            await moveInvitations({ candidateId: currentUser.id, from: currentUser.email, to: email });
            emailService.sendProfileUpdatedEmail(updatedUser.name, email).catch(err => console.error(err));
        }

        const { password: _password, ...userData } = updatedUser;
        res.json(userData);
    } catch (err) {
        console.error('[updateProfile] Error:', err);
        res.status(err.status || 500).json({ error: err.message, code: err.status && err.code });
    }
};

const updatePhoto = async (req, res) => {
    try {
        const userId = req.user?.id || req.user?.userId || req.userId;
        const photoUrl = await photoUrlFrom({ file: req.file, dataUrl: req.body?.photo || req.body?.photoDataUrl, uniqueKey: `${userId}_${Date.now()}` });

        if (!photoUrl) {
            return res.status(400).json({ error: 'No photo provided' });
        }

        // Update candidate in DB
        const candidate = await prisma.candidate.update({
            where: { id: userId },
            data: { photoUrl }
        });

        // Also update candidate's applications so recruiter and company views see updated selfie
        await prisma.application.updateMany({
            where: { candidateId: userId },
            data: { photoUrl }
        }).catch(err => console.error('[updatePhoto] Error updating applications:', err));

        res.json({ message: 'Candidate photo updated successfully', photoUrl: candidate.photoUrl });
    } catch (err) {
        console.error('[updatePhoto] Error:', err);
        res.status(err.status || 500).json({ error: err.message, code: err.status && err.code });
    }
};

module.exports = { getProfile, updateResume, listUsers, updateProfile, updatePhoto };
