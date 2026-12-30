const OpenAI = require('openai');
const prisma = require('../utils/prismaClient');
const { assertExternalAllowed } = require('./demo/config');
const { shuffleOptions } = require('../utils/mcq');

// The demo never takes, stores or spends a visitor's own provider key.
const assertPersonalKeysAllowed = () => assertExternalAllowed('The demo does not accept or use personal AI keys.');

const QUOTA_LIMIT_MESSAGE = "⚠️ Your AI API usage limit has been reached\n\nYour selected AI provider has temporarily limited requests for your API key. You can wait until your provider's quota resets or use another API key/provider.";
const INVALID_KEY_MESSAGE = "⚠️ Your AI API key is invalid or has expired\n\nThe AI API token saved on your account is no longer valid or has been revoked by your provider. Please update your API key or choose another provider to continue accessing mock interviews.";

class AiQuotaExceededError extends Error {
    constructor(provider, originalMessage = '') {
        super(QUOTA_LIMIT_MESSAGE);
        this.name = 'AiQuotaExceededError';
        this.isQuotaLimit = true;
        this.provider = provider;
        this.originalMessage = originalMessage;
        this.statusCode = 429;
    }
}

class AiInvalidKeyError extends Error {
    constructor(provider, originalMessage = '') {
        super(INVALID_KEY_MESSAGE);
        this.name = 'AiInvalidKeyError';
        this.isKeyInvalid = true;
        this.provider = provider;
        this.originalMessage = originalMessage;
        this.statusCode = 401;
    }
}

/**
 * Checks if an error response from an AI provider signifies a quota or rate limit exhaustion.
 */
function isRateLimitError(err) {
    if (!err) return false;
    if (err instanceof AiQuotaExceededError || err.isQuotaLimit) return true;

    const status = err.status || err.statusCode || err.response?.status || err.error?.code;
    if (status === 429) return true;

    const errStatusStr = (err.error?.status || '').toUpperCase();
    if (errStatusStr === 'RESOURCE_EXHAUSTED') return true;

    const msg = (err.message || '' + ' ' + (err.error?.message || '')).toLowerCase();
    if (
        msg.includes('resource_exhausted') ||
        msg.includes('rate limit exceeded') ||
        msg.includes('exceeded your current quota') ||
        msg.includes('insufficient_quota') ||
        msg.includes('quota exceeded') ||
        msg.includes('too many requests')
    ) {
        return true;
    }
    return false;
}

/**
 * Checks if an error response signifies an invalid, expired, or unauthorized API key.
 */
function isInvalidKeyError(err) {
    if (!err) return false;
    if (err instanceof AiInvalidKeyError || err.isKeyInvalid) return true;

    const status = err.status || err.statusCode || err.response?.status || err.error?.code;
    const msg = (err.message || '' + ' ' + (err.error?.message || '')).toLowerCase();

    if (status === 401 || status === 403) return true;
    if (
        msg.includes('api key not valid') ||
        msg.includes('api_key_invalid') ||
        msg.includes('invalid api key') ||
        msg.includes('invalid_api_key') ||
        msg.includes('invalid authentication credentials') ||
        msg.includes('incorrect api key') ||
        msg.includes('unauthorized') ||
        msg.includes('permission_denied')
    ) {
        return true;
    }
    return false;
}

/**
 * Preferred Gemini models fallback chain.
 */
const GEMINI_MODELS_CHAIN = [
    'gemini-3.6-flash',
    'gemini-3.7-flash',
    'gemini-flash-latest',
    'gemini-3.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-2.5-flash',
    'gemini-1.5-flash',
    'gemini-pro',
];

/**
 * Validate an API token live against the given AI provider.
 */
async function validateApiKey(provider, apiKey) {
    assertPersonalKeysAllowed();
    if (!apiKey || typeof apiKey !== 'string' || apiKey.trim().length < 8) {
        return { valid: false, isKeyInvalid: true, error: 'API key is too short or invalid format.' };
    }

    const trimmedKey = apiKey.trim();
    const prov = (provider || '').toUpperCase();

    try {
        if (prov === 'GOOGLE_GEMINI') {
            const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${trimmedKey}`;
            const res = await fetch(url);
            const data = await res.json();

            if (res.ok && Array.isArray(data.models) && data.models.length > 0) {
                return { valid: true, provider: 'GOOGLE_GEMINI' };
            }

            if (res.status === 429 || data.error?.status === 'RESOURCE_EXHAUSTED' || data.error?.code === 429) {
                // Key is authentic but out of requests
                return { valid: true, provider: 'GOOGLE_GEMINI' };
            }

            const rawMsg = data.error?.message || '';
            if (rawMsg.includes('invalid authentication credentials') || rawMsg.includes('API key not valid') || rawMsg.includes('OAuth 2') || res.status === 400 || res.status === 401 || res.status === 403) {
                throw new AiInvalidKeyError('GOOGLE_GEMINI', rawMsg);
            }

            throw new Error(rawMsg || 'API key not valid. Please pass a valid Gemini API key.');
        }

        if (prov === 'OPENAI') {
            const res = await fetch('https://api.openai.com/v1/models', {
                headers: {
                    'Authorization': `Bearer ${trimmedKey}`,
                },
            });
            const data = await res.json();

            if (res.ok && Array.isArray(data.data) && data.data.length > 0) {
                return { valid: true, provider: 'OPENAI' };
            }

            if (res.status === 429 || data.error?.code === 'insufficient_quota') {
                // The API key is authentic and recognized by OpenAI, but has no credit balance
                // Allow the user to save it to their account
                return { valid: true, provider: 'OPENAI' };
            }

            if (res.status === 401 || res.status === 403 || data.error?.code === 'invalid_api_key' || data.error?.message?.toLowerCase().includes('incorrect api key')) {
                throw new AiInvalidKeyError('OPENAI', data.error?.message || 'Incorrect or invalid OpenAI API key.');
            }

            throw new Error(data.error?.message || `OpenAI validation failed with status ${res.status}`);
        }

        if (prov === 'GROQ') {
            const res = await fetch('https://api.groq.com/openai/v1/models', {
                headers: {
                    'Authorization': `Bearer ${trimmedKey}`,
                },
            });
            const data = await res.json();

            if (res.ok && Array.isArray(data.data) && data.data.length > 0) {
                return { valid: true, provider: 'GROQ' };
            }

            if (res.status === 401 || res.status === 403 || data.error?.code === 'invalid_api_key' || data.error?.message?.toLowerCase().includes('invalid api key')) {
                throw new AiInvalidKeyError('GROQ', data.error?.message || 'Incorrect or invalid Groq API key.');
            }

            if (res.status === 429) {
                return { valid: true, provider: 'GROQ' };
            }

            throw new Error(data.error?.message || `Groq validation failed with status ${res.status}`);
        }

        if (prov === 'ANTHROPIC') {
            const res = await fetch('https://api.anthropic.com/v1/models', {
                method: 'GET',
                headers: {
                    'x-api-key': trimmedKey,
                    'anthropic-version': '2023-06-01',
                },
            });
            const data = await res.json();
            if (res.ok && (data?.data || data?.models || Array.isArray(data))) {
                return { valid: true, provider: 'ANTHROPIC' };
            }
            if (res.status === 401 || res.status === 403 || data?.error?.type === 'authentication_error') {
                throw new AiInvalidKeyError('ANTHROPIC', data?.error?.message || 'Invalid Anthropic API Key');
            }
            if (res.status === 429 || data?.error?.type === 'rate_limit_error') {
                return { valid: true, provider: 'ANTHROPIC' };
            }
            throw new Error(data?.error?.message || `Anthropic validation failed with status ${res.status}`);
        }

        return { valid: false, isKeyInvalid: true, error: `Unsupported AI provider: ${provider}` };
    } catch (err) {
        if (isRateLimitError(err)) {
            return {
                valid: false,
                isQuotaLimit: true,
                isKeyInvalid: false,
                error: QUOTA_LIMIT_MESSAGE,
            };
        }
        if (isInvalidKeyError(err)) {
            return {
                valid: false,
                isKeyInvalid: true,
                isQuotaLimit: false,
                error: INVALID_KEY_MESSAGE,
            };
        }
        return {
            valid: false,
            isKeyInvalid: false,
            isQuotaLimit: false,
            error: err.message || 'Failed to authenticate with provider. Please verify your API key.',
        };
    }
}

/**
 * Helper to call Gemini with dynamically discovered models and automatic fallback.
 */
async function callGemini(apiKey, prompt, systemInstruction = null, temperature = 0.4) {
    let modelsToTry = GEMINI_MODELS_CHAIN;
    try {
        const listUrl = `https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`;
        const listRes = await fetch(listUrl);
        if (listRes.ok) {
            const listData = await listRes.json();
            const genModels = (listData.models || [])
                .filter(m => m.supportedGenerationMethods?.includes('generateContent'))
                .map(m => m.name.replace(/^models\//, ''));
            if (genModels.length > 0) {
                const priorityOrder = ['gemini-3.6-flash', 'gemini-3.7-flash', 'gemini-flash-latest', 'gemini-3.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-1.5-flash'];
                const sortedGenModels = [...genModels].sort((a, b) => {
                    const idxA = priorityOrder.indexOf(a);
                    const idxB = priorityOrder.indexOf(b);
                    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
                    if (idxA !== -1) return -1;
                    if (idxB !== -1) return 1;
                    return 0;
                });
                modelsToTry = [...new Set([...sortedGenModels, ...GEMINI_MODELS_CHAIN])];
            }
        } else if (listRes.status === 400 || listRes.status === 401 || listRes.status === 403) {
            throw new AiInvalidKeyError('GOOGLE_GEMINI', 'Invalid or revoked Gemini API key');
        }
    } catch (e) {
        if (isInvalidKeyError(e)) throw e;
        modelsToTry = GEMINI_MODELS_CHAIN;
    }

    let lastError = null;

    for (const modelName of modelsToTry) {
        try {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`;
            const body = {
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: { temperature },
            };
            if (systemInstruction) {
                body.systemInstruction = { parts: [{ text: systemInstruction }] };
            }
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            const data = await res.json();

            if (res.ok && data.candidates?.[0]?.content?.parts?.[0]?.text) {
                return data.candidates[0].content.parts[0].text;
            }

            if (res.status === 429 || data.error?.status === 'RESOURCE_EXHAUSTED' || data.error?.code === 429) {
                throw new AiQuotaExceededError('GOOGLE_GEMINI', data.error?.message);
            }
            if (res.status === 400 || res.status === 401 || res.status === 403 || data.error?.message?.toLowerCase().includes('api key not valid')) {
                throw new AiInvalidKeyError('GOOGLE_GEMINI', data.error?.message);
            }

            lastError = new Error(data.error?.message || `Gemini error on model ${modelName}`);
        } catch (err) {
            if (isRateLimitError(err) || isInvalidKeyError(err)) throw err;
            lastError = err;
        }
    }

    throw lastError || new Error('All Gemini models failed');
}

async function logByokUsage(feature, provider, model, prompt, reply, durationMs) {
    try {
        const promptTokens = Math.ceil((prompt?.length || 0) / 4);
        const completionTokens = Math.ceil((reply?.length || 0) / 4);
        const totalTokens = promptTokens + completionTokens;
        await prisma.aILog.create({
            data: {
                feature: `byok_${feature}`,
                model: `${provider}:${model}`,
                promptTokens,
                completionTokens,
                totalTokens,
                // A candidate's own key: this system pays nothing, so the rupee figure is zero too.
                estimatedCostUsd: 0,
                estimatedCostInr: 0,
                durationMs,
                metadata: JSON.stringify({ isBYOK: true, provider, model }),
            }
        });
    } catch {
        // silent
    }
}

/**
 * Universal text/chat generation across providers.
 */
async function callAiProvider(provider, apiKey, prompt, systemInstruction = null, temperature = 0.4, feature = 'chat') {
    assertPersonalKeysAllowed();
    const prov = (provider || '').toUpperCase();
    const key = (apiKey || '').trim();
    const t0 = Date.now();

    try {
        if (prov === 'GOOGLE_GEMINI') {
            const res = await callGemini(key, prompt, systemInstruction, temperature);
            logByokUsage(feature, 'GOOGLE_GEMINI', 'gemini-flash', prompt, res, Date.now() - t0);
            return res;
        }

        if (prov === 'OPENAI') {
            const client = new OpenAI({ apiKey: key });
            const messages = [];
            if (systemInstruction) messages.push({ role: 'system', content: systemInstruction });
            messages.push({ role: 'user', content: prompt });

            const res = await client.chat.completions.create({
                model: 'gpt-4o-mini',
                messages,
                temperature,
            });
            const text = res.choices[0]?.message?.content || '';
            logByokUsage(feature, 'OPENAI', 'gpt-4o-mini', prompt, text, Date.now() - t0);
            return text;
        }

        if (prov === 'GROQ') {
            const client = new OpenAI({
                apiKey: key,
                baseURL: 'https://api.groq.com/openai/v1',
            });
            const messages = [];
            if (systemInstruction) messages.push({ role: 'system', content: systemInstruction });
            messages.push({ role: 'user', content: prompt });

            const res = await client.chat.completions.create({
                model: 'llama-3.3-70b-versatile',
                messages,
                temperature,
            });
            const text = res.choices[0]?.message?.content || '';
            logByokUsage(feature, 'GROQ', 'llama-3.3-70b-versatile', prompt, text, Date.now() - t0);
            return text;
        }

        if (prov === 'ANTHROPIC') {
            const anthropicModels = [
                'claude-3-5-haiku-20241022',
                'claude-3-5-haiku-latest',
                'claude-3-haiku-20240307',
                'claude-3-5-sonnet-20241022',
                'claude-3-5-sonnet-latest',
            ];

            let lastAnthropicErr = null;
            for (const model of anthropicModels) {
                try {
                    const res = await fetch('https://api.anthropic.com/v1/messages', {
                        method: 'POST',
                        headers: {
                            'x-api-key': key,
                            'anthropic-version': '2023-06-01',
                            'content-type': 'application/json',
                        },
                        body: JSON.stringify({
                            model,
                            max_tokens: 4096,
                            temperature,
                            system: systemInstruction || undefined,
                            messages: [{ role: 'user', content: prompt }],
                        }),
                    });
                    const data = await res.json();
                    if (res.ok && data.content) {
                        const text = data.content.map(c => c.text).join('\n') || '';
                        logByokUsage(feature, 'ANTHROPIC', model, prompt, text, Date.now() - t0);
                        return text;
                    }
                    if (res.status === 429) throw new AiQuotaExceededError('ANTHROPIC', data?.error?.message);
                    if (res.status === 401 || res.status === 403) throw new AiInvalidKeyError('ANTHROPIC', data?.error?.message);
                    if (data?.error?.message?.toLowerCase().includes('credit balance is too low') || data?.error?.message?.toLowerCase().includes('plans & billing')) {
                        throw new AiQuotaExceededError('ANTHROPIC', 'Your Anthropic API key has no credit balance left on console.anthropic.com. Note: A Claude Pro web subscription on claude.ai does not include developer API credits. Please add API credits at console.anthropic.com/settings/plans or switch to a free provider (Google Gemini / Groq).');
                    }
                    lastAnthropicErr = new Error(data?.error?.message || `Anthropic error on ${model}`);
                } catch (err) {
                    if (isRateLimitError(err) || isInvalidKeyError(err)) throw err;
                    lastAnthropicErr = err;
                }
            }
            throw lastAnthropicErr || new Error('All Anthropic models failed');
        }

        throw new Error(`Unsupported AI provider: ${provider}`);
    } catch (err) {
        if (isRateLimitError(err)) {
            throw new AiQuotaExceededError(prov, err.message);
        }
        if (isInvalidKeyError(err)) {
            throw new AiInvalidKeyError(prov, err.message);
        }
        throw err;
    }
}

/**
 * Parse JD Text using candidate's key & provider to extract strict JD interview questions.
 */
async function parseMockJDText(provider, apiKey, jdText) {
    const prompt = `You are a job description parser. Analyze the following Job Description and extract structured data.

Return ONLY valid JSON with this EXACT structure (no markdown, no backticks):
{
  "jobTitle": "extracted job title",
  "requiredSkills": ["skill1", "skill2"],
  "responsibilities": ["resp1", "resp2"],
  "interviewQuestions": ["question1", "question2", "question3", "question4", "question5", "question6"]
}

STRICT RULE: The interviewQuestions MUST be 6-8 in-depth technical interview questions STRICTLY AND EXCLUSIVELY based on the required technologies and responsibilities mentioned in this Job Description.

JOB DESCRIPTION:
${(jdText || '').slice(0, 4000)}`;

    try {
        const raw = await callAiProvider(provider, apiKey, prompt, 'You are an expert technical recruiter and system parser.', 0.1, 'jd_parse');
        const text = raw.replace(/```json|```/g, '').trim();
        const match = text.match(/\{[\s\S]*\}/);
        if (match) return JSON.parse(match[0]);
        return JSON.parse(text);
    } catch (err) {
        if (isRateLimitError(err) || isInvalidKeyError(err)) throw err;
        return { interviewQuestions: [] };
    }
}

/**
 * Generate MCQs for mock interview using candidate's key & provider.
 */
async function generateMockMCQs(provider, apiKey, jdText, jobTitle, count = 10) {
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

Return ONLY a valid JSON array with this exact structure (no markdown, no backticks):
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

    const raw = await callAiProvider(provider, apiKey, prompt, 'You are an expert technical interviewer creating balanced assessment questions strictly grounded in the provided Job Description.', 0.2);
    const text = raw.replace(/```json|```/g, '').trim();
    const match = text.match(/\[[\s\S]*\]/);
    return shuffleOptions(JSON.parse(match ? match[0] : text));
}

/**
 * Generate Chat Response for mock interview conversation.
 */
async function generateMockChatResponse(provider, apiKey, jobRole, resumeText, chatHistory, userMessage, aiMessageCount = 0, context = {}) {
    const historyContext = chatHistory.map(msg =>
        `${msg.sender === 'ai' ? 'Interviewer' : 'Candidate'}: ${msg.text}`
    ).join('\n');

    const techStackLine = context.techStack?.length
        ? `Required Tech Stack: ${context.techStack.join(', ')}`
        : '';
    const experienceLine = context.experienceYears
        ? `Target Experience: ${context.experienceYears}+ years`
        : '';
    const sampleLine = context.sampleQuestions?.length
        ? `JD Interview Focus Questions: ${context.sampleQuestions.join(' | ')}`
        : '';
    const jdLine = context.jdText
        ? `Job Description Context:\n${context.jdText.substring(0, 1500)}`
        : '';

    const totalQuestions = context.totalQuestions || 10;
    const isLastQuestion = (aiMessageCount + 1) >= totalQuestions;

    let instruction = `You are a Senior Technical Interviewer assessing a candidate for the role of ${jobRole}.
STRICT RULE: Focus your technical evaluation STRICTLY on the job role requirements, responsibilities, and required tech stack.
Keep questions concise, professional, and directly relevant to the role.`;

    if (isLastQuestion) {
        instruction += `\nThis is the FINAL question. Conclude the chat session naturally by thanking them and letting them know the chat round is complete.`;
    }

    const prompt = `Candidate Resume:\n${(resumeText || '').substring(0, 600)}\n
${techStackLine}
${experienceLine}
${sampleLine}
${jdLine}

Current Conversation History:
${historyContext}
Candidate: ${userMessage}

Task: Provide the next interview question or response strictly relevant to the job requirements. Dig deeper into technical details if the answer was surface-level. Do not repeat previous questions.`;

    return await callAiProvider(provider, apiKey, prompt, instruction, 0.3);
}

/**
 * Generate Video Interview Topics using candidate's key.
 */
async function generateMockTopics(provider, apiKey, jobRole, resumeText, context = {}) {
    const prompt = `Generate 5 distinct, challenging technical interview prompts for a video response round.
STRICT RULE: The prompts must be STRICTLY based on the Job Role ("${jobRole}") and Required Tech Stack: ${context.techStack?.join(', ') || 'General'}.
Resume Context: ${(resumeText || '').substring(0, 400)}

Output strictly as a valid JSON array of strings with no markdown:
["Question 1", "Question 2", "Question 3", "Question 4", "Question 5"]`;

    const raw = await callAiProvider(provider, apiKey, prompt, 'You are an executive hiring interviewer evaluating candidates strictly on the stated job requirements.', 0.3);
    const cleaned = raw.replace(/```json|```/g, '').trim();
    const match = cleaned.match(/\[[\s\S]*\]/);
    if (match) return JSON.parse(match[0]);
    return JSON.parse(cleaned);
}

/**
 * Generate Mock Interview Evaluation Report.
 */
async function generateMockReport(provider, apiKey, jobRole, chatTranscript, videoTopic, hrQuestions = [], mcqResults = [], videoRounds = []) {
    const transcriptText = (chatTranscript || []).map(msg =>
        `${msg.sender === 'ai' ? 'Interviewer' : 'Candidate'}: ${msg.text}`
    ).join('\n');

    const prompt = `Analyze this mock interview performance for the role: ${jobRole}.
MCQ Results: ${JSON.stringify(mcqResults || [])}
Chat Transcript:
${transcriptText || 'No chat conducted.'}
Video Round Topic / Submissions: ${videoTopic || JSON.stringify(videoRounds || [])}

Output strictly as valid JSON with the following structure (no markdown):
{
    "score": <number 0-100>,
    "summary": "<comprehensive evaluation of technical strength and communication>",
    "strengths": ["<strength 1>", "<strength 2>", "<strength 3>"],
    "areas_for_improvement": ["<area 1>", "<area 2>", "<area 3>"]
}`;

    const raw = await callAiProvider(provider, apiKey, prompt, 'You are a rigorous technical interview evaluator.', 0.2);
    const cleaned = raw.replace(/```json|```/g, '').trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) return JSON.parse(match[0]);
    return JSON.parse(cleaned);
}

/**
 * Check whether an API key has sufficient balance/quota to execute mock interview sessions.
 */
async function checkKeyHealth(provider, apiKey) {
    assertPersonalKeysAllowed();
    if (!apiKey || typeof apiKey !== 'string' || apiKey.trim().length < 8) {
        return { healthy: false, hasCreditIssue: false, isKeyInvalid: true, warningMessage: INVALID_KEY_MESSAGE };
    }

    const trimmedKey = apiKey.trim();
    const prov = (provider || '').toUpperCase();

    try {
        if (prov === 'ANTHROPIC') {
            const res = await fetch('https://api.anthropic.com/v1/messages', {
                method: 'POST',
                headers: {
                    'x-api-key': trimmedKey,
                    'anthropic-version': '2023-06-01',
                    'content-type': 'application/json',
                },
                body: JSON.stringify({
                    model: 'claude-3-5-haiku-20241022',
                    max_tokens: 1,
                    messages: [{ role: 'user', content: 'Hi' }],
                }),
            });
            const data = await res.json();
            if (res.ok) {
                return { healthy: true };
            }
            if (data?.error?.message?.toLowerCase().includes('credit balance is too low') || data?.error?.message?.toLowerCase().includes('billing') || data?.error?.message?.toLowerCase().includes('plans & billing')) {
                return {
                    healthy: false,
                    hasCreditIssue: true,
                    warningMessage: data.error.message || 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.',
                };
            }
            if (res.status === 401 || res.status === 403 || data?.error?.type === 'authentication_error') {
                return { healthy: false, isKeyInvalid: true, warningMessage: INVALID_KEY_MESSAGE };
            }
            if (res.status === 429) {
                return { healthy: false, hasCreditIssue: true, warningMessage: 'Anthropic rate limit reached. Please wait a moment or purchase additional credits.' };
            }
            return { healthy: false, warningMessage: data?.error?.message || 'Anthropic service check failed.' };
        }

        if (prov === 'OPENAI') {
            const client = new OpenAI({ apiKey: trimmedKey });
            try {
                await client.chat.completions.create({
                    model: 'gpt-4o-mini',
                    messages: [{ role: 'user', content: 'Hi' }],
                    max_tokens: 1,
                });
                return { healthy: true };
            } catch (err) {
                if (err.status === 401 || err.status === 403) {
                    return { healthy: false, isKeyInvalid: true, warningMessage: INVALID_KEY_MESSAGE };
                }
                if (err.status === 429 || err.code === 'insufficient_quota' || err.message?.toLowerCase().includes('quota') || err.message?.toLowerCase().includes('billing')) {
                    return {
                        healthy: false,
                        hasCreditIssue: true,
                        warningMessage: err.message || 'You exceeded your current OpenAI quota or have no balance left. Please add billing credits in OpenAI Platform (https://platform.openai.com/billing) or switch providers.',
                    };
                }
                return { healthy: false, warningMessage: err.message };
            }
        }

        if (prov === 'GOOGLE_GEMINI') {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent?key=${trimmedKey}`;
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: [{ parts: [{ text: 'Hi' }] }],
                    generationConfig: { maxOutputTokens: 1 },
                }),
            });
            const data = await res.json();
            if (res.ok && data.candidates?.[0]?.content) {
                return { healthy: true };
            }
            if (res.status === 429 || data.error?.status === 'RESOURCE_EXHAUSTED' || data.error?.code === 429) {
                return {
                    healthy: false,
                    hasCreditIssue: true,
                    warningMessage: QUOTA_LIMIT_MESSAGE,
                };
            }
            if (res.status === 400 || res.status === 401 || res.status === 403) {
                return { healthy: false, isKeyInvalid: true, warningMessage: INVALID_KEY_MESSAGE };
            }
            return { healthy: false, warningMessage: data.error?.message || 'Google Gemini service check failed.' };
        }

        if (prov === 'GROQ') {
            const client = new OpenAI({
                apiKey: trimmedKey,
                baseURL: 'https://api.groq.com/openai/v1',
            });
            try {
                await client.chat.completions.create({
                    model: 'llama-3.3-70b-versatile',
                    messages: [{ role: 'user', content: 'Hi' }],
                    max_tokens: 1,
                });
                return { healthy: true };
            } catch (err) {
                if (err.status === 401 || err.status === 403) {
                    return { healthy: false, isKeyInvalid: true, warningMessage: INVALID_KEY_MESSAGE };
                }
                if (err.status === 429) {
                    return {
                        healthy: false,
                        hasCreditIssue: true,
                        warningMessage: 'Your Groq API rate limit has been reached. Please wait for the limit to reset or update your key.',
                    };
                }
                return { healthy: false, warningMessage: err.message };
            }
        }

        return { healthy: true };
    } catch (err) {
        return { healthy: false, warningMessage: err.message || 'Service health check encountered an error.' };
    }
}

module.exports = {
    QUOTA_LIMIT_MESSAGE,
    INVALID_KEY_MESSAGE,
    AiQuotaExceededError,
    AiInvalidKeyError,
    isRateLimitError,
    isInvalidKeyError,
    validateApiKey,
    checkKeyHealth,
    callAiProvider,
    parseMockJDText,
    generateMockMCQs,
    generateMockChatResponse,
    generateMockTopics,
    generateMockReport,
};
