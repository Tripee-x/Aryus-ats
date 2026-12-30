const fs   = require('fs');
const os   = require('os');
const path = require('path');

const { recordingExtension } = require('../utils/uploads');
const { generateChatResponse, generateTopics, generateReport, transcribeRaw, generateMcqQuestions } = require('../services/groq');
const cloudinary = require('../config/cloudinary');
const { parsePDF } = require('../services/pdfService');
const ragService = require('../services/ragService');
const emailService = require('../services/emailService');
const { readFileToBuffer, safeUnlink } = require('../utils/fileBuffer');
const { canAccessApplicationAiReport, isAiReviewOwner } = require('../utils/aiReportAccess');
const { isInvited } = require('../utils/interviewInvitation');
const { assertJobAccess, jobIdOfApplication } = require('../utils/jobAccess');
const {
    generateMockChatResponse, generateMockTopics, generateMockReport,
    isRateLimitError, isInvalidKeyError,
    QUOTA_LIMIT_MESSAGE, INVALID_KEY_MESSAGE
} = require('../services/multiAiProviderService');
const prisma = require('../utils/prismaClient');
const { isDemoMode, isDemoAccountId, isDemoError, sendDemoError } = require('../services/demo/config');
const { resumeProblem } = require('../utils/resumeProblem');
const { maskForInterview } = require('../services/screening/piiMask');
const { videoQuestionsHere } = require('../services/demo/videoRound');
const { decrypt } = require('../utils/encryption');
const {
    stripAnswers, gradeMcq, selectedFrom, candidateSubmitResponse, alreadySubmitted, maskResultsForReport,
    canRevealMcqAnswers, questionsForReport,
} = require('../utils/mcq');
const { isStaffUser } = require('../utils/publicJob');
const {
    CHAT_VIDEO_NEXT_MESSAGE, CHAT_COMPLETE_MESSAGE, CHAT_COMPLETION_MESSAGES,
    isChatRoundComplete, isVideoRoundComplete, completeMockIfDone,
} = require('../utils/interviewRounds');
const MIN_UPLOAD_BYTES = 1024;
const REPORT_STAFF_ROLES = ['hr_admin', 'super_admin', 'recruitment_manager'];
// Whisper sometimes emits bracketed labels or punctuation for silence/noise.
const WHISPER_SILENCE_ARTIFACTS = /^\s*(\[.*?\]|<.*?>|\.{1,3}|\(.*?\))\s*$/i;

const getFileSizeSafe = (file) => {
    if (file && file.size) return file.size;
    return 0;
};

const parseCount = (value, fallback) => {
    const parsed = parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : fallback;
};

const parseNonNegativeInt = (value, fallback) => {
    const parsed = parseInt(value, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

const safeParseArray = (value) => {
    if (!value) return [];
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
        return [];
    }
};

const normalizeText = (value) => {
    if (typeof value === 'string' || typeof value === 'number') return String(value).trim();
    if (!value || typeof value !== 'object') return '';
    return String(
        value.question ?? value.text ?? value.prompt ?? value.label ?? value.title ?? ''
    ).trim();
};

const safeParseObject = (value, fallback = {}) => {
    if (!value) return fallback;
    try {
        const parsed = typeof value === 'string' ? JSON.parse(value) : value;
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
    } catch (error) {
        return fallback;
    }
};

// Parse the structured { chatSlots, videoSlots } stored in interview.sampleQuestions.
// Falls back gracefully for legacy plain-array format.
const parseQuestionSlots = (raw) => {
    try {
        const p = JSON.parse(raw || 'null');
        if (!p) return { chatSlots: [], videoSlots: [] };
        if (Array.isArray(p)) return { chatSlots: p, videoSlots: [] }; // legacy
        return {
            chatSlots: Array.isArray(p.chatSlots) ? p.chatSlots : [],
            videoSlots: Array.isArray(p.videoSlots) ? p.videoSlots : []
        };
    } catch { return { chatSlots: [], videoSlots: [] }; }
};

const getApplicationForInterviewNotification = async (applicationId) => {
    if (!applicationId) return null;
    return prisma.application.findUnique({
        where: { id: applicationId },
        include: {
            candidate: { select: { name: true, email: true } },
            job: {
                select: {
                    title: true,
                    createdBy: { select: { name: true, email: true } }
                }
            }
        }
    });
};

// Never rejects: an email that cannot be sent must not affect the interview, nor the other email.
const notifyInterviewClosed = async (applicationId, sendToCandidate, sendToRecruiter) => {
    try {
        const application = await getApplicationForInterviewNotification(applicationId);
        if (!application) return;

        const candidateName = application.candidate?.name || 'Candidate';
        const candidateEmail = application.candidate?.email;
        const recruiterName = application.job?.createdBy?.name || 'Recruiter';
        const recruiterEmail = application.job?.createdBy?.email;
        const jobTitle = application.job?.title || 'the role';

        const results = await Promise.allSettled([
            candidateEmail ? sendToCandidate(candidateName, candidateEmail, jobTitle, application.id) : null,
            recruiterEmail ? sendToRecruiter(recruiterName, recruiterEmail, candidateName, jobTitle, application.id) : null
        ]);
        for (const result of results) {
            if (result.status === 'rejected') console.error('[EmailService] Failed to send an interview notification:', result.reason?.message);
        }
    } catch (err) {
        console.error('[EmailService] Failed to send interview notifications:', err);
    }
};

const notifyInterviewCompleted = (applicationId) => notifyInterviewClosed(
    applicationId,
    emailService.sendInterviewCompletedCandidateEmail,
    emailService.sendInterviewCompletedRecruiterEmail
);

const notifyInterviewSkipped = (applicationId, reason) => notifyInterviewClosed(
    applicationId,
    (...args) => emailService.sendInterviewSkippedCandidateEmail(...args, reason),
    (...args) => emailService.sendInterviewSkippedRecruiterEmail(...args, reason)
);

/**
 * Moves an assignment to its final status, with the application and the activity log.
 * Two requests can finish the same interview at once (the last answer and leaving the
 * page, or a repeated click). The conditional update lets only one of them through, so
 * the log entry and the emails happen once. Returns whether this call was the one.
 */
const closeAssignment = ({ assignment, status, unless, settings, application, action, details, alongside }) => (
    prisma.$transaction(async (tx) => {
        if (alongside) await alongside(tx);
        const { count } = await tx.interviewAssignment.updateMany({
            where: { id: assignment.id, status: { notIn: unless } },
            data: { status, settings: JSON.stringify(settings) }
        });
        if (count === 0) return false;
        if (assignment.applicationId) {
            await tx.application.update({ where: { id: assignment.applicationId }, data: application });
            await tx.activityLog.create({
                data: { applicationId: assignment.applicationId, action, details: JSON.stringify(details) }
            });
        }
        return true;
    })
);

const completeAssignment = async ({ assignment, settings, details, alongside }) => {
    const closed = await closeAssignment({
        assignment, settings, details, alongside,
        status: 'COMPLETED',
        unless: ['COMPLETED'],
        application: { status: 'interview_completed', pipelineStage: 'ai_review' },
        action: 'interview_completed'
    });
    if (closed && assignment.applicationId) notifyInterviewCompleted(assignment.applicationId);
};

const getAssignmentFlowState = (assignment, interview) => {
    const settings = safeParseObject(assignment?.settings, {});
    const completeBy = settings.completeBy || null;
    const expired = completeBy ? new Date(completeBy) < new Date() : false;
    const isApplicationAssignment = Boolean(assignment?.applicationId);

    return {
        settings,
        completeBy,
        expired,
        chatCompleted: isChatRoundComplete(interview),
        videoCompleted: isVideoRoundComplete(interview),
        videoRoundEnabled: settings.workflow === 'ai_round'
            ? true
            : isApplicationAssignment
                ? Boolean(settings.videoRoundEnabled)
                : true,
        isApplicationAssignment
    };
};

const getAssignmentRedirectRoute = (assignment) => (
    assignment?.applicationId ? `/candidate/interview-invite/${assignment.applicationId}` : '/'
);

const getInterviewAssignmentContext = async (interviewId, interview = null) => {
    const assignment = await prisma.interviewAssignment.findFirst({
        where: { interviewId }
    });

    if (!assignment) {
        return null;
    }

    const flowState = getAssignmentFlowState(assignment, interview);

    if (flowState.expired && !['EXPIRED', 'COMPLETED'].includes(assignment.status)) {
        await prisma.interviewAssignment.update({
            where: { id: assignment.id },
            data: { status: 'EXPIRED' }
        });
        assignment.status = 'EXPIRED';
    }

    return {
        assignment,
        flowState,
        redirectRoute: getAssignmentRedirectRoute(assignment)
    };
};

const completeAiRoundIfDone = async (assignmentContext, interview) => {
    if (!assignmentContext?.flowState.isApplicationAssignment) return;
    if (assignmentContext.flowState.settings.workflow !== 'ai_round') return;

    const assignment = assignmentContext.assignment;
    const mcqQuestions = safeParseArray(assignment.mcqQuestions);
    const mcqResults = safeParseArray(interview.mcqResults);
    const mcqDone = mcqQuestions.length === 0 || mcqResults.length > 0;
    const chatDone = isChatRoundComplete(interview);
    const videoDone = isVideoRoundComplete(interview);

    if (!mcqDone || !chatDone || !videoDone || assignment.status === 'COMPLETED') return;

    await completeAssignment({
        assignment,
        settings: { ...assignmentContext.flowState.settings, aiRoundCompletedAt: new Date().toISOString() },
        details: { assignmentId: assignment.id, interviewId: interview.id, workflow: 'ai_round' }
    });
};

const reportMatchesVideoRounds = (reportRounds, completedRounds) => {
    if (!Array.isArray(reportRounds)) {
        return completedRounds.length === 0;
    }
    if (reportRounds.length !== completedRounds.length) return false;

    const sortedReport = [...reportRounds].sort((a, b) => (a.round || 0) - (b.round || 0));
    const sortedRounds = [...completedRounds].sort((a, b) => (a.round || 0) - (b.round || 0));

    for (let i = 0; i < sortedReport.length; i += 1) {
        const reportQuestion = normalizeText(sortedReport[i].question);
        const reportAnswer = normalizeText(sortedReport[i].answer || sortedReport[i].transcript);
        const roundQuestion = normalizeText(sortedRounds[i].question);
        const roundAnswer = normalizeText(sortedRounds[i].transcript);
        if (reportQuestion !== roundQuestion || reportAnswer !== roundAnswer) {
            return false;
        }
    }
    return true;
};

// Whether GET /report must (re)generate: no usable report yet, the video rounds changed,
// the MCQ score is not folded in yet, or a mock's chat went on after it. A failed generation (generation_failed) is only
// retried on an explicit request. Older reports have no such flag and are recognised
// by the fallback summary groq.generateReport writes when the model call fails.
const FAILED_REPORT_SUMMARY = 'AI analysis failed.';
const isFailedReport = (report) => Boolean(
    report && (report.generation_failed === true
        || (typeof report.summary === 'string' && report.summary.startsWith(FAILED_REPORT_SUMMARY)))
);
const reportNeedsGeneration = ({ report, videoRounds, hasMcq, wantsRetry, chatChanged }) => {
    if (report && chatChanged) return true;
    if (isFailedReport(report)) return Boolean(wantsRetry);
    if (!report || !reportMatchesVideoRounds(report.video_round_ratings, videoRounds)) return true;
    return Boolean(hasMcq && report.mcq_score == null);
};

// The resume as an AI interviewer may see it: no contact details, first name only.
const resumeForModel = async (candidateId, text) => {
    const candidate = candidateId
        ? await prisma.candidate.findUnique({ where: { id: candidateId }, select: { name: true } })
        : null;
    return maskForInterview(text, { candidateName: candidate?.name });
};

// Another person's interview gets the same answer as one that does not exist.
const isOwnInterview = (user, interview) => Boolean(interview?.candidateId) && interview.candidateId === user?.userId;

// An interview assigned by email has no application, so there is no job to check: it is
// for the person who assigned it. A practice interview has no assignment at all.
const assignedByCaller = (user, assignment) => Boolean(assignment) && REPORT_STAFF_ROLES.includes(user?.role)
    && (user.role === 'super_admin' || assignment.recruiterId === user.userId);

const staffMayOpenInterview = async (user, interviewId) => {
    if (!isStaffUser(user)) return false;
    const assignment = await prisma.interviewAssignment.findFirst({ where: { interviewId } });
    if (!assignment?.applicationId) return assignedByCaller(user, assignment);
    return !(await assertJobAccess(user, await jobIdOfApplication(assignment.applicationId)));
};

const startInterview = async (req, res) => {
    const { jobRole, assignmentId } = req.body;
    const userId = req.userId; // String ID now
    let resumeText = req.body.resumeText || "";
    let assignmentContext = null;

    if (assignmentId) {
        const assignment = await prisma.interviewAssignment.findUnique({
            where: { id: assignmentId }
        });
        if (!assignment) {
            return res.status(404).json({ error: "Assignment not found" });
        }

        const user = await prisma.candidate.findUnique({ where: { id: userId } });
        if (!await isInvited(user, assignment)) {
            return res.status(403).json({ error: "Assignment does not belong to this user" });
        }

        if (assignment.interviewId) {
            return res.json({ interviewId: assignment.interviewId, message: "Interview already started" });
        }

        assignmentContext = assignment;
    }

    const effectiveJobRole = assignmentContext ? assignmentContext.jobRole : jobRole;
    if (!effectiveJobRole) {
        safeUnlink(req.file?.path);
        return res.status(400).json({ error: "Job role is required" });
    }

    // Handle PDF File or Use Stored
    if (req.file) {
        try {
            const dataBuffer = await readFileToBuffer(req.file);
            const pdfData = await parsePDF(dataBuffer).catch((err) => { throw Object.assign(err, { code: 'EXTRACTION_FAILED' }); });
            resumeText = pdfData.text;
        } catch (err) {
            console.error("PDF Parse Error:", err);
            const problem = resumeProblem(err);
            return res.status(problem.code ? 422 : 500).json(problem);
        } finally {
            safeUnlink(req.file.path);
        }
    } else {
        // No file uploaded, check if user has one stored
        const user = await prisma.candidate.findUnique({ where: { id: userId } });
        if (user && user.resumeText) {
            resumeText = user.resumeText;
        }
    }

    if (!resumeText && !assignmentContext) {
        return res.status(400).json({ error: "Resume text or file is required" });
    }

    try {
        // The uploaded resume becomes the stored one, except for the demo account all visitors share.
        if (req.file && resumeText && !(isDemoMode() && isDemoAccountId(userId))) {
            await prisma.candidate.update({
                where: { id: userId },
                data: { resumeText, resumeFileName: req.file.originalname }
            });
        }
        const maskedResume = await resumeForModel(userId, resumeText);

        let assignmentMcqQuestions = safeParseArray(assignmentContext?.mcqQuestions);
        const assignmentSettings = safeParseObject(assignmentContext?.settings, {});
        const mcqCount = parseNonNegativeInt(assignmentSettings.mcqQuestions, assignmentMcqQuestions.length);
        if (assignmentContext && mcqCount > 0 && assignmentMcqQuestions.length === 0) {
            const allSampleQs = safeParseArray(assignmentContext.sampleQuestions);
            const hasCategories = allSampleQs.some(q => typeof q === 'object' && q?.category);
            // MCQ uses only technical questions as reference themes — purely skill-based
            const referenceQuestions = hasCategories
                ? allSampleQs.filter(q => typeof q === 'object' ? q.category === 'technical' : true)
                             .map(q => typeof q === 'object' ? q.question : q).filter(Boolean)
                : allSampleQs.map(q => typeof q === 'object' ? (q.question || '') : String(q || '')).filter(Boolean);
            const jdText = [
                assignmentContext.jobRole,
                assignmentContext.techStack,
                referenceQuestions.join('\n')
            ].filter(Boolean).join('\n\n');
            assignmentMcqQuestions = await generateMcqQuestions(
                assignmentContext.jobRole,
                jdText,
                mcqCount,
                {
                    referenceQuestions,
                    resumeText: maskedResume
                }
            );
        }

        const videoCount = videoQuestionsHere(parseCount(req.body.videoQuestionCount, assignmentContext?.videoQuestionCount ?? 5));
        const interview = await prisma.interview.create({
            data: {
                candidateId: userId,
                jobRole: effectiveJobRole,
                resumeText: resumeText || "No resume provided.",
                techStack: req.body.techStack ? JSON.stringify(req.body.techStack.split(',').map(s => s.trim()).filter(s => s)) : (assignmentContext?.techStack || null),
                experienceYears: req.body.experienceYears ? parseInt(req.body.experienceYears) : (assignmentContext?.experienceYears || null),
                sampleQuestions: (() => {
                    const raw = req.body.sampleQuestions
                        ? safeParseArray(req.body.sampleQuestions)
                        : safeParseArray(assignmentContext?.sampleQuestions);
                    if (!raw.length) return null;

                    const chatQs  = parseCount(req.body.questionCount,      assignmentContext?.questionCount      ?? 10);
                    const videoQs = videoCount;

                    const shuffle = arr => [...arr].sort(() => Math.random() - 0.5);
                    const toText  = q => (typeof q === 'object' && q !== null ? (q.question || '') : String(q || '')).trim();
                    const hasCategories = raw.some(q => typeof q === 'object' && q?.category);

                    if (!hasCategories) {
                        // Legacy plain-string format — old proportional split
                        const all   = shuffle(raw.map(toText).filter(Boolean));
                        const total = chatQs + videoQs || 1;
                        const share = Math.max(1, Math.round(all.length * chatQs / total));
                        return JSON.stringify({ chatSlots: all.slice(0, share), videoSlots: all.slice(share, share + videoQs) });
                    }

                    // Mutable pools — splice ensures no question appears in more than one round
                    const pPool = shuffle(raw.filter(q => q?.category !== 'technical').map(toText).filter(Boolean));
                    const tPool = shuffle(raw.filter(q => q?.category === 'technical').map(toText).filter(Boolean));
                    const take  = (pool, n) => pool.splice(0, Math.min(pool.length, Math.max(0, n)));

                    // ── Video: 80% technical, 20% personal ──────────────────────────────
                    const vTech     = take(tPool, Math.round(videoQs * 0.8));
                    const vPersonal = take(pPool, videoQs - vTech.length);
                    const videoSlots = [...vTech, ...vPersonal];

                    // ── Chat: 50% personal first, then 50% technical from what remains ─
                    const cAvail     = pPool.length + tPool.length;
                    const cPersonal  = take(pPool, Math.ceil(cAvail / 2));
                    const cTechnical = take(tPool, cAvail - cPersonal.length);
                    // If personal pool was short fill the gap from remaining technical
                    const cExtra     = take(tPool, Math.max(0, cAvail - cPersonal.length - cTechnical.length));
                    const chatSlots  = [...cPersonal, ...cTechnical, ...cExtra];

                    return JSON.stringify({ chatSlots, videoSlots });
                })(),
                questionCount: parseCount(req.body.questionCount, assignmentContext?.questionCount ?? 10),
                videoQuestionCount: videoCount,
                chatTranscript: JSON.stringify([
                    { sender: 'ai', text: "Welcome. Please briefly introduce yourself and your current role." }
                ])
            }
        });

        console.log(`[StartInterview] Created ID: ${interview.id}, ChatQs: ${interview.questionCount}, VideoQs: ${interview.videoQuestionCount}`);

        // Trigger RAG Embedding Generation (Async)
        ragService.getOrCreateVectorStore(interview.id, maskedResume || interview.resumeText)
            .then(() => console.log(`[StartInterview] RAG Embeddings ready for Interview ${interview.id}`))
            .catch(err => console.error(`[StartInterview] RAG Init Failed:`, err));

        if (assignmentContext) {
            await prisma.interviewAssignment.update({
                where: { id: assignmentId },
                data: {
                    interviewId: interview.id,
                    mcqQuestions: JSON.stringify(assignmentMcqQuestions)
                }
            });
        }

        // The candidate is about to take this MCQ: send it without the answer key.
        res.json({ 
            interviewId: interview.id,
            mcqQuestions: JSON.stringify(stripAnswers(assignmentMcqQuestions))
        });
    } catch (err) {
        if (isDemoError(err)) return sendDemoError(res, err);
        console.error("Start Interview Error:", err);
        res.status(500).json({ error: err.message });
    }
};

const chat = async (req, res) => {
    const { interviewId, message } = req.body;
    try {
        const interview = await prisma.interview.findUnique({ where: { id: interviewId } });
        if (!isOwnInterview(req.user, interview)) return res.status(404).json({ error: 'Interview not found' });

        const transcript = JSON.parse(interview.chatTranscript || '[]');
        const trimmedMessage = (message || '').trim();
        if (trimmedMessage) {
            transcript.push({ sender: 'user', text: trimmedMessage });
        }

        const aiMessageCount = transcript.filter(msg => msg.sender === 'ai').length;
        const totalQuestions = interview.questionCount; // Now dynamic, can be 0

        console.log(`[Chat] ID: ${interviewId}, AI Msgs: ${aiMessageCount}, Total Qs: ${totalQuestions}`);

        // Immediate switch for direct-to-video (0 questions) or regular completion
        if (totalQuestions <= 0 || aiMessageCount >= totalQuestions) {
            const hasVideoRound = Number(interview.videoQuestionCount ?? 0) > 0;
            const completionMessage = hasVideoRound ? CHAT_VIDEO_NEXT_MESSAGE : CHAT_COMPLETE_MESSAGE;
            const lastAiMessage = [...transcript].reverse().find(msg => msg.sender === 'ai');
            if (!lastAiMessage || !CHAT_COMPLETION_MESSAGES.includes(lastAiMessage.text)) {
                transcript.push({ sender: 'ai', text: completionMessage });
                await prisma.interview.update({
                    where: { id: interviewId },
                    data: { chatTranscript: JSON.stringify(transcript) }
                });
            }
            const updatedInterview = {
                ...interview,
                chatTranscript: JSON.stringify(transcript)
            };
            const assignmentContext = await getInterviewAssignmentContext(interviewId, updatedInterview);
            await completeAiRoundIfDone(assignmentContext, updatedInterview);
            if (!assignmentContext) await completeMockIfDone(prisma, await prisma.mockInterview.findFirst({ where: { interviewId } }), updatedInterview);
            return res.json({
                reply: completionMessage,
                complete: !hasVideoRound,
                hasVideoRound,
                nextRoute: !hasVideoRound && assignmentContext?.flowState.isApplicationAssignment
                    ? assignmentContext.redirectRoute
                    : null
            });
        }

        const halfQuestions = Math.floor(totalQuestions / 2);
        let stage = 'general';
        let sliceIndex = 0;
        let totalSlices = 1;

        const currentQIndex = aiMessageCount + 1;

        if (currentQIndex <= halfQuestions) {
            stage = 'technical';
        } else {
            stage = 'projects';
            // Calculate slice
            const totalProjectQs = totalQuestions - halfQuestions;
            const currentProjectQ = currentQIndex - halfQuestions;

            sliceIndex = Math.max(0, currentProjectQ - 1);
            totalSlices = totalProjectQs;
        }

        const maskedResume = await resumeForModel(interview.candidateId, interview.resumeText);
        // Masked again: chunks stored before the masking existed hold the original text.
        const retrievedContext = await resumeForModel(interview.candidateId, await ragService.retrieveContextForStage(
            interview.id,
            maskedResume,
            stage,
            sliceIndex,
            totalSlices
        ));
        const assignmentContext = await getInterviewAssignmentContext(interviewId, interview);

        console.log(`[Controller] Retrieved Context for ID ${interviewId}: ${retrievedContext.length} chars`);

        // Check if this is a BYOK Mock Interview
        let aiResponse;
        const mockInterview = await prisma.mockInterview.findFirst({ where: { interviewId } });
        let candidateByokCred = null;
        if (mockInterview && !mockInterview.isFreeTrial && interview.candidateId) {
            candidateByokCred = await prisma.candidateAICredential.findFirst({
                where: { candidateId: interview.candidateId, isActive: true }
            });
        }

        const { chatSlots } = parseQuestionSlots(interview.sampleQuestions);

        if (candidateByokCred) {
            const decryptedKey = decrypt(candidateByokCred.encryptedApiKey);
            try {
                aiResponse = await generateMockChatResponse(
                    candidateByokCred.provider,
                    decryptedKey,
                    interview.jobRole,
                    maskedResume,
                    transcript,
                    trimmedMessage,
                    aiMessageCount,
                    {
                        techStack: safeParseArray(interview.techStack),
                        experienceYears: interview.experienceYears,
                        sampleQuestions: chatSlots,
                        totalQuestions
                    }
                );
            } catch (byokErr) {
                console.warn(`[Interview chat] BYOK provider failed (${byokErr.message}). Seamlessly processing response using platform free limit.`);
                aiResponse = await generateChatResponse(
                    interview.jobRole,
                    maskedResume,
                    transcript,
                    trimmedMessage,
                    aiMessageCount,
                    {
                        techStack: safeParseArray(interview.techStack),
                        experienceYears: interview.experienceYears,
                        sampleQuestions: chatSlots,
                        jobDescription: assignmentContext?.flowState.settings.jobDescription || '',
                        retrievedContext: retrievedContext,
                        stage: stage,
                        totalQuestions: totalQuestions
                    }
                );
            }
        } else {
            // Generate AI Response (Groq platform default)
            aiResponse = await generateChatResponse(
                interview.jobRole,
                maskedResume,
                transcript,
                trimmedMessage,
                aiMessageCount,
                {
                    techStack: safeParseArray(interview.techStack),
                    experienceYears: interview.experienceYears,
                    sampleQuestions: chatSlots,
                    jobDescription: assignmentContext?.flowState.settings.jobDescription || '',
                    retrievedContext: retrievedContext,
                    stage: stage,
                    totalQuestions: totalQuestions
                }
            );
        }
        transcript.push({ sender: 'ai', text: aiResponse });

        // Update DB
        await prisma.interview.update({
            where: { id: interviewId },
            data: { chatTranscript: JSON.stringify(transcript) }
        });

        res.json({ reply: aiResponse });
    } catch (err) {
        if (isDemoError(err)) return sendDemoError(res, err);
        console.error('[Interview chat error]:', err);
        if (isRateLimitError(err)) {
            return res.status(429).json({
                error: QUOTA_LIMIT_MESSAGE,
                isQuotaLimit: true,
                quotaError: true,
            });
        }
        if (isInvalidKeyError(err)) {
            return res.status(401).json({
                error: INVALID_KEY_MESSAGE,
                isKeyInvalid: true,
                requireUnlock: true,
            });
        }
        res.status(500).json({ error: err.message });
    }
};

const getTopics = async (req, res) => {
    const { id } = req.params;
    try {
        const interview = await prisma.interview.findUnique({ where: { id: id } });
        if (!isOwnInterview(req.user, interview)) return res.status(404).json({ error: 'Interview not found' });

        const { videoSlots } = parseQuestionSlots(interview.sampleQuestions);
        const assignmentContext = await getInterviewAssignmentContext(id, interview);
        const maskedResume = await resumeForModel(interview.candidateId, interview.resumeText);

        let topics;
        const mockInterview = await prisma.mockInterview.findFirst({ where: { interviewId: id } });
        let candidateByokCred = null;
        if (mockInterview && !mockInterview.isFreeTrial && interview.candidateId) {
            candidateByokCred = await prisma.candidateAICredential.findFirst({
                where: { candidateId: interview.candidateId, isActive: true }
            });
        }

        if (candidateByokCred) {
            const decryptedKey = decrypt(candidateByokCred.encryptedApiKey);
            try {
                topics = await generateMockTopics(candidateByokCred.provider, decryptedKey, interview.jobRole, maskedResume, {
                    techStack: safeParseArray(interview.techStack),
                    experienceYears: interview.experienceYears,
                });
            } catch (byokErr) {
                console.warn(`[Interview getTopics] BYOK provider failed (${byokErr.message}). Seamlessly generating topics using platform free limit.`);
                topics = await generateTopics(interview.jobRole, maskedResume, {
                    techStack: safeParseArray(interview.techStack),
                    experienceYears: interview.experienceYears,
                    sampleQuestions: videoSlots,
                    jobDescription: assignmentContext?.flowState.settings.jobDescription || ''
                });
            }
        } else {
            topics = await generateTopics(interview.jobRole, maskedResume, {
                techStack: safeParseArray(interview.techStack),
                experienceYears: interview.experienceYears,
                sampleQuestions: videoSlots,
                jobDescription: assignmentContext?.flowState.settings.jobDescription || ''
            });
        }
        res.json({ topics });
    } catch (err) {
        if (isDemoError(err)) return sendDemoError(res, err);
        console.error('[Interview getTopics error]:', err);
        if (isRateLimitError(err)) {
            return res.status(429).json({
                error: QUOTA_LIMIT_MESSAGE,
                isQuotaLimit: true,
                quotaError: true,
            });
        }
        if (isInvalidKeyError(err)) {
            return res.status(401).json({
                error: INVALID_KEY_MESSAGE,
                isKeyInvalid: true,
                requireUnlock: true,
            });
        }
        res.status(500).json({ error: err.message });
    }
};

const initVideoRound = async (req, res) => {
    const { interviewId } = req.body;
    try {
        const interview = await prisma.interview.findUnique({ where: { id: interviewId } });
        if (!isOwnInterview(req.user, interview)) return res.status(404).json({ error: 'Interview not found' });

        const assignmentContext = await getInterviewAssignmentContext(interviewId, interview);
        if (assignmentContext?.flowState.expired) {
            return res.status(403).json({
                error: "The interview completion window has expired.",
                redirectRoute: assignmentContext.redirectRoute
            });
        }

        if (
            assignmentContext?.flowState.isApplicationAssignment &&
            assignmentContext.flowState.settings.workflow !== 'ai_round' &&
            !assignmentContext.flowState.chatCompleted
        ) {
            return res.status(403).json({
                error: "Complete the initial chat round before starting the video interview.",
                redirectRoute: `/chat/${interviewId}`
            });
        }

        if (assignmentContext?.flowState.isApplicationAssignment && !assignmentContext.flowState.videoRoundEnabled) {
            return res.status(403).json({
                error: "The video round has not been enabled by the admin yet.",
                redirectRoute: assignmentContext.redirectRoute
            });
        }

        const totalRounds = interview.videoQuestionCount ?? 5;
        if (totalRounds <= 0) {
            return res.json({ complete: true });
        }

        // generate first question if not exists
        const rounds = JSON.parse(interview.videoRounds || '[]');
        if (rounds.length === 0) {
            const { videoSlots } = parseQuestionSlots(interview.sampleQuestions);
            const firstQuestion = normalizeText(videoSlots[0])
                || "Please introduce yourself and briefly describe your professional background.";
            const { generateAudio } = require('../services/groq');
            const audioFile = await generateAudio(firstQuestion);
            const seededRounds = [{ round: 1, question: firstQuestion }];
            await prisma.interview.update({
                where: { id: interviewId },
                data: { videoRounds: JSON.stringify(seededRounds) }
            });
            res.json({ question: firstQuestion, roundNumber: 1, totalRounds: totalRounds, audioUrl: audioFile });
        } else {
            // Return next question if exists, or generate
            const lastRound = rounds[rounds.length - 1];
            if (lastRound && !lastRound.transcript) {
                return res.json({ question: lastRound.question, roundNumber: lastRound.round || rounds.length, totalRounds: totalRounds });
            }

            const completedRounds = rounds.filter(r => r.submitted || r.transcript || r.videoPath).length;
            if (completedRounds >= totalRounds) {
                return res.json({ complete: true });
            }

            // If we are here, we might need a new question? 
            res.json({ complete: true });
        }
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
};

const checkMic = async (req, res) => {
    if (!req.file) return res.status(400).json({ error: "No audio file" });

    // req.file.buffer because the upload is held in memory (uploadMemory; no Cloudinary, no ffmpeg path)
    const buffer   = req.file.buffer;
    const fileSize = buffer ? buffer.length : 0;

    if (fileSize < MIN_UPLOAD_BYTES) {
        return res.json({
            success: false,
            detected: "",
            message: "No audio was captured. Make sure your microphone is connected and browser permissions are granted, then try again."
        });
    }

    // Write buffer to a temp file so Groq can stream it directly (no ffmpeg needed)
    const tmpPath = path.join(os.tmpdir(), `miccheck_${Date.now()}_${Math.random().toString(36).slice(2)}${recordingExtension(req.file.mimetype)}`);
    try {
        fs.writeFileSync(tmpPath, buffer);

        const transcript = await transcribeRaw(tmpPath, {
            prompt:   "Hello, this is a microphone test.",
            feature:  'mic_check',
        });

        // Silence-artifact check: only fail if Whisper explicitly detected silence/noise
        if (transcript) {
            const clean = transcript.trim();
            if (WHISPER_SILENCE_ARTIFACTS.test(clean) && clean.length < 5) {
                return res.json({
                    success: false,
                    detected: clean,
                    message: "Your microphone picked up very little sound. Speak louder and closer to the mic, then retry."
                });
            }
        }

        // Audio was captured and transcribed (or Groq had a transient error but file was big enough)
        res.json({ success: true, detected: transcript || '' });
    } catch (err) {
        console.error('[checkMic] Error:', err);
        res.status(500).json({ error: err.message });
    } finally {
        safeUnlink(tmpPath);
    }
};

const recordCheatWarning = async (req, res) => {
    const { interviewId, reason } = req.body;
    try {
        const interview = await prisma.interview.findUnique({ where: { id: interviewId } });
        if (!isOwnInterview(req.user, interview)) return res.status(404).json({ error: 'Interview not found' });

        const transcript = JSON.parse(interview.chatTranscript || '[]');
        transcript.push({
            sender: 'system',
            type: 'warning',
            text: reason || 'Unknown warning',
            timestamp: new Date().toISOString()
        });

        await prisma.interview.update({
            where: { id: interviewId },
            data: {
                cheatWarnings: { increment: 1 },
                chatTranscript: JSON.stringify(transcript)
            }
        });
        res.json({ message: "Warning recorded" });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
};

const getProctoringSnapshots = async (interviewId) => {
    try {
        const row = await prisma.interview.findUnique({
            where: { id: interviewId },
            select: { proctoringSnapshots: true }
        });
        const snapshots = row?.proctoringSnapshots;
        return Array.isArray(snapshots) ? snapshots : [];
    } catch (error) {
        console.warn('[getProctoringSnapshots] Failed to read snapshots:', error.message);
        return [];
    }
};

// The page sends 320 x 240 pictures, about 15 KB each.
const MAX_SNAPSHOT_CHARS = 60000;
const MAX_SNAPSHOTS = 120;

const recordProctoringSnapshot = async (req, res) => {
    const { interviewId, round, imageData, capturedAt, reason } = req.body;
    try {
        if (!interviewId) return res.status(400).json({ error: 'interviewId is required' });
        if (!['mcq', 'chat', 'video'].includes(round)) return res.status(400).json({ error: 'Invalid proctoring round' });
        if (typeof imageData !== 'string' || !imageData.startsWith('data:image/jpeg;base64,')) {
            return res.status(400).json({ error: 'A JPEG snapshot data URL is required' });
        }
        if (imageData.length > MAX_SNAPSHOT_CHARS) {
            return res.status(413).json({ error: 'Snapshot is too large' });
        }

        const interview = await prisma.interview.findUnique({ where: { id: interviewId }, select: { id: true, candidateId: true } });
        if (!isOwnInterview(req.user, interview)) return res.status(404).json({ error: 'Interview not found' });

        const snapshot = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            round,
            reason:      reason ? String(reason).slice(0, 200) : null,
            imageData,
            capturedAt:  String(capturedAt || new Date().toISOString()).slice(0, 40),
            capturedBy:  req.user?.userId || null
        };

        // Appended inside the database, so two snapshots at once are both kept.
        await prisma.$executeRaw`
            UPDATE "Interview" SET "proctoringSnapshots" = (
                CASE WHEN jsonb_typeof("proctoringSnapshots") IS DISTINCT FROM 'array' THEN '[]'::jsonb
                     WHEN jsonb_array_length("proctoringSnapshots") >= ${MAX_SNAPSHOTS}::int THEN "proctoringSnapshots" - 0
                     ELSE "proctoringSnapshots" END
            ) || jsonb_build_array(${JSON.stringify(snapshot)}::jsonb)
            WHERE "id" = ${interviewId}`;

        res.json({ message: 'Snapshot recorded' });
    } catch (err) {
        console.error('[recordProctoringSnapshot] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// POST /api/video/abandon — auto-submit whatever rounds exist and generate a partial report
const abandonVideoInterview = async (req, res) => {
    const { interviewId } = req.body;
    try {
        if (!interviewId) return res.status(400).json({ error: 'interviewId is required' });

        const interview = await prisma.interview.findUnique({
            where: { id: interviewId },
            include: { assignment: true }
        });
        if (!isOwnInterview(req.user, interview)) return res.status(404).json({ error: 'Interview not found' });

        const assignment = interview.assignment;

        // Mark assignment as COMPLETED with whatever is done
        if (assignment && assignment.status !== 'COMPLETED') {
            const prevSettings = (() => { try { return JSON.parse(assignment.settings || '{}'); } catch { return {}; } })();
            const now = new Date().toISOString();
            await completeAssignment({
                assignment,
                settings: { ...prevSettings, aiRoundCompletedAt: now, abandonedAt: now },
                details: { assignmentId: assignment.id, interviewId, reason: 'auto_abandon' }
            });
        }

        // Fire-and-forget report generation from whatever rounds are stored
        const transcript  = safeParseArray(interview.chatTranscript);
        const videoRounds = safeParseArray(interview.videoRounds);
        const hasChat = transcript.some(m => m.sender === 'ai' || m.sender === 'user');

        generateReport(interview.jobRole || 'Unknown Role', transcript, videoRounds, {
            includeChatScore: hasChat,
            mcqResults: safeParseArray(interview.mcqResults)
        })
        .then(report => {
            if (!report) return;
            return prisma.interview.update({
                where: { id: interviewId },
                data: { aiReport: JSON.stringify(report) }
            });
        })
        .catch(err => console.error('[abandonVideoInterview] Report gen failed:', err));

        const redirectRoute = assignment?.applicationId
            ? `/candidate/interview-invite/${assignment.applicationId}`
            : `/report/${interviewId}`;

        res.json({ success: true, redirectRoute, interviewId });
    } catch (err) {
        console.error('[abandonVideoInterview] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const getReport = async (req, res) => {
    const { id } = req.params;
    try {
        const interview = await prisma.interview.findUnique({ where: { id: id } });
        if (!interview) return res.status(404).json({ error: "Interview not found" });

        const [mockInterview, assignmentForMcq] = await Promise.all([
            prisma.mockInterview.findFirst({ where: { interviewId: id } }),
            prisma.interviewAssignment.findFirst({
                where: { interviewId: id },
                select: { id: true, applicationId: true, recruiterId: true, status: true, mcqQuestions: true }
            })
        ]);
        let isStaff = assignedByCaller(req.user, assignmentForMcq);
        if (assignmentForMcq?.applicationId) {
            if (assignmentForMcq.status !== 'COMPLETED') {
                return res.status(409).json({ error: 'AI interview report is available after the candidate completes the AI round.' });
            }
            const application = await prisma.application.findUnique({
                where: { id: assignmentForMcq.applicationId },
                select: { jobId: true, pipelineStage: true, reviewerAssignments: true }
            });
            if (!canAccessApplicationAiReport(req.user, application)) {
                return res.status(403).json({ error: 'Only the recruitment manager or administrators can review a completed AI round before it is forwarded.' });
            }
            // An assigned reviewer reads it for that assignment; everyone else needs the job.
            const denied = isAiReviewOwner(req.user) && await assertJobAccess(req.user, application?.jobId);
            if (denied) return res.status(denied.status).json({ error: denied.error });
            isStaff = true;
        }
        if (!isStaff) {
            if (!mockInterview) {
                return res.status(403).json({ error: 'AI interview reports are available to the hiring team only.' });
            }
            if (mockInterview.candidateId !== req.user.userId) {
                return res.status(403).json({ error: 'You do not have access to this mock interview report.' });
            }
        }

        let report = null;
        if (interview.aiReport) {
            try {
                report = JSON.parse(interview.aiReport);
            } catch (error) {
                report = null;
            }
        }

        const transcript = JSON.parse(interview.chatTranscript || '[]');
        let videoRounds = [];
        try {
            videoRounds = interview.videoRounds ? JSON.parse(interview.videoRounds) : [];
        } catch (error) {
            videoRounds = [];
        }

        const completedVideoRounds = videoRounds.filter(r => r && (r.transcript || r.videoPath));

        if (completedVideoRounds.length === 0 && (interview.videoTopic || interview.videoTranscript)) {
            videoRounds = [
                {
                    question: interview.videoTopic || "Video response",
                    transcript: interview.videoTranscript || ""
                }
            ];
        } else {
            videoRounds = completedVideoRounds;
        }

        // Resolve MCQ questions from whichever source has them
        const rawMcqQuestions = mockInterview?.mcqQuestions || assignmentForMcq?.mcqQuestions || '[]';
        const mcqQuestions = safeParseArray(rawMcqQuestions);
        const mcqResults = safeParseArray(interview.mcqResults);
        const proctoringSnapshots = await getProctoringSnapshots(id);

        // Calculate MCQ score
        let mcqScore = null;
        if (mcqResults.length > 0) {
            const correct = mcqResults.filter(r => r.isCorrect).length;
            mcqScore = Math.round((correct / mcqResults.length) * 100);
        }

        const hasMcq = mcqResults.length > 0;
        const hasChat = transcript.filter(m => m.sender !== undefined && m.type !== 'warning').length > 1;
        const hasVideo = completedVideoRounds.length > 0;

        // One generation per request, with every input it needs (the MCQ score included).
        // A report whose generation failed is kept until the viewer asks for a retry
        // (?retry=1); regenerating it on every view would pay for a model call each time.
        const wantsRetry = ['1', 'true'].includes(String(req.query?.retry ?? ''));
        // A candidate can open a mock's report between two rounds. It notes how many chat answers it
        // covers; one from before that note existed covers the chat only if it scored it.
        const chatAnswers = transcript.filter(m => m.sender === 'user').length;
        const chatChanged = Boolean(mockInterview) && hasChat
            && (report?.chat_answers ?? (report?.chat_score == null ? 0 : chatAnswers)) !== chatAnswers;
        if (reportNeedsGeneration({ report, videoRounds, hasMcq, wantsRetry, chatChanged })) {
            const { chatSlots, videoSlots } = parseQuestionSlots(interview.sampleQuestions);
            const allHRQuestions = [...chatSlots, ...videoSlots];
            report = await generateReport(interview.jobRole, transcript, videoRounds, {
                includeChatScore: hasChat,
                hrQuestions: allHRQuestions.length > 0 ? allHRQuestions : null,
                mcqResults: hasMcq ? mcqResults : null,
                mcqScore
            });
            if (mockInterview && report) report = { ...report, chat_answers: chatAnswers };

            await prisma.interview.update({
                where: { id },
                data: { aiReport: JSON.stringify(report) }
            });
        }
        // The report page offers a retry only for a flagged report, so flag older failures too.
        // Those also carry a placeholder score of 75, which is not a real score.
        if (isFailedReport(report) && (!report.generation_failed || report.score != null)) {
            report = { ...report, generation_failed: true, score: null };
        }

        await completeMockIfDone(prisma, mockInterview, interview);

        // Mock interviews are self-serve practice with per-candidate questions, so the
        // owning candidate gets the answer key back once their own attempt is graded.
        // Assigned interviews share an MCQ bank across a job's candidates, so those stay
        // masked for anyone who isn't staff (in practice, non-staff never reach this point
        // for an assigned interview — see the access checks above).
        const mcqReveal = canRevealMcqAnswers({ isStaff, isMock: Boolean(mockInterview), submitted: hasMcq });

        res.json({
            isMock: Boolean(mockInterview),
            interview: {
                ...interview,
                chatTranscript: transcript,
                videoRounds: (interview.videoRounds ? JSON.parse(interview.videoRounds) : [])
                    .filter(r => r && (r.transcript || r.videoPath)),
                mcqResults: mcqReveal ? mcqResults : maskResultsForReport(mcqResults),
                mcqQuestions: questionsForReport(mcqQuestions, mcqReveal),
                mcqScore,
                hasMcq,
                hasChat,
                hasVideo,
                proctoringSnapshots
            },
            report
        });
    } catch (err) {
        console.error("GetReport Error:", err);
        res.status(500).json({ error: err.message });
    }
};

const submitVideoRound = async (req, res) => {
    const { interviewId, roundNumber } = req.body;
    const file = req.file;
    if (!file) return res.status(400).json({ error: "No video file" });

    // Debugging: Check if body fields are present (Multer parsing order matters!)
    console.log("[Video Submission] Body:", req.body);

    try {
        const interview = await prisma.interview.findUnique({ where: { id: interviewId } });
        if (!isOwnInterview(req.user, interview)) {
            safeUnlink(file.path);
            return res.status(404).json({ error: 'Interview not found' });
        }

        const assignmentContext = await getInterviewAssignmentContext(interviewId, interview);
        if (assignmentContext?.flowState.expired) {
            return res.status(403).json({
                error: "The interview completion window has expired.",
                redirectRoute: assignmentContext.redirectRoute
            });
        }

        if (
            assignmentContext?.flowState.isApplicationAssignment &&
            assignmentContext.flowState.settings.workflow !== 'ai_round' &&
            !assignmentContext.flowState.chatCompleted
        ) {
            return res.status(403).json({
                error: "Complete the initial chat round before submitting the video interview.",
                redirectRoute: `/chat/${interviewId}`
            });
        }

        if (assignmentContext?.flowState.isApplicationAssignment && !assignmentContext.flowState.videoRoundEnabled) {
            return res.status(403).json({
                error: "The video round has not been enabled by the admin yet.",
                redirectRoute: assignmentContext.redirectRoute
            });
        }

        const totalRounds = interview.videoQuestionCount ?? 5;
        const rounds = JSON.parse(interview.videoRounds || '[]');
        const roundNum = parseInt(roundNumber);
        const fileSize = file.size || 0;
        console.log(`[Video Submission] Interview ID: ${interviewId}, Round: ${roundNum}, File size: ${fileSize} bytes`);

        // Transcribed straight from the uploaded file: Groq reads webm and mp4 itself. null = the call failed
        const transcript = fileSize < MIN_UPLOAD_BYTES ? "" : await transcribeRaw(file.path, {
            feature:  'video_round',
            metadata: { interviewId, round: roundNum },
        });
        const transcriptText = (transcript || '').trim();

        // Upload video to Cloudinary for recruiter review (fire-and-forget, non-blocking to transcript)
        let cloudinaryUrl = null;
        try {
            const uploadResult = await cloudinary.uploader.upload(file.path, {
                resource_type: 'video',
                folder: 'interview-agent',
                access_mode: 'public',
            });
            cloudinaryUrl = uploadResult.secure_url;
        } catch (uploadErr) {
            console.error('[submitVideoRound] Cloudinary upload failed (non-fatal):', uploadErr.message);
        }
        safeUnlink(file.path);
        let audioStatus = 'ok';
        if (transcript === null) {
            audioStatus = 'not_transcribed'; // our failure, not the candidate's microphone
        } else if (!transcriptText) {
            audioStatus = 'no_audio';
        } else if (transcriptText.split(/\s+/).length < 3) {
            audioStatus = 'low_audio';
        }

        // We pass the question text in body for simplicity.
        const incomingQuestion = normalizeText(req.body.questionText);
        const pendingIndex = rounds.findIndex(r => parseInt(r.round) === roundNum && !r.transcript);
        const fallbackQuestion = pendingIndex >= 0 ? rounds[pendingIndex].question : "";
        let questionText = incomingQuestion || fallbackQuestion;

        // RESCUE LOGIC: If we still don't have a question, generate one now.
        if (!questionText || questionText === "Unknown Question") {
            const { generateNextVideoQuestion } = require('../services/groq');
            const prevRound = rounds.find(r => parseInt(r.round) === roundNum - 1);
            const prevQuestion = prevRound?.question || "Intro";
            const prevAnswer = prevRound?.transcript || "";

            questionText = await generateNextVideoQuestion(
                interview.jobRole,
                prevQuestion,
                prevAnswer,
                roundNum - 1,
                {
                    techStack: safeParseArray(interview.techStack),
                    experienceYears: interview.experienceYears,
                    jobDescription: assignmentContext?.flowState.settings.jobDescription || ''
                }
            );
        }

        const newRound = {
            round: roundNum,
            question: questionText,
            videoPath: cloudinaryUrl || '',
            transcript: transcriptText,
            submitted: true,
            transcriptionFailed: transcript === null,
        };

        console.log(`[Video Submission] Round ${roundNum} saved. Transcript length: ${transcriptText.length}, Cloudinary: ${cloudinaryUrl ? 'ok' : 'skipped'}`);

        if (pendingIndex >= 0) {
            rounds[pendingIndex] = { ...rounds[pendingIndex], ...newRound };
        } else {
            rounds.push(newRound);
        }

        // Check if complete
        const completedRounds = rounds.filter(r => r.submitted || r.transcript || r.videoPath).length;
        if (completedRounds >= totalRounds) {
            if (assignmentContext?.flowState.isApplicationAssignment && assignmentContext.assignment.applicationId) {
                const { assignment, flowState } = assignmentContext;
                await completeAssignment({
                    assignment,
                    settings: { ...flowState.settings, videoCompletedAt: new Date().toISOString() },
                    details: { assignmentId: assignment.id, interviewId },
                    // The answer is saved even when another request completed the interview first.
                    alongside: (tx) => tx.interview.update({
                        where: { id: interviewId },
                        data: { videoRounds: JSON.stringify(rounds) }
                    })
                });
            } else {
                await prisma.interview.update({
                    where: { id: interviewId },
                    data: { videoRounds: JSON.stringify(rounds) }
                });
                if (!assignmentContext) await completeMockIfDone(prisma, await prisma.mockInterview.findFirst({ where: { interviewId } }), { ...interview, videoRounds: JSON.stringify(rounds) });
            }
            return res.json({
                complete: true,
                audioStatus,
                redirectRoute: assignmentContext?.flowState.isApplicationAssignment
                    ? assignmentContext.redirectRoute
                    : null
            });
        }

        // Generate Next Question — use the pre-assigned video slot for this round as the theme
        const { generateNextVideoQuestion, generateAudio } = require('../services/groq');
        const { videoSlots } = parseQuestionSlots(interview.sampleQuestions);
        // completedRounds is 1-based after the intro round; slot index = completedRounds - 1
        const slotHint = videoSlots.length > 0 ? videoSlots[(completedRounds - 1) % videoSlots.length] : null;
        const nextQuestion = await generateNextVideoQuestion(
            interview.jobRole,
            questionText,
            transcriptText,
            completedRounds,
            {
                techStack: safeParseArray(interview.techStack),
                experienceYears: interview.experienceYears,
                slotHint,
                jobDescription: assignmentContext?.flowState.settings.jobDescription || ''
            }
        );

        const audioFile = await generateAudio(nextQuestion);

        const nextRoundNumber = completedRounds + 1;
        const nextPendingIndex = rounds.findIndex(r => parseInt(r.round) === nextRoundNumber);
        if (nextPendingIndex === -1) {
            rounds.push({ round: nextRoundNumber, question: nextQuestion });
        }

        await prisma.interview.update({
            where: { id: interviewId },
            data: { videoRounds: JSON.stringify(rounds) }
        });

        res.json({ complete: false, nextQuestion, nextRoundNumber, audioStatus, audioUrl: audioFile });

    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
    }
};

async function loadMcqQuestions(interviewId, interview) {
    const [assignmentContext, mockInterview] = await Promise.all([
        getInterviewAssignmentContext(interviewId, interview),
        prisma.mockInterview.findFirst({ where: { interviewId } }),
    ]);
    const raw = assignmentContext ? assignmentContext.assignment.mcqQuestions
        : mockInterview ? mockInterview.mcqQuestions : '[]';
    return { questions: JSON.parse(raw || '[]'), assignmentContext, mockInterview };
}
const getInterviewDetails = async (req, res) => {
    const { id } = req.params;
    try {
        const interview = await prisma.interview.findUnique({ where: { id: id } });
        if (!interview || !(isOwnInterview(req.user, interview) || await staffMayOpenInterview(req.user, id))) return res.status(404).json({ error: 'Interview not found' });

        const { questions: mcqQuestions, assignmentContext, mockInterview } = await loadMcqQuestions(id, interview);

        const mcqCompleted = interview.mcqResults && JSON.parse(interview.mcqResults).length > 0;

        res.json({
            id: interview.id,
            jobRole: interview.jobRole,
            questionCount: interview.questionCount ?? 10,
            videoQuestionCount: interview.videoQuestionCount ?? 5,
            chatTranscript: JSON.parse(interview.chatTranscript || '[]'),
            assignment: assignmentContext ? {
                id: assignmentContext.assignment.id,
                applicationId: assignmentContext.assignment.applicationId || null,
                status: assignmentContext.assignment.status,
                completeBy: assignmentContext.flowState.completeBy,
                expired: assignmentContext.flowState.expired,
                chatCompleted: assignmentContext.flowState.chatCompleted,
                videoCompleted: assignmentContext.flowState.videoCompleted,
                questionCount: interview.questionCount ?? 10,
                videoQuestionCount: interview.videoQuestionCount ?? 5,
                videoRoundEnabled: assignmentContext.flowState.videoRoundEnabled,
                mcqCompleted,
                redirectRoute: assignmentContext.redirectRoute
            } : mockInterview ? {
                mcqCompleted,
                chatCompleted: isChatRoundComplete(interview),
                videoCompleted: isVideoRoundComplete(interview),
                questionCount: interview.questionCount ?? 10,
                videoQuestionCount: interview.videoQuestionCount ?? 5,
                videoRoundEnabled: JSON.parse(mockInterview.rounds || '[]').includes('video'),
                isMock: true
            } : null,
            mcqResults: isStaffUser(req.user)
                ? JSON.parse(interview.mcqResults || '[]')
                : candidateSubmitResponse(JSON.parse(interview.mcqResults || '[]')),
            mcqQuestions: isStaffUser(req.user) ? mcqQuestions : stripAnswers(mcqQuestions)
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
};

const submitMcqResults = async (req, res) => {
    const { interviewId } = req.body;
    try {
        const interview = await prisma.interview.findUnique({ where: { id: interviewId } });
        if (!isOwnInterview(req.user, interview)) return res.status(404).json({ error: 'Interview not found' });
        if (alreadySubmitted(interview.mcqResults)) {
            return res.status(409).json({ error: 'MCQ answers were already submitted for this interview.' });
        }
        const { questions, mockInterview } = await loadMcqQuestions(interviewId, interview);
        const results = gradeMcq(questions, selectedFrom(req.body));
        await prisma.interview.update({ where: { id: interviewId }, data: { mcqResults: JSON.stringify(results) } });
        const updatedInterview = { ...interview, mcqResults: JSON.stringify(results) };
        const assignmentContext = await getInterviewAssignmentContext(interviewId, updatedInterview);
        await completeAiRoundIfDone(assignmentContext, updatedInterview);
        await completeMockIfDone(prisma, mockInterview, updatedInterview);
        res.json({ message: 'MCQ results saved successfully', ...candidateSubmitResponse(results) });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
};

const skipInterview = async (req, res) => {
    const { id } = req.params;
    const reason = String(req.body?.reason || 'Candidate did not complete the AI interview.').trim();
    try {
        const interview = await prisma.interview.findUnique({ where: { id } });
        if (!interview || !(isOwnInterview(req.user, interview) || await staffMayOpenInterview(req.user, id))) return res.status(404).json({ error: 'Interview not found' });

        const assignment = await prisma.interviewAssignment.findFirst({ where: { interviewId: id } });
        if (!assignment || !assignment.applicationId) {
            return res.status(400).json({ error: 'This interview is not linked to an application assignment.' });
        }
        if (assignment.status === 'COMPLETED') {
            return res.status(400).json({ error: 'This interview is already completed.' });
        }
        if (assignment.status === 'SKIPPED') {
            return res.json({ message: 'Interview was already marked incomplete.' });
        }

        const settings = safeParseObject(assignment.settings, {});
        const skippedAt = new Date().toISOString();

        const skipped = await closeAssignment({
            assignment,
            status: 'SKIPPED',
            unless: ['COMPLETED', 'SKIPPED'],
            settings: { ...settings, skippedAt, skippedReason: reason },
            application: { status: 'interview_skipped', pipelineStage: 'ai_round' },
            action: 'interview_skipped',
            details: { assignmentId: assignment.id, interviewId: id, reason, skippedAt }
        });
        if (!skipped) return res.status(409).json({ error: 'This interview was just completed or marked incomplete.' });

        notifyInterviewSkipped(assignment.applicationId, reason);
        res.json({ message: 'Interview marked incomplete.' });
    } catch (err) {
        console.error('[skipInterview] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

module.exports = {
    startInterview,
    chat,
    getTopics,
    checkMic,
    initVideoRound,
    submitVideoRound,
    abandonVideoInterview,
    recordCheatWarning,
    getReport,
    getInterviewDetails,
    submitMcqResults,
    skipInterview,
    recordProctoringSnapshot
};
