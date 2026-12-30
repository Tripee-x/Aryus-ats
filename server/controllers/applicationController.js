
const { extractResumeText, extractResumeWithStyles, parseApplicantResume, runAdvancedScreening, getServices } = require('../services/screeningBridge');
const { checkIngestionIntegrity, hiddenTextFindingsAt } = require('../services/ingestion/integrityGate');
const { createDedup } = require('../services/ingestion/dedup');
const { readFileToBuffer } = require('../utils/fileBuffer');
const { uploadBufferAsRaw } = require('../utils/uploadToCloudinary');
const { Prisma } = require('@prisma/client');
const { photoUrlFrom } = require('../utils/photoUpload');
const { APPLICANT_LIST_SELECT, FOLLOW_UP_COLUMNS, REVIEW_COLUMNS, applicantListRow } = require('../utils/applicationListRow');
const ragService = require('../services/ragService');
const { normalizeEmail } = require('../utils/companyAccounts');
const { emailInUse } = require('../utils/emailInUse');
const { moveInvitations } = require('../utils/interviewInvitation');
const { companyRoundsOf, roundColumns } = require('../utils/companyRounds');
const { resumeProblem } = require('../utils/resumeProblem');
const { getResumeViewerUrl } = require('../utils/resumeViewerUrl');
const { getNextStage, pipelineConfigFor, stageToStatus, STAGE_ROLE_GATES } = require('../utils/pipelineConfig');
const emailService = require('../services/emailService');
const { generateMcqQuestions, generateReport } = require('../services/groq');
const { isAiReviewOwner, canAccessApplicationAiReport, redactInterviewAssessment } = require('../utils/aiReportAccess');
const { getResumeHash, isSameResume } = require('../utils/resumeDeduplication');
const { getAllocatedCompanyIds } = require('../utils/staffCompanyHelper');
const { formatInterviewScheduleDisplay, combineDateAndTime } = require('../utils/interviewTimeUtils');
const { getScreeningCompletion, shouldWaitForScreening } = require('../utils/screeningAnswers');
const { syncCandidateProfileData, getCandidateProfileData } = require('../services/candidateProfileService');
const { stripAnswers, stripAnswersJson } = require('../utils/mcq');
const { applicationForCandidate, assignmentForCandidate, resumeForCandidate, roundsForCandidate, settingsForCandidate } = require('../utils/candidateView');
const { findReusableScore } = require('../services/screening/scoreReuse');
const { ATS_DISPLAY_VERSION } = require('../utils/advancedAtsDisplay');
const { applicantFilter } = require('../utils/applicantFilters');
const { filterByAtsRange, sortByHeadline } = require('../utils/atsHeadlineRange');
const { uncheckedNoticeFor } = require('../services/screening/jdCoverage');

const prisma = require('../utils/prismaClient');
const { isDemoMode, isDemoAccountId, isDemoError, sendDemoError } = require('../services/demo/config');
const { maskForInterview } = require('../services/screening/piiMask');
const { fitVideoRound } = require('../services/demo/videoRound');
const { signFileUrl } = require('../utils/signedFileUrl');
const { longPoll } = require('../utils/longPoll');
const { encrypt, decrypt } = require('../utils/encryption');
const { broadcastCandidateDiscussionNote, broadcastInternalNote } = require('../socket/candidateChat');
const CHAT_VIDEO_NEXT_MESSAGE = "Thanks for the responses. Please proceed to the video round when you're ready.";
const CHAT_COMPLETE_MESSAGE = "Thanks for your responses. Your AI assessment has been submitted for review.";
const CHAT_COMPLETION_MESSAGES = [CHAT_VIDEO_NEXT_MESSAGE, CHAT_COMPLETE_MESSAGE];

const parseOptionalBoolean = (value) => {
    if (typeof value === 'boolean') return value;
    if (value == null || value === '') return null;
    const normalized = String(value).toLowerCase();
    if (['true', '1', 'yes'].includes(normalized)) return true;
    if (['false', '0', 'no'].includes(normalized)) return false;
    return null;
};

const isCompanyPortalUser = (user) => {
    const roles = Array.isArray(user?.roles) ? user.roles : (user?.role ? [user.role] : []);
    const isStaff = roles.some(r => ['super_admin', 'hr_admin', 'recruitment_manager', 'recruiter', 'employee', 'bdm', 'hiring_manager'].includes(r));
    if (isStaff) return false;
    return roles.some(r => ['spoc', 'company_hr', 'company_admin'].includes(r));
};

// ─── Shared: attach assignmentSummary (expired / completeBy) to a list of applications ───
async function enrichWithAssignmentSummary(applications) {
    const now = new Date();
    return Promise.all(applications.map(async (app) => {
        if (!app.interviewAssignmentId) return app;
        try {
            const assignment = await prisma.interviewAssignment.findUnique({
                where: { id: app.interviewAssignmentId },
                include: {
                    interview: {
                        select: {
                            id: true,
                            questionCount: true,
                            videoQuestionCount: true,
                            chatTranscript: true,
                            videoRounds: true,
                            mcqResults: true
                        }
                    }
                }
            });
            if (!assignment) return app;
            const flowState = getAssignmentInterviewState(assignment, assignment.interview);
            const reconciled = await reconcileCompletedAiRound(app, assignment, flowState);
            const currentApplication = reconciled.application;
            const currentAssignment = reconciled.assignment;
            const settings = flowState.settings;
            const completeBy = settings.completeBy || null;
            const isCompleted = currentAssignment.status === 'COMPLETED';
            const expired = (!isCompleted && completeBy) ? new Date(completeBy) < now : false;
            return {
                ...currentApplication,
                assignmentSummary: {
                    status: currentAssignment.status,
                    expired,
                    completeBy,
                    scheduledAt: currentAssignment.scheduledAt,
                    aiCompleted: isCompleted,
                    mcqCompleted: flowState.mcqCompleted,
                    chatCompleted: flowState.chatCompleted,
                    videoCompleted: flowState.videoCompleted
                }
            };
        } catch { return app; }
    }));
}

const safeParseJSON = (str, fallback = []) => {
    if (!str) return fallback;
    try { return JSON.parse(str); } catch { return fallback; }
};

// Serializes interviewQuestions for storage as sampleQuestions — preserves {question, category} format.
// Legacy plain strings are normalized to {question, category: 'personal'}.
const normalizeInterviewQuestionsJson = (raw) => {
    try {
        const arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!Array.isArray(arr) || arr.length === 0) return null;
        const normalized = arr.map(q => {
            if (typeof q === 'object' && q !== null && q.question) {
                return { question: q.question, category: q.category === 'technical' ? 'technical' : 'personal' };
            }
            const text = String(q || '').trim();
            return text ? { question: text, category: 'personal' } : null;
        }).filter(Boolean);
        return normalized.length ? JSON.stringify(normalized) : null;
    } catch { return null; }
};

const safeParseObject = (value, fallback = {}) => {
    if (!value) return fallback;
    try {
        const parsed = typeof value === 'string' ? JSON.parse(value) : value;
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
    } catch {
        return fallback;
    }
};

const parseNonNegativeInt = (value, fallback) => {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

const getJobAiSettings = (job) => {
    const settings = safeParseObject(job?.interviewSettings, {});
    return {
        mcqQuestions: parseNonNegativeInt(settings.mcqQuestions ?? settings.mcqCount, 0),
        chatQuestions: parseNonNegativeInt(settings.chatQuestions, 10),
        videoQuestions: parseNonNegativeInt(settings.videoQuestions, 5),
        difficulty: settings.difficulty || 'intermediate'
    };
};

const getCompletedVideoRounds = (interview) => {
    const rounds = safeParseJSON(interview?.videoRounds, []);
    return rounds.filter((round) => round && (round.transcript || round.videoPath));
};

const isChatRoundComplete = (interview) => {
    if (!interview) return false;

    const totalQuestions = Number(interview.questionCount ?? 0);
    if (totalQuestions <= 0) return true;

    const transcript = safeParseJSON(interview.chatTranscript, []);
    const lastAiMessage = [...transcript].reverse().find((item) => item?.sender === 'ai');
    return CHAT_COMPLETION_MESSAGES.includes(lastAiMessage?.text);
};

const isVideoRoundComplete = (interview) => {
    if (!interview) return false;
    const totalRounds = Number(interview.videoQuestionCount ?? 0);
    if (totalRounds <= 0) return true;
    return getCompletedVideoRounds(interview).length >= totalRounds;
};

const getAssignmentInterviewState = (assignment, interview) => {
    const settings = safeParseObject(assignment?.settings, {});
    const completeBy = settings.completeBy || null;
    const now = new Date();
    const expired = completeBy ? new Date(completeBy) < now : false;
    const configuredMcqCount = parseNonNegativeInt(settings.mcqQuestions, safeParseJSON(assignment?.mcqQuestions, []).length);
    const mcqCompleted = configuredMcqCount === 0 || (interview?.mcqResults && safeParseJSON(interview.mcqResults, []).length > 0);
    const chatCompleted = isChatRoundComplete(interview);
    const videoCompleted = isVideoRoundComplete(interview);
    const videoRoundEnabled = settings.workflow === 'ai_round'
        ? true
        : assignment?.applicationId
            ? Boolean(settings.videoRoundEnabled)
            : true;

    return {
        settings,
        completeBy,
        expired,
        mcqCompleted,
        chatCompleted,
        videoCompleted,
        videoRoundEnabled
    };
};

const buildInterviewAttemptArchive = async (assignment, interview, reassignedAt, cleanReason, reassignedBy) => {
    let aiReport = interview?.aiReport || null;
    const chatTranscript = safeParseJSON(interview?.chatTranscript, []);
    const videoRounds = getCompletedVideoRounds(interview);
    const mcqResults = safeParseJSON(interview?.mcqResults, []);
    const mcqQuestions = safeParseJSON(assignment?.mcqQuestions, []);

    if (interview && !aiReport) {
        const mcqScore = mcqResults.length > 0
            ? Math.round((mcqResults.filter(r => r.isCorrect).length / mcqResults.length) * 100)
            : null;
        const generatedReport = await generateReport(interview.jobRole || assignment.jobRole || 'Unknown Role', chatTranscript, videoRounds, {
            includeChatScore: Number(interview.questionCount ?? assignment.questionCount ?? 0) > 0,
            mcqResults: mcqResults.length > 0 ? mcqResults : null,
            mcqScore
        });
        aiReport = JSON.stringify(generatedReport);
    }

    return {
        assignmentId: assignment.id,
        interviewId: assignment.interviewId || interview?.id || null,
        reassignedAt,
        reason: cleanReason,
        reassignedBy,
        archivedInterview: interview ? {
            id: interview.id,
            jobRole: interview.jobRole,
            questionCount: interview.questionCount,
            videoQuestionCount: interview.videoQuestionCount,
            chatTranscript: interview.chatTranscript || "[]",
            videoRounds: interview.videoRounds || "[]",
            mcqResults: interview.mcqResults || "[]",
            mcqQuestions: JSON.stringify(mcqQuestions),
            aiReport,
            cheatWarnings: interview.cheatWarnings || 0,
            proctoringSnapshots: interview.proctoringSnapshots || null,
            createdAt: interview.createdAt
        } : null
    };
};

// The resume as an AI interviewer may see it: no contact details, first name only.
const resumeForModel = (application) => maskForInterview(
    application.resumeText || application.candidate?.resumeText || '', { candidateName: application.candidate?.name },
);

const getAssignedInterviewConfig = async ({ application, assignment, settings }) => {
    const mcqCount = parseNonNegativeInt(settings.mcqQuestions, 0);
    const referenceQuestions = safeParseJSON(assignment.sampleQuestions, []);
    let generatedMcqQuestions = [];
    if (mcqCount > 0) {
        const jdText = [
            application.job?.description,
            application.job?.requiredSkills,
            application.job?.preferredSkills,
            referenceQuestions.map((q) => q?.question || q).join('\n')
        ].filter(Boolean).join('\n\n');
        generatedMcqQuestions = await generateMcqQuestions(
            assignment.jobRole || application.job?.title,
            jdText,
            mcqCount,
            {
                referenceQuestions: referenceQuestions.map((q) => q?.question || q),
                resumeText: resumeForModel(application)
            }
        );
    }

    const chatCount = Math.max(0, Number(assignment.questionCount ?? 10));
    const videoCount = Math.max(0, Number(assignment.videoQuestionCount ?? 0));
    const chatSlots = referenceQuestions.slice(0, chatCount);
    const videoSlots = referenceQuestions.slice(chatSlots.length, chatSlots.length + videoCount);
    if (videoCount > 0 && videoSlots.length === 0) {
        videoSlots.push(...referenceQuestions.slice(0, videoCount));
    }

    return {
        generatedMcqQuestions,
        referenceQuestions,
        chatCount,
        videoCount,
        chatSlots,
        videoSlots
    };
};

const resetInterviewForAssignedAttempt = async ({ interviewId, application, assignment, config }) => {
    const interview = await prisma.interview.update({
        where: { id: interviewId },
        data: {
            candidateId: application.candidateId,
            jobRole: assignment.jobRole || application.job?.title,
            resumeText: application.resumeText || application.candidate?.resumeText || "No resume provided.",
            techStack: assignment.techStack || null,
            experienceYears: assignment.experienceYears || (application.totalExperience ? Math.round(application.totalExperience) : null),
            sampleQuestions: config.referenceQuestions.length > 0
                ? JSON.stringify({ chatSlots: config.chatSlots, videoSlots: config.videoSlots })
                : null,
            questionCount: config.chatCount,
            videoQuestionCount: config.videoCount,
            chatTranscript: JSON.stringify([
                { sender: 'ai', text: "Welcome. Please briefly introduce yourself and your current role." }
            ]),
            videoPath: null,
            videoTopic: null,
            videoTranscript: null,
            videoRounds: "[]",
            mcqResults: "[]",
            cheatWarnings: 0,
            aiReport: null,
            proctoringSnapshots: Prisma.DbNull // a plain null is refused for a Json column
        }
    });

    ragService.getOrCreateVectorStore(interview.id, resumeForModel(application))
        .catch((err) => console.error('[AssignedInterview] RAG init failed:', err));

    return interview;
};

const reconcileCompletedAiRound = async (application, assignment, flowState) => {
    const allPartsCompleted = flowState.settings.workflow === 'ai_round'
        && flowState.mcqCompleted
        && flowState.chatCompleted
        && flowState.videoCompleted;
    if (!allPartsCompleted) return { application, assignment };

    const assignmentNeedsUpdate = assignment.status !== 'COMPLETED';
    const applicationNeedsUpdate = application.pipelineStage === 'ai_round'
        || (application.pipelineStage === 'ai_review' && application.status !== 'interview_completed');
    if (!assignmentNeedsUpdate && !applicationNeedsUpdate) return { application, assignment };

    const completedSettings = {
        ...flowState.settings,
        aiRoundCompletedAt: flowState.settings.aiRoundCompletedAt || new Date().toISOString()
    };
    const updates = [];

    if (assignmentNeedsUpdate) {
        updates.push(prisma.interviewAssignment.update({
            where: { id: assignment.id },
            data: {
                status: 'COMPLETED',
                settings: JSON.stringify(completedSettings)
            }
        }));
    }
    if (applicationNeedsUpdate) {
        updates.push(prisma.application.update({
            where: { id: application.id },
            data: { status: 'interview_completed', pipelineStage: 'ai_review' }
        }));
    }
    if (assignmentNeedsUpdate) {
        updates.push(prisma.activityLog.create({
            data: {
                applicationId: application.id,
                action: 'interview_completed',
                details: JSON.stringify({
                    assignmentId: assignment.id,
                    interviewId: assignment.interview?.id || null,
                    workflow: 'ai_round',
                    reconciled: true
                })
            }
        }));
    }

    await prisma.$transaction(updates);
    return {
        application: applicationNeedsUpdate
            ? { ...application, status: 'interview_completed', pipelineStage: 'ai_review' }
            : application,
        assignment: assignmentNeedsUpdate
            ? { ...assignment, status: 'COMPLETED', settings: JSON.stringify(completedSettings) }
            : assignment
    };
};

const createAssignedInterview = async ({ application, assignment }) => {
    const settings = safeParseObject(assignment.settings, {});
    const config = await getAssignedInterviewConfig({ application, assignment, settings });

    const interview = await prisma.interview.create({
        data: {
            candidateId: application.candidateId,
            jobRole: assignment.jobRole || application.job?.title,
            resumeText: application.resumeText || application.candidate?.resumeText || "No resume provided.",
            techStack: assignment.techStack || null,
            experienceYears: assignment.experienceYears || (application.totalExperience ? Math.round(application.totalExperience) : null),
            sampleQuestions: config.referenceQuestions.length > 0
                ? JSON.stringify({ chatSlots: config.chatSlots, videoSlots: config.videoSlots })
                : null,
            questionCount: config.chatCount,
            videoQuestionCount: config.videoCount,
            mcqResults: "[]",
            chatTranscript: JSON.stringify([
                { sender: 'ai', text: "Welcome. Please briefly introduce yourself and your current role." }
            ])
        }
    });

    ragService.getOrCreateVectorStore(interview.id, resumeForModel(application))
        .catch((err) => console.error('[AssignedInterview] RAG init failed:', err));

    await prisma.interviewAssignment.update({
        where: { id: assignment.id },
        data: {
            interviewId: interview.id,
            mcqQuestions: JSON.stringify(config.generatedMcqQuestions)
        }
    });

    await prisma.application.update({
        where: { id: application.id },
        data: { status: 'interview_in_progress' }
    });

    return { interview, mcqQuestions: config.generatedMcqQuestions };
};

const getResumeFromUserProfile = (user) => {
    if (!user || (!user.resumeText && !user.resumeUrl && !user.resumeFileName)) {
        return null;
    }

    return {
        resumeText: user.resumeText || '',
        resumeUrl: user.resumeUrl || null,
        resumeFileName: user.resumeFileName || null,
        resumeHash: user.resumeHash || null
    };
};

const getResumeFromApplication = (application) => {
    if (!application || (!application.resumeText && !application.resumeUrl && !application.resumeFileName)) {
        return null;
    }

    return {
        resumeText: application.resumeText || '',
        resumeUrl: application.resumeUrl || null,
        resumeFileName: application.resumeFileName || null,
        resumeHash: application.resumeHash || null
    };
};

const safeParseList = (value) => {
    if (Array.isArray(value)) return value;
    if (!value) return [];
    try {
        const parsed = typeof value === 'string' ? JSON.parse(value) : value;
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
};

const normalizeTextField = (value) => {
    const text = String(value || '').trim();
    return text || null;
};

const normalizeLpaValue = (value, label) => {
    if (value == null || value === '') return null;
    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric < 0) {
        throw new Error(`${label} must be a valid number in LPA.`);
    }
    return numeric.toString();
};

const normalizeExperienceEntries = (entries) => safeParseList(entries)
    .map((item) => ({
        company: String(item?.company || '').trim(),
        role: String(item?.role || '').trim(),
        duration: String(item?.duration || '').trim(),
        location: String(item?.location || '').trim(),
        description: String(item?.description || '').trim()
    }))
    .filter((item) => item.company || item.role || item.duration || item.location || item.description);

const normalizeEducationEntries = (entries) => safeParseList(entries)
    .map((item) => ({
        institution: String(item?.institution || '').trim(),
        degree: String(item?.degree || '').trim(),
        fieldOfStudy: String(item?.fieldOfStudy || '').trim(),
        year: String(item?.year || '').trim(),
        grade: String(item?.grade || '').trim()
    }))
    .filter((item) => item.institution || item.degree || item.fieldOfStudy || item.year || item.grade);

const normalizeProjectEntries = (entries) => safeParseList(entries)
    .map((item) => ({
        name: String(item?.name || '').trim(),
        technologies: Array.isArray(item?.technologies)
            ? item.technologies.map((technology) => String(technology || '').trim()).filter(Boolean)
            : String(item?.technologies || '')
                .split(',')
                .map((technology) => technology.trim())
                .filter(Boolean),
        description: String(item?.description || '').trim()
    }))
    .filter((item) => item.name || item.technologies.length || item.description);

// ─── Submit Application (Candidate) ───
const submitApplication = async (req, res) => {
    try {
        const {
            jobId, fullName, email, phone, location, linkedIn, github,
            totalExperience, currentCompany, currentCTC,
            expectedCTC, noticePeriod, workAuthorization,
            questionnaireAnswers, resumeSourceType, resumeSourceId,
            experienceDetails, educationDetails, projectDetails
        } = req.body;
        const candidateId = req.user.userId;

        // Check if already applied
        const existing = await prisma.application.findFirst({
            where: { jobId, candidateId }
        });
        if (existing) {
            return res.status(400).json({ error: 'You have already applied for this job.' });
        }

        // Check job exists and is published
        const job = await prisma.job.findUnique({
            where: { id: jobId },
            include: { createdBy: { select: { id: true, name: true, email: true } } }
        });
        if (!job) return res.status(404).json({ error: 'Job not found' });
        if (job.status !== 'published') return res.status(400).json({ error: 'This job is not accepting applications' });

        const currentUser = await prisma.candidate.findUnique({ where: { id: candidateId } });
        if (!currentUser) return res.status(404).json({ error: 'User not found' });

        const normalizedEmail = String(email || currentUser.email || '').trim().toLowerCase();
        if (!normalizedEmail) {
            return res.status(400).json({ error: 'Email is required.' });
        }

        const emailChanged = normalizedEmail !== normalizeEmail(currentUser.email);
        if (emailChanged && await emailInUse(normalizedEmail)) {
            return res.status(400).json({ error: 'Email already in use by another account' });
        }

        // Parse photo if uploaded or provided as data URL
        let photoUrl;
        try {
            photoUrl = await photoUrlFrom({ file: req.files?.photo?.[0], dataUrl: req.body.photo || req.body.photoDataUrl, uniqueKey: `${candidateId}_${jobId}_${Date.now()}` });
        } catch (photoErr) {
            if (!photoErr.status) throw photoErr;
            return res.status(photoErr.status).json({ error: photoErr.message, code: photoErr.code });
        }

        // The shared demo candidate can apply, but the form does not rewrite who they are.
        if (!(isDemoMode() && isDemoAccountId(candidateId))) {
            await prisma.candidate.update({
                where: { id: candidateId },
                data: {
                    name: normalizeTextField(fullName),
                    email: normalizedEmail,
                    phone: normalizeTextField(phone),
                    location: normalizeTextField(location),
                    linkedIn: normalizeTextField(linkedIn),
                    github: normalizeTextField(github),
                    ...(photoUrl ? { photoUrl } : {})
                }
            });
            if (emailChanged) await moveInvitations({ candidateId, from: currentUser.email, to: normalizedEmail });
        }

        // Parse resume if uploaded
        let resumeText = '';
        let resumeUrl = null;
        let resumeFileName = null;
        let resumeHash = null;
        let resumeReused = false;
        let ingestionIntegrityJson = null;
        const resumeFile = req.files?.resume?.[0] || req.file;

        if (resumeFile) {
            try {
                const dataBuffer = await readFileToBuffer(resumeFile);

                resumeHash = getResumeHash(dataBuffer);
                // Every upload gets the ingestion the scoring engine relies on:
                // PDF/DOCX extraction with OCR fallback for scanned documents, not a
                // plain pdf-parse call, which can flatten a resume onto one line with
                // no \n at all.
                const extracted = await extractResumeWithStyles(dataBuffer, resumeFile.originalname);
                resumeText = extracted.text;
                // Computed here, once, while this file's styledRuns still exist; it
                // cannot be recomputed later (see integrityGate.js's header) and is
                // never a refusal. Recorded even when resumeText below ends up
                // replaced by an identical previously-stored resume (the reuse
                // branch just avoids storing the file twice; the finding is still
                // about what this upload's file actually rendered).
                ingestionIntegrityJson = {
                    hiddenTextFindings: hiddenTextFindingsAt({
                        styledRuns: extracted.styledRuns,
                        backgroundColor: extracted.backgroundColor,
                    }),
                };
                // Language, unlike hidden text, stops ingestion outright
                // (integrityGate.js's one refusal), before storage, same as every
                // other upload path.
                const integrityProblem = checkIngestionIntegrity({ text: resumeText });
                if (integrityProblem) {
                    return res.status(422).json({ error: integrityProblem.reason, code: integrityProblem.code });
                }
                const candidateResume = { resumeText, resumeHash };
                let storedResume = isSameResume(candidateResume, getResumeFromUserProfile(currentUser))
                    ? getResumeFromUserProfile(currentUser)
                    : null;
                if (!storedResume) {
                    const previousApplications = await prisma.application.findMany({
                        where: { candidateId },
                        select: { resumeText: true, resumeUrl: true, resumeFileName: true, resumeHash: true }
                    });
                    storedResume = previousApplications
                        .map(getResumeFromApplication)
                        .find((existingResume) => isSameResume(candidateResume, existingResume)) || null;
                }
                if (storedResume) {
                    resumeText = storedResume.resumeText || resumeText;
                    resumeUrl = storedResume.resumeUrl;
                    resumeFileName = storedResume.resumeFileName || resumeFile.originalname;
                    resumeHash = storedResume.resumeHash || resumeHash;
                    resumeReused = true;
                } else if (!(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET)) {
                    // Which storage backend a resume lands in is infrastructure, not a
                    // screeningEngine choice, so it depends only on whether Cloudinary is
                    // configured. Without CLOUDINARY_CLOUD_NAME/API_KEY/API_SECRET an
                    // upload there fails with "Must supply api_key", so it falls back to
                    // the storage driver (local disk by default, Supabase if configured).
                    const stored = await getServices().storage.put(dataBuffer, { fileName: resumeFile.originalname, prefix: 'resumes' });
                    resumeUrl = stored.url;
                    resumeFileName = resumeFile.originalname;
                } else {
                    const uploadResult = await uploadBufferAsRaw({
                        buffer: dataBuffer,
                        folder: 'interview-agent/applications',
                        originalName: resumeFile.originalname,
                        publicIdPrefix: 'application_resume',
                        uniqueKey: `${candidateId}_${jobId}_${Date.now()}`
                    });
                    resumeUrl = uploadResult?.secure_url || null;
                    resumeFileName = resumeFile.originalname;
                }
            } catch (err) {
                console.error('[submitApplication] Resume file error:', err);
                return res.status(400).json(resumeProblem(err));
            }
        }

        // Reuse a previously saved resume when requested
        if (!resumeText && resumeSourceType === 'application' && resumeSourceId) {
            const sourceApplication = await prisma.application.findFirst({
                where: { id: resumeSourceId, candidateId },
                select: { resumeText: true, resumeUrl: true, resumeFileName: true, resumeHash: true }
            });
            const selectedResume = getResumeFromApplication(sourceApplication);
            if (selectedResume) {
                resumeText = selectedResume.resumeText;
                resumeUrl = selectedResume.resumeUrl;
                resumeFileName = selectedResume.resumeFileName;
                resumeHash = selectedResume.resumeHash;
                resumeReused = true;
            }
        }

        // Fallback: use user's stored profile resume
        if (!resumeText) {
            const selectedResume = getResumeFromUserProfile(currentUser);
            if (selectedResume) {
                resumeText = selectedResume.resumeText;
                resumeUrl = selectedResume.resumeUrl;
                resumeFileName = selectedResume.resumeFileName;
                resumeHash = selectedResume.resumeHash;
                resumeReused = true;
            }
        }

        if (!resumeText && !resumeUrl && !resumeFileName) {
            return res.status(400).json({ error: 'Please upload a resume or select one of your saved resumes.' });
        }

        const normalizedCurrentCTC = normalizeLpaValue(currentCTC, 'Current CTC');
        const normalizedExpectedCTC = normalizeLpaValue(expectedCTC, 'Expected CTC');
        const normalizedExperienceDetails = normalizeExperienceEntries(experienceDetails);
        const normalizedEducationDetails = normalizeEducationEntries(educationDetails);
        const normalizedProjectDetails = normalizeProjectEntries(projectDetails);
        const screeningQuestions = safeParseList(job.screeningQuestions);
        const parsedAnswers = safeParseList(questionnaireAnswers);
        const missingRequiredQuestions = screeningQuestions.filter((question) => {
            const questionText = typeof question === 'string' ? question : (question?.question || question?.text || String(question || ''));
            if (question?.required === false) return false;
            const answer = parsedAnswers.find((entry) => entry?.question === questionText);
            return !String(answer?.answer || '').trim();
        });
        if (missingRequiredQuestions.length > 0) {
            const missingTextList = missingRequiredQuestions
                .map(q => typeof q === 'string' ? q : (q?.question || q?.text || 'question'))
                .filter(Boolean)
                .join(', ');
            return res.status(400).json({
                error: `Please answer mandatory screening question${missingRequiredQuestions.length > 1 ? 's' : ''}: ${missingTextList}`
            });
        }

        // Another account on this job with the same resume, phone or email? Advisory:
        // recorded on the row, shown in the applicants list, never blocking.
        let duplicateOfId = null;
        try {
            const duplicate = await createDedup({ db: prisma }).findDuplicate({
                jobId, candidateId, resumeHash, phone, email: normalizedEmail,
            });
            duplicateOfId = duplicate ? duplicate.applicationId : null;
        } catch (err) {
            console.error('[submitApplication] duplicate check failed (continuing):', err.message);
        }

        const application = await prisma.application.create({
            data: {
                jobId,
                candidateId,
                duplicateOfId,
                totalExperience: totalExperience ? parseFloat(totalExperience) : null,
                currentCompany: normalizeTextField(currentCompany),
                currentCTC: normalizedCurrentCTC,
                expectedCTC: normalizedExpectedCTC,
                noticePeriod: normalizeTextField(noticePeriod),
                workAuthorization: normalizeTextField(workAuthorization),
                experienceDetails: JSON.stringify(normalizedExperienceDetails),
                educationDetails: JSON.stringify(normalizedEducationDetails),
                projectDetails: JSON.stringify(normalizedProjectDetails),
                resumeUrl,
                resumeFileName,
                resumeText,
                resumeHash,
                ingestionIntegrityJson,
                photoUrl: photoUrl || currentUser.photoUrl || null,
                questionnaireAnswers: JSON.stringify(parsedAnswers),
                submissionSource: 'candidate_self',
                submittedById: candidateId,
                submittedByName: normalizeTextField(fullName) || currentUser.name || currentUser.email,
                submittedByRole: 'candidate',
                status: 'applied',
                pipelineStage: 'applied'
            }
        });

        // Persist resume to the user's profile so it becomes the canonical reference
        // for deduplication in future applications. Only set if the profile is currently empty
        // (we don't overwrite a deliberately different profile resume).
        if (!currentUser.resumeUrl && !currentUser.resumeText && (resumeUrl || resumeText)) {
            prisma.candidate.update({
                where: { id: candidateId },
                data: {
                    ...(resumeText     && { resumeText }),
                    ...(resumeUrl      && { resumeUrl }),
                    ...(resumeFileName && { resumeFileName }),
                    ...(resumeHash     && { resumeHash })
                }
            }).catch(err => console.error('[submitApplication] Failed to sync resume to profile:', err));
        }

        // Persist verified experience, education, and projects to relational candidate tables
        syncCandidateProfileData(candidateId, {
            experiences: normalizedExperienceDetails,
            educations: normalizedEducationDetails,
            projects: normalizedProjectDetails
        }).catch(err => console.error('[submitApplication] Failed to sync profile tables:', err));

        // Create activity log
        await prisma.activityLog.create({
            data: {
                applicationId: application.id,
                action: 'application_submitted',
                details: JSON.stringify({ candidateId, jobId, submissionSource: 'candidate_self' })
            }
        });

        emailService.sendApplicationSubmittedEmail(
            normalizeTextField(fullName) || currentUser.name || 'Candidate',
            normalizedEmail,
            job.title,
            application.id
        ).catch(err => console.error('[EmailService] Failed to send application confirmation email:', err));

        if (job.createdBy?.email) {
            emailService.sendNewApplicationRecruiterEmail(
                job.createdBy.name || 'Recruiter',
                job.createdBy.email,
                normalizeTextField(fullName) || currentUser.name || normalizedEmail,
                job.title,
                application.id
            ).catch(err => console.error('[EmailService] Failed to send recruiter new application email:', err));
        }

        // Durable, not fire-and-forget: a leased ScoringJob row survives a
        // restart, unlike an in-process promise.
        const { getScoringQueue } = require('../services/jobs');
        await getScoringQueue().enqueueScore({ applicationId: application.id });

        res.status(201).json({
            applicationId: application.id,
            message: resumeReused ? 'Application submitted using your existing resume.' : 'Application submitted successfully',
            resumeReused
        });
    } catch (err) {
        console.error('[submitApplication] Error:', err);
        if (err.message?.includes('must be a valid number in LPA')) {
            return res.status(400).json({ error: err.message });
        }
        res.status(500).json({ error: err.message });
    }
};

// ─── Background ATS Scoring ───
// ─── The application row's copy of a score ───
//
// Application carries a denormalised copy of its latest CandidateScore
// (atsScore, atsBreakdown, matchedSkills, missingSkills, aiSummary) so lists
// can render without a join. Every path that produces a score writes it
// through here, in the one shape the candidate page reads
// (utils/advancedAtsDisplay.js).
const writeScoreToApplication = async ({ application, score, parsedResumeJson, extra = {}, prismaClient = prisma }) => {
    const { buildApplicationScoreCopy } = require('../utils/advancedAtsDisplay');
    const rubricRules = score.rubricVersionId
        ? await prismaClient.rubricRule.findMany({ where: { rubricVersionId: score.rubricVersionId } })
        : [];
    // Which of the job's required skills this rubric does not score: a rubric frozen without the coverage
    // check reads as fully assessed otherwise. Deterministic, no model; a failure costs the notice, never
    // the score. The rubric's DSL rules also say which skills each rule checks, which is what the skill
    // pills are decided from.
    let coverageNotice = null;
    let rubricDslRules = null;
    try {
        const jobRow = application.job && application.job.description !== undefined
            ? application.job
            : await prismaClient.job.findUnique({ where: { id: application.jobId }, select: { description: true, requiredSkills: true } });
        const rubricVersion = score.rubricVersionId
            ? await prismaClient.rubricVersion.findUnique({ where: { id: score.rubricVersionId }, select: { rubricDsl: true } })
            : null;
        coverageNotice = uncheckedNoticeFor({ job: jobRow, rubricVersion });
        const dsl = rubricVersion && rubricVersion.rubricDsl;
        rubricDslRules = (dsl && dsl.rubric_dsl && Array.isArray(dsl.rubric_dsl.rules)) ? dsl.rubric_dsl.rules
            : (dsl && Array.isArray(dsl.rules) ? dsl.rules : null);
    } catch {
        coverageNotice = null;
    }
    // The skills the job asked for, checked against this resume: what the KEY
    // SKILLS column is supposed to show. Required first, then preferred.
    const jobSkills = [
        ...safeParseList(application.job?.requiredSkills),
        ...safeParseList(application.job?.preferredSkills),
    ];
    // The one shape the candidate page, the applicants list and the PDF read (utils/advancedAtsDisplay.js). atsScore in
    // it is the computed score, the number the ring shows; the banded overallScore stays on the score row.
    const copy = buildApplicationScoreCopy({ score, rubricRules, rubricDslRules, parsedResumeJson, jobSkills, coverageNotice });
    const { atsBreakdown, matched, missing } = copy;

    const data = {
        atsScore: copy.atsScore,
        atsBreakdown: JSON.stringify(atsBreakdown),
        matchedSkills: JSON.stringify(matched),
        missingSkills: JSON.stringify(missing),
        // The one-sentence read, shown under the candidate's name in the applicants list: the number and the reason
        // for it ("78/100: meets 5 of 6 requirements; missing Go"), not a headline welded to every strength.
        aiSummary: copy.aiSummary || null,
        ...(parsedResumeJson ? { parsedResume: JSON.stringify(parsedResumeJson) } : {}),
        ...extra,
    };
    await prismaClient.application.update({ where: { id: application.id }, data });
    return { atsBreakdown, matched, missing, data };
};

// The application's copy can fall behind the score of record: the eval runner re-scores
// through the production path and persists CandidateScore rows without touching the
// application. On read, syncApplicationWithLatestScore rebuilds the copy when the newest
// score is not the one it was built from, and persists it, so the page always shows the
// latest score in the current shape. Its prismaClient argument is an injection seam that
// lets a test run it without a database.
//
// isBreakdownCurrent is the single source of truth for "is this stored atsBreakdown copy
// current?", shared with scripts/syncApplicationScores.js so there is only one staleness
// rule. Two kinds of copy are stale even when they point at the latest score: one with no
// 'p0Score' key at all (buildAdvancedAtsBreakdown always sets it, if only to null), and one
// written by older display code (advancedAtsDisplay.ATS_DISPLAY_VERSION), which can carry
// stale card lines, unguarded years prose or an unquoted red flag.
const isBreakdownCurrent = (stored, latestId) => (
    Boolean(stored) && stored.engine === 'advanced' && stored.scoreId === latestId && 'p0Score' in stored
    && Number(stored.displayVersion) >= ATS_DISPLAY_VERSION
);

const syncApplicationWithLatestScore = async (application, { prismaClient = prisma } = {}) => {
    let stored = null;
    try { stored = JSON.parse(application.atsBreakdown || 'null'); } catch { stored = null; }
    const latestId = (await prismaClient.candidateScore.findFirst({
        where: { applicationId: application.id },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
    }))?.id;
    if (!latestId) return application;
    // Rebuilt here with no model call: writeScoreToApplication only re-shapes the
    // already-persisted CandidateScore row.
    if (isBreakdownCurrent(stored, latestId)) return application;

    // summaryJson/lensJson are encrypted at rest; the screening services' db
    // client decrypts them. parsedResume on the application is what scoring
    // persisted (decrypted by this controller's own client).
    const { getServices } = require('../services/screeningBridge');
    const score = await getServices().db.candidateScore.findUnique({ where: { id: latestId } });
    if (!score) return application;
    let parsedResumeJson = null;
    try { parsedResumeJson = application.parsedResume ? JSON.parse(application.parsedResume) : null; } catch { parsedResumeJson = null; }

    const { data } = await writeScoreToApplication({ application, score, parsedResumeJson, prismaClient });
    return Object.assign(application, data);
};

// `force` is the recruiter's explicit "score it again anyway" (POST /ats/score
// with force: true). Every other caller, such as the scoring queue or the re-score
// button without force, gets the stored score back when nothing it was computed from
// changed (services/screening/scoreReuse.js).
const processATSScore = async (applicationId, { force = false } = {}) => {
    const application = await prisma.application.findUnique({
        where: { id: applicationId },
        include: { job: true }
    });
    if (!application) return;

    if (shouldWaitForScreening(application, application.job)) {
        const screening = getScreeningCompletion(application.job.screeningQuestions, application.questionnaireAnswers);
        const error = new Error(
            `ATS scoring is waiting for screening answers (${screening.answeredCount}/${screening.questionCount} answered). ` +
            'Enter the answers or complete the AI phone screening first.'
        );
        error.statusCode = 409;
        error.code = 'SCREENING_ANSWERS_REQUIRED';
        throw error;
    }

    // Every application is scored by the rubric-based engine: resume ingestion with OCR
    // fallback, PII masking, and evidence-gated scoring against the rubric a recruiter
    // reviewed and froze for this job.
    //
    // A job whose rubric nobody has finalised yet is not scored and not failed:
    // the candidate waits, visibly, until a person finalises the rubric, at
    // which point screeningRubricController's freeze scores everyone waiting.
    // Writing a score here from an unreviewed rubric would defeat the gate; a
    // thrown 500 would read to the recruiter as a broken upload.
    //
    // Temperature-0 scoring of unchanged inputs is a resample, so for the same resume
    // against the same frozen rubric the stored score stands and no model is called. The
    // copy on the application is brought up to date from it, and a stale "Not scored"
    // reason from an earlier failed retry is cleared: this candidate has a valid score.
    if (!force) {
        const reusable = await findReusableScore(prisma, {
            applicationId, jobId: application.jobId, resumeText: application.resumeText,
        });
        if (reusable) {
            await syncApplicationWithLatestScore(application);
            if (application.atsFailureReason) {
                await prisma.application.update({ where: { id: applicationId }, data: { atsFailureReason: null } });
            }
            return {
                status: 'scored', reused: true, scoreId: reusable.id,
                overallScore: reusable.overallScore, classification: reusable.classification,
            };
        }
    }

    let score;
    let parsedResumeJson;
    try {
        ({ score, parsedResumeJson } = await runAdvancedScreening(applicationId));
    } catch (err) {
        if (err.code === 'RUBRIC_NOT_FROZEN') {
            await prisma.activityLog.create({
                data: {
                    applicationId,
                    action: 'ats_waiting_for_rubric',
                    details: JSON.stringify({ jobId: application.jobId, reason: err.message }),
                },
            });
            console.log(`[ATS] ${applicationId} is waiting for job ${application.jobId}'s rubric to be finalised.`);
            // Background callers (apply, batch) ignore this; the explicit re-score
            // endpoint turns it into the message the recruiter needs, instead of
            // "ATS scoring completed" over data that did not change.
            return { status: 'waiting_for_rubric', reason: err.message, hasDraft: Boolean(err.hasDraft), jobId: application.jobId };
        }
        throw err;
    }
    if (score.discarded) return { status: 'discarded', reason: 'run_cancelled' }; // nothing to persist

    // A score moves only an application nobody has decided on yet. The Shortlist
    // Decision panel's Hold / Reject (and Hired) change `status` alone and leave
    // pipelineStage at 'shortlist', so the stage by itself cannot tell "waiting
    // for a score" from "a recruiter already acted"; a rescore (single, freeze,
    // or batch-score ?all=true) refreshes the number and keeps the decision.
    // Re-read here, not from the row loaded before the model run: scoring takes
    // seconds to minutes, and a recruiter can act on the candidate meanwhile.
    const current = await prisma.application.findUnique({
        where: { id: applicationId },
        select: { status: true, pipelineStage: true },
    });
    const undecided = ['applied', 'ats_reviewed'].includes(current?.status);
    const remainsInAtsReview = undecided && ['applied', 'ats_review', 'shortlist'].includes(current?.pipelineStage);
    await writeScoreToApplication({
        application,
        score,
        parsedResumeJson,
        // atsFailureReason: null — a success clears the "Not scored" reason an
        // earlier failed job stored (services/jobs/index.js onSettled).
        extra: { atsFailureReason: null, ...(remainsInAtsReview ? { status: 'ats_reviewed', pipelineStage: 'shortlist' } : {}) },
    });

    await prisma.activityLog.create({
        data: {
            applicationId,
            action: 'ats_scored',
            details: JSON.stringify({
                engine: 'advanced',
                overallScore: score.overallScore,
                classification: score.classification,
                needsHumanReview: score.needsHumanReview,
            })
        }
    });
    return { status: 'scored', scoreId: score.id, overallScore: score.overallScore, classification: score.classification };
};

// ─── Get My Applications (Candidate) ───
const getMyApplications = async (req, res) => {
    try {
        const applications = await prisma.application.findMany({
            where: { candidateId: req.user.userId },
            orderBy: { createdAt: 'desc' },
            include: {
                job: {
                    select: { id: true, title: true, department: true, location: true, jobType: true, company: { select: { name: true } }, createdBy: { select: { companyName: true } } }
                }
            }
        });

        const enriched = await enrichWithAssignmentSummary(applications);
        res.json(enriched.map(applicationForCandidate));
    } catch (err) {
        console.error('[getMyApplications] Error:', err);
        res.status(500).json({ error: err.message });
    }
};


// ─── Get Single Application Detail (Candidate) ───
const getMyCandidateApplication = async (req, res) => {
    try {
        const app = await prisma.application.findUnique({
            where: { id: req.params.id },
            include: {
                job: {
                    select: {
                        id: true, title: true, department: true, location: true,
                        jobType: true, workMode: true, description: true,
                        requiredSkills: true, preferredSkills: true,
                        minExperience: true, maxExperience: true,
                        salaryMin: true, salaryMax: true,
                        company: { select: { name: true } }, createdBy: { select: { companyName: true } }
                    }
                }
            }
        });
        if (!app) return res.status(404).json({ error: 'Application not found' });
        if (app.candidateId !== req.user.userId) return res.status(403).json({ error: 'Forbidden' });

        // interviewAssignment is stored as a plain ID, not a Prisma relation — fetch separately
        let interviewAssignment;
        if (app.interviewAssignmentId) {
            let assignment = await prisma.interviewAssignment.findUnique({
                where: { id: app.interviewAssignmentId },
                include: {
                    interview: {
                        select: {
                            id: true,
                            questionCount: true,
                            videoQuestionCount: true,
                            chatTranscript: true,
                            videoRounds: true,
                            mcqResults: true
                        }
                    }
                }
            });
            if (assignment) {
                const flowState = getAssignmentInterviewState(assignment, assignment.interview);
                const reconciled = await reconcileCompletedAiRound(app, assignment, flowState);
                Object.assign(app, reconciled.application);
                assignment = reconciled.assignment;
                interviewAssignment = assignmentForCandidate(assignment, flowState);
            }
        }

        res.json({ ...applicationForCandidate(app), interviewAssignment });
    } catch (err) {
        console.error('[getMyCandidateApplication] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Get Applicants for a Job (HR/Admin) ───
const getApplicantsByJob = async (req, res) => {
    try {
        const { jobId } = req.params;
        const { status, sortBy, sortOrder, search, includeRejected, atsRange } = req.query;

        const job = await prisma.job.findUnique({ where: { id: jobId }, select: { companyId: true, groupId: true } });
        if (!job) return res.status(404).json({ error: 'Job not found' });

        const allocatedIds = await getAllocatedCompanyIds(req.user);
        if (allocatedIds !== null && job.companyId && !allocatedIds.includes(job.companyId)) {
            return res.status(403).json({ error: 'Access denied: You can only view applicants for your allocated companies' });
        }

        const where = { jobId };
        const isCompanyUser = isCompanyPortalUser(req.user);

        if (req.user?.companyId && isCompanyUser) {
            if (job.companyId !== req.user.companyId) {
                return res.status(403).json({ error: 'Access denied: You can only view applicants for your company' });
            }
            if (req.user.groupId && job.groupId && job.groupId !== req.user.groupId) {
                return res.status(403).json({ error: 'Access denied: You can only view applicants for your assigned group' });
            }
            where.OR = [
                { clientSubmission: { isNot: null } },
                { pipelineStage: 'client_submission' }
            ];
        }

        const filter = applicantFilter({ status, includeRejected });
        where.AND = filter.conditions;

        // The ATS score range is applied below, in memory, on the headline the ring shows
        // (utils/atsHeadlineRange.js): Application.atsScore is the banded rank key, a different number.

        let applications = await prisma.application.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            select: APPLICANT_LIST_SELECT
        });

        applications = filterByAtsRange(applications, atsRange);

        // Search filter
        if (search) {
            const s = search.toLowerCase();
            applications = applications.filter(a =>
                (a.candidate?.name || '').toLowerCase().includes(s) ||
                (a.candidate?.email || '').toLowerCase().includes(s)
            );
        }

        // Sorting
        if (sortBy === 'atsScore') {
            // The headline the ring shows, not the banded rank key (utils/atsHeadlineRange.js).
            sortByHeadline(applications, sortOrder);
        } else if (sortBy === 'experience') {
            applications.sort((a, b) => sortOrder === 'asc'
                ? (a.totalExperience || 0) - (b.totalExperience || 0)
                : (b.totalExperience || 0) - (a.totalExperience || 0));
        } else if (sortBy === 'date') {
            applications.sort((a, b) => sortOrder === 'asc'
                ? new Date(a.createdAt) - new Date(b.createdAt)
                : new Date(b.createdAt) - new Date(a.createdAt));
        }

        res.json((await enrichWithAssignmentSummary(applications)).filter(filter.check).map(applicantListRow));
    } catch (err) {
        console.error('[getApplicantsByJob] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Get All Applicants (HR/Admin) ───
const getAllApplicants = async (req, res) => {
    try {
        const { status, jobId, sortBy, sortOrder, search, includeRejected, atsRange } = req.query;
        const where = {};
        const isCompanyUser = isCompanyPortalUser(req.user);

        const allocatedIds = await getAllocatedCompanyIds(req.user);
        if (allocatedIds !== null) {
            const jobWhere = { companyId: { in: allocatedIds } };
            if (req.user?.groupId) {
                jobWhere.OR = [
                    { groupId: req.user.groupId },
                    { group: { id: req.user.groupId } },
                    { group: { groupId: req.user.groupId } }
                ];
            }
            where.job = jobWhere;
            if (isCompanyUser) {
                where.OR = [
                    { clientSubmission: { isNot: null } },
                    { pipelineStage: 'client_submission' }
                ];
            }
        }

        const filter = applicantFilter({ status, includeRejected });
        where.AND = filter.conditions;
        if (jobId) where.jobId = jobId;

        // The ATS score range is applied below, in memory, on the headline the ring shows
        // (utils/atsHeadlineRange.js): Application.atsScore is the banded rank key, a different number.

        let applications = await prisma.application.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            select: APPLICANT_LIST_SELECT
        });

        applications = filterByAtsRange(applications, atsRange);

        if (search) {
            const s = search.toLowerCase();
            applications = applications.filter(a =>
                (a.candidate?.name || '').toLowerCase().includes(s) ||
                (a.candidate?.email || '').toLowerCase().includes(s) ||
                (a.job?.title || '').toLowerCase().includes(s)
            );
        }

        if (sortBy === 'atsScore') {
            // The headline the ring shows, not the banded rank key (utils/atsHeadlineRange.js).
            sortByHeadline(applications, sortOrder);
        } else if (sortBy === 'experience') {
            applications.sort((a, b) => sortOrder === 'asc'
                ? (a.totalExperience || 0) - (b.totalExperience || 0)
                : (b.totalExperience || 0) - (a.totalExperience || 0));
        } else if (sortBy === 'date') {
            applications.sort((a, b) => sortOrder === 'asc'
                ? new Date(a.createdAt) - new Date(b.createdAt)
                : new Date(b.createdAt) - new Date(a.createdAt));
        }

        res.json((await enrichWithAssignmentSummary(applications)).filter(filter.check).map(applicantListRow));
    } catch (err) {
        console.error('[getAllApplicants] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Company Access Helper ───
const checkCompanyAccess = async (req, application) => {
    const role = req.user?.role;
    const roles = Array.isArray(req.user?.roles) ? req.user.roles : (role ? [role] : []);
    const isInternalStaff = roles.some(r => ['super_admin', 'hr_admin', 'recruitment_manager', 'recruiter', 'employee', 'bdm', 'hiring_manager'].includes(r));
    if (isInternalStaff && !req.user?.companyId) {
        return true;
    }

    const allocatedIds = await getAllocatedCompanyIds(req.user);
    const targetCompanyId = application?.job?.companyId || application?.companyId;
    if (allocatedIds !== null && targetCompanyId && !allocatedIds.includes(targetCompanyId)) {
        return false;
    }
    const isCompanyUser = isCompanyPortalUser(req.user);
    if (isCompanyUser && req.user?.groupId && application?.job?.groupId) {
        const userGroupId = req.user.groupId;
        const jobGroupId = application.job.groupId;
        const jobGroupCode = application.job.group?.groupId;
        const jobGroupUuid = application.job.group?.id;
        const isMatch = (jobGroupId === userGroupId) || 
                        (jobGroupCode && jobGroupCode === userGroupId) || 
                        (jobGroupUuid && jobGroupUuid === userGroupId);
        if (!isMatch) {
            return false;
        }
    }
    return true;
};

// ─── Get Application Detail (HR/Admin) ───
// The page links to these with a plain <a href>, which cannot send a session header.
const signDocumentUrls = (stored) => JSON.stringify(
    safeParseJSON(stored, []).map((doc) => ({ ...doc, url: signFileUrl(doc.url) }))
);

// Any of these moving is something the open candidate page wants to show at once.
const readApplicationProgress = async (id) => {
    const [job, row] = await Promise.all([
        prisma.scoringJob.findFirst({ where: { applicationId: id, kind: 'score' }, orderBy: { createdAt: 'desc' }, select: { id: true, status: true, attempts: true } }),
        prisma.application.findUnique({ where: { id }, select: { updatedAt: true, _count: { select: { activities: true, notes: true } } } }),
    ]);
    return { pending: Boolean(job && ['queued', 'running'].includes(job.status)), fingerprint: JSON.stringify([job, row]) };
};

const getApplicationDetail = async (req, res) => {
    try {
        await longPoll.wait({
            key: `application:${req.params.id}`, viewer: req.user.userId, res, holdMs: 4000,
            read: () => readApplicationProgress(req.params.id),
        });

        const application = await prisma.application.findUnique({
            where: { id: req.params.id },
            include: {
                candidate: { select: { id: true, name: true, email: true, phone: true, location: true, linkedIn: true, github: true, resumeUrl: true, resumeFileName: true, photoUrl: true } },
                job: { include: { group: true } },
                clientSubmission: true,
                voiceScreenings: { orderBy: { createdAt: 'desc' }, take: 10 },
                notes: { include: { author: { select: { name: true } } }, orderBy: { createdAt: 'asc' } },
                activities: { orderBy: { createdAt: 'desc' } }
            }
        });

        const isCompanyUser = isCompanyPortalUser(req.user);

        if (!application) return res.status(404).json({ error: 'Application not found' });
        if (isCompanyUser) {
            if (!await checkCompanyAccess(req, application)) {
                return res.status(403).json({ error: 'Access denied: You do not have permission to view this application' });
            }
            const isSentToClient = Boolean(
                application.clientSubmission ||
                application.pipelineStage === 'client_submission'
            );
            if (!isSentToClient) {
                return res.status(403).json({ error: 'Access denied: Candidate details become visible only after admin sends candidate to client' });
            }
        } else {
            if (!await checkCompanyAccess(req, application)) {
                return res.status(403).json({ error: 'Access denied: You do not have permission to view this application' });
            }
        }
        if (isCompanyUser) application.voiceScreenings = [];

        if (req.user.role === 'employee') {
            const assignments = safeParseJSON(application.reviewerAssignments, []);
            if (!assignments.some((assignment) => assignment?.reviewerId === req.user.userId)) {
                return res.status(403).json({ error: 'This review task is not assigned to you.' });
            }
        }

        // Never show a breakdown older than the newest score row.
        try {
            await syncApplicationWithLatestScore(application);
        } catch (err) {
            console.error('[getApplicationDetail] could not sync the stored breakdown with the latest score:', err.message);
        }

        application.resumeViewerUrl = getResumeViewerUrl(application.resumeUrl);
        if (application.candidate) {
            application.candidate.resumeViewerUrl = getResumeViewerUrl(application.candidate.resumeUrl);
        }

        if (application.interviewAssignmentId) {
            let assignment = await prisma.interviewAssignment.findUnique({
                where: { id: application.interviewAssignmentId },
                include: {
                    interview: {
                        select: {
                            id: true,
                            questionCount: true,
                            videoQuestionCount: true,
                            chatTranscript: true,
                            videoRounds: true,
                            mcqResults: true,
                            aiReport: true,
                            proctoringSnapshots: true,
                            createdAt: true
                        }
                    }
                }
            });

            if (assignment) {
                const flowState = getAssignmentInterviewState(assignment, assignment.interview);
                const reconciled = await reconcileCompletedAiRound(application, assignment, flowState);
                Object.assign(application, reconciled.application);
                assignment = reconciled.assignment;
                const canAccessAiReport = canAccessApplicationAiReport(req.user, application);
                application.interviewAssignment = {
                    ...assignment,
                    interview: canAccessAiReport ? assignment.interview : redactInterviewAssessment(assignment.interview),
                    canAccessAiReport,
                    settings: flowState.settings,
                    completeBy: flowState.completeBy,
                    expired: flowState.expired,
                    chatCompleted: flowState.chatCompleted,
                    videoCompleted: flowState.videoCompleted,
                    videoRoundEnabled: flowState.videoRoundEnabled
                };
            }
        }

        const previousResults = safeParseObject(application.interviewResults, {});
        const aiInterviewHistory = Array.isArray(previousResults.aiInterviewHistory)
            ? previousResults.aiInterviewHistory
            : [];
        const previousInterviewIds = [...new Set(aiInterviewHistory.map((entry) => entry?.interviewId).filter(Boolean))];
        if (previousInterviewIds.length > 0 && canAccessApplicationAiReport(req.user, application)) {
            const previousInterviews = await prisma.interview.findMany({
                where: { id: { in: previousInterviewIds } },
                select: {
                    id: true,
                    aiReport: true,
                    questionCount: true,
                    videoQuestionCount: true,
                    mcqResults: true,
                    proctoringSnapshots: true,
                    createdAt: true
                }
            });
            const previousById = new Map(previousInterviews.map((interview) => [interview.id, interview]));
            application.previousAiInterviews = aiInterviewHistory
                .filter((entry) => entry?.archivedInterview || (entry?.interviewId && previousById.has(entry.interviewId)))
                .map((entry) => ({
                    ...entry,
                    interview: entry.archivedInterview || previousById.get(entry.interviewId),
                    archived: Boolean(entry.archivedInterview)
                }));
        } else {
            application.previousAiInterviews = [];
        }

        application.companyRounds = application.companyRounds || (typeof application.interviewResults === 'string' && application.interviewResults.startsWith('[') ? application.interviewResults : '[]');
        application.companySelectionStatus = application.companySelectionStatus || application.offerStatus || 'pending';

        // The score row behind the score on this page, read now rather than
        // trusted from the breakdown, because older stored breakdowns carry no
        // scoreId. Matched on the score itself, newest first, not simply the
        // newest row: evals/run.js writes CandidateScore rows through the
        // production path without touching atsScore, so the newest row can be a
        // measurement the recruiter never saw, and the arithmetic shown must be
        // for the number shown.
        if (application.atsScore != null) {
            // atsScore is the computed score; an older row can still hold the banded one.
            const shown = await prisma.candidateScore.findFirst({
                where: { applicationId: application.id, OR: [{ p0Score: application.atsScore }, { overallScore: application.atsScore }] },
                orderBy: { createdAt: 'desc' },
                select: { id: true },
            });
            application.latestScoreId = shown?.id || null;
        } else {
            application.latestScoreId = null;
        }

        if (application.job) application.job = { ...application.job, pipelineConfig: pipelineConfigFor(application) };
        application.documentUrls = signDocumentUrls(application.documentUrls);
        res.json(application);
    } catch (err) {
        console.error('[getApplicationDetail] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Update Application Status ───
const updateApplicationStatus = async (req, res) => {
    try {
        const { status } = req.body;
        const validStatuses = [
            'applied', 'ats_reviewed', 'under_review', 'interview_assigned',
            'interview_in_progress', 'interview_completed', 'shortlisted', 'on_hold', 'rejected', 'hired'
        ];
        if (!validStatuses.includes(status)) {
            return res.status(400).json({ error: `Invalid status. Must be: ${validStatuses.join(', ')}` });
        }

        const prev = await prisma.application.findUnique({ where: { id: req.params.id }, include: { job: { include: { group: true } } } });
        if (!prev) return res.status(404).json({ error: 'Application not found' });
        if (!await checkCompanyAccess(req, prev)) {
            return res.status(403).json({ error: 'Access denied: You do not have permission to view this application' });
        }

        const updated = await prisma.application.update({
            where: { id: req.params.id },
            data: { status }
        });

        await prisma.activityLog.create({
            data: {
                applicationId: req.params.id,
                action: 'status_changed',
                details: JSON.stringify({ from: prev.status, to: status, by: req.user.userId })
            }
        });

        res.json(updated);
    } catch (err) {
        console.error('[updateApplicationStatus] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Add Note / Interaction Chat Message ───
const addNote = async (req, res) => {
    try {
        const { content } = req.body;
        if (!content || !content.trim()) return res.status(400).json({ error: 'Message content is required' });

        const userId = req.user?.userId || req.user?.id;
        const userRole = req.user?.role || 'user';
        const isCompanyUser = isCompanyPortalUser(req.user);

        const application = await prisma.application.findUnique({
            where: { id: req.params.id },
            include: { job: true, candidate: { select: { id: true, name: true, email: true } } }
        });

        if (!application) {
            return res.status(404).json({ error: 'Application not found' });
        }

        if (req.user?.companyId && isCompanyUser) {
            if (application.job?.companyId && application.job.companyId !== req.user.companyId) {
                return res.status(403).json({ error: 'Access denied: You do not have permission for this candidate.' });
            }
        }

        let authorName = req.user?.name || 'User';
        let authorRole = userRole;
        let authorType = isCompanyUser ? 'company' : 'staff';
        let companyName = req.user?.companyName || '';

        let staffAuthorId = null;
        if (!isCompanyUser && userId) {
            const staff = await prisma.staff.findUnique({
                where: { id: userId },
                select: { id: true, name: true, role: true }
            });
            if (staff) {
                authorName = staff.name || authorName;
                authorRole = staff.role || authorRole;
                staffAuthorId = staff.id;
            }
        }

        if (isCompanyUser) {
            const spoc = await prisma.companySpoc.findUnique({
                where: { id: userId },
                include: { company: true, group: true }
            });
            if (spoc) {
                authorName = spoc.name || authorName;
                authorRole = spoc.designation || spoc.group?.groupName || 'Company HR';
                companyName = spoc.company?.name || companyName;
            }
        }

        const noteData = {
            applicationId: req.params.id,
            authorName,
            authorRole,
            authorType,
            companyName,
            content: content.trim()
        };

        if (staffAuthorId) {
            noteData.authorId = staffAuthorId;
        }

        const note = await prisma.note.create({
            data: noteData,
            include: { author: { select: { name: true, role: true } } }
        });

        await prisma.activityLog.create({
            data: {
                applicationId: req.params.id,
                action: 'note_added',
                details: JSON.stringify({ noteId: note.id, by: authorName, role: authorRole })
            }
        });

        const formattedNote = {
            id: note.id,
            content: note.content,
            createdAt: note.createdAt,
            authorId: note.authorId || userId || null,
            authorName: note.authorName || note.author?.name || authorName,
            authorRole: note.authorRole || note.author?.role || authorRole,
            authorType: note.authorType || authorType,
            companyName: note.companyName || companyName,
            applicationId: req.params.id
        };

        const io = req.app?.get('io');
        if (io) {
            broadcastCandidateDiscussionNote(io, {
                application,
                note,
                authorId: formattedNote.authorId,
                authorName: formattedNote.authorName,
                authorRole: formattedNote.authorRole,
                authorType: formattedNote.authorType,
                companyName: formattedNote.companyName,
                content: formattedNote.content
            });
        }

        res.status(201).json(formattedNote);
    } catch (err) {
        console.error('[addNote] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Get Notes / Interaction Chat History ───
const getNotes = async (req, res) => {
    try {
        const rawNotes = await prisma.note.findMany({
            where: { applicationId: req.params.id },
            include: { author: { select: { id: true, name: true, role: true } } },
            orderBy: { createdAt: 'asc' }
        });

        const notes = rawNotes.map(n => ({
            id: n.id,
            content: n.content,
            createdAt: n.createdAt,
            authorId: n.authorId || n.author?.id || null,
            authorName: n.authorName || n.author?.name || 'User',
            authorRole: n.authorRole || n.author?.role || 'Staff',
            authorType: n.authorType || (n.author ? 'staff' : 'company'),
            companyName: n.companyName || ''
        }));

        res.json(notes);
    } catch (err) {
        console.error('[getNotes] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// Internal notes live in a raw table the Prisma encryption extension never
// sees, so content is encrypted here, as Note.content is (utils/prismaEncryption).
// decrypt() passes a legacy plaintext row through unchanged.
const decryptNoteRow = (row) => (row ? { ...row, content: decrypt(row.content) } : row);

let internalNotesTableEnsured = false;
async function ensureInternalNotesTable() {
    if (internalNotesTableEnsured) return;
    try {
        // The resume service normally creates this schema; a deployment without it still has notes.
        await prisma.$executeRawUnsafe('CREATE SCHEMA IF NOT EXISTS resume_service');
        await prisma.$executeRawUnsafe(`
            CREATE TABLE IF NOT EXISTS resume_service.application_internal_notes (
                id TEXT PRIMARY KEY,
                "applicationId" TEXT NOT NULL,
                "authorId" TEXT,
                "authorName" TEXT NOT NULL,
                "authorRole" TEXT,
                content TEXT NOT NULL,
                "createdAt" TIMESTAMPTZ DEFAULT NOW()
            )
        `);
        await prisma.$executeRawUnsafe(`
            CREATE INDEX IF NOT EXISTS idx_app_internal_notes_app ON resume_service.application_internal_notes("applicationId")
        `);
        internalNotesTableEnsured = true;
    } catch (e) {
        console.error('ensureInternalNotesTable error:', e.code || e.name);
    }
}

// ─── Get Internal Admin Notes (Staff/Admin Only) ───
const getInternalNotes = async (req, res) => {
    try {
        await ensureInternalNotesTable();
        const { id } = req.params;
        const notes = await prisma.$queryRawUnsafe(`
            SELECT id, "applicationId", "authorId", "authorName", "authorRole", content, "createdAt"
            FROM resume_service.application_internal_notes
            WHERE "applicationId" = $1
            ORDER BY "createdAt" ASC
        `, id);
        res.json((notes || []).map(decryptNoteRow));
    } catch (err) {
        // Code only: a database error can echo a row, and a row here is a note.
        console.error('[getInternalNotes] Error:', err.code || err.name);
        res.status(500).json({ error: 'Failed to retrieve internal notes.' });
    }
};

// ─── Add Internal Admin Note (Staff/Admin Only) ───
const addInternalNote = async (req, res) => {
    try {
        await ensureInternalNotesTable();
        const { id } = req.params;
        const { content } = req.body;
        if (!content || !content.trim()) {
            return res.status(400).json({ error: 'Note content cannot be empty.' });
        }

        const crypto = require('crypto');
        const userId = req.user?.userId || req.user?.id || null;
        let authorName = req.user?.name || req.user?.email || 'Admin';
        const userRoles = Array.isArray(req.user?.roles) ? req.user.roles : (req.user?.role ? [req.user.role] : []);
        let authorRole = userRoles[0] ? userRoles[0].replace(/_/g, ' ') : 'Recruiter';

        if (userId) {
            const staff = await prisma.staff.findUnique({
                where: { id: userId },
                select: { id: true, name: true, role: true }
            }).catch(() => null);
            if (staff) {
                authorName = staff.name || authorName;
                authorRole = staff.role ? staff.role.replace(/_/g, ' ') : authorRole;
            }
        }

        const noteId = crypto.randomUUID();
        await prisma.$executeRawUnsafe(`
            INSERT INTO resume_service.application_internal_notes (
                id, "applicationId", "authorId", "authorName", "authorRole", content, "createdAt"
            ) VALUES ($1, $2, $3, $4, $5, $6, NOW())
        `, noteId, id, userId, authorName, authorRole, encrypt(content.trim()));

        const [row] = await prisma.$queryRawUnsafe(`
            SELECT id, "applicationId", "authorId", "authorName", "authorRole", content, "createdAt"
            FROM resume_service.application_internal_notes
            WHERE id = $1
        `, noteId);
        const created = decryptNoteRow(row);

        // Staff-only fan-out: the chat room also holds company users.
        broadcastInternalNote(req.app.get('io'), { applicationId: id, note: created });

        res.status(201).json(created);
    } catch (err) {
        console.error('[addInternalNote] Error:', err.code || err.name);
        res.status(500).json({ error: 'Failed to add internal note.' });
    }
};

// ─── Get Activities ───
const getActivities = async (req, res) => {
    try {
        const activities = await prisma.activityLog.findMany({
            where: { applicationId: req.params.id },
            orderBy: { createdAt: 'desc' }
        });
        res.json(activities);
    } catch (err) {
        console.error('[getActivities] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Assign Interview to Applicant ───
const assignInterview = async (req, res) => {
    try {
        const applicationId = req.params.id;
        const { questionCount, videoQuestionCount, scheduledAt, durationMinutes, settings, completeBy } = req.body;
        const sendApplicantEmailDecision = parseOptionalBoolean(req.body.sendApplicantEmail);

        const application = await prisma.application.findUnique({
            where: { id: applicationId },
            include: { candidate: true, job: true }
        });
        if (!application) return res.status(404).json({ error: 'Application not found' });
        if (application.atsScore == null) {
            return res.status(400).json({ error: 'ATS first-round scoring must complete before forwarding to the AI interview.' });
        }
        if (!['shortlist', 'ats_review'].includes(application.pipelineStage)) {
            return res.status(400).json({ error: 'Only a candidate in shortlist review can be forwarded to the AI interview.' });
        }
        if (!completeBy) {
            return res.status(400).json({ error: 'A completion deadline is required when forwarding to the AI interview.' });
        }

        const completionDeadline = new Date(completeBy);
        const maxDeadline = new Date(Date.now() + (7 * 24 * 60 * 60 * 1000));
        if (Number.isNaN(completionDeadline.getTime()) || completionDeadline <= new Date()) {
            return res.status(400).json({ error: 'The AI interview deadline must be a future date and time.' });
        }
        if (completionDeadline > maxDeadline) {
            return res.status(400).json({ error: 'The AI interview deadline cannot be more than 7 days from now.' });
        }

        if (application.interviewAssignmentId) {
            return res.status(400).json({ error: 'Interview already assigned for this application' });
        }

        if (emailService.isEmailTestingMode() && sendApplicantEmailDecision === null) {
            return res.status(409).json({
                requiresApplicantEmailDecision: true,
                message: 'Email testing mode is enabled. Do you want to send the interview link email to the applicant?'
            });
        }

        const crypto = require('crypto');
        const accessKey = crypto.randomBytes(16).toString('hex');
        const jobAiSettings = getJobAiSettings(application.job);
        const { settings: assignmentSettings, notice } = fitVideoRound({
            requireCamera: true,
            workflow: 'ai_round',
            videoRoundEnabled: true,
            mcqQuestions: jobAiSettings.mcqQuestions,
            chatQuestions: parseNonNegativeInt(questionCount, jobAiSettings.chatQuestions),
            videoQuestions: parseNonNegativeInt(videoQuestionCount, jobAiSettings.videoQuestions),
            ...(safeParseObject(settings, {})),
            jobDescription: String(application.job.description || '').slice(0, 4000)
        });

        assignmentSettings.completeBy = completionDeadline.toISOString();

        // Create interview assignment using existing model
        const assignment = await prisma.interviewAssignment.create({
            data: {
                recruiterId: req.user.userId,
                candidateEmail: application.candidate.email,
                jobRole: application.job.title,
                techStack: application.job.requiredSkills,
                experienceYears: application.totalExperience ? Math.round(application.totalExperience) : null,
                sampleQuestions: req.body.sampleQuestions ? JSON.stringify(req.body.sampleQuestions) : normalizeInterviewQuestionsJson(application.job.interviewQuestions),
                accessKey,
                scheduledAt: scheduledAt ? new Date(scheduledAt) : null,
                durationMinutes: durationMinutes ? parseInt(durationMinutes) : null,
                questionCount: assignmentSettings.chatQuestions,
                videoQuestionCount: assignmentSettings.videoQuestions,
                mcqQuestions: "[]",
                settings: JSON.stringify(assignmentSettings),
                applicationId: applicationId
            }
        });

        // Update application
        await prisma.application.update({
            where: { id: applicationId },
            data: {
                interviewAssignmentId: assignment.id,
                status: 'interview_assigned',
                pipelineStage: 'ai_round'
            }
        });

        await prisma.activityLog.create({
            data: {
                applicationId,
                action: 'forwarded_to_ai_round',
                details: JSON.stringify({ assignmentId: assignment.id, accessKey, completeBy: assignmentSettings.completeBy, by: req.user.userId })
            }
        });

        const interviewLink = `${process.env.CLIENT_URL || 'http://localhost:5173'}/interview/take/${accessKey}`;

        const shouldSendApplicantEmail = !emailService.isEmailTestingMode() || sendApplicantEmailDecision === true;
        if (shouldSendApplicantEmail) {
            emailService.sendInterviewAssignmentEmail(
                application.candidate.name || 'Candidate',
                application.candidate.email,
                application.job.title,
                accessKey,
                assignmentSettings.videoRoundEnabled,
                assignmentSettings.completeBy
            ).catch(err => console.error('[EmailService] Failed to send assignment email:', err));
        }

        res.json({
            assignment,
            interviewLink,
            applicantEmailSent: shouldSendApplicantEmail,
            notice,
            message: 'Candidate forwarded to the AI interview round with a 24-hour completion window.'
        });
    } catch (err) {
        if (isDemoError(err)) return sendDemoError(res, err);
        console.error('[assignInterview] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const reassignInterview = async (req, res) => {
    try {
        const applicationId = req.params.id;
        const { completeBy, reason } = req.body;
        const sendApplicantEmailDecision = parseOptionalBoolean(req.body.sendApplicantEmail);
        const cleanReason = String(reason || '').trim();

        if (!cleanReason) {
            return res.status(400).json({ error: 'A genuine reason is required before granting a second interview attempt.' });
        }
        if (!completeBy) {
            return res.status(400).json({ error: 'A new completion deadline is required for the second interview attempt.' });
        }

        const completionDeadline = new Date(completeBy);
        const maxDeadline = new Date(Date.now() + (7 * 24 * 60 * 60 * 1000));
        if (Number.isNaN(completionDeadline.getTime()) || completionDeadline <= new Date()) {
            return res.status(400).json({ error: 'The new AI interview deadline must be a future date and time.' });
        }
        if (completionDeadline > maxDeadline) {
            return res.status(400).json({ error: 'The AI interview deadline cannot be more than 7 days from now.' });
        }

        const application = await prisma.application.findUnique({
            where: { id: applicationId },
            include: { candidate: true, job: true }
        });

        if (!application) return res.status(404).json({ error: 'Application not found' });
        if (!application.interviewAssignmentId) {
            return res.status(400).json({ error: 'No AI interview has been assigned for this application yet.' });
        }

        const assignment = await prisma.interviewAssignment.findUnique({
            where: { id: application.interviewAssignmentId }
        });
        if (!assignment) return res.status(404).json({ error: 'Interview assignment not found' });

        if (emailService.isEmailTestingMode() && sendApplicantEmailDecision === null) {
            return res.status(409).json({
                requiresApplicantEmailDecision: true,
                message: 'Email testing mode is enabled. Do you want to send the new interview link email to the applicant?'
            });
        }

        const crypto = require('crypto');
        const accessKey = crypto.randomBytes(16).toString('hex');
        const jobAiSettings = getJobAiSettings(application.job);
        const previousSettings = safeParseObject(assignment.settings, {});
        const { settings: assignmentSettings, notice } = fitVideoRound({
            ...previousSettings,
            requireCamera: true,
            workflow: 'ai_round',
            videoRoundEnabled: true,
            mcqQuestions: parseNonNegativeInt(previousSettings.mcqQuestions, jobAiSettings.mcqQuestions),
            chatQuestions: parseNonNegativeInt(assignment.questionCount, jobAiSettings.chatQuestions),
            videoQuestions: parseNonNegativeInt(assignment.videoQuestionCount, jobAiSettings.videoQuestions),
            completeBy: completionDeadline.toISOString(),
            reassignedAt: new Date().toISOString(),
            reassignedBy: req.user.userId,
            reassignmentReason: cleanReason,
            jobDescription: String(application.job.description || '').slice(0, 4000)
        });

        const reassignedAt = new Date().toISOString();
        const previousResults = safeParseObject(application.interviewResults, {});
        const aiInterviewHistory = Array.isArray(previousResults.aiInterviewHistory)
            ? previousResults.aiInterviewHistory
            : [];
        const reusableInterview = assignment.interviewId
            ? await prisma.interview.findUnique({ where: { id: assignment.interviewId } })
            : null;
        const previousAttempt = await buildInterviewAttemptArchive(
            assignment,
            reusableInterview,
            reassignedAt,
            cleanReason,
            req.user.userId
        );
        const archivedResults = {
            ...previousResults,
            aiInterviewHistory: [...aiInterviewHistory, previousAttempt]
        };

        const reusableInterviewId = assignment.interviewId;
        if (!reusableInterviewId || !reusableInterview) {
            return res.status(400).json({ error: 'No existing AI interview attempt is available to reassign.' });
        }

        const assignmentForReset = {
            ...assignment,
            questionCount: assignmentSettings.chatQuestions,
            videoQuestionCount: assignmentSettings.videoQuestions,
            sampleQuestions: assignment.sampleQuestions || normalizeInterviewQuestionsJson(application.job.interviewQuestions)
        };
        const resetConfig = await getAssignedInterviewConfig({
            application,
            assignment: assignmentForReset,
            settings: assignmentSettings
        });
        await resetInterviewForAssignedAttempt({
            interviewId: reusableInterviewId,
            application,
            assignment: assignmentForReset,
            config: resetConfig
        });

        // After the questions are ready: that step can fail, and must leave the old attempt in place.
        await prisma.interviewAssignment.update({
            where: { id: assignment.id },
            data: {
                status: 'REASSIGNED',
                // Both are unique, and the new assignment takes them over.
                applicationId: null,
                interviewId: null,
                settings: JSON.stringify({
                    ...previousSettings,
                    supersededAt: reassignedAt,
                    supersededBy: req.user.userId,
                    supersededReason: cleanReason
                })
            }
        });

        const newAssignment = await prisma.interviewAssignment.create({
            data: {
                recruiterId: req.user.userId,
                candidateEmail: application.candidate.email,
                jobRole: application.job.title,
                techStack: assignment.techStack || application.job.requiredSkills,
                experienceYears: assignment.experienceYears ?? (application.totalExperience ? Math.round(application.totalExperience) : null),
                sampleQuestions: assignment.sampleQuestions || normalizeInterviewQuestionsJson(application.job.interviewQuestions),
                status: 'PENDING',
                accessKey,
                scheduledAt: null,
                durationMinutes: null,
                questionCount: assignmentSettings.chatQuestions,
                videoQuestionCount: assignmentSettings.videoQuestions,
                mcqQuestions: JSON.stringify(resetConfig.generatedMcqQuestions),
                settings: JSON.stringify(assignmentSettings),
                interviewId: reusableInterviewId,
                applicationId
            }
        });

        await prisma.application.update({
            where: { id: applicationId },
            data: {
                interviewAssignmentId: newAssignment.id,
                status: 'interview_assigned',
                pipelineStage: 'ai_round',
                interviewResults: JSON.stringify(archivedResults)
            }
        });

        await prisma.activityLog.create({
            data: {
                applicationId,
                action: 'ai_interview_reassigned',
                details: JSON.stringify({
                    assignmentId: newAssignment.id,
                    previousAssignmentId: assignment.id,
                    previousInterviewId: reusableInterviewId,
                    reusedInterviewId: reusableInterviewId,
                    accessKey,
                    completeBy: assignmentSettings.completeBy,
                    reason: cleanReason,
                    by: req.user.userId
                })
            }
        });

        const interviewLink = `${process.env.CLIENT_URL || 'http://localhost:5173'}/interview/take/${accessKey}`;

        const shouldSendApplicantEmail = !emailService.isEmailTestingMode() || sendApplicantEmailDecision === true;
        if (shouldSendApplicantEmail) {
            emailService.sendInterviewAssignmentEmail(
                application.candidate.name || 'Candidate',
                application.candidate.email,
                application.job.title,
                accessKey,
                assignmentSettings.videoRoundEnabled,
                assignmentSettings.completeBy
            ).catch(err => console.error('[EmailService] Failed to send reassignment email:', err));
        }

        res.json({
            assignment: newAssignment,
            interviewId: reusableInterviewId,
            interviewLink,
            notice,
            applicantEmailSent: shouldSendApplicantEmail,
            message: 'Second interview attempt granted with a fresh access link using the existing interview id.'
        });
    } catch (err) {
        if (isDemoError(err)) return sendDemoError(res, err);
        console.error('[reassignInterview] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Recruitment Manager: route completed AI interview for the next review owner ───
const routeAfterAiInterview = async (req, res) => {
    try {
        const { destination, reviewerId, managedById } = req.body;
        const destinationStages = {
            tech_team: { stage: 'tech_team_review', label: 'technical team review' },
            client: { stage: 'closing', label: 'client submission' }
        };
        const route = destinationStages[destination];
        if (!route) {
            return res.status(400).json({ error: 'Destination must be tech_team or client.' });
        }

        const application = await prisma.application.findUnique({ where: { id: req.params.id } });
        if (!application) return res.status(404).json({ error: 'Application not found' });
        if (!application.interviewAssignmentId) {
            return res.status(400).json({ error: 'This candidate has not attended an AI interview.' });
        }
        if (application.pipelineStage !== 'ai_review') {
            return res.status(400).json({ error: 'A destination can only be selected while the candidate is in AI review.' });
        }

        const assignment = await prisma.interviewAssignment.findUnique({
            where: { id: application.interviewAssignmentId }
        });
        if (!assignment || assignment.status !== 'COMPLETED') {
            return res.status(400).json({ error: 'The AI interview must be completed before routing the candidate.' });
        }

        let reviewerAssignments = safeParseJSON(application.reviewerAssignments, []);
        if (destination === 'tech_team') {
            if (!reviewerId) {
                return res.status(400).json({ error: 'Select a technical reviewer before forwarding for tech review.' });
            }
            if (reviewerId === req.user.userId) {
                return res.status(400).json({ error: 'Assign technical review to another staff member.' });
            }
            const reviewer = await prisma.staff.findUnique({ where: { id: reviewerId }, select: { id: true, role: true } });
            if (!reviewer || reviewer.role !== 'employee') {
                return res.status(400).json({ error: 'Select an employee as technical reviewer.' });
            }
            reviewerAssignments = reviewerAssignments.filter((item) => item.stage !== route.stage);
            reviewerAssignments.push({
                stage: route.stage,
                reviewerId,
                feedback: null,
                recommendation: null,
                assignedAt: new Date().toISOString(),
                assignedBy: req.user.userId
            });
        }

        const updated = await prisma.application.update({
            where: { id: application.id },
            data: {
                pipelineStage: route.stage,
                status: 'under_review',
                ...(destination === 'tech_team' ? { reviewerAssignments: JSON.stringify(reviewerAssignments) } : {})
            }
        });

        await prisma.activityLog.create({
            data: {
                applicationId: application.id,
                action: destination === 'tech_team' ? 'forwarded_to_tech_team' : 'sent_to_client',
                details: JSON.stringify({ destination: route.stage, reviewerId: reviewerId || null, by: req.user.userId })
            }
        });

        if (destination === 'client') {
            const existing = await prisma.clientSubmission.findUnique({ where: { applicationId: application.id } });
            if (!existing) {
                // For staff-uploaded applications, the uploader is the managed-by owner.
                // For self-applied candidates, the manager sending to client must assign an owner
                // (managedById from request body); fall back to the sender if not provided.
                const resolvedManagedById = application.submissionSource === 'candidate_self'
                    ? (managedById || req.user.userId)
                    : (application.submittedById || req.user.userId);

                await prisma.clientSubmission.create({
                    data: {
                        applicationId: application.id,
                        dateSentToClient: new Date(),
                        submittedById: req.user.userId,
                        managedById: resolvedManagedById,
                        interviewStatus: 'pending_schedule',
                        finalStatus: 'pending'
                    }
                });
            }
        }

        res.json({ application: updated, message: `Candidate forwarded for ${route.label}.` });
    } catch (err) {
        console.error('[routeAfterAiInterview] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const getCandidateInterviewInvite = async (req, res) => {
    try {
        const application = await prisma.application.findFirst({
            where: {
                id: req.params.id,
                candidateId: req.user.userId
            },
            include: {
                job: { select: { id: true, title: true, department: true, location: true } },
                candidate: { select: { id: true, name: true, email: true, resumeFileName: true } }
            }
        });

        if (!application) {
            return res.status(404).json({ error: 'Application not found' });
        }

        if (!application.interviewAssignmentId) {
            return res.status(404).json({ error: 'No interview has been assigned for this application yet.' });
        }

        let assignment = await prisma.interviewAssignment.findUnique({
            where: { id: application.interviewAssignmentId },
            include: {
                interview: {
                    select: {
                        id: true,
                        questionCount: true,
                        videoQuestionCount: true,
                        chatTranscript: true,
                        videoRounds: true,
                        mcqResults: true,
                        createdAt: true
                    }
                },
                recruiter: { select: { id: true, name: true, companyName: true } }
            }
        });

        if (!assignment) {
            return res.status(404).json({ error: 'Interview assignment not found' });
        }

        // Self-heal: if the pointer still refers to a superseded assignment, find the live one
        if (assignment.status === 'REASSIGNED') {
            const liveAssignment = await prisma.interviewAssignment.findFirst({
                where: { applicationId: application.id, status: { not: 'REASSIGNED' } },
                orderBy: { createdAt: 'desc' },
                include: {
                    interview: {
                        select: {
                            id: true, questionCount: true, videoQuestionCount: true,
                            chatTranscript: true, videoRounds: true, mcqResults: true, createdAt: true
                        }
                    },
                    recruiter: { select: { id: true, name: true, companyName: true } }
                }
            });
            if (liveAssignment) {
                // Fix the stale pointer so future lookups are instant
                await prisma.application.update({
                    where: { id: application.id },
                    data: { interviewAssignmentId: liveAssignment.id }
                }).catch(() => {});
                assignment = liveAssignment;
            }
        }

        const flowState = getAssignmentInterviewState(assignment, assignment.interview);
        // Do NOT reconcile here — reconcile is an admin-side auto-heal that must not fire
        // when the candidate merely opens their invite page before starting the assessment.
        const currentApplication = application;

        res.json({
            application: {
                id: currentApplication.id,
                status: currentApplication.status,
                pipelineStage: currentApplication.pipelineStage,
                createdAt: currentApplication.createdAt,
                job: currentApplication.job,
                candidate: currentApplication.candidate
            },
            assignment: {
                id: assignment.id,
                status: assignment.status,
                recruiterName: assignment.recruiter?.name || null,
                companyName: assignment.recruiter?.companyName || null,
                scheduledAt: assignment.scheduledAt,
                durationMinutes: assignment.durationMinutes,
                questionCount: assignment.questionCount,
                videoQuestionCount: assignment.videoQuestionCount,
                settings: settingsForCandidate(flowState.settings),
                completeBy: flowState.completeBy,
                expired: flowState.expired,
                // Pre-submission: question text and options only, never the answer key.
                mcqQuestions: stripAnswers(safeParseJSON(assignment.mcqQuestions)),
                mcqQuestionCount: parseNonNegativeInt(flowState.settings.mcqQuestions, safeParseJSON(assignment.mcqQuestions).length),
                mcqCompleted: flowState.mcqCompleted,
                chatCompleted: flowState.chatCompleted,
                videoCompleted: flowState.videoCompleted,
                videoRoundEnabled: flowState.videoRoundEnabled,
                interviewId: assignment.interview?.id || null
            }
        });
    } catch (err) {
        console.error('[getCandidateInterviewInvite] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const startCandidateAssignedInterview = async (req, res) => {
    try {
        const application = await prisma.application.findFirst({
            where: {
                id: req.params.id,
                candidateId: req.user.userId
            },
            include: {
                job: {
                    select: {
                        title: true,
                        description: true,
                        requiredSkills: true,
                        preferredSkills: true,
                        interviewQuestions: true
                    }
                },
                candidate: { select: { name: true, resumeText: true } }
            }
        });

        if (!application || !application.interviewAssignmentId) {
            return res.status(404).json({ error: 'Assigned interview not found' });
        }

        // Prefer the explicit assignmentId sent from the email-link landing page so that
        // reassigned interviews always use the correct new assignment, not a stale pointer
        const assignmentLookupId = req.body?.assignmentId || application.interviewAssignmentId;

        const assignment = await prisma.interviewAssignment.findUnique({
            where: { id: assignmentLookupId },
            include: {
                interview: {
                    select: {
                        id: true,
                        questionCount: true,
                        videoQuestionCount: true,
                        chatTranscript: true,
                        videoRounds: true,
                        mcqResults: true
                    }
                }
            }
        });

        if (!assignment) {
            return res.status(404).json({ error: 'Interview assignment not found' });
        }

        // Guard: if the found assignment belongs to a different application, reject
        if (assignment.applicationId && assignment.applicationId !== application.id) {
            return res.status(403).json({ error: 'Assignment does not belong to this application.' });
        }

        // Guard: if this assignment was superseded by a reassignment, reject with a clear message
        if (assignment.status === 'REASSIGNED') {
            return res.status(410).json({ error: 'This interview link has been replaced. Please use the latest link sent to your email.' });
        }

        const flowState = getAssignmentInterviewState(assignment, assignment.interview);
        if (flowState.expired) {
            return res.status(403).json({ error: 'The interview completion window has expired.' });
        }

        if (assignment.interview?.id) {
            const hasMcq = safeParseJSON(assignment.mcqQuestions).length > 0;
            const hasChat = Number(assignment.questionCount ?? 0) > 0;
            const hasVideo = Number(assignment.videoQuestionCount ?? 0) > 0;

            // Determine next incomplete configured round (don't let N/A rounds mask real ones)
            const allConfiguredDone =
                (!hasMcq || flowState.mcqCompleted) &&
                (!hasChat || flowState.chatCompleted) &&
                (!hasVideo || flowState.videoCompleted);

            let nextRoute = `/candidate/interview-invite/${application.id}`;
            if (!allConfiguredDone) {
                if (hasMcq && !flowState.mcqCompleted) {
                    nextRoute = `/mcq/${assignment.interview.id}`;
                } else if (hasChat && !flowState.chatCompleted) {
                    nextRoute = `/chat/${assignment.interview.id}`;
                } else if (hasVideo && !flowState.videoCompleted) {
                    nextRoute = `/record/${assignment.interview.id}`;
                }
            }

            return res.json({
                interviewId: assignment.interview.id,
                nextRoute,
                mcqQuestions: stripAnswersJson(assignment.mcqQuestions)
            });
        }

        const { interview, mcqQuestions } = await createAssignedInterview({ application, assignment });
        const hasMcq = mcqQuestions.length > 0;
        const hasChat = Number(assignment.questionCount ?? 0) > 0;
        const hasVideo = Number(assignment.videoQuestionCount ?? 0) > 0;
        const nextRoute = hasMcq
            ? `/mcq/${interview.id}`
            : hasChat
                ? `/chat/${interview.id}`
                : hasVideo
                    ? `/record/${interview.id}`
                    : `/candidate/interview-invite/${application.id}`;
        res.json({
            interviewId: interview.id,
            nextRoute,
            mcqQuestions: JSON.stringify(stripAnswers(mcqQuestions))
        });
    } catch (err) {
        if (isDemoError(err)) return sendDemoError(res, err);
        console.error('[startCandidateAssignedInterview] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const enableVideoRound = async (req, res) => {
    try {
        const application = await prisma.application.findUnique({
            where: { id: req.params.id }
        });

        if (!application?.interviewAssignmentId) {
            return res.status(404).json({ error: 'No interview assignment found for this application.' });
        }

        const assignment = await prisma.interviewAssignment.findUnique({
            where: { id: application.interviewAssignmentId },
            include: {
                interview: {
                    select: {
                        id: true,
                        questionCount: true,
                        videoQuestionCount: true,
                        chatTranscript: true,
                        videoRounds: true
                    }
                }
            }
        });

        if (!assignment?.interview) {
            return res.status(400).json({ error: 'The chat round has not been started yet.' });
        }

        if (!isChatRoundComplete(assignment.interview)) {
            return res.status(400).json({ error: 'Complete the chat round before enabling the video round.' });
        }

        const settings = safeParseObject(assignment.settings, {});
        settings.videoRoundEnabled = true;
        settings.videoRoundEnabledAt = new Date().toISOString();
        settings.videoEnabledBy = req.user.userId;

        const updatedAssignment = await prisma.interviewAssignment.update({
            where: { id: assignment.id },
            data: {
                settings: JSON.stringify(settings)
            }
        });

        await prisma.activityLog.create({
            data: {
                applicationId: application.id,
                action: 'video_round_enabled',
                details: JSON.stringify({ assignmentId: assignment.id, by: req.user.userId })
            }
        });

        res.json({
            message: 'Video round enabled successfully.',
            assignmentId: updatedAssignment.id,
            settings
        });
    } catch (err) {
        console.error('[enableVideoRound] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Parse Resume for Candidate (returns structured data to auto-fill form) ───
const parseResumeForCandidate = async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
        const dataBuffer = await readFileToBuffer(req.file);
        // The shared ingestion pipeline: it has a real OCR fallback, and it does not
        // flatten a resume onto one line the way pdfService.js's parsePDF can.
        const text = await extractResumeText(dataBuffer, req.file.originalname);
        const parsed = await parseApplicantResume(text);

        // Auto-persist extracted details to candidate tables if user is logged in
        const candidateId = req.user?.userId;
        if (candidateId && parsed) {
            syncCandidateProfileData(candidateId, {
                experiences: parsed.experience || [],
                educations: parsed.education || [],
                projects: parsed.projects || [],
                skills: parsed.skills || null
            }).catch(err => console.error('[parseResumeForCandidate] Profile sync error:', err));
        }

        res.json(parsed);
    } catch (err) {
        console.error('[parseResumeForCandidate] Error:', err);
        const problem = resumeProblem(err);
        res.status(problem.code ? 422 : 500).json(problem);
    }
};

const UPLOAD_HOST = 'https://res.cloudinary.com/';

// A stored resume's bytes, or null. /api/files/... names an object in the storage
// driver; a file uploaded to Cloudinary has its address there. Nothing else is fetched.
const readStoredResume = async (url) => {
    if (url.startsWith('/api/files/')) return getServices().storage.get(url.slice('/api/files/'.length));
    if (!url.startsWith(UPLOAD_HOST)) return null;
    const fileRes = await fetch(url);
    return fileRes.ok ? Buffer.from(await fileRes.arrayBuffer()) : null;
};

// ─── Parse Saved Resume for Candidate (extracts structured data from saved profile/application resume) ───
const parseSavedResumeForCandidate = async (req, res) => {
    try {
        const candidateId = req.user?.userId;
        const { sourceType, sourceId, resumeText } = req.body;

        let rawText = resumeText || '';
        let structuredData = null;
        let fallbackData = {};

        // 1. Check if candidate already has verified relational data in DB (CandidateExperience, CandidateEducation, CandidateProject)
        const dbProfile = await getCandidateProfileData(candidateId);
        if (dbProfile.hasData) {
            const exp = dbProfile.experiences.map(e => ({ company: e.company, role: e.role, duration: e.duration || '', location: e.location || '', description: e.description || '' }));
            const edu = dbProfile.educations.map(e => ({ institution: e.institution, degree: e.degree, fieldOfStudy: e.fieldOfStudy || '', year: e.year || '', grade: e.grade || '' }));
            const prj = dbProfile.projects.map(p => ({ name: p.name, description: p.description || '', technologies: safeParseList(p.technologies) }));

            const candidateUser = await prisma.candidate.findUnique({ where: { id: candidateId } });

            return res.json({
                fromDatabase: true,
                name: candidateUser?.name || req.user?.name,
                email: candidateUser?.email || req.user?.email,
                phone: candidateUser?.phone || '',
                location: candidateUser?.location || '',
                linkedIn: candidateUser?.linkedIn || '',
                github: candidateUser?.github || '',
                totalYearsExperience: 0,
                currentCompany: exp[0]?.company || '',
                currentCTC: '',
                expectedCTC: '',
                noticePeriod: '',
                workAuthorization: '',
                experience: exp,
                education: edu,
                projects: prj,
                rawText
            });
        }

        // 2. If not in relational tables, check application/profile source
        if (sourceType === 'application' && sourceId) {
            const app = await prisma.application.findFirst({
                where: { id: sourceId, candidateId }
            });
            if (app) {
                fallbackData = {
                    totalExperience: app.totalExperience,
                    currentCompany: app.currentCompany,
                    currentCTC: app.currentCTC,
                    expectedCTC: app.expectedCTC,
                    noticePeriod: app.noticePeriod,
                    workAuthorization: app.workAuthorization,
                    experience: safeParseJSON(app.experienceDetails, []),
                    education: safeParseJSON(app.educationDetails, []),
                    projects: safeParseJSON(app.projectDetails, [])
                };
                if (app.parsedResume) {
                    structuredData = resumeForCandidate(app.parsedResume);
                }
                rawText = app.resumeText || rawText;
                if (!rawText && app.resumeUrl) {
                    try {
                        const buffer = await readStoredResume(app.resumeUrl);
                        if (buffer) {
                            rawText = await extractResumeText(buffer, app.resumeFileName || 'resume.pdf');
                        }
                    } catch (e) {
                        console.error('[parseSavedResumeForCandidate] Error fetching app resumeUrl:', e);
                    }
                }
            }
        } else if (sourceType === 'profile') {
            const user = await prisma.candidate.findUnique({ where: { id: candidateId } });
            if (user) {
                rawText = user.resumeText || rawText;
                if (!rawText && user.resumeUrl) {
                    try {
                        const buffer = await readStoredResume(user.resumeUrl);
                        if (buffer) {
                            rawText = await extractResumeText(buffer, user.resumeFileName || 'resume.pdf');
                        }
                    } catch (e) {
                        console.error('[parseSavedResumeForCandidate] Error fetching user resumeUrl:', e);
                    }
                }
            }
        }

        // 3. If structured data found from application history, sync it to candidate relational tables!
        const hasFallbackEntries = (fallbackData.experience?.length || 0) > 0 || (fallbackData.education?.length || 0) > 0;
        if (hasFallbackEntries) {
            syncCandidateProfileData(candidateId, {
                experiences: fallbackData.experience || [],
                educations: fallbackData.education || [],
                projects: fallbackData.projects || []
            }).catch(e => console.error('[parseSavedResumeForCandidate] Sync fallback error:', e));
        }

        // 4. Fallback: only if we don't have structured data, parse rawText with LLM
        if (!structuredData && !hasFallbackEntries && rawText) {
            console.log(`[parseSavedResumeForCandidate] No structured data in DB for candidate ${candidateId}. Scraping with LLM...`);
            structuredData = await parseApplicantResume(rawText);

            if (structuredData) {
                syncCandidateProfileData(candidateId, {
                    experiences: structuredData.experience || [],
                    educations: structuredData.education || [],
                    projects: structuredData.projects || [],
                    skills: structuredData.skills || null
                }).catch(e => console.error('[parseSavedResumeForCandidate] Sync LLM parsed error:', e));
            }
        }

        const result = {
            ...(structuredData || {}),
            name: structuredData?.name || req.user?.name,
            email: structuredData?.email || req.user?.email,
            phone: structuredData?.phone || fallbackData.phone,
            location: structuredData?.location || fallbackData.location,
            linkedIn: structuredData?.linkedIn || fallbackData.linkedIn,
            github: structuredData?.github || fallbackData.github,
            totalYearsExperience: structuredData?.totalYearsExperience != null ? structuredData.totalYearsExperience : (fallbackData.totalExperience || 0),
            currentCompany: (structuredData?.experience && structuredData.experience[0]?.company) || fallbackData.currentCompany || '',
            currentCTC: fallbackData.currentCTC || '',
            expectedCTC: fallbackData.expectedCTC || '',
            noticePeriod: fallbackData.noticePeriod || '',
            workAuthorization: fallbackData.workAuthorization || '',
            experience: (structuredData?.experience && structuredData.experience.length) ? structuredData.experience : (fallbackData.experience || []),
            education: (structuredData?.education && structuredData.education.length) ? structuredData.education : (fallbackData.education || []),
            projects: (structuredData?.projects && structuredData.projects.length) ? structuredData.projects : (fallbackData.projects || []),
            rawText
        };

        res.json(result);
    } catch (err) {
        console.error('[parseSavedResumeForCandidate] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const assignReviewer = async (req, res) => {
    try {
        const { stage, reviewerId } = req.body;
        if (!stage || !reviewerId) return res.status(400).json({ error: 'Stage and reviewerId are required' });

        const application = await prisma.application.findUnique({ where: { id: req.params.id } });
        if (!application) return res.status(404).json({ error: 'Application not found' });
        if (stage === 'ai_review' && !isAiReviewOwner(req.user)) {
            return res.status(403).json({ error: 'Only Recruitment Manager, Admin, or Super Admin can review a completed AI round.' });
        }
        const reviewer = await prisma.staff.findUnique({ where: { id: reviewerId }, select: { role: true } });
        if (!reviewer || reviewer.role !== 'employee') {
            return res.status(400).json({ error: 'Only employees can be assigned review tasks.' });
        }

        const assignments = safeParseJSON(application.reviewerAssignments, []);
        const idx = assignments.findIndex(a => a.stage === stage);

        if (idx !== -1) {
            assignments[idx].reviewerId = reviewerId;
        } else {
            assignments.push({ stage, reviewerId, feedback: null, recommendation: null });
        }

        const updated = await prisma.application.update({
            where: { id: req.params.id },
            data: { reviewerAssignments: JSON.stringify(assignments) }
        });

        await prisma.activityLog.create({
            data: {
                applicationId: application.id,
                action: 'reviewer_assigned',
                details: JSON.stringify({ stage, reviewerId, by: req.user.userId })
            }
        });

        res.json(updated);
    } catch (err) {
        console.error('[assignReviewer] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const submitReviewerFeedback = async (req, res) => {
    try {
        const { stage, feedback, recommendation } = req.body;
        if (!stage) return res.status(400).json({ error: 'Stage is required' });

        const application = await prisma.application.findUnique({ where: { id: req.params.id } });
        if (!application) return res.status(404).json({ error: 'Application not found' });
        if (stage === 'ai_review' && !isAiReviewOwner(req.user)) {
            return res.status(403).json({ error: 'Only Recruitment Manager, Admin, or Super Admin can review a completed AI round.' });
        }

        const assignments = safeParseJSON(application.reviewerAssignments, []);
        const idx = assignments.findIndex(a => a.stage === stage);
        if (req.user.role === 'employee' && (idx === -1 || assignments[idx]?.reviewerId !== req.user.userId)) {
            return res.status(403).json({ error: 'This review task is not assigned to you.' });
        }

        if (idx !== -1) {
            assignments[idx].feedback = feedback;
            assignments[idx].recommendation = recommendation;
            assignments[idx].submittedAt = new Date().toISOString();
        } else {
            assignments.push({
                stage,
                reviewerId: req.user.userId,
                feedback,
                recommendation,
                submittedAt: new Date().toISOString()
            });
        }

        const updated = await prisma.application.update({
            where: { id: req.params.id },
            data: { reviewerAssignments: JSON.stringify(assignments) }
        });

        await prisma.activityLog.create({
            data: {
                applicationId: application.id,
                action: 'reviewer_feedback_submitted',
                details: JSON.stringify({ stage, recommendation, by: req.user.userId })
            }
        });

        res.json(updated);
    } catch (err) {
        console.error('[submitReviewerFeedback] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const advanceToNextStage = async (req, res) => {
    try {
        const application = await prisma.application.findUnique({
            where: { id: req.params.id },
            include: { job: true, candidate: true }
        });

        if (!application) return res.status(404).json({ error: 'Application not found' });

        let currentStage = application.pipelineStage;
        if (currentStage === 'applied') currentStage = 'ats_review'; // Fallback
        if (['shortlist', 'ats_review'].includes(currentStage)) {
            return res.status(400).json({ error: 'Shortlisted candidates must be forwarded to AI with a completion deadline.' });
        }
        if (currentStage === 'ai_round') {
            return res.status(400).json({ error: 'AI review opens automatically only after the candidate completes the AI tasks.' });
        }
        if (currentStage === 'ai_review') {
            return res.status(400).json({ error: 'Select technical review or client submission from the AI review action.' });
        }

        // Enforce role gate: check if this user's role is allowed to advance from this stage
        const allowedRoles = STAGE_ROLE_GATES[currentStage];
        const userRoles = Array.isArray(req.user?.roles) ? req.user.roles : (req.user?.role ? [req.user.role] : []);
        if (allowedRoles && !userRoles.some(r => allowedRoles.includes(r))) {
            return res.status(403).json({
                error: `Only ${allowedRoles.join(', ')} can advance from the "${currentStage.replace(/_/g, ' ')}" stage.`
            });
        }

        const nextStage = getNextStage(application.job, currentStage);
        if (!nextStage) return res.status(400).json({ error: 'Already at the final stage' });

        const updated = await prisma.application.update({
            where: { id: application.id },
            data: {
                pipelineStage: nextStage,
                status: stageToStatus(nextStage) // For backward compatibility
            }
        });

        await prisma.activityLog.create({
            data: {
                applicationId: application.id,
                action: 'pipeline_advanced',
                details: JSON.stringify({ from: currentStage, to: nextStage, by: req.user.userId })
            }
        });

        emailService.sendStatusUpdateEmail(
            application.candidate?.name || 'Candidate',
            application.candidate?.email,
            application.job.title,
            nextStage.replace(/_/g, ' '),
            'You have progressed to the next stage in our hiring process.'
        ).catch(err => console.error('[EmailService] Failed to send status update email:', err));

        res.json(updated);
    } catch (err) {
        console.error('[advanceToNextStage] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const setMeetingLink = async (req, res) => {
    try {
        const { meetingLink } = req.body;
        const application = await prisma.application.update({
            where: { id: req.params.id },
            data: { meetingLink }
        });

        await prisma.activityLog.create({
            data: {
                applicationId: application.id,
                action: 'meeting_link_set',
                details: JSON.stringify({ meetingLink, by: req.user.userId })
            }
        });

        res.json(application);
    } catch (err) {
        console.error('[setMeetingLink] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const uploadDocuments = async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

        const application = await prisma.application.findUnique({ where: { id: req.params.id } });
        if (!application) return res.status(404).json({ error: 'Application not found' });

        const dataBuffer = await readFileToBuffer(req.file);
        const uploadResult = await uploadBufferAsRaw({
            buffer: dataBuffer,
            folder: 'interview-agent/documents',
            originalName: req.file.originalname,
            publicIdPrefix: 'doc',
            uniqueKey: `${req.params.id}_${Date.now()}`
        });

        const urls = safeParseJSON(application.documentUrls, []);
        urls.push({
            url: uploadResult?.secure_url,
            fileName: req.file.originalname,
            uploadedAt: new Date().toISOString()
        });

        const updated = await prisma.application.update({
            where: { id: application.id },
            data: { documentUrls: JSON.stringify(urls) }
        });

        await prisma.activityLog.create({
            data: {
                applicationId: application.id,
                action: 'document_uploaded',
                details: JSON.stringify({ fileName: req.file.originalname, by: req.user.userId })
            }
        });

        res.json({ ...updated, documentUrls: signDocumentUrls(updated.documentUrls) });
    } catch (err) {
        console.error('[uploadDocuments] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const getMyReviews = async (req, res) => {
    try {
        const userId = req.user.userId;
        const applications = await prisma.application.findMany({
            select: {
                ...REVIEW_COLUMNS,
                candidate: { select: { id: true, name: true, email: true } },
                job: { select: { id: true, title: true, department: true } },
            },
            orderBy: { updatedAt: 'desc' }
        });

        const myReviews = applications
            .map(app => {
                const assignments = safeParseJSON(app.reviewerAssignments, []);
                const myAssignments = assignments.filter(a => a?.reviewerId === userId);
                if (!myAssignments.length) return null;

                const currentStageAssignment = myAssignments.find(a => a?.stage === app.pipelineStage);
                const latestAssignment = myAssignments[myAssignments.length - 1];
                const mine = currentStageAssignment || latestAssignment;
                if (!mine) return null;
                return { ...app, myAssignment: mine };
            })
            .filter(Boolean);

        const interviewAssignmentIds = [...new Set(
            myReviews
                .filter(app => app.interviewAssignmentId)
                .map(app => app.interviewAssignmentId)
        )];

        let interviewAssignmentsById = new Map();
        if (interviewAssignmentIds.length > 0) {
            const interviewAssignments = await prisma.interviewAssignment.findMany({
                where: { id: { in: interviewAssignmentIds } },
                include: {
                    interview: {
                        select: {
                            id: true,
                            questionCount: true,
                            videoQuestionCount: true,
                            chatTranscript: true,
                            videoRounds: true,
                            aiReport: true,
                            createdAt: true
                        }
                    }
                }
            });
            interviewAssignmentsById = new Map(interviewAssignments.map((assignment) => [assignment.id, assignment]));
        }

        res.json(myReviews.map((app) => {
            const assignment = app.interviewAssignmentId
                ? interviewAssignmentsById.get(app.interviewAssignmentId) || null
                : null;
            const canAccessAiReport = canAccessApplicationAiReport(req.user, app);
            const { reviewerAssignments: _others, ...row } = app;
            return {
                ...row,
                interviewAssignment: assignment
                    ? {
                        ...assignment,
                        interview: canAccessAiReport ? assignment.interview : redactInterviewAssessment(assignment.interview),
                        canAccessAiReport
                    }
                    : null
            };
        }));
    } catch (err) {
        console.error('[getMyReviews]', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Set Bill Rate (initial offer) ───
const setOffer = async (req, res) => {
    try {
        const { billRate } = req.body;
        if (!billRate) return res.status(400).json({ error: 'billRate is required' });

        const application = await prisma.application.findUnique({ where: { id: req.params.id } });
        if (!application) return res.status(404).json({ error: 'Application not found' });

        const updated = await prisma.application.update({
            where: { id: req.params.id },
            data: { billRate: String(billRate).trim(), billRateStatus: 'pending' }
        });

        await prisma.activityLog.create({
            data: {
                applicationId: req.params.id,
                action: 'bill_rate_set',
                details: JSON.stringify({ billRate, by: req.user.userId })
            }
        });

        res.json(updated);
    } catch (err) {
        console.error('[setOffer] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Update Bill Rate Status ───
const updateBillRateStatus = async (req, res) => {
    try {
        const { billRateStatus, billRate } = req.body;
        const validStatuses = ['pending', 'accepted', 'negotiating', 'rejected'];
        if (!validStatuses.includes(billRateStatus)) {
            return res.status(400).json({ error: `billRateStatus must be one of: ${validStatuses.join(', ')}` });
        }

        const application = await prisma.application.findUnique({
            where: { id: req.params.id },
            include: { candidate: true, job: true }
        });
        if (!application) return res.status(404).json({ error: 'Application not found' });

        const updateData = { billRateStatus };
        if (billRate) updateData.billRate = String(billRate).trim();

        const updated = await prisma.application.update({
            where: { id: req.params.id },
            data: updateData
        });

        await prisma.activityLog.create({
            data: {
                applicationId: req.params.id,
                action: 'bill_rate_status_updated',
                details: JSON.stringify({ billRateStatus, by: req.user.userId })
            }
        });

        res.json(updated);
    } catch (err) {
        console.error('[updateBillRateStatus] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Set Purchase Order + Date of Joining ───
const setPurchaseOrder = async (req, res) => {
    try {
        const { purchaseOrderNo, dateOfJoining } = req.body;
        if (!purchaseOrderNo && !dateOfJoining) {
            return res.status(400).json({ error: 'At least purchaseOrderNo or dateOfJoining is required' });
        }

        const application = await prisma.application.findUnique({ where: { id: req.params.id } });
        if (!application) return res.status(404).json({ error: 'Application not found' });

        const updateData = {};
        if (purchaseOrderNo) updateData.purchaseOrderNo = String(purchaseOrderNo).trim();
        if (dateOfJoining) updateData.dateOfJoining = new Date(dateOfJoining);

        const updated = await prisma.application.update({
            where: { id: req.params.id },
            data: updateData
        });

        await prisma.activityLog.create({
            data: {
                applicationId: req.params.id,
                action: 'purchase_order_set',
                details: JSON.stringify({ purchaseOrderNo, dateOfJoining, by: req.user.userId })
            }
        });

        res.json(updated);
    } catch (err) {
        console.error('[setPurchaseOrder] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Send Selection Email ───
const sendSelectionEmailHandler = async (req, res) => {
    try {
        const application = await prisma.application.findUnique({
            where: { id: req.params.id },
            include: { candidate: true, job: true }
        });
        if (!application) return res.status(404).json({ error: 'Application not found' });

        await emailService.sendSelectionEmail(
            application.candidate?.name || 'Candidate',
            application.candidate?.email,
            application.job?.title || 'the position',
            application.billRate || null,
            application.dateOfJoining || null
        );

        const updated = await prisma.application.update({
            where: { id: req.params.id },
            data: { offerStatus: 'sent', selectionEmailSentAt: new Date() }
        });

        await prisma.activityLog.create({
            data: {
                applicationId: req.params.id,
                action: 'selection_email_sent',
                details: JSON.stringify({ to: application.candidate?.email, by: req.user.userId })
            }
        });

        res.json(updated);
    } catch (err) {
        console.error('[sendSelectionEmail] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Add Follow-up Note ───
const addFollowUp = async (req, res) => {
    try {
        const { note, nextFollowUpDate } = req.body;
        if (!note?.trim()) return res.status(400).json({ error: 'Follow-up note is required' });

        const application = await prisma.application.findUnique({
            where: { id: req.params.id },
            include: { candidate: true, job: { include: { company: true, group: true } } }
        });
        if (!application) return res.status(404).json({ error: 'Application not found' });
        if (!await checkCompanyAccess(req, application)) {
            return res.status(403).json({ error: 'Access denied: You do not have permission to view this application' });
        }

        const staffUser = await prisma.staff.findUnique({
            where: { id: req.user.userId },
            select: { name: true }
        });

        const authorName = req.user?.name || staffUser?.name || 'User';

        const entries = safeParseJSON(application.followUpNotes, []);
        const newEntry = {
            id: require('crypto').randomBytes(8).toString('hex'),
            note: note.trim(),
            nextFollowUpDate: nextFollowUpDate || null,
            addedBy: req.user.userId,
            addedByName: authorName,
            createdAt: new Date().toISOString()
        };
        entries.unshift(newEntry); // newest first

        const updateData = {
            followUpNotes: JSON.stringify(entries),
            nextFollowUpDate: (nextFollowUpDate && typeof nextFollowUpDate === 'string' && nextFollowUpDate.trim()) ? new Date(nextFollowUpDate) : null
        };

        const updated = await prisma.application.update({
            where: { id: req.params.id },
            data: updateData
        });

        await prisma.activityLog.create({
            data: {
                applicationId: req.params.id,
                action: 'follow_up_added',
                details: JSON.stringify({ note: note.trim(), nextFollowUpDate, by: req.user.userId, name: authorName })
            }
        });

        res.status(201).json(updated);
    } catch (err) {
        console.error('[addFollowUp] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Get Upcoming Follow-ups (for My Follow-ups page) ───
const getUpcomingFollowUps = async (req, res) => {
    try {
        const where = {
            nextFollowUpDate: { not: null }
        };

        const allocatedIds = await getAllocatedCompanyIds(req.user);
        if (allocatedIds !== null) {
            const jobWhere = { companyId: { in: allocatedIds } };
            if (req.user?.groupId) {
                jobWhere.OR = [
                    { groupId: req.user.groupId },
                    { group: { id: req.user.groupId } },
                    { group: { groupId: req.user.groupId } }
                ];
            }
            where.job = jobWhere;
        }

        const applications = await prisma.application.findMany({
            where,
            orderBy: { nextFollowUpDate: 'asc' },
            select: {
                ...FOLLOW_UP_COLUMNS,
                candidate: { select: { id: true, name: true, email: true, phone: true } },
                job: {
                    select: {
                        id: true,
                        title: true,
                        department: true,
                        companyId: true,
                        groupId: true,
                        company: { select: { id: true, name: true, portalAccessCode: true } },
                        group: { select: { id: true, groupName: true, groupId: true } }
                    }
                }
            }
        });

        const now = new Date();
        const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const endOfToday = new Date(startOfToday.getTime() + 86400000);
        const endOfWeek = new Date(startOfToday.getTime() + 7 * 86400000);

        const grouped = { overdue: [], today: [], this_week: [], later: [] };
        for (const app of applications) {
            const d = new Date(app.nextFollowUpDate);
            if (d < startOfToday)    grouped.overdue.push(app);
            else if (d < endOfToday) grouped.today.push(app);
            else if (d < endOfWeek)  grouped.this_week.push(app);
            else                     grouped.later.push(app);
        }

        res.json(grouped);
    } catch (err) {
        console.error('[getUpcomingFollowUps] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Submit / Get Client Feedback ───
const submitClientFeedback = async (req, res) => {
    try {
        const { id: applicationId } = req.params;
        const {
            conductedBy, scheduledAt, conductedAt,
            techRatings, attitudeScore, communicationScore, overallRating,
            decision, rejectionReason, additionalNotes
        } = req.body;

        if (decision && !['selected', 'rejected'].includes(decision)) {
            return res.status(400).json({ error: 'decision must be selected or rejected' });
        }
        if (decision === 'rejected' && !rejectionReason) {
            return res.status(400).json({ error: 'rejectionReason is required when decision is rejected' });
        }

        const feedback = await prisma.clientFeedback.upsert({
            where: { applicationId },
            create: {
                applicationId,
                conductedBy: conductedBy || null,
                scheduledAt: scheduledAt ? new Date(scheduledAt) : null,
                conductedAt: conductedAt ? new Date(conductedAt) : null,
                techRatings: JSON.stringify(techRatings || {}),
                attitudeScore: attitudeScore ? parseInt(attitudeScore) : null,
                communicationScore: communicationScore ? parseInt(communicationScore) : null,
                overallRating: overallRating ? parseInt(overallRating) : null,
                decision: decision || null,
                rejectionReason: rejectionReason || null,
                additionalNotes: additionalNotes || null,
            },
            update: {
                conductedBy: conductedBy || null,
                scheduledAt: scheduledAt ? new Date(scheduledAt) : null,
                conductedAt: conductedAt ? new Date(conductedAt) : null,
                techRatings: JSON.stringify(techRatings || {}),
                attitudeScore: attitudeScore ? parseInt(attitudeScore) : null,
                communicationScore: communicationScore ? parseInt(communicationScore) : null,
                overallRating: overallRating ? parseInt(overallRating) : null,
                decision: decision || null,
                rejectionReason: rejectionReason || null,
                additionalNotes: additionalNotes || null,
            },
        });

        // Mirror decision into application status
        if (decision) {
            const newStatus = decision === 'selected' ? 'hired' : 'rejected';
            await prisma.application.update({
                where: { id: applicationId },
                data: { status: newStatus, pipelineStage: decision === 'selected' ? 'closing' : 'rejected' },
            });
            await prisma.activityLog.create({
                data: {
                    applicationId,
                    action: `client_feedback_${decision}`,
                    details: rejectionReason || `Client decision: ${decision}`,
                },
            });
        }

        res.json(feedback);
    } catch (err) {
        console.error('[submitClientFeedback] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const getClientFeedback = async (req, res) => {
    try {
        const feedback = await prisma.clientFeedback.findUnique({
            where: { applicationId: req.params.id },
        });
        if (!feedback) return res.status(404).json({ error: 'No client feedback found' });
        res.json({
            ...feedback,
            techRatings: safeParseObject(feedback.techRatings, {}),
        });
    } catch (err) {
        console.error('[getClientFeedback] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const resendInterviewEmail = async (req, res) => {
    try {
        const applicationId = req.params.id;

        const application = await prisma.application.findUnique({
            where: { id: applicationId },
            include: {
                candidate: { select: { name: true, email: true } },
                job: { select: { title: true } }
            }
        });
        if (!application) return res.status(404).json({ error: 'Application not found' });
        if (!application.interviewAssignmentId) {
            return res.status(400).json({ error: 'No interview has been assigned for this application.' });
        }

        const assignment = await prisma.interviewAssignment.findUnique({
            where: { id: application.interviewAssignmentId }
        });
        if (!assignment) return res.status(404).json({ error: 'Interview assignment not found.' });
        if (!assignment.accessKey) return res.status(400).json({ error: 'Assignment has no access key.' });
        if (assignment.status === 'COMPLETED') {
            return res.status(400).json({ error: 'Interview is already completed. Use Grant Second Chance to create a new attempt.' });
        }

        const sendEmailDecision = parseOptionalBoolean(req.body.sendEmail);
        if (emailService.isEmailTestingMode() && sendEmailDecision === null) {
            return res.status(409).json({
                requiresEmailDecision: true,
                message: 'Email testing mode is enabled. Send the interview invitation email to the applicant?'
            });
        }

        const assignmentSettings = safeParseObject(assignment.settings, {});
        const candidateName = application.candidate.name || 'Candidate';
        const candidateEmail = application.candidate.email;
        const jobTitle = application.job.title;

        const shouldSendEmail = !emailService.isEmailTestingMode() || sendEmailDecision === true;
        if (shouldSendEmail) {
            await emailService.sendInterviewAssignmentEmail(
                candidateName,
                candidateEmail,
                jobTitle,
                assignment.accessKey,
                assignmentSettings.videoRoundEnabled,
                assignmentSettings.completeBy
            ).catch(err => { throw new Error(`Email delivery failed: ${err.message}`); });
        }

        await prisma.activityLog.create({
            data: {
                applicationId,
                action: 'interview_email_resent',
                details: JSON.stringify({ assignmentId: assignment.id, by: req.user.userId, sentAt: new Date().toISOString() })
            }
        });

        const interviewLink = `${process.env.CLIENT_URL || 'http://localhost:5173'}/interview/take/${assignment.accessKey}`;
        res.json({ message: `Interview invitation email resent to ${candidateEmail}.`, interviewLink });
    } catch (err) {
        console.error('[resendInterviewEmail] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Company Multi-Round Interview Scheduling Controllers ───

const getAdminCcEmails = async () => {
    try {
        const admins = await prisma.staff.findMany({
            where: { role: { in: ['super_admin', 'hr_admin', 'recruitment_manager'] } },
            select: { email: true }
        });
        return admins.map(a => a.email).filter(Boolean);
    } catch {
        return [];
    }
};

const resolveAuthorDetails = async (req, fallbackName = 'User') => {
    const userId = req.user?.userId || req.user?.id;
    const userRole = req.user?.role || 'staff';
    const isCompanyUser = isCompanyPortalUser(req.user);

    let authorName = req.user?.name || fallbackName;
    let authorRole = isCompanyUser ? 'Company HR' : (userRole === 'super_admin' ? 'Super Admin' : userRole === 'hr_admin' ? 'HR Admin' : userRole === 'recruiter' ? 'Recruiter' : 'Staff');
    let authorType = isCompanyUser ? 'company' : 'staff';
    let companyName = req.user?.companyName || '';
    let authorId = null; // Foreign key in Note table points to Staff; must remain null for Company SPOCs / non-staff

    if (isCompanyUser && userId) {
        try {
            const spoc = await prisma.companySpoc.findUnique({
                where: { id: userId },
                include: { company: true, group: true }
            });
            if (spoc) {
                authorName = spoc.name || authorName;
                authorRole = spoc.designation || spoc.group?.groupName || 'Company HR';
                companyName = spoc.company?.name || companyName;
            }
        } catch { /* author enrichment is cosmetic: a lookup failure leaves the defaults above. */ }
    } else if (userId) {
        try {
            const staff = await prisma.staff.findUnique({ where: { id: userId } });
            if (staff) {
                authorName = staff.name || authorName;
                authorRole = staff.role || authorRole;
                authorId = staff.id;
            }
        } catch { /* author enrichment is cosmetic: a lookup failure leaves the defaults above. */ }
    }

    return { authorId, authorName, authorRole, authorType, companyName, isCompanyUser };
};

const companyScheduleRound = async (req, res) => {
    try {
        const {
            roundNumber = 1,
            roundName,
            roundType,
            schedulingMethod,
            interviewDate,
            interviewStartTime,
            interviewEndTime,
            scheduledAt,
            scheduledEndTime,
            meetingLink,
            location,
            proposedSlots,
            notes
        } = req.body;
        
        const application = await prisma.application.findUnique({
            where: { id: req.params.id },
            include: { candidate: true, job: { include: { company: true, group: true } } }
        });
        if (!application) return res.status(404).json({ error: 'Application not found' });
        if (!await checkCompanyAccess(req, application)) {
            return res.status(403).json({ error: 'Access denied: You do not have permission to view this application' });
        }

        const existingRounds = companyRoundsOf(application);
        const targetRoundNum = parseInt(roundNumber, 10) || 1;
        const currentRoundName = roundName || `Round ${targetRoundNum} - ${roundType || 'Interview'}`;

        const isDirectOrFixedOrF2F = ['direct', 'fixed_date', 'face_to_face'].includes(schedulingMethod);
        const roundStatus = isDirectOrFixedOrF2F ? 'scheduled' : 'pending_candidate_response';

        let resolvedScheduledAt = scheduledAt;
        let resolvedScheduledEndTime = scheduledEndTime;
        if (isDirectOrFixedOrF2F && interviewDate && interviewStartTime) {
            resolvedScheduledAt = combineDateAndTime(interviewDate, interviewStartTime) || scheduledAt;
            if (interviewEndTime) {
                resolvedScheduledEndTime = combineDateAndTime(interviewDate, interviewEndTime) || scheduledEndTime;
            }
        }

        const normalizedProposedSlots = (Array.isArray(proposedSlots) ? proposedSlots : []).map(s => {
            if (typeof s === 'string') {
                if (s.includes('T') && !s.endsWith('Z')) {
                    const dt = new Date(s.includes('+') ? s : `${s}:00+05:30`);
                    return !isNaN(dt.getTime()) ? dt.toISOString() : s;
                }
                return s;
            }
            if (s && typeof s === 'object') {
                const startIso = s.startIso || (s.date && s.startTime ? combineDateAndTime(s.date, s.startTime) : null);
                const endIso = s.endIso || (s.date && s.endTime ? combineDateAndTime(s.date, s.endTime) : null);
                return { ...s, startIso: startIso || s.startIso, endIso: endIso || s.endIso };
            }
            return s;
        });

        const updatedRound = {
            roundNumber: targetRoundNum,
            roundName: currentRoundName,
            roundType: roundType || 'Technical',
            schedulingMethod: schedulingMethod || 'direct',
            status: roundStatus,
            interviewDate: isDirectOrFixedOrF2F ? (interviewDate || null) : null,
            interviewStartTime: isDirectOrFixedOrF2F ? (interviewStartTime || null) : null,
            interviewEndTime: isDirectOrFixedOrF2F ? (interviewEndTime || null) : null,
            scheduledAt: isDirectOrFixedOrF2F ? (resolvedScheduledAt || null) : null,
            scheduledEndTime: isDirectOrFixedOrF2F ? (resolvedScheduledEndTime || null) : null,
            meetingLink: schedulingMethod === 'direct' ? (meetingLink || null) : null,
            location: (schedulingMethod === 'face_to_face' || schedulingMethod === 'fixed_date') ? (location || null) : null,
            proposedSlots: normalizedProposedSlots,
            candidateSelectedSlot: null,
            notes: notes || '',
            scheduledAtTimestamp: new Date().toISOString()
        };

        const existingIndex = existingRounds.findIndex(r => r.roundNumber === targetRoundNum);
        if (existingIndex >= 0) {
            existingRounds[existingIndex] = updatedRound;
        } else {
            existingRounds.push(updatedRound);
        }

        await prisma.application.update({
            where: { id: req.params.id },
            data: {
                ...roundColumns(application, existingRounds),
                pipelineStage: 'real_interview'
            }
        });

        const authInfo = await resolveAuthorDetails(req, 'Company HR');
        const companyName = application.job?.company?.name || authInfo.companyName || 'Company';

        let methodDesc = 'Direct Calendar Invite';
        if (schedulingMethod === 'candidate_availability') methodDesc = 'Request Candidate Availability (Upcoming 1 Week)';
        if (schedulingMethod === 'proposed_slots') methodDesc = 'Propose Multiple Time Slots';
        if (schedulingMethod === 'face_to_face' || schedulingMethod === 'fixed_date') methodDesc = 'Face to Face (In-Person Interview)';

        const noteText = `📅 ${authInfo.authorName} (${authInfo.authorRole}) scheduled ${currentRoundName} via ${methodDesc}.\n` +
            ((updatedRound.scheduledAt || updatedRound.interviewDate) ? `Schedule: ${formatInterviewScheduleDisplay(updatedRound)}\n` : '') +
            (location ? `Office Location: ${location}\n` : '') +
            (proposedSlots && proposedSlots.length > 0 ? `Offered Slots:\n${proposedSlots.map((s, i) => `  • Option ${i+1}: ${formatInterviewScheduleDisplay(s)}`).join('\n')}\n` : '') +
            (meetingLink ? `Link: ${meetingLink}\n` : '') +
            (notes ? `Note: ${notes}` : '');

        const noteData = {
            applicationId: application.id,
            authorName: authInfo.authorName,
            authorRole: authInfo.authorRole,
            authorType: authInfo.authorType,
            companyName: companyName,
            content: noteText
        };
        if (authInfo.authorId) {
            noteData.authorId = authInfo.authorId;
        }

        const newNote = await prisma.note.create({
            data: noteData
        });

        const io = req.app?.get('io');
        if (io) {
            broadcastCandidateDiscussionNote(io, {
                application,
                note: newNote,
                authorId: authInfo.authorId,
                authorName: authInfo.authorName,
                authorRole: authInfo.authorRole,
                authorType: authInfo.authorType,
                companyName: companyName,
                content: noteText
            });
        }

        // Email Candidate & CC Admin
        const adminCc = await getAdminCcEmails();
        emailService.sendCompanyRoundScheduledEmail({
            candidateName: application.candidate?.name,
            candidateEmail: application.candidate?.email,
            jobTitle: application.job?.title,
            companyName: companyName,
            roundName: currentRoundName,
            roundType: roundType,
            schedulingMethod: schedulingMethod,
            scheduledAt: updatedRound.scheduledAt || updatedRound,
            meetingLink: meetingLink,
            location: location,
            proposedSlots: proposedSlots,
            notes: notes,
            adminCc: adminCc
        }).catch(err => console.error('[companyScheduleRound] Email error:', err));

        res.json({ message: 'Interview round scheduled successfully', companyRounds: existingRounds });
    } catch (err) {
        console.error('[companyScheduleRound] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const candidateRespondInterview = async (req, res) => {
    try {
        const { roundNumber, selectedDateTime, selectedSlotData } = req.body;
        const application = await prisma.application.findUnique({
            where: { id: req.params.id },
            include: { candidate: true, job: { include: { company: true } } }
        });
        if (!application || application.candidateId !== req.user?.userId) return res.status(404).json({ error: 'Application not found' });

        const existingRounds = companyRoundsOf(application);
        const roundNum = parseInt(roundNumber, 10) || 1;
        const targetRound = existingRounds.find(r => r.roundNumber === roundNum);

        if (!targetRound) return res.status(404).json({ error: 'Interview round not found' });

        targetRound.status = 'scheduled';
        let normalizedDateTime = selectedDateTime;
        if (normalizedDateTime && typeof normalizedDateTime === 'string') {
            if (normalizedDateTime.includes('T') && !normalizedDateTime.endsWith('Z')) {
                const dt = new Date(normalizedDateTime.includes('+') ? normalizedDateTime : `${normalizedDateTime}:00+05:30`);
                if (!isNaN(dt.getTime())) normalizedDateTime = dt.toISOString();
            }
        }

        if (selectedSlotData && typeof selectedSlotData === 'object') {
            targetRound.interviewDate = selectedSlotData.date || targetRound.interviewDate || null;
            targetRound.interviewStartTime = selectedSlotData.startTime || targetRound.interviewStartTime || null;
            targetRound.interviewEndTime = selectedSlotData.endTime || targetRound.interviewEndTime || null;
            if (selectedSlotData.date && selectedSlotData.startTime) {
                normalizedDateTime = combineDateAndTime(selectedSlotData.date, selectedSlotData.startTime) || normalizedDateTime;
            }
            targetRound.scheduledEndTime = (selectedSlotData.date && selectedSlotData.endTime)
                ? combineDateAndTime(selectedSlotData.date, selectedSlotData.endTime)
                : (selectedSlotData.endIso || targetRound.scheduledEndTime || null);
        }

        targetRound.scheduledAt = normalizedDateTime || targetRound.scheduledAt || new Date().toISOString();
        targetRound.candidateSelectedSlot = normalizedDateTime || selectedSlotData;

        await prisma.application.update({
            where: { id: req.params.id },
            data: { 
                ...roundColumns(application, existingRounds) 
            }
        });

        const candidateName = application.candidate?.name || 'Candidate';
        const formattedSchedule = formatInterviewScheduleDisplay(targetRound);
        const noteText = `✅ Candidate ${candidateName} selected and confirmed interview slot for ${targetRound.roundName} on ${formattedSchedule}.`;

        const newNote = await prisma.note.create({
            data: {
                applicationId: application.id,
                authorName: candidateName,
                authorRole: 'Candidate',
                authorType: 'candidate',
                content: noteText
            }
        });

        const io = req.app?.get('io');
        if (io) {
            broadcastCandidateDiscussionNote(io, {
                application,
                note: newNote,
                authorName: candidateName,
                authorRole: 'Candidate',
                authorType: 'candidate',
                content: noteText
            });
        }

        const adminCc = await getAdminCcEmails();
        emailService.sendCandidateRoundResponseEmail({
            candidateName: candidateName,
            candidateEmail: application.candidate?.email,
            jobTitle: application.job?.title,
            companyName: application.job?.company?.name || 'Company',
            roundName: targetRound.roundName,
            selectedDate: targetRound.scheduledAt,
            companySpocEmail: application.job?.company?.spocEmail,
            notes: targetRound.notes,
            adminCc: adminCc
        }).catch(err => console.error('[candidateRespondInterview] Email error:', err));

        res.json({ message: 'Interview response recorded', companyRounds: roundsForCandidate(existingRounds) });
    } catch (err) {
        console.error('[candidateRespondInterview] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const advanceCompanyRound = async (req, res) => {
    try {
        const { completedRoundNumber, nextRoundName, nextRoundType } = req.body;
        const application = await prisma.application.findUnique({
            where: { id: req.params.id },
            include: { job: { include: { company: true, group: true } } }
        });
        if (!application) return res.status(404).json({ error: 'Application not found' });
        if (!await checkCompanyAccess(req, application)) {
            return res.status(403).json({ error: 'Access denied: You do not have permission to view this application' });
        }

        const existingRounds = companyRoundsOf(application);
        const completedNum = parseInt(completedRoundNumber, 10) || 1;
        const completedRound = existingRounds.find(r => r.roundNumber === completedNum);

        if (completedRound) {
            completedRound.status = 'completed';
            completedRound.completedAt = new Date().toISOString();
        }

        const nextNum = completedNum + 1;
        const newRoundName = nextRoundName || `Round ${nextNum} - ${nextRoundType || 'Interview'}`;

        existingRounds.push({
            roundNumber: nextNum,
            roundName: newRoundName,
            roundType: nextRoundType || 'Technical',
            status: 'pending_schedule',
            schedulingMethod: 'direct'
        });

        await prisma.application.update({
            where: { id: req.params.id },
            data: { 
                ...roundColumns(application, existingRounds)
            }
        });

        const authInfo = await resolveAuthorDetails(req, 'Company HR');
        const companyName = application.job?.company?.name || authInfo.companyName || 'Company';
        const noteText = `🎉 ${authInfo.authorName} completed Round ${completedNum} and advanced candidate to ${newRoundName}.`;

        const noteData = {
            applicationId: application.id,
            authorName: authInfo.authorName,
            authorRole: authInfo.authorRole,
            authorType: authInfo.authorType,
            companyName: companyName,
            content: noteText
        };
        if (authInfo.authorId) {
            noteData.authorId = authInfo.authorId;
        }

        const newNote = await prisma.note.create({
            data: noteData
        });

        const io = req.app?.get('io');
        if (io) {
            broadcastCandidateDiscussionNote(io, {
                application,
                note: newNote,
                authorId: authInfo.authorId,
                authorName: authInfo.authorName,
                authorRole: authInfo.authorRole,
                authorType: authInfo.authorType,
                companyName: companyName,
                content: noteText
            });
        }

        res.json({ message: `Advanced to ${newRoundName}`, companyRounds: existingRounds });
    } catch (err) {
        console.error('[advanceCompanyRound] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const completeCompanyRound = async (req, res) => {
    try {
        const { roundNumber, feedback, remarks, ratings, pros, cons, overallScore } = req.body;
        const application = await prisma.application.findUnique({
            where: { id: req.params.id },
            include: { job: { include: { company: true, group: true } } }
        });
        if (!application) return res.status(404).json({ error: 'Application not found' });
        if (!await checkCompanyAccess(req, application)) {
            return res.status(403).json({ error: 'Access denied: You do not have permission to view this application' });
        }

        const existingRounds = companyRoundsOf(application);
        const targetNum = parseInt(roundNumber, 10) || 1;
        let targetRound = existingRounds.find(r => r.roundNumber === targetNum);
        const feedbackText = (feedback || remarks || '').trim();

        if (!targetRound) {
            targetRound = {
                roundNumber: targetNum,
                roundName: `Round ${targetNum} - Technical Interview`,
                roundType: 'Technical',
                status: 'completed',
                feedback: feedbackText,
                ratings: ratings || null,
                pros: Array.isArray(pros) ? pros : [],
                cons: Array.isArray(cons) ? cons : [],
                overallScore: overallScore || null,
                completedAt: new Date().toISOString()
            };
            existingRounds.push(targetRound);
        } else {
            targetRound.status = 'completed';
            targetRound.feedback = feedbackText;
            if (ratings) targetRound.ratings = ratings;
            if (pros) targetRound.pros = Array.isArray(pros) ? pros : [];
            if (cons) targetRound.cons = Array.isArray(cons) ? cons : [];
            if (overallScore !== undefined) targetRound.overallScore = overallScore;
            targetRound.completedAt = new Date().toISOString();
        }

        await prisma.application.update({
            where: { id: req.params.id },
            data: { 
                ...roundColumns(application, existingRounds)
            }
        });

        const authInfo = await resolveAuthorDetails(req, 'Company HR');
        const companyName = application.job?.company?.name || authInfo.companyName || 'Company';
        const feedbackSnippet = feedbackText ? `\nFeedback: "${feedbackText}"` : '';
        const noteText = `✅ ${authInfo.authorName} (${companyName}) marked ${targetRound.roundName || 'Round ' + targetNum} as COMPLETED.${feedbackSnippet}`;

        const noteData = {
            applicationId: application.id,
            authorName: authInfo.authorName,
            authorRole: authInfo.authorRole,
            authorType: authInfo.authorType,
            companyName: companyName,
            content: noteText
        };
        if (authInfo.authorId) {
            noteData.authorId = authInfo.authorId;
        }

        const newNote = await prisma.note.create({
            data: noteData
        });

        const io = req.app?.get('io');
        if (io) {
            broadcastCandidateDiscussionNote(io, {
                application,
                note: newNote,
                authorId: authInfo.authorId,
                authorName: authInfo.authorName,
                authorRole: authInfo.authorRole,
                authorType: authInfo.authorType,
                companyName: companyName,
                content: noteText
            });
        }

        res.json({ message: `Round ${targetNum} marked as completed`, companyRounds: existingRounds });
    } catch (err) {
        console.error('[completeCompanyRound] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const companySelectCandidate = async (req, res) => {
    try {
        const application = await prisma.application.findUnique({
            where: { id: req.params.id },
            include: { candidate: true, job: { include: { company: true, group: true } } }
        });
        if (!application) return res.status(404).json({ error: 'Application not found' });
        if (!await checkCompanyAccess(req, application)) {
            return res.status(403).json({ error: 'Access denied: You do not have permission to view this application' });
        }

        const remarks = (req.body?.remarks || req.body?.reason || '').trim();
        const existingRounds = companyRoundsOf(application);
        if (existingRounds.length > 0) {
            existingRounds[existingRounds.length - 1].selectionRemarks = remarks;
        }

        await prisma.application.update({
            where: { id: req.params.id },
            data: {
                companySelectionStatus: 'selected_by_company',
                offerStatus: 'selected_by_company',
                pipelineStage: 'closing',
                ...roundColumns(application, existingRounds)
            }
        });

        const authInfo = await resolveAuthorDetails(req, 'Company HR');
        const companyName = application.job?.company?.name || authInfo.companyName || 'Company';
        const noteText = remarks
            ? `⭐ ${authInfo.authorName} (${companyName}) marked candidate as SELECTED BY COMPANY.\nRemarks: "${remarks}"\nSent to Admin for final acceptance & selection email issuance.`
            : `⭐ ${authInfo.authorName} (${companyName}) marked candidate as SELECTED BY COMPANY. Sent to Admin for final acceptance & selection email issuance.`;

        const noteData = {
            applicationId: application.id,
            authorName: authInfo.authorName,
            authorRole: authInfo.authorRole,
            authorType: authInfo.authorType,
            companyName: companyName,
            content: noteText
        };
        if (authInfo.authorId) {
            noteData.authorId = authInfo.authorId;
        }

        const newNote = await prisma.note.create({
            data: noteData
        });

        const io = req.app?.get('io');
        if (io) {
            broadcastCandidateDiscussionNote(io, {
                application,
                note: newNote,
                authorId: authInfo.authorId,
                authorName: authInfo.authorName,
                authorRole: authInfo.authorRole,
                authorType: authInfo.authorType,
                companyName: companyName,
                content: noteText
            });
        }

        const adminCc = await getAdminCcEmails();
        emailService.sendCompanySelectionNotificationEmail({
            candidateName: application.candidate?.name,
            candidateEmail: application.candidate?.email,
            jobTitle: application.job?.title,
            companyName: companyName,
            adminCc: adminCc
        }).catch(err => console.error('[companySelectCandidate] Email error:', err));

        res.json({ message: 'Candidate marked as selected by company' });
    } catch (err) {
        console.error('[companySelectCandidate] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const adminConfirmCompanySelection = async (req, res) => {
    try {
        const application = await prisma.application.findUnique({
            where: { id: req.params.id },
            include: { candidate: true, job: { include: { company: true } } }
        });
        if (!application) return res.status(404).json({ error: 'Application not found' });

        await prisma.application.update({
            where: { id: req.params.id },
            data: {
                companySelectionStatus: 'admin_confirmed',
                offerStatus: 'admin_confirmed',
                status: 'hired',
                pipelineStage: 'closing',
                selectionEmailSentAt: new Date()
            }
        });

        const authInfo = await resolveAuthorDetails(req, 'Admin');
        const companyName = application.job?.company?.name || 'Company';
        const noteText = `🎉 ${authInfo.authorName} (${authInfo.authorRole}) confirmed candidate selection and sent official Selection Email to candidate.`;

        const noteData = {
            applicationId: application.id,
            authorName: authInfo.authorName,
            authorRole: authInfo.authorRole,
            authorType: authInfo.authorType,
            companyName: companyName,
            content: noteText
        };
        if (authInfo.authorId) {
            noteData.authorId = authInfo.authorId;
        }

        const newNote = await prisma.note.create({
            data: noteData
        });

        const io = req.app?.get('io');
        if (io) {
            broadcastCandidateDiscussionNote(io, {
                application,
                note: newNote,
                authorId: authInfo.authorId,
                authorName: authInfo.authorName,
                authorRole: authInfo.authorRole,
                authorType: authInfo.authorType,
                companyName: companyName,
                content: noteText
            });
        }

        if (application.candidate?.email) {
            const joiningDate = req.body?.joiningDate || application.dateOfJoining || null;
            await emailService.sendSelectionEmail(
                application.candidate?.name || 'Candidate',
                application.candidate.email,
                application.job?.title || 'Position',
                application.billRate || null,
                joiningDate
            ).catch(err => console.error('[adminConfirmCompanySelection] Selection Email error:', err));
        }

        res.json({ message: 'Candidate selection confirmed by admin and selection email sent' });
    } catch (err) {
        console.error('[adminConfirmCompanySelection] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const companyRejectCandidate = async (req, res) => {
    try {
        const { reason } = req.body;
        if (!reason || !reason.trim()) {
            return res.status(400).json({ error: 'Rejection reason is mandatory.' });
        }

        const application = await prisma.application.findUnique({
            where: { id: req.params.id },
            include: { candidate: true, job: { include: { company: true, group: true } } }
        });
        if (!application) return res.status(404).json({ error: 'Application not found' });
        if (!await checkCompanyAccess(req, application)) {
            return res.status(403).json({ error: 'Access denied: You do not have permission to view this application' });
        }

        const rejectionText = reason.trim();
        const existingRounds = companyRoundsOf(application);
        if (existingRounds.length > 0) {
            existingRounds[existingRounds.length - 1].rejectionReason = rejectionText;
        }

        await prisma.application.update({
            where: { id: req.params.id },
            data: {
                offerStatus: 'rejected',
                status: 'rejected',
                followUpNotes: rejectionText,
                ...roundColumns(application, existingRounds)
            }
        });

        const authInfo = await resolveAuthorDetails(req, 'Company HR');
        const companyName = application.job?.company?.name || authInfo.companyName || 'Company';
        const noteText = `❌ ${authInfo.authorName} (${companyName}) rejected the candidate. Reason: ${rejectionText}`;

        const noteData = {
            applicationId: application.id,
            authorName: authInfo.authorName,
            authorRole: authInfo.authorRole,
            authorType: authInfo.authorType,
            companyName: companyName,
            content: noteText
        };
        if (authInfo.authorId) {
            noteData.authorId = authInfo.authorId;
        }

        const newNote = await prisma.note.create({
            data: noteData
        });

        const io = req.app?.get('io');
        if (io) {
            broadcastCandidateDiscussionNote(io, {
                application,
                note: newNote,
                authorId: authInfo.authorId,
                authorName: authInfo.authorName,
                authorRole: authInfo.authorRole,
                authorType: authInfo.authorType,
                companyName: companyName,
                content: noteText
            });
        }

        const adminCc = await getAdminCcEmails();
        if (application.candidate?.email) {
            emailService.sendStatusUpdateEmail(
                application.candidate.name,
                application.candidate.email,
                application.job?.title,
                companyName,
                'rejected',
                application.id,
                adminCc
            ).catch(err => console.error('[companyRejectCandidate] Email error:', err));
        }

        res.json({ message: 'Candidate rejected' });
    } catch (err) {
        console.error('[companyRejectCandidate] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const companyHoldCandidate = async (req, res) => {
    try {
        const { reason } = req.body;
        const application = await prisma.application.findUnique({
            where: { id: req.params.id },
            include: { candidate: true, job: { include: { company: true, group: true } } }
        });
        if (!application) return res.status(404).json({ error: 'Application not found' });
        if (!await checkCompanyAccess(req, application)) {
            return res.status(403).json({ error: 'Access denied: You do not have permission to view this application' });
        }

        const isCurrentlyHold = application.status === 'on_hold';
        if (!isCurrentlyHold && (!reason || !reason.trim())) {
            return res.status(400).json({ error: 'Reason for putting candidate on hold is mandatory.' });
        }
        const newStatus = isCurrentlyHold ? 'interview_assigned' : 'on_hold';

        const existingRounds = companyRoundsOf(application);
        if (existingRounds.length > 0) {
            existingRounds[existingRounds.length - 1].holdReason = isCurrentlyHold ? null : reason.trim();
        }

        await prisma.application.update({
            where: { id: req.params.id },
            data: { 
                status: newStatus,
                ...roundColumns(application, existingRounds)
            }
        });

        const authInfo = await resolveAuthorDetails(req, 'Company HR');
        const companyName = application.job?.company?.name || authInfo.companyName || 'Company';
        const noteText = isCurrentlyHold
            ? `▶️ ${authInfo.authorName} (${companyName}) resumed candidate application from ON HOLD.`
            : `⏸️ ${authInfo.authorName} (${companyName}) put candidate application ON HOLD. Reason: ${reason.trim()}`;

        const noteData = {
            applicationId: application.id,
            authorName: authInfo.authorName,
            authorRole: authInfo.authorRole,
            authorType: authInfo.authorType,
            companyName: companyName,
            content: noteText
        };
        if (authInfo.authorId) {
            noteData.authorId = authInfo.authorId;
        }

        const newNote = await prisma.note.create({
            data: noteData
        });

        const io = req.app?.get('io');
        if (io) {
            broadcastCandidateDiscussionNote(io, {
                application,
                note: newNote,
                authorId: authInfo.authorId,
                authorName: authInfo.authorName,
                authorRole: authInfo.authorRole,
                authorType: authInfo.authorType,
                companyName: companyName,
                content: noteText
            });
        }

        res.json({ message: isCurrentlyHold ? 'Candidate application resumed' : 'Candidate placed on hold', status: newStatus });
    } catch (err) {
        console.error('[companyHoldCandidate] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const companyUpdateMeetingLink = async (req, res) => {
    try {
        const { roundNumber, meetingLink } = req.body;
        if (!meetingLink || !meetingLink.trim()) {
            return res.status(400).json({ error: 'Meeting link is required' });
        }

        const application = await prisma.application.findUnique({
            where: { id: req.params.id },
            include: { candidate: true, job: { include: { company: true, group: true } } }
        });
        if (!application) return res.status(404).json({ error: 'Application not found' });
        if (!await checkCompanyAccess(req, application)) {
            return res.status(403).json({ error: 'Access denied: You do not have permission to view this application' });
        }

        const existingRounds = companyRoundsOf(application);
        const targetRoundNum = parseInt(roundNumber, 10) || 1;
        const targetRound = existingRounds.find(r => r.roundNumber === targetRoundNum);

        if (targetRound) {
            targetRound.meetingLink = meetingLink.trim();
        } else if (existingRounds.length > 0) {
            existingRounds[existingRounds.length - 1].meetingLink = meetingLink.trim();
        }

        await prisma.application.update({
            where: { id: req.params.id },
            data: {
                meetingLink: meetingLink.trim(),
                ...roundColumns(application, existingRounds)
            }
        });

        const authInfo = await resolveAuthorDetails(req, 'Company HR');
        const companyName = application.job?.company?.name || authInfo.companyName || 'Company';
        const roundNameDisplay = targetRound?.roundName || `Round ${targetRoundNum}`;
        const noteText = `🔗 ${authInfo.authorName} (${companyName}) added/updated interview meeting link for ${roundNameDisplay}:\n${meetingLink.trim()}`;

        const noteData = {
            applicationId: application.id,
            authorName: authInfo.authorName,
            authorRole: authInfo.authorRole,
            authorType: authInfo.authorType,
            companyName: companyName,
            content: noteText
        };
        if (authInfo.authorId) {
            noteData.authorId = authInfo.authorId;
        }

        const newNote = await prisma.note.create({
            data: noteData
        });

        const io = req.app?.get('io');
        if (io) {
            broadcastCandidateDiscussionNote(io, {
                application,
                note: newNote,
                authorId: authInfo.authorId,
                authorName: authInfo.authorName,
                authorRole: authInfo.authorRole,
                authorType: authInfo.authorType,
                companyName: companyName,
                content: noteText
            });
        }

        const adminCc = await getAdminCcEmails();
        if (application.candidate?.email) {
            emailService.sendCompanyRoundScheduledEmail({
                candidateName: application.candidate?.name,
                candidateEmail: application.candidate?.email,
                jobTitle: application.job?.title,
                companyName: companyName,
                roundName: roundNameDisplay,
                roundType: targetRound?.roundType || 'Technical',
                schedulingMethod: targetRound?.schedulingMethod || 'direct',
                scheduledAt: targetRound?.scheduledAt || targetRound?.candidateSelectedSlot,
                meetingLink: meetingLink.trim(),
                notes: targetRound?.notes,
                adminCc: adminCc
            }).catch(err => console.error('[companyUpdateMeetingLink] Email error:', err));
        }

        res.json({ message: 'Meeting link updated successfully', meetingLink: meetingLink.trim(), companyRounds: existingRounds });
    } catch (err) {
        console.error('[companyUpdateMeetingLink] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

module.exports = {
    submitApplication, getMyApplications, getMyCandidateApplication, getApplicantsByJob,
    getAllApplicants, getApplicationDetail, updateApplicationStatus,
    addNote, getNotes, getInternalNotes, addInternalNote, getActivities, assignInterview, reassignInterview, resendInterviewEmail, processATSScore, syncApplicationWithLatestScore, isBreakdownCurrent, parseResumeForCandidate,
    parseSavedResumeForCandidate,
    getCandidateInterviewInvite, startCandidateAssignedInterview, enableVideoRound, routeAfterAiInterview,
    assignReviewer, submitReviewerFeedback, advanceToNextStage, setMeetingLink, uploadDocuments,
    getMyReviews, setOffer, updateBillRateStatus, setPurchaseOrder, sendSelectionEmailHandler,
    addFollowUp, getUpcomingFollowUps,
    submitClientFeedback, getClientFeedback,
    companyScheduleRound, candidateRespondInterview, advanceCompanyRound, completeCompanyRound, companySelectCandidate, adminConfirmCompanySelection,
    companyRejectCandidate, companyHoldCandidate, companyUpdateMeetingLink
};
