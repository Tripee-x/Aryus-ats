
const OpenAI = require('openai');
const fs = require('fs');


const prisma = require('../utils/prismaClient');
const { resolveProviderConfig, getModelQuirks, PROVIDER_DEFAULTS, listedModels, isListedModel, canonicalModelId } = require('./ai/providers');
const { priceFor, costFor, cachedTokensOf, perHourRateFor, MODEL_ALIASES } = require('./ai/pricing');
const { toInr } = require('../utils/money');
const { aiGate: demoAiGate } = require('./demo/aiGate');
const { isDemoMode, isDemoError } = require('./demo/config');
const { shuffleOptions } = require('../utils/mcq');

// The interview stack, not the screening engine. Interview chat, MCQ generation,
// video questions, reports, TTS and Whisper transcription all run through here on
// whichever provider the admin AI Usage screen selected. The screening engine picks
// its own provider per call type in services/screening/modelPolicy.js (DeepSeek by
// default). Do not fold the two together: they are configured separately.
//
// A selection that is not Groq-hosted has to reach a different endpoint with a
// different key, or the request goes to Groq asking for a model Groq does not host.
// Connection details come from the shared registry (services/ai/providers.js), never
// from a second copy here.
const DEFAULT_PROVIDER = 'groq';
const DEFAULT_MODEL = "openai/gpt-oss-120b";

// The models the interview stack can use, and who hosts each. `model` is the bare
// id that goes over the wire; the stored config value is "<provider>:<model>", the
// same key convention services/ai/pricing.js uses.
//
// The DeepSeek entries are not written here: they are the provider registry's
// own list (services/ai/providers.js, PROVIDER_DEFAULTS.deepseek.models), so the
// picker cannot offer, or the router keep, a DeepSeek id the provider does not
// serve.
//
// `access: 'enterprise'` marks a model Groq serves only on an enterprise plan, where
// a pick that looks valid would still 400 at call time. isModelAvailable() is the one
// place that checks the gate; nothing else should reimplement it. mixtral-8x7b-32768,
// gemma2-9b-it and llama3-70b-8192 are not listed because Groq decommissioned them.
const INTERVIEW_MODELS = [
    { provider: 'groq',     model: 'openai/gpt-oss-120b',     name: 'GPT-OSS 120B',           contextWindow: 128000 },
    { provider: 'groq',     model: 'llama-3.3-70b-versatile', name: 'LLaMA 3.3 70B Versatile', contextWindow: 128000, access: 'enterprise' },
    { provider: 'groq',     model: 'llama-3.1-8b-instant',    name: 'LLaMA 3.1 8B Instant',   contextWindow: 128000, access: 'enterprise' },
    ...listedModels('deepseek').map((m) => ({ provider: 'deepseek', model: m.id, name: m.name, contextWindow: m.contextWindow })),
];

// True when `provider:model` can run on the interview stack right now. Used by the
// router (to fall back off a selection that stopped being reachable) and by the AI
// Usage screen (to decide what it offers and what it accepts).
//
// - Groq: the catalogue above is exhaustive for what a self-service account can
//   reach, so a Groq id outside it is not available.
// - DeepSeek: the provider's own list is authoritative. Only deepseek-flash,
//   deepseek-v4-pro and the legacy alias deepseek-v4-flash (read as deepseek-flash)
//   pass; any other id 400s every call, so the router falls back off it instead of
//   sending it.
// - A provider with no published list and no catalogue entry (Kimi, OpenAI) is
//   not judged by id here.
const isModelAvailable = (provider, model, env = process.env) => {
    const name = String(provider || '').toLowerCase();
    if (!isListedModel(name, model)) return false;
    const id = canonicalModelId(name, model);
    const entry = INTERVIEW_MODELS.find((m) => m.provider === name && m.model === id);
    if (!entry) return name !== DEFAULT_PROVIDER;
    if (entry.access === 'enterprise' && env.GROQ_ENTERPRISE !== 'true') return false;
    return true;
};

// Per-million token pricing (USD) for the Groq-hosted models the shared config
// (config/modelPrices.json, read by services/ai/pricing.js) does not carry yet.
// It is the Groq half of one lookup (modelPricing below), not a competing copy:
// nothing here is also in the config. GPT-OSS 120B is priced by the config
// ($0.15 / $0.60, Groq's page 2026-09-25). Whisper is priced per hour of audio
// via config/modelPrices.json's `perHourUsd` (see estimateCostUsd below), not
// here — it is not a per-token rate and does not belong in this table.
const MODEL_PRICING = {
    'llama-3.3-70b-versatile':           { input: 0.59,  output: 0.79  },
    'llama-3.1-8b-instant':              { input: 0.05,  output: 0.08  },
    // TTS: priced per 1 M characters (mapped to prompt_tokens as char count)
    'canopylabs/orpheus-v1-english':     { input: 0.05,  output: 0.00  },
};

// Who hosts a bare model id. The catalogue answers for everything this screen can
// select; the two fixed audio models are Groq's; anything unrecognised is taken to
// be Groq's, because ids stored without a provider prefix are Groq ids.
const providerForModel = (model) => {
    const entry = INTERVIEW_MODELS.find((m) => m.model === model);
    if (entry) return entry.provider;
    // A retired id (deepseek-v4-flash) still names its provider: AILog rows and
    // AIConfig values written before the rename carry it.
    const retired = Object.keys(MODEL_ALIASES).find((key) => key.slice(key.indexOf(':') + 1) === model);
    return retired ? retired.slice(0, retired.indexOf(':')) : DEFAULT_PROVIDER;
};

// One rate lookup for both the usage screen and the cost log. The shared
// provider-aware config answers first — it is the only one that knows DeepSeek's
// cache-hit and peak rates, and it prices GPT-OSS 120B — and MODEL_PRICING covers
// the Groq models it does not carry.
// An unknown model is reported unpriced rather than given an invented rate: a
// fabricated price becomes the number someone budgets against.
const modelPricing = (provider, model) => {
    const shared = priceFor(provider, model);
    if (!shared.unpriced) {
        return { input: shared.input, output: shared.output, cachedInput: shared.cachedInput, unpriced: false, cacheAware: true };
    }
    const groqRate = MODEL_PRICING[model];
    // Groq bills no cached rate, so a cache hit costs what a miss costs.
    if (groqRate) return { input: groqRate.input, output: groqRate.output, cachedInput: groqRate.input, unpriced: false, cacheAware: false };
    return { input: 0, output: 0, cachedInput: 0, unpriced: true, cacheAware: false };
};

// What one call cost. A model the shared config prices (DeepSeek, GPT-OSS 120B) goes
// through costFor, which honours the prompt-cache split (DeepSeek bills a hit ~50x
// cheaper) and the peak rate at the time of the call.
//
// Whisper bills per hour of audio, not per token (config/modelPrices.json's
// `perHourUsd`), so it is checked first and costed from `usage.durationSec`,
// the actual audio length, rather than from a token-count estimate.
const estimateCostUsd = (provider, model, usage) => {
    const hourlyUsd = perHourRateFor(provider, model);
    if (hourlyUsd != null) return ((usage?.durationSec || 0) / 3600) * hourlyUsd;

    const price = modelPricing(provider, model);
    if (price.unpriced) return 0;
    if (price.cacheAware) return costFor(provider, model, usage).usd;
    return (((usage?.prompt_tokens || 0) * price.input) +
            ((usage?.completion_tokens || 0) * price.output)) / 1_000_000;
};

// The stored AIConfig value is "<provider>:<model>". A value with no recognised
// provider prefix is an older format that only ever held Groq models, so it resolves
// to Groq. A Groq model id can itself contain a slash ("openai/gpt-oss-120b"), never a
// colon. Checking the prefix against the shared registry is what stops a model id that
// happens to contain a colon being read as a provider nobody configured.
const parseModelSelection = (stored) => {
    const raw = String(stored == null ? '' : stored).trim();
    if (!raw) return { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL };
    const split = raw.indexOf(':');
    if (split > 0) {
        const prefix = raw.slice(0, split).toLowerCase();
        const model = raw.slice(split + 1).trim();
        if (PROVIDER_DEFAULTS[prefix] && model) {
            // A retired id is read as the model the provider serves for it
            // (config/modelPrices.json `aliases`): DeepSeek answers
            // deepseek-v4-flash as deepseek-flash, so a pick saved before the
            // rename runs, prices and shows as the model that actually answers.
            return { provider: prefix, model: canonicalModelId(prefix, model) };
        }
    }
    return { provider: DEFAULT_PROVIDER, model: raw };
};

const formatModelSelection = (provider, model) => `${provider}:${model}`;

// resolveProviderConfig throws when a provider's key env is unset. Half the
// controllers require this module at boot, so a missing GROQ_API_KEY must not crash
// on require: Groq gets a placeholder and fails at the call instead. Any other
// provider throws, because a DeepSeek selection with no DEEPSEEK_API_KEY has no
// sensible fallback and must fail loudly at the call.
const resolveProviderOrPlaceholder = (name) => {
    try {
        return resolveProviderConfig(name);
    } catch (err) {
        if (String(name).toLowerCase() !== DEFAULT_PROVIDER) throw err;
        return resolveProviderConfig(DEFAULT_PROVIDER, { ...process.env, GROQ_API_KEY: 'YOUR_GROQ_API_KEY' });
    }
};

// The demo reserves money per call, so a call has to be one request; elsewhere the
// SDK's own two retries stay.
const sdkRetries = (env = process.env) => (isDemoMode(env) ? 0 : 2);
// A timeout or a dropped connection has no HTTP status, and no usage row either.
const mayBeBilled = (err) => !err?.status;

// readActiveValue / resolveProvider / createClient are injection seams:
// the tests prove which endpoint and which key a selection reaches without a
// network call and without a database.
function createModelRouter({
    readActiveValue,
    resolveProvider = resolveProviderOrPlaceholder,
    createClient = (cfg) => new OpenAI({ apiKey: cfg.apiKey, baseURL: cfg.baseUrl, maxRetries: sdkRetries() }),
    cacheTtlMs = 60_000,
    now = () => Date.now(),
    env = process.env,
    aiGate = demoAiGate,
}) {
    // The selection is cached for 60s so a per-call DB read does not sit in front
    // of every interview turn; the clients are cached because building one per
    // call throws away the provider's keep-alive pool.
    let selection = null;
    let selectionAt = 0;
    const connections = new Map();

    const getSelection = async () => {
        if (selection && now() - selectionAt < cacheTtlMs) return selection;
        try {
            const parsed = parseModelSelection(await readActiveValue());
            // A stored pick that Groq decommissioned, or that needs an enterprise plan,
            // is not reachable: every interview call would 400 until an admin fixed the
            // AI Usage screen. Falling back to the default keeps the interview stack
            // working, and the warning makes the drift visible. This only re-checks when
            // the 60s cache expires, so it warns at most once per cache period, not per call.
            if (isModelAvailable(parsed.provider, parsed.model, env)) {
                selection = parsed;
            } else {
                console.warn(`[groq] stored model "${parsed.provider}:${parsed.model}" is not available; falling back to ${DEFAULT_PROVIDER}:${DEFAULT_MODEL}`);
                selection = { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL };
            }
        } catch {
            selection = { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL };
        }
        selectionAt = now();
        return selection;
    };

    const connectionFor = (provider) => {
        const key = String(provider || DEFAULT_PROVIDER).toLowerCase();
        if (!connections.has(key)) {
            const config = resolveProvider(key);
            connections.set(key, { config, client: createClient(config) });
        }
        return connections.get(key);
    };

    const chatCompletion = async ({ messages, temperature, wantsJson = false }) => {
        const { provider, model } = await getSelection();
        aiGate.assertEnabled(provider);
        const { config, client: providerClient } = connectionFor(provider);
        const quirks = getModelQuirks(provider, model);

        const params = {
            model,
            messages,
            temperature: quirks.fixedTemperature !== undefined ? quirks.fixedTemperature : temperature,
        };
        // Both of these are read off the shared registry and omitted entirely when
        // it does not declare them (Groq declares neither): a field a provider does
        // not recognise is a 400 on the whole request, not a degraded answer.
        if (config.defaultMaxTokens) params.max_tokens = config.defaultMaxTokens;
        if (wantsJson && config.supportsJsonMode) params.response_format = { type: 'json_object' };

        const completion = await aiGate.run(
            { provider, model, promptChars: JSON.stringify(messages).length, maxTokens: params.max_tokens, keepOnError: mayBeBilled },
            () => providerClient.chat.completions.create(params),
        );
        return { completion, provider, model };
    };

    return {
        getSelection,
        getActiveModel: async () => (await getSelection()).model,
        invalidate: () => { selection = null; },
        clientFor: (provider) => connectionFor(provider).client,
        chatCompletion,
    };
}

const router = createModelRouter({
    readActiveValue: async () => {
        const cfg = await prisma.aIConfig.findUnique({ where: { key: 'primary_model' } });
        return cfg?.value || null;
    },
});

const groqClient = () => router.clientFor(DEFAULT_PROVIDER);

// Audio is billed by length, which is unknown before the call: ten minutes of
// speech is the ceiling an answer here can reach.
const runAudio = (model, fn) => demoAiGate.run({ provider: DEFAULT_PROVIDER, model, usd: 0.02, keepOnError: mayBeBilled }, fn);

// Invalidate cache when model is changed via API
const invalidateModelCache = () => router.invalidate();

// Log every LLM call to AILog. `provider` is last and optional for the
// five-argument callers in other services. When they omit it, the catalogue answers
// rather than Groq being assumed: those callers pair the active model id with a
// router client, so assuming Groq would log their DeepSeek spend as $0.
function createUsageLogger({ db, cost = estimateCostUsd, env = process.env, allowInTest = false }) {
    if (env.NODE_ENV === 'test' && !allowInTest) {
        // The unit suite runs with NODE_ENV=test and must never write real
        // usage rows to whatever database server/.env points at — a fake db
        // that asserts on rows passes allowInTest to opt back in.
        return async () => {};
    }
    return async (feature, model, usage, durationMs, metadata = {}, provider = providerForModel(model)) => {
        try {
            const estimatedCostUsd = cost(provider, model, usage);
            await db.aILog.create({
                data: {
                    feature,
                    model,
                    // Rows written before AILog had a provider column carry the provider only
                    // in the metadata blob, so it is kept there too and both kinds of row can
                    // be read the same way.
                    provider,
                    promptTokens:     usage?.prompt_tokens     || 0,
                    completionTokens: usage?.completion_tokens || 0,
                    totalTokens:      usage?.total_tokens      || 0,
                    // The same reader services/ai/pricing.js's costFor uses. A separate
                    // computation here could make a cache hit and a cache miss look identical.
                    cachedTokens: cachedTokensOf(usage),
                    estimatedCostUsd,
                    // The one conversion (utils/money.js), the same rate costFor uses, never a
                    // second, independently-set rate. Rupees are what the app shows.
                    estimatedCostInr: toInr(estimatedCostUsd),
                    durationMs,
                    metadata: JSON.stringify({ ...metadata, provider }),
                },
            });
        } catch (err) {
            console.error('[AILog] Failed to log usage:', err.message);
        }
    };
}

const logUsage = createUsageLogger({ db: prisma });

// Whisper returns these for silence / pure background noise — not real speech
const WHISPER_SILENCE_ARTIFACTS = /^\s*(\[.*?\]|<.*?>|\.{1,3}|\(.*?\))\s*$/i;

// ── Transcribe audio (direct — no ffmpeg, sends file as-is to Groq) ──────────
// Groq Whisper supports webm/opus/mp4/m4a/ogg natively, no conversion needed.
// options.feature  — label for AI log (e.g. 'mic_check', 'video_round')
// options.metadata — extra fields stored in AI log (e.g. { round: 2 })
const transcribeRaw = async (filePath, options = {}) => {
    const t0 = Date.now();
    try {
        const params = {
            file:            fs.createReadStream(filePath),
            model:           'whisper-large-v3',
            response_format: 'verbose_json', // gives us actual audio duration for accurate cost
            language:        'en',
            temperature:     0,
        };
        if (options.prompt) params.prompt = options.prompt;

        // Fixed Groq-hosted Whisper model — not the admin's active selection, so
        // this stays on Groq whatever the interview stack is pointed at.
        const result = await runAudio(params.model, () => groqClient().audio.transcriptions.create(params));
        const text       = (result?.text || '').trim();
        const durationSec = result?.duration || 0;

        // Groq Whisper bills per hour of audio (config/modelPrices.json's
        // `perHourUsd`, read by estimateCostUsd via usage.durationSec) — not per
        // token. tokenEquiv is kept only so this row's promptTokens/totalTokens
        // columns show a comparable count on the usage screen; it plays no part
        // in the cost, which is computed straight from the real audio length.
        const tokenEquiv = Math.ceil((durationSec / 3600) * 1_000_000);
        const durationMs = Date.now() - t0;

        logUsage(
            options.feature || 'transcription',
            'whisper-large-v3',
            { prompt_tokens: tokenEquiv, completion_tokens: 0, total_tokens: tokenEquiv, durationSec },
            durationMs,
            { durationSec: parseFloat(durationSec.toFixed(2)), ...(options.metadata || {}) }
        );

        console.log(`[Groq] transcribeRaw (${durationSec.toFixed(1)}s audio, ${durationMs}ms): "${text.substring(0, 80)}"`);
        return text;
    } catch (error) {
        console.error('[Groq] transcribeRaw error:', error?.message || error);
        return null;
    }
};

// ── Chat response (interview turns) ──────────────────────────────────────────
const generateChatResponse = async (jobRole, resumeText, chatHistory, userMessage, aiMessageCount = 0, context = {}) => {
    const t0 = Date.now();
    try {
        const historyMessages = chatHistory.map(msg => ({
            role: msg.sender === 'ai' ? 'assistant' : 'user',
            content: msg.text
        }));

        const currentQ = aiMessageCount + 1;
        const stage = context.stage || (currentQ > 3 ? 'projects' : 'technical');
        const totalQs = context.totalQuestions || 10;
        let focusInstruction = "";
        let difficulty = "intermediate";
        if (currentQ === 1) {
            focusInstruction = 'Ask a single introduction question about the candidate and their background.';
            difficulty = "intro";
        } else if (stage === 'technical') {
            focusInstruction = `Ask a ${difficulty} TECHNICAL question comparing the candidate's Resume Skills vs the Job Requirements.`;
            difficulty = currentQ <= 3 ? "basic" : "intermediate";
        } else {
            focusInstruction = `Ask a PROJECT-based question that ties a specific claim from the Resume Slice to a requirement or responsibility named in the Job Description Context — test whether that project evidence actually satisfies what this role needs, not just what the candidate built.`;
            difficulty = "advanced";
        }

        const techStackLine = context.techStack?.length
            ? `Required Tech Stack: ${context.techStack.join(', ')}` : 'Required Tech Stack: Not specified';
        const experienceLine = context.experienceYears
            ? `Target Experience: ${context.experienceYears}+ years` : 'Target Experience: Not specified';
        const jdLine = context.jobDescription
            ? `Job Description Context: ${String(context.jobDescription).slice(0, 1500)}` : 'Job Description Context: Not provided';
        let hrGuideLine = '';
        if (context.sampleQuestions?.length) {
            const questions = context.sampleQuestions;
            const turnIdx = Math.max(0, aiMessageCount - 1);
            if (turnIdx < questions.length) {
                // Questions may be plain strings or {question, category} objects — extract text
                const focusText = typeof questions[turnIdx] === 'object' ? questions[turnIdx].question : questions[turnIdx];
                const half = Math.ceil(questions.length / 2);
                const phase = turnIdx < half ? 'Personal / Professional' : 'Technical';
                hrGuideLine = `\nASSIGNED QUESTION THEME — Turn ${turnIdx + 1} of ${questions.length} | Phase: ${phase}:\n"${focusText}"\nInstruction: Remodel this theme into a natural, context-aware question based on the candidate's resume and the conversation so far. Do NOT copy it verbatim. This theme must be covered this turn.`;
            }
            // When turnIdx >= questions.length, all assigned questions are exhausted.
            // AI generates freely based on role, resume, and conversation context.
        }

        const systemInstruction = `You are a strict, professional technical interviewer conducting a formal assessment.\nRole: ${jobRole}\n\nREQUIREMENTS:\n${techStackLine}\n${experienceLine}\n${jdLine}\n\nRETRIEVED RESUME CONTEXT (${stage.toUpperCase()} Phase):\n${context.retrievedContext || "No specific context retrieved."}\n${hrGuideLine}\n\nInterview constraints:\n- Total Questions: ${totalQs}. Current Question: #${currentQ}.\n- Phase: ${stage.toUpperCase()}.\n- Goal: Ask fair, direct questions using the uploaded question themes first, then the job description, resume evidence, and expected experience.\n- Keep the difficulty appropriate to the target experience.\n- Ask exactly ONE question per turn.\n- Be concise and professional. No small talk, no pleasantries, no encouragement.\n- Ignore phrases like "please", "thank you", or casual remarks — respond only with the next interview question.\n- Do not compliment the candidate's answers. Do not say "Great answer" or similar.\n- End with a question mark.\n\nTask: ${focusInstruction}`;

        const messages = [
            { role: 'system', content: systemInstruction },
            ...historyMessages,
            { role: 'user', content: userMessage }
        ];

        const { completion, provider, model } = await router.chatCompletion({ messages, temperature: 0.4 });
        logUsage('interview_chat', model, completion.usage, Date.now() - t0, { jobRole }, provider);
        return completion.choices[0].message.content;
    } catch (error) {
        if (isDemoError(error)) throw error;
        console.error("Groq Chat Error:", error);
        return "I am having trouble connecting to the server. Please check your connection.";
    }
};

// ── Generate video topics ─────────────────────────────────────────────────────
const generateTopics = async (jobRole, resumeText, context = {}) => {
    const t0 = Date.now();
    try {
        const techStackLine = context.techStack?.length
            ? `Required Tech Stack: ${context.techStack.join(', ')}` : 'Required Tech Stack: Not specified';
        const experienceLine = context.experienceYears
            ? `Target Experience: ${context.experienceYears}+ years` : 'Target Experience: Not specified';
        const jdLine = context.jobDescription
            ? `Job Description Context: ${String(context.jobDescription).slice(0, 1500)}` : 'Job Description Context: Not provided';

        if (context.sampleQuestions?.length) {
            const slots = context.sampleQuestions;
            const fallbacks = [
                "Describe a challenging project you built.",
                "What is your approach to debugging complex issues?",
                "How do you stay updated with new technologies?",
                "Explain a technical concept you are proud of mastering.",
                "What does good teamwork look like to you?"
            ];
            // Stored question slots may be strings or structured objects.
            // Never let JavaScript coerce an object into "[object Object]".
            const result = slots
                .map(slot => typeof slot === 'object' && slot !== null
                    ? String(slot.question ?? slot.text ?? slot.prompt ?? slot.label ?? slot.title ?? '').trim()
                    : String(slot ?? '').trim())
                .filter(Boolean);
            for (let i = result.length; i < 5; i++) result.push(fallbacks[i] || fallbacks[0]);
            return result.slice(0, 5);
        }

        const prompt = `Generate 5 very simple, one-line technical interview questions for a video response.\nRole: ${jobRole}\n${techStackLine}\n${experienceLine}\n${jdLine}\nResume Context: ${resumeText.substring(0, 500)}...\n\nConstraint:\n- Questions must be extremely short (10-15 words max).\n- Focus on basic definitions or personal experience.\n- Output strictly as a JSON array of strings. Example: ["Topic 1", "Topic 2"]\n- Do not include markdown formatting.`;

        // No JSON mode here: this prompt asks for a JSON ARRAY and the caller
        // returns it as one. response_format json_object is specified to produce an
        // object, so turning it on would change the shape every caller parses.
        const { completion, provider, model } = await router.chatCompletion({
            messages: [
                { role: 'system', content: "You are a helpful assistant that outputs only JSON. Keep questions very short." },
                { role: 'user', content: prompt }
            ],
            temperature: 0.7,
        });
        logUsage('topics_gen', model, completion.usage, Date.now() - t0, { jobRole }, provider);
        let text = completion.choices[0].message.content;
        return JSON.parse(text.replace(/```json|```/g, '').trim());
    } catch (error) {
        if (isDemoError(error)) throw error;
        console.error("Groq Topics Error:", error);
        return [
            `Describe a project you worked on.`,
            "What is your favorite programming language?",
            "How do you handle bugs?",
            "What tech do you want to learn?",
            "Explain a simple concept in your field."
        ];
    }
};

// ── Analyse a single video answer ─────────────────────────────────────────────
// score is null when nobody assessed the answer; the report leaves it out of every average.
const analyzeSingleVideoAnswer = async (jobRole, round, idx) => {
    // Asked about an empty answer, the model would mark the candidate down for our failure.
    if (round.transcriptionFailed && !round.transcript) {
        return { score: null, feedback: 'This answer could not be transcribed, so it was not assessed. Please watch the recording.' };
    }
    const t0 = Date.now();
    try {
        const questionText = typeof round.question === 'object' && round.question !== null
            ? String(round.question.question ?? round.question.text ?? round.question.prompt ?? round.question.label ?? round.question.title ?? '').trim()
            : String(round.question ?? '').trim();
        console.log(`[Report] Analyzing Round ${idx + 1}: "${questionText.substring(0, 30)}..." | Answer Length: ${round.transcript ? round.transcript.length : 0}`);
        const prompt = `Evaluate this specific video interview answer.\nRole: ${jobRole}\nRound: ${idx + 1}\n\nQuestion: "${questionText}"\nCandidate Answer: "${round.transcript || "(No audio provided)"}"\n\nTask:\n1. Rate the quality of the answer (0-100) based on relevance, clarity, and depth.\n2. Provide specific feedback on THIS answer only. Don't be generic.\n\nOutput strictly as JSON:\n{\n    "score": <number>,\n    "feedback": "<string: specific critique>"\n}`;
        const { completion, provider, model } = await router.chatCompletion({
            messages: [
                { role: 'system', content: "You are a critical technical interviewer. Output JSON only." },
                { role: 'user', content: prompt }
            ],
            temperature: 0.5,
            // A single JSON object is parsed out of this reply, so where the
            // provider honours JSON mode it removes the "model wrapped its JSON in
            // prose" failure class instead of leaving it to the fence-stripping.
            wantsJson: true,
        });
        logUsage('video_analysis', model, completion.usage, Date.now() - t0, { jobRole, roundIdx: idx }, provider);
        const text = completion.choices[0].message.content.replace(/```json|```/g, '').trim();
        const parsed = JSON.parse(text);
        console.log(`[Report] Round ${idx + 1} Result: Score=${parsed.score}`);
        return parsed;
    } catch (error) {
        console.error(`Error analyzing round ${idx + 1}:`, error.message);
        return { score: null, feedback: "This answer was not assessed because of a technical error. Please watch the recording." };
    }
};

// A score the model gave, or null when there is none.
const scoreOrNull = (value) => (value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));

const roundedAverage = (scores) => {
    const given = scores.filter(score => score !== null);
    return given.length ? Math.round(given.reduce((sum, score) => sum + score, 0) / given.length) : null;
};

// ── Generate final report ─────────────────────────────────────────────────────
const generateReport = async (jobRole, chatTranscript, videoRounds, options = {}) => {
    const t0 = Date.now();
    try {
        const transcriptText = chatTranscript.map(msg =>
            `${msg.sender === 'ai' ? 'Interviewer' : 'Candidate'}: ${msg.text}`
        ).join('\n');
        const safeVideoRounds = (Array.isArray(videoRounds) ? videoRounds : []).map(round => ({
            ...round,
            question: typeof round?.question === 'object' && round.question !== null
                ? String(round.question.question ?? round.question.text ?? round.question.prompt ?? round.question.label ?? round.question.title ?? '').trim()
                : String(round?.question ?? '').trim()
        }));
        console.log(`[Report] Starting report generation for ${safeVideoRounds.length} video rounds.`);

        const videoAnalysisPromises = safeVideoRounds.map((round, idx) => analyzeSingleVideoAnswer(jobRole, round, idx));
        const videoResults = await Promise.all(videoAnalysisPromises);
        const detailedVideoRounds = safeVideoRounds.map((round, idx) => ({
            round: idx + 1, question: round.question, answer: round.transcript || "",
            score: scoreOrNull(videoResults[idx]?.score), feedback: videoResults[idx]?.feedback || "No feedback."
        }));

        console.log("[Report] Intermediate Detailed Rounds:", JSON.stringify(detailedVideoRounds, null, 2));

        const analyzedRoundsText = detailedVideoRounds.map(r =>
            `Round ${r.round} Q: ${r.question}\n   Score: ${r.score ?? 'not assessed'}\n   Feedback: ${r.feedback}`
        ).join('\n\n');

        const includeChatScore = options?.includeChatScore !== false;
        const mcqResults = options?.mcqResults || null;
        const mcqScore = options?.mcqScore ?? null;
        const hrQuestionsText = options?.hrQuestions?.length
            ? `\nHR Assigned Interview Questions:\n${options.hrQuestions.map((q, i) => `${i + 1}. ${q && typeof q === 'object' ? q.question : q}`).join('\n')}` : '';
        const mcqText = mcqResults && mcqResults.length > 0
            ? `\nMCQ Round Results (${mcqResults.filter(r => r.isCorrect).length}/${mcqResults.length} correct — score: ${mcqScore}/100):\n` +
              mcqResults.map((r, i) => `Q${i + 1}: ${r.question}\n  Selected: ${r.selectedOption ?? 'unanswered'} | Correct: ${r.correctOption} | ${r.isCorrect ? '✓' : '✗'}`).join('\n')
            : '';

        const summaryPrompt = `Finalize the interview report.\nRole: ${jobRole}\n${hrQuestionsText}\n${mcqText}\n\n${includeChatScore ? `Chat Transcript:\n${transcriptText}` : '(Chat round was not included in this interview.)'}\n\n${detailedVideoRounds.length > 0 ? `Video Round Analysis (Already Scored):\n${analyzedRoundsText}` : '(Video round was not included in this interview.)'}\n\nTask:\n1. ${mcqText ? 'Consider the MCQ performance as part of the overall assessment.' : ''}\n2. ${includeChatScore ? 'Provide a Chat Interview score (0-100) based on the chat transcript.' : 'Set chat_score to null.'}\n3. Write a concise summary of the candidate's overall performance across all completed rounds.\n4. List key strengths and areas for improvement.\n${hrQuestionsText ? '5. Note whether each HR question was covered. Include as "hr_coverage".' : ''}\n\nOutput strictly as valid JSON:\n{\n    "chat_score": ${includeChatScore ? '<number>' : 'null'},\n    "summary": "<string>",\n    "strengths": ["<string>"],\n    "areas_for_improvement": ["<string>"]${hrQuestionsText ? ',\n    "hr_coverage": [{"question": "<string>", "covered": <boolean>, "note": "<string>"}]' : ''}\n}`;

        const { completion, provider, model } = await router.chatCompletion({
            messages: [
                { role: 'system', content: "You are a lead hiring manager. Output JSON only." },
                { role: 'user', content: summaryPrompt }
            ],
            temperature: 0.7,
            wantsJson: true,
        });
        logUsage('report_gen', model, completion.usage, Date.now() - t0, { jobRole }, provider);

        let text = completion.choices[0].message.content;
        const summaryData = JSON.parse(text.replace(/```json|```/g, '').trim());
        const chatScore = includeChatScore ? scoreOrNull(summaryData.chat_score) : null;
        const videoAverage = roundedAverage(detailedVideoRounds.map(round => round.score));
        const overallScore = roundedAverage([mcqScore, chatScore, videoAverage]);
        return {
            ...summaryData, score: overallScore, mcq_score: mcqScore, chat_score: chatScore,
            video_average_score: videoAverage, video_round_ratings: detailedVideoRounds
        };
    } catch (error) {
        console.error("Groq Report Error:", error);
        return failedReport();
    }
};

// What generateReport returns when the model call fails: no score and no assessment.
// GET /report keeps a failed report until the viewer asks for a retry (?retry=1), so
// a placeholder score would count as a real result in the dashboard averages. The
// summary keeps its "AI analysis failed." prefix, which is how interviewController
// recognises failed reports stored without generation_failed.
function failedReport() {
    return {
        score: null,
        summary: "AI analysis failed. The report could not be generated; retry to score this interview.",
        strengths: [], areas_for_improvement: [], video_round_ratings: [],
        generation_failed: true,
    };
}

// ── Generate next video question ──────────────────────────────────────────────
const generateNextVideoQuestion = async (jobRole, previousQuestion, previousTranscript, roundNumber, context = {}) => {
    const t0 = Date.now();
    try {
        const techStackLine = context.techStack?.length ? `Tech Stack: ${context.techStack.join(', ')} ` : '';
        const jdLine = context.jobDescription ? `Job Description Context: ${String(context.jobDescription).slice(0, 1200)}` : '';
        const slotLine = context.slotHint
            ? `\nHR ASSIGNED THEME FOR THIS QUESTION: "${context.slotHint}"\nInstruction: Base your question on this theme. Adapt it naturally given the candidate's previous answer — do NOT copy it verbatim.` : '';

        const systemPrompt = `You are a strict, professional technical interviewer for a ${jobRole} position.\n${techStackLine}\n${jdLine}\n\nCurrent Status: Round ${roundNumber} of 5.\nPrevious Question: "${previousQuestion}"\nCandidate Answer: "${previousTranscript}"\n${slotLine}\n\nTask: Generate the NEXT single interview question.\n- If an HR theme is provided above, explore that theme.\n- Otherwise, follow up directly on the candidate's previous answer.\n- Be formal and direct. No encouragement, no praise, no casual tone.\n- The question must be concise (1 sentence).\n- No markdown. Just the question text.`;

        const { completion, provider, model } = await router.chatCompletion({
            messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: "Generate the next question." }
            ],
            temperature: 0.7,
        });
        logUsage('video_question', model, completion.usage, Date.now() - t0, { jobRole, roundNumber }, provider);
        return completion.choices[0].message.content.trim();
    } catch (error) {
        console.error("Groq Video Question Error:", error);
        return "Describe a challenging technical problem you have solved recently.";
    }
};

// ── Text-to-speech ────────────────────────────────────────────────────────────
const generateAudio = async (text) => {
    const t0 = Date.now();
    const TTS_MODEL = 'canopylabs/orpheus-v1-english';
    try {
        console.log(`[Groq] Generating Audio for: "${text.substring(0, 50)}..."`);
        // Fixed Groq-hosted TTS model — not the active selection.
        const wav = await runAudio(TTS_MODEL, () => groqClient().audio.speech.create({
            model: TTS_MODEL,
            voice: "autumn",
            response_format: "wav",
            input: text,
        }));
        const buffer = Buffer.from(await wav.arrayBuffer());
        const base64 = buffer.toString('base64');
        const dataUri = `data:audio/wav;base64,${base64}`;
        // TTS has no token usage response — estimate from character count
        const charCount = text.length;
        logUsage('tts_gen', TTS_MODEL, { prompt_tokens: charCount, completion_tokens: 0, total_tokens: charCount }, Date.now() - t0);
        console.log(`[Groq] Generated Audio Data URI (length: ${dataUri.length})`);
        return dataUri;
    } catch (error) {
        console.error("Groq TTS Error:", error);
        return null;
    }
};

// ── MCQ generation ────────────────────────────────────────────────────────────
const generateMcqQuestions = async (jobRole, jdText, count = 10, options = {}) => {
    const t0 = Date.now();
    try {
        const referenceQuestions = Array.isArray(options.referenceQuestions) ? options.referenceQuestions.filter(Boolean) : [];
        const resumeText = options.resumeText ? String(options.resumeText).slice(0, 1200) : '';
        const referenceBlock = referenceQuestions.length
            ? `\nInterview question references selected by the job creator:\n${referenceQuestions.map((q, i) => `${i + 1}. ${q}`).join('\n')}` : '';
        const resumeBlock = resumeText ? `\nCandidate resume context:\n${resumeText}` : '';
        const yesNoCount = count >= 5 ? Math.min(2, Math.max(1, Math.floor(count / 4))) : (count >= 3 ? 1 : 0);
        const standardMcqCount = Math.max(0, count - yesNoCount);
        const prompt = `Generate ${count} candidate-specific technical multiple-choice questions (MCQs) for the role of ${jobRole}.\nJob/JD context: ${jdText.substring(0, 2000)}\n${referenceBlock}\n${resumeBlock}\n\nQuestion mix:\n- Generate exactly ${standardMcqCount} normal technical MCQs with four distinct options.\n- Generate exactly ${yesNoCount} short Yes/No validation questions with options exactly ["Yes", "No"].\n\nRequirements for each question:\n1. Clear, concise technical or experience-validation question.\n2. Normal MCQs have four distinct options; Yes/No questions have exactly two options.\n3. Exactly one correct option (0-indexed).\n4. Base questions on the JD, the interview question references, and candidate resume context.\n5. Do not copy reference questions verbatim; convert them into fair MCQs.\n6. Use "type": "yes_no" for Yes/No questions and "type": "mcq" for normal questions.\n\nOutput format: Strictly a JSON array of objects.\nExample:\n[\n    {\n        "question": "What is the complexity of binary search?",\n        "options": ["O(n)", "O(log n)", "O(n^2)", "O(1)"],\n        "correctOption": 1,\n        "type": "mcq"\n    }\n]\nDo not include any text before or after the JSON.`;

        // Array reply — no JSON mode, same reason as generateTopics.
        const { completion, provider, model } = await router.chatCompletion({
            messages: [
                { role: 'system', content: "You are a senior technical interviewer. You output only valid JSON." },
                { role: 'user', content: prompt }
            ],
            temperature: 0.7,
        });
        logUsage('mcq_gen', model, completion.usage, Date.now() - t0, { jobRole, count }, provider);
        let text = completion.choices[0].message.content;
        return shuffleOptions(JSON.parse(text.replace(/```json|```/g, '').trim()));
    } catch (error) {
        if (isDemoError(error)) throw error;
        console.error("Groq MCQ Generation Error:", error);
        return [];
    }
};

// ── JD parsing ──────────────────────────────────────────────────────────────
// The JD parsing call lives in jdParserService.js, which builds its own
// createModelRouter instance rather than sharing this module's model cache.

module.exports = {
    analyzeSingleVideoAnswer,    // exported for its test
    generateChatResponse,
    generateTopics,
    generateReport,
    failedReport,
    transcribeRaw,
    generateNextVideoQuestion,
    generateAudio,
    generateMcqQuestions,
    invalidateModelCache,
    logUsage,                    // exported so other services can log their own calls
    // The config layer the admin screen talks to, and the seams its tests use.
    INTERVIEW_MODELS,
    DEFAULT_PROVIDER,
    DEFAULT_MODEL,
    DEFAULT_MODEL_ID: formatModelSelection(DEFAULT_PROVIDER, DEFAULT_MODEL),
    isModelAvailable,
    providerForModel,
    modelPricing,
    estimateCostUsd,
    parseModelSelection,
    formatModelSelection,
    createModelRouter,
    createUsageLogger,
};
