const OpenAI = require('openai');
// Same provider keys and extraction/embedding models; no application DB/config tables needed.
const groq = {
    name: 'GROQ',
    maxRetries: 0,
    client: process.env.GROQ_API_KEY ? new OpenAI({ apiKey: process.env.GROQ_API_KEY, baseURL: 'https://api.groq.com/openai/v1' }) : null,
    getActiveModel: async () => process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
    logUsage: async (feature, model, usage, durationMs) => {
        console.log(JSON.stringify({ event: 'provider_usage', feature, model, durationMs,
            promptTokens: usage?.prompt_tokens, completionTokens: usage?.completion_tokens }));
    },
};
// OpenAI-compatible chat API; used when Groq is unavailable, before OpenAI.
// DeepSeek lists only deepseek-flash and deepseek-v4-pro; any other id 400s
// every call (server/services/screening/modelPolicy.js, 28 Sep decision).
const deepseek = {
    name: 'DEEPSEEK',
    maxRetries: 0,
    client: process.env.DEEPSEEK_API_KEY ? new OpenAI({ apiKey: process.env.DEEPSEEK_API_KEY, baseURL: 'https://api.deepseek.com' }) : null,
    getActiveModel: async () => process.env.DEEPSEEK_MODEL || 'deepseek-flash',
    logUsage: groq.logUsage,
};
// RESUME_USE_OPENAI=false removes OpenAI entirely: no chat fallback and no embeddings (getEmbeddings is null).
const useOpenAI = process.env.RESUME_USE_OPENAI !== 'false' && Boolean(process.env.OPENAI_API_KEY);
const embeddingClient = useOpenAI ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY }) : null;
const openai = {
    name: 'OPENAI',
    client: embeddingClient,
    getActiveModel: async () => process.env.RESUME_OPENAI_MODEL || 'gpt-4.1-mini',
    logUsage: groq.logUsage,
};
const getEmbeddings = embeddingClient && (async (texts, options = {}) => {
    const response = await embeddingClient.embeddings.create({ model: 'text-embedding-3-small', input: texts }, options);
    return response.data.sort((a, b) => a.index - b.index).map(item => item.embedding);
});
module.exports = { groq, deepseek, openai, getEmbeddings };
