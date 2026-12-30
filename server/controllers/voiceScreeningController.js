const prisma = require('../utils/prismaClient');
const { prepareVoiceQuestions } = require('../services/voiceScreeningAIService');
const {
    ACTIVE_STATUSES,
    normalizePhoneForTwilio,
    createOutboundCall,
    buildScreeningTwiML,
    updateCallStatus,
    appendActivity
} = require('../services/voiceScreeningService');

const safeArray = (value) => {
    try {
        const parsed = Array.isArray(value) ? value : JSON.parse(value || '[]');
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
};

const approveAndCall = async (req, res) => {
    let session;
    try {
        const application = await prisma.application.findUnique({
            where: { id: req.params.id },
            include: { candidate: true, job: true, voiceScreenings: { orderBy: { createdAt: 'desc' }, take: 5 } }
        });
        if (!application) return res.status(404).json({ error: 'Application not found' });
        if (application.submissionSource !== 'staff_submission') {
            return res.status(400).json({ error: 'Voice screening calls are available only for staff-uploaded resumes.' });
        }

        const activeSession = application.voiceScreenings.find((item) => ACTIVE_STATUSES.has(item.status));
        if (activeSession) {
            return res.status(409).json({ error: 'A voice screening call is already active for this application.', session: activeSession });
        }

        const rawQuestions = safeArray(application.job.screeningQuestions);
        if (!rawQuestions.length) {
            return res.status(400).json({ error: 'This job has no screening questions configured.' });
        }
        const phone = normalizePhoneForTwilio(application.candidate?.phone);
        const questions = await prepareVoiceQuestions({
            rawQuestions,
            candidateName: application.candidate?.name,
            jobTitle: application.job.title,
            resumeText: application.resumeText
        });
        if (!questions.length) return res.status(400).json({ error: 'No valid screening questions could be prepared.' });

        const approver = await prisma.staff.findUnique({
            where: { id: req.user.userId },
            select: { id: true, name: true, email: true, role: true }
        });
        session = await prisma.voiceScreeningSession.create({
            data: {
                applicationId: application.id,
                approvedById: req.user.userId,
                approvedByName: approver?.name || approver?.email || null,
                approvedByRole: approver?.role || req.user.role || null,
                phone,
                status: 'APPROVED',
                questions: JSON.stringify(questions)
            }
        });
        await appendActivity(application.id, 'voice_screening_approved', {
            voiceScreeningSessionId: session.id,
            approvedById: req.user.userId,
            questionCount: questions.length,
            phoneLastFour: phone.slice(-4)
        });

        const calledSession = await createOutboundCall(session);
        return res.status(201).json({
            message: 'Voice screening approved and the Twilio call has been queued.',
            session: calledSession
        });
    } catch (error) {
        console.error('[VoiceScreening] Approve and call failed:', error);
        if (session?.id) {
            await prisma.voiceScreeningSession.update({
                where: { id: session.id },
                data: { status: 'FAILED', failureReason: error.message, completedAt: new Date() }
            }).catch(() => {});
        }
        return res.status(500).json({ error: error.message });
    }
};

const getSessions = async (req, res) => {
    try {
        const sessions = await prisma.voiceScreeningSession.findMany({
            where: { applicationId: req.params.id },
            orderBy: { createdAt: 'desc' }
        });
        res.json(sessions);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
};

const twiml = async (req, res) => {
    try {
        const xml = await buildScreeningTwiML(req.params.sessionId, req.body.AnsweredBy);
        res.type('text/xml').send(xml);
    } catch (error) {
        console.error('[VoiceScreening] TwiML failed:', error);
        res.type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response><Say>We are unable to start this screening call. A recruiter will follow up.</Say><Hangup/></Response>');
    }
};

const status = async (req, res) => {
    try {
        await updateCallStatus(req.params.sessionId, req.body);
        res.sendStatus(204);
    } catch (error) {
        console.error('[VoiceScreening] Status callback failed:', error);
        res.sendStatus(500);
    }
};

const connectComplete = async (req, res) => {
    try {
        await updateCallStatus(req.params.sessionId, req.body);
        res.type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
    } catch (error) {
        console.error('[VoiceScreening] Connect callback failed:', error);
        res.type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
    }
};

module.exports = { approveAndCall, getSessions, twiml, status, connectComplete };
