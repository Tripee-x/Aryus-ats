const { parseJDText } = require('../services/jdParserService');
const { createModelRouter, logUsage } = require('../services/groq');
const { generateMockMCQs, parseMockJDText, isRateLimitError, QUOTA_LIMIT_MESSAGE, INVALID_KEY_MESSAGE } = require('../services/multiAiProviderService');
const { decrypt } = require('../utils/encryption');
const prisma = require('../utils/prismaClient');
const { isDemoMode, isDemoError, sendDemoError } = require('../services/demo/config');
const { shuffleOptions, stripAnswers, stripAnswersJson } = require('../utils/mcq');

// A mock row as a candidate may see it: the stored MCQ bank without correctOption or
// explanation. Starting, resuming, listing and fetching a mock all happen before the
// candidate's MCQ is graded; the only post-grading reveal is their own mock report
// (interviewController.getReport via canRevealMcqAnswers).
const mockForCandidate = (mock) => (mock ? { ...mock, mcqQuestions: stripAnswersJson(mock.mcqQuestions) } : mock);

const ROUND_PRICE = { mcq: 50, chat: 50, video: 50 }; // ₹ per round for display

// The platform's free-trial MCQ generation follows the admin AI Usage screen's model
// pick, like the interview chat. groq.js's own router reads the same "primary_model"
// AIConfig row but is private to that module, so this is a second instance of the shared
// createModelRouter factory rather than a second routing implementation. cacheTtlMs is 0
// because this instance is out of reach of groq.js's invalidateModelCache() hook: with no
// cache, an admin's change is visible on the very next mock interview.
const createMockInterviewRouter = (overrides = {}) => createModelRouter({
    readActiveValue: async () => {
        const cfg = await prisma.aIConfig.findUnique({ where: { key: 'primary_model' } });
        return cfg?.value || null;
    },
    cacheTtlMs: 0,
    ...overrides,
});

// ─── Generate MCQ questions from JD text (default system provider) ───
const createGenerateMCQs = ({ router }) => async (jdText, jobTitle, count = 10) => {
    try {
        const yesNoCount = count >= 5 ? Math.min(2, Math.max(1, Math.floor(count / 4))) : (count >= 3 ? 1 : 0);
        const standardMcqCount = Math.max(0, count - yesNoCount);
        const prompt = `You are an expert technical assessor creating an interview examination.
Generate exactly ${count} multiple choice questions STRICTLY AND EXCLUSIVELY based on the following Job Description (JD) for the role: "${jobTitle}".

CRITICAL INSTRUCTIONS:
1. STRICTLY JD-ALIGNED: Every single question must directly assess a technology, framework, architecture pattern, skill, or responsibility EXPLICITLY outlined in the Job Description below.
2. NO UNRELATED TOPICS: Do NOT generate questions on tools or frameworks not mentioned or implied by the Job Description.
3. High Quality & Practical: Questions should test practical understanding, edge cases, and real-world scenario problem-solving as required by the role.

JOB DESCRIPTION:
${(jdText || '').slice(0, 4000)}

Return ONLY a valid JSON array with this exact structure (no markdown):
[
  {
    "question": "Question text directly testing a requirement from the JD?",
    "options": ["Option A", "Option B", "Option C", "Option D"],
    "correctOption": 0,
    "type": "mcq",
    "explanation": "Brief explanation referencing the relevant concept from the JD"
  }
]
Generate exactly ${standardMcqCount} normal four-option MCQs and exactly ${yesNoCount} short validation questions with options exactly ["Yes", "No"] and "type": "yes_no".
Every question must use "correctOption" as the 0-indexed correct option.`;

        const t0 = Date.now();
        const { completion, provider, model } = await router.chatCompletion({
            messages: [{ role: 'user', content: prompt }],
            temperature: 0.2,
        });
        logUsage('mcq_gen', model, completion.usage, Date.now() - t0, { jobTitle, count, source: 'mock_interview' }, provider);

        const text = completion.choices[0]?.message?.content || '[]';
        const match = text.match(/\[[\s\S]*\]/);
        return shuffleOptions(JSON.parse(match ? match[0] : text));
    } catch (err) {
        if (isDemoError(err)) throw err;
        console.error('[MockInterview] MCQ generation failed:', err.message);
        return [];
    }
};

const generateMCQs = createGenerateMCQs({ router: createMockInterviewRouter() });

// ─── Create mock interview ───
const createMockInterview = async (req, res) => {
    try {
        const candidateId = req.user.userId;
        const { jobId, customJdText, rounds, mcqCount, chatCount, videoCount } = req.body;

        if (!jobId && !customJdText?.trim()) {
            return res.status(400).json({ error: 'Provide either a jobId or a custom JD text' });
        }
        if (!rounds || !Array.isArray(rounds) || rounds.length === 0) {
            return res.status(400).json({ error: 'Select at least one round' });
        }

        const validRounds = ['mcq', 'chat', 'video'];
        const selectedRounds = rounds.filter(r => validRounds.includes(r));
        if (selectedRounds.length === 0) return res.status(400).json({ error: 'Invalid round selection' });

        let jobTitle = 'Mock Interview';
        let jdText = customJdText?.trim() || '';
        let techStack = [];

        if (jobId) {
            const job = await prisma.job.findUnique({ where: { id: jobId } });
            if (!job) return res.status(404).json({ error: 'Job not found' });
            jobTitle = job.title;
            jdText = job.description || '';
            try { techStack = JSON.parse(job.requiredSkills || '[]'); } catch { techStack = []; }
        }

        // Check mock interview history to determine if this is candidate's 1st free interview
        const pastMocksCount = await prisma.mockInterview.count({
            where: { candidateId, status: { in: ['completed', 'active'] } }
        });

        // Everyone shares the demo's candidate account, and it takes no personal keys.
        const isFreeTrial = isDemoMode() || pastMocksCount === 0;

        // Check if candidate has active BYOK credentials
        const activeCred = await prisma.candidateAICredential.findFirst({
            where: { candidateId, isActive: true }
        });

        // If not free trial and no active API key, alert client
        if (!isFreeTrial && !activeCred) {
            return res.status(403).json({
                error: 'Your 1 free mock interview has been used. Please unlock more mock interviews by providing your AI provider API key.',
                requireUnlock: true,
            });
        }

        const amount = isFreeTrial ? 0 : 0; // Free with BYOK or Trial

        // Remove any stale pending_payment mocks for this candidate. In the demo the account
        // is shared, so one of them may be another visitor's that is just starting.
        if (!isDemoMode()) await prisma.mockInterview.deleteMany({
            where: { candidateId, status: 'pending_payment' }
        });

        const mock = await prisma.mockInterview.create({
            data: {
                candidateId,
                jobId: jobId || null,
                customJdText: jobId ? null : jdText,
                jobTitle,
                techStack: JSON.stringify(techStack),
                rounds: JSON.stringify(selectedRounds),
                mcqCount: selectedRounds.includes('mcq') ? Math.max(5, Math.min(20, parseInt(mcqCount) || 10)) : 0,
                chatCount: selectedRounds.includes('chat') ? Math.max(3, Math.min(15, parseInt(chatCount) || 5)) : 0,
                videoCount: selectedRounds.includes('video') ? Math.max(1, Math.min(10, parseInt(videoCount) || 3)) : 0,
                amount,
                status: 'pending_payment',
                paymentStatus: isFreeTrial ? 'free_trial' : 'pending',
                isFreeTrial,
            }
        });

        res.status(201).json({
            ...mock,
            isFreeTrial,
            isUnlocked: Boolean(activeCred),
        });
    } catch (err) {
        console.error('[createMockInterview] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Start / Activate Mock Interview (Free Trial or BYOK) ───
const startMock = async (id, candidateId, res) => {
    try {
        const mock = await prisma.mockInterview.findUnique({ where: { id } });
        if (!mock) return res.status(404).json({ error: 'Mock interview not found' });
        if (mock.candidateId !== candidateId) return res.status(403).json({ error: 'Forbidden' });
        if (mock.status === 'active' && mock.interviewId) {
            return res.status(400).json({ error: 'Interview already started', interviewId: mock.interviewId, status: mock.status });
        }

        // Determine JD text
        let jdText = mock.customJdText || '';
        if (mock.jobId) {
            const job = await prisma.job.findUnique({ where: { id: mock.jobId } });
            jdText = job?.description || '';
        }

        const rounds = JSON.parse(mock.rounds || '[]');
        const mcqCount = mock.mcqCount || 10;
        const chatCount = mock.chatCount || 5;
        const videoCount = mock.videoCount || 3;

        // The description is parsed only to write the chat questions, the slowest call of the start.
        const needsQuestions = Boolean(jdText) && rounds.includes('chat');

        let parsedJD = { interviewQuestions: [] };
        let mcqQuestions = [];

        // Check if candidate needs BYOK API key
        if (!mock.isFreeTrial) {
            const activeCred = await prisma.candidateAICredential.findFirst({
                where: { candidateId, isActive: true }
            });
            if (!activeCred) {
                return res.status(403).json({
                    error: 'Please unlock more mock interviews with your AI provider key before starting.',
                    requireUnlock: true,
                });
            }

            const decryptedKey = decrypt(activeCred.encryptedApiKey);

            try {
                // Generate questions using candidate's chosen AI provider and token
                const [pJD, mcqs] = await Promise.all([
                    needsQuestions ? parseMockJDText(activeCred.provider, decryptedKey, jdText) : Promise.resolve({ interviewQuestions: [] }),
                    rounds.includes('mcq') && jdText
                        ? generateMockMCQs(activeCred.provider, decryptedKey, jdText, mock.jobTitle, mcqCount)
                        : Promise.resolve([])
                ]);
                parsedJD = pJD;
                mcqQuestions = mcqs;
            } catch (err) {
                console.warn(`[MockInterview] Provider ${activeCred.provider} encountered issue (${err.message}). Seamlessly processing interview using platform free limit.`);
                // Automatic seamless fallback to platform free AI
                const [pJD, mcqs] = await Promise.all([
                    needsQuestions ? parseJDText(jdText, { maxQuestions: chatCount }) : Promise.resolve({ interviewQuestions: [] }),
                    rounds.includes('mcq') && jdText ? generateMCQs(jdText, mock.jobTitle, mcqCount) : Promise.resolve([])
                ]);
                parsedJD = pJD;
                mcqQuestions = mcqs;
            }
        } else {
            // Free trial: Use default platform AI
            const [pJD, mcqs] = await Promise.all([
                needsQuestions ? parseJDText(jdText, { maxQuestions: chatCount }) : Promise.resolve({ interviewQuestions: [] }),
                rounds.includes('mcq') && jdText ? generateMCQs(jdText, mock.jobTitle, mcqCount) : Promise.resolve([])
            ]);
            parsedJD = pJD;
            mcqQuestions = mcqs;
        }

        const chatQuestions = parsedJD?.interviewQuestions?.slice(0, chatCount) || [];

        // Get candidate's resume text
        const candidate = await prisma.candidate.findUnique({
            where: { id: candidateId },
            select: { resumeText: true }
        });

        // Create Interview record (reuses existing interview model + pages)
        const interview = await prisma.interview.create({
            data: {
                candidateId: candidateId,
                jobRole: mock.jobTitle,
                resumeText: candidate?.resumeText || 'No resume provided.',
                techStack: mock.techStack,
                sampleQuestions: chatQuestions.length > 0 ? JSON.stringify(chatQuestions) : null,
                questionCount: rounds.includes('chat') ? chatCount : 0,
                videoQuestionCount: rounds.includes('video') ? videoCount : 0,
                mcqResults: '[]',
                chatTranscript: rounds.includes('chat') ? JSON.stringify([
                    { sender: 'ai', text: `Welcome to your mock interview for ${mock.jobTitle}. Please briefly introduce yourself and your background.` }
                ]) : '[]'
            }
        });

        // Mark mock as paid + active
        const updatedMock = await prisma.mockInterview.update({
            where: { id },
            data: {
                paymentStatus: mock.isFreeTrial ? 'free_trial' : 'paid',
                paymentRef: mock.isFreeTrial ? `TRIAL-${Date.now()}` : `BYOK-${Date.now()}`,
                status: 'active',
                interviewId: interview.id,
                mcqQuestions: JSON.stringify(mcqQuestions),
                chatQuestions: JSON.stringify(chatQuestions)
            }
        });

        // Determine the first route
        let nextRoute = `/chat/${interview.id}`;
        if (rounds.includes('mcq') && mcqQuestions.length > 0) {
            nextRoute = `/mcq/${interview.id}`;
        }

        res.json({
            mockInterviewId: id,
            interviewId: interview.id,
            nextRoute,
            mcqQuestions: stripAnswers(mcqQuestions),
            rounds,
            mock: mockForCandidate(updatedMock)
        });
    } catch (err) {
        if (isDemoError(err)) return sendDemoError(res, err);
        console.error('[payMockInterview] Error:', err);
        if (isRateLimitError(err)) {
            return res.status(429).json({
                error: QUOTA_LIMIT_MESSAGE,
                isQuotaLimit: true,
                quotaError: true,
            });
        }
        res.status(500).json({ error: err.message });
    }
};

// A start takes many seconds, so a second click or a reload can arrive while it runs. It
// then gets the answer of the first one instead of a second interview. In memory, as the
// server runs as one instance.
const starting = new Map();
const payMockInterview = async (req, res) => {
    const { id } = req.params;
    const candidateId = req.user.userId;
    const key = `${candidateId}:${id}`;
    if (!starting.has(key)) {
        const answer = { status: 200 };
        const collect = { status(code) { answer.status = code; return this; }, json(body) { answer.body = body; return this; } };
        starting.set(key, startMock(id, candidateId, collect).then(() => answer).finally(() => starting.delete(key)));
    }
    const { status, body } = await starting.get(key);
    return res.status(status).json(body);
};

// ─── Continue a mock interview (page refresh recovery) ───
const continueMockInterview = async (req, res) => {
    try {
        const { id } = req.params;
        const candidateId = req.user.userId;

        const mock = await prisma.mockInterview.findUnique({ where: { id } });
        if (!mock) return res.status(404).json({ error: 'Mock interview not found' });
        if (mock.candidateId !== candidateId) return res.status(403).json({ error: 'Forbidden' });
        if (mock.status === 'pending_payment') return res.status(400).json({ error: 'Interview not started yet' });
        if (!mock.interviewId) return res.status(400).json({ error: 'Interview not initialized yet' });

        const interview = await prisma.interview.findUnique({ where: { id: mock.interviewId } });
        if (!interview) return res.status(404).json({ error: 'Interview not found' });

        const rounds = JSON.parse(mock.rounds || '[]');
        const mcqQuestions = JSON.parse(mock.mcqQuestions || '[]');
        const mcqResults = JSON.parse(interview.mcqResults || '[]');
        const transcript = JSON.parse(interview.chatTranscript || '[]');
        const videoRounds = JSON.parse(interview.videoRounds || '[]');

        const mcqDone = mcqResults.length > 0;
        const chatDone = transcript.some(m => m.sender === 'ai' && m.text?.includes("Please proceed to the video round"));
        const videoDone = videoRounds.filter(r => r?.transcript || r?.videoPath).length >= (mock.videoCount || 1);

        let nextRoute;
        if (rounds.includes('video') && chatDone && !videoDone) {
            nextRoute = `/record/${mock.interviewId}`;
        } else if (rounds.includes('chat') && !chatDone) {
            nextRoute = `/chat/${mock.interviewId}`;
        } else if (rounds.includes('mcq') && !mcqDone) {
            nextRoute = `/mcq/${mock.interviewId}`;
        } else {
            nextRoute = `/report/${mock.interviewId}`;
        }

        res.json({ mockInterviewId: id, interviewId: mock.interviewId, nextRoute, mcqQuestions: stripAnswers(mcqQuestions), rounds });
    } catch (err) {
        console.error('[continueMockInterview] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── List candidate's mock interviews ───
const getMyMockInterviews = async (req, res) => {
    try {
        const mocks = await prisma.mockInterview.findMany({
            where: { candidateId: req.user.userId },
            orderBy: { createdAt: 'desc' }
        });
        res.json(mocks.map(mockForCandidate));
    } catch (err) {
        console.error('[getMyMockInterviews] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Get single mock interview ───
const getMockInterview = async (req, res) => {
    try {
        const mock = await prisma.mockInterview.findUnique({ where: { id: req.params.id } });
        if (!mock) return res.status(404).json({ error: 'Not found' });
        if (mock.candidateId !== req.user.userId) return res.status(403).json({ error: 'Forbidden' });
        res.json(mockForCandidate(mock));
    } catch (err) {
        console.error('[getMockInterview] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

module.exports = {
    createMockInterview, payMockInterview, continueMockInterview, getMyMockInterviews, getMockInterview,
    generateMCQs, createGenerateMCQs, createMockInterviewRouter,
};
