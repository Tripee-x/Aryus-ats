
const crypto = require('crypto');

const prisma = require('../utils/prismaClient');
const { videoQuestionsHere } = require('../services/demo/videoRound');

const parseArrayField = (value) => {
    if (!value) return null;
    if (Array.isArray(value)) return value.filter(Boolean);
    if (typeof value === 'string') {
        return value
            .split(',')
            .map(item => item.trim())
            .filter(Boolean);
    }
    return null;
};

const createAssignment = async (req, res) => {
    try {
        const {
            candidateEmail,
            jobRole,
            scheduledAt,
            durationMinutes,
            settings,
            techStack,
            experienceYears,
            sampleQuestions,
            questionCount,
            videoQuestionCount
        } = req.body;
        const recruiterId = req.user.userId; // String ID

        // Generate a unique access key
        const accessKey = crypto.randomBytes(16).toString('hex');

        const parsedTechStack = parseArrayField(techStack);
        const parsedSampleQuestions = parseArrayField(sampleQuestions);

        const assignment = await prisma.interviewAssignment.create({
            data: {
                recruiterId: recruiterId,
                candidateEmail,
                jobRole,
                scheduledAt: scheduledAt ? new Date(scheduledAt) : null,
                durationMinutes: durationMinutes ? parseInt(durationMinutes) : null,
                accessKey,
                settings: JSON.stringify(settings || {}),
                techStack: parsedTechStack ? JSON.stringify(parsedTechStack) : null,
                experienceYears: experienceYears ? parseInt(experienceYears) : null,
                sampleQuestions: parsedSampleQuestions ? JSON.stringify(parsedSampleQuestions) : null,
                questionCount: questionCount ? parseInt(questionCount) : 10,
                videoQuestionCount: videoQuestionsHere(videoQuestionCount ? parseInt(videoQuestionCount) : 5)
            }
        });

        const link = `/interview/take/${accessKey}`;
        // In a real app, this would be a full URL like `${process.env.FRONTEND_URL}/interview/take/${accessKey}`

        res.json({ assignment, link });
    } catch (error) {
        console.error("Error creating assignment:", error);
        res.status(500).json({ error: "Failed to create assignment" });
    }
};

const getAssignments = async (req, res) => {
    try {
        const recruiterId = req.user.userId;
        const assignments = await prisma.interviewAssignment.findMany({
            where: { recruiterId },
            orderBy: { createdAt: 'desc' },
            include: { interview: true }
        });
        res.json(assignments);
    } catch (error) {
        console.error("Error fetching assignments:", error);
        res.status(500).json({ error: "Failed to fetch assignments" });
    }
};

module.exports = { createAssignment, getAssignments };
