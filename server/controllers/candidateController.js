
const jwt = require('jsonwebtoken');

const prisma = require('../utils/prismaClient');
const { isInvited } = require('../utils/interviewInvitation');
const { settingsForCandidate } = require('../utils/candidateView');
const JWT_SECRET = process.env.JWT_SECRET;

const safeParseArray = (value) => {
    if (!value) return [];
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
        return [];
    }
};

const verifyAssignmentAccess = async (req, res) => {
    try {
        const { accessKey } = req.body;
        const authHeader = req.headers.authorization;

        const assignment = await prisma.interviewAssignment.findUnique({
            where: { accessKey },
            include: { recruiter: { select: { companyName: true, name: true } } }
        });

        if (!assignment) {
            return res.status(404).json({ error: "Invalid interview link." });
        }

        // The link is for one candidate: the signed-in account has to be that candidate
        if (authHeader && authHeader.startsWith('Bearer ')) {
            try {
                const decoded = jwt.verify(authHeader.slice(7), JWT_SECRET);
                const loggedUser = await prisma.candidate.findUnique({
                    where: { id: decoded.userId },
                    select: { id: true, email: true }
                });
                if (!await isInvited(loggedUser, assignment)) {
                    return res.status(403).json({ error: 'not_intended' });
                }
            } catch {
                // Expired/malformed token — treated as unauthenticated, block access
                return res.status(401).json({ error: 'unauthenticated' });
            }
        } else {
            // No token at all — block; login is required
            return res.status(401).json({ error: 'unauthenticated' });
        }

        if (assignment.status === 'REASSIGNED') {
            return res.status(403).json({ error: "This interview link has been replaced. Please use the latest interview link from your recruiter." });
        }

        if (assignment.status === 'COMPLETED' || assignment.status === 'EXPIRED') {
            return res.status(403).json({ error: "This interview has already been completed or expired." });
        }

        if (assignment.scheduledAt && assignment.durationMinutes) {
            const now = new Date();
            const start = new Date(assignment.scheduledAt);
            const end = new Date(start.getTime() + assignment.durationMinutes * 60000);

            // buffer logic: allow joining 10 mins before
            const allowStart = new Date(start.getTime() - 10 * 60000);

            if (now < allowStart) {
                return res.status(403).json({ error: `Interview is scheduled for ${start.toLocaleString()}. Please come back then.` });
            }

            if (now > end) {
                return res.status(403).json({ error: "This interview time window has passed." });
            }
        }

        res.json({
            assignmentId: assignment.id,
            applicationId: assignment.applicationId,
            jobRole: assignment.jobRole,
            companyName: assignment.recruiter.companyName,
            recruiterName: assignment.recruiter.name,
            settings: settingsForCandidate(assignment.settings),
            candidateEmail: assignment.candidateEmail,
            techStack: safeParseArray(assignment.techStack),
            experienceYears: assignment.experienceYears,
            // For an application these are the interview's own questions, not samples to show.
            sampleQuestions: assignment.applicationId ? [] : safeParseArray(assignment.sampleQuestions),
            questionCount: assignment.questionCount,
            videoQuestionCount: assignment.videoQuestionCount
        });

    } catch (error) {
        console.error("Error verifying access:", error);
        res.status(500).json({ error: "Failed to verify access." });
    }
};

module.exports = { verifyAssignmentAccess };
