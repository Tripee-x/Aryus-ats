const { createModelRouter, logUsage } = require('./groq');
const prisma = require('../utils/prismaClient');
const { maskForInterview, firstNameOf } = require('./screening/piiMask');

// The router resolves provider and model together from the stored selection. Passing a
// bare model id to groq.js's exported `client` facade is not equivalent: it infers the
// provider from the INTERVIEW_MODELS catalogue and falls back to Groq for an id it does
// not know, which would send a DeepSeek model to Groq's endpoint with Groq's key.
//
// groq.js's own router is private to that module, so this is a second instance of the
// shared createModelRouter factory rather than a second routing implementation.
// cacheTtlMs is 0 because this instance is out of reach of groq.js's
// invalidateModelCache() hook: with no cache, an admin's change is visible on the very
// next screening call.
const createVoiceScreeningRouter = (overrides = {}) => createModelRouter({
    readActiveValue: async () => {
        const cfg = await prisma.aIConfig.findUnique({ where: { key: 'primary_model' } });
        return cfg?.value || null;
    },
    cacheTtlMs: 0,
    ...overrides,
});

const parseJson = (value, fallback) => {
    try {
        const text = String(value || '').replace(/```json|```/gi, '').trim();
        const objectStart = text.indexOf('{');
        const arrayStart = text.indexOf('[');
        const start = objectStart === -1 ? arrayStart : arrayStart === -1 ? objectStart : Math.min(objectStart, arrayStart);
        const end = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
        return JSON.parse(start >= 0 && end >= start ? text.slice(start, end + 1) : text);
    } catch {
        return fallback;
    }
};

const createCompleteJson = ({ router }) => async (feature, messages, metadata = {}) => {
    const startedAt = Date.now();
    const { completion, provider, model } = await router.chatCompletion({ messages, temperature: 0.2 });
    logUsage(feature, model, completion.usage, Date.now() - startedAt, metadata, provider);
    return completion.choices[0]?.message?.content || '{}';
};

const completeJson = createCompleteJson({ router: createVoiceScreeningRouter() });

const normalizeQuestions = (rawQuestions) => (Array.isArray(rawQuestions) ? rawQuestions : [])
    .map((question, index) => {
        const value = typeof question === 'string' ? { question } : question;
        const text = String(value?.question || value?.text || value?.label || '').trim();
        if (!text) return null;
        return {
            id: `screening_${index + 1}`,
            question: text,
            type: value?.type || 'text',
            required: value?.required !== false,
            options: Array.isArray(value?.options) ? value.options : []
        };
    })
    .filter(Boolean);

const prepareVoiceQuestions = async ({ rawQuestions, candidateName, jobTitle, resumeText }) => {
    const questions = normalizeQuestions(rawQuestions);
    if (!questions.length) return [];

    try {
        const content = await completeJson('voice_screen_prepare', [
            {
                role: 'system',
                content: 'You adapt configured recruiter screening questions for a spoken phone call. Preserve the exact intent and eligibility criteria. Do not add sensitive or discriminatory questions. Return JSON only.'
            },
            {
                role: 'user',
                content: `Candidate: ${firstNameOf(candidateName) || 'Candidate'}\nRole: ${jobTitle}\nResume context:\n${maskForInterview(resumeText, { candidateName }).slice(0, 5000)}\n\nConfigured questions:\n${JSON.stringify(questions)}\n\nReturn {"questions":[{"id":"screening_1","spokenQuestion":"..."}]}. Each spoken question must be concise, natural, and ask only one thing. Do not answer the question from the resume.`
            }
        ], { jobTitle });
        const prepared = parseJson(content, {}).questions;
        const byId = new Map((Array.isArray(prepared) ? prepared : []).map((item) => [item?.id, item]));
        return questions.map((question) => ({
            ...question,
            spokenQuestion: String(byId.get(question.id)?.spokenQuestion || question.question).trim()
        }));
    } catch (error) {
        console.error('[VoiceScreeningAI] Failed to prepare spoken questions:', error.message);
        return questions.map((question) => ({ ...question, spokenQuestion: question.question }));
    }
};

const cleanAnswerFallback = (value) => String(value || '')
    .replace(/\s+/g, ' ')
    .replace(/^(?:(?:um+|uh+|well|okay|ok|so|actually|basically|you know)[,\s.-]+)+/i, '')
    .trim();

const evaluateAnswer = async ({
    question,
    askedQuestion,
    answer,
    originalAnswer,
    candidateName,
    jobTitle,
    jobLocation,
    jobDescription,
    resumeText,
    allowFollowUp = true
}) => {
    try {
        const content = await completeJson('voice_screen_answer', [
            {
                role: 'system',
                content: `You are a warm, concise recruiting phone-screen assistant. Classify whether the candidate answered the question or asked the assistant for clarification.
If they ask for information, answer only from the supplied job context; explicitly say when a detail is unavailable. Then naturally return to the pending question without mechanically repeating it.
For actual answers, extract only the useful factual response: remove filler, greetings, question echoes, and conversational noise, but never invent, strengthen, or reinterpret facts.
Ask a follow-up only when a necessary detail for the configured question is genuinely missing. A follow-up must target that missing detail and must never repeat or paraphrase the whole configured question.
Never introduce new hiring criteria or infer protected characteristics. Return JSON only.`
            },
            {
                role: 'user',
                content: `Candidate: ${firstNameOf(candidateName) || 'Candidate'}
Role: ${jobTitle || 'Not provided'}
Job location: ${jobLocation || 'Not provided'}
Job description: ${String(jobDescription || '').slice(0, 1800) || 'Not provided'}
Configured question: ${question.question}
Question just asked: ${askedQuestion || question.spokenQuestion || question.question}
Earlier answer to this question: ${originalAnswer || 'None'}
Candidate's latest words: ${answer}
Resume context: ${maskForInterview(resumeText, { candidateName }).slice(0, 1800)}
Follow-up permitted: ${allowFollowUp ? 'yes' : 'no'}

Return {
  "isClarificationRequest": true|false,
  "conversationReply": "If clarification was requested, give a brief helpful response and naturally return to the pending question; otherwise empty",
  "usefulAnswer": "Only the useful factual part of an actual answer; otherwise empty",
  "answerSummary": "Concise factual summary of the useful answer; otherwise empty",
  "shouldFollowUp": true|false,
  "followUpQuestion": "One targeted missing-detail question or empty",
  "acknowledgement": "A neutral natural acknowledgement of two to seven words, without judging the candidate"
}.
If Follow-up permitted is no, shouldFollowUp must be false. If isClarificationRequest is true, usefulAnswer must be empty and shouldFollowUp must be false.`
            }
        ], { jobTitle, questionId: question.id });
        const result = parseJson(content, {});
        const isClarificationRequest = result.isClarificationRequest === true;
        const usefulAnswer = isClarificationRequest
            ? ''
            : cleanAnswerFallback(result.usefulAnswer || answer);
        const followUpQuestion = String(result.followUpQuestion || '').trim();
        return {
            isClarificationRequest,
            conversationReply: String(result.conversationReply || '').trim(),
            usefulAnswer,
            answerSummary: String(result.answerSummary || usefulAnswer).trim(),
            shouldFollowUp: allowFollowUp && !isClarificationRequest && result.shouldFollowUp === true && Boolean(followUpQuestion),
            followUpQuestion,
            acknowledgement: String(result.acknowledgement || 'Thanks, I have noted that.').trim()
        };
    } catch (error) {
        console.error('[VoiceScreeningAI] Failed to evaluate answer:', error.message);
        const usefulAnswer = cleanAnswerFallback(answer);
        return {
            isClarificationRequest: false,
            conversationReply: '',
            usefulAnswer,
            answerSummary: usefulAnswer,
            shouldFollowUp: false,
            followUpQuestion: '',
            acknowledgement: 'Thanks, I have noted that.'
        };
    }
};

const processScreening = async ({ candidateName, jobTitle, questions, answers }) => {
    try {
        const content = await completeJson('voice_screen_process', [
            {
                role: 'system',
                content: 'You summarize a basic recruiter phone screen using only supplied answers. Be factual, fair, and evidence-based. Do not score accent, fluency, personality, age, gender, ethnicity, disability, or other protected traits. Return JSON only.'
            },
            {
                role: 'user',
                content: `Candidate: ${firstNameOf(candidateName) || 'Candidate'}\nRole: ${jobTitle}\nQuestions: ${JSON.stringify(questions)}\nAnswers: ${JSON.stringify(answers)}\n\nReturn {"summary":"2-4 sentences","score":0-100,"recommendation":"REVIEW|PROCEED|DO_NOT_PROCEED","keyFacts":["..."],"concerns":["..."],"unansweredQuestions":["..."]}. A low-information call should be REVIEW, not automatic rejection.`
            }
        ], { jobTitle });
        const result = parseJson(content, {});
        const numericScore = Number(result.score);
        return {
            summary: String(result.summary || 'Voice screening completed. Review the saved answers.').trim(),
            score: Number.isFinite(numericScore) ? Math.max(0, Math.min(100, numericScore)) : null,
            recommendation: ['REVIEW', 'PROCEED', 'DO_NOT_PROCEED'].includes(result.recommendation) ? result.recommendation : 'REVIEW',
            keyFacts: Array.isArray(result.keyFacts) ? result.keyFacts : [],
            concerns: Array.isArray(result.concerns) ? result.concerns : [],
            unansweredQuestions: Array.isArray(result.unansweredQuestions) ? result.unansweredQuestions : []
        };
    } catch (error) {
        console.error('[VoiceScreeningAI] Failed to process screening:', error.message);
        return {
            summary: 'Voice screening completed. Review the saved answers.',
            score: null,
            recommendation: 'REVIEW',
            keyFacts: [],
            concerns: ['Automated summary generation failed.'],
            unansweredQuestions: []
        };
    }
};

module.exports = {
    normalizeQuestions,
    prepareVoiceQuestions,
    evaluateAnswer,
    processScreening,
    cleanAnswerFallback,
    createCompleteJson,
    createVoiceScreeningRouter
};
