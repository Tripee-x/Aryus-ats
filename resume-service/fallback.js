const { extract } = require('./extraction');

// Groq first, then DeepSeek, then OpenAI. Providers without a key are skipped.
function createResumeExtractor({ groq, deepseek, openai, now = Date.now,
    report = event => console.log(JSON.stringify(event)) }) {
    const chain = [groq, deepseek, openai].filter(provider => provider?.client);
    const unavailableUntil = new Map();
    return async text => {
        const ready = chain.filter(provider => now() >= (unavailableUntil.get(provider) || 0));
        // When every provider is cooling down, still try the last one rather than fail without a call.
        const attempts = ready.length ? ready : chain.slice(-1);
        for (const [index, provider] of attempts.entries()) {
            if (index === attempts.length - 1) return extract(text, provider);
            try { return await extract(text, provider); }
            catch (error) {
                // Invalid extraction output keeps its existing validation/retry behavior.
                const unavailable = /_REQUEST_FAILED$/.test(error.code || '') &&
                    (error.retryable || [401, 402, 403, 404].includes(error.status));
                if (!unavailable) throw error;
                const cooldownMs = Math.max(60000, error.retryAfterMs || 0);
                unavailableUntil.set(provider, Math.max(unavailableUntil.get(provider) || 0, now() + cooldownMs));
                report({ event: 'extraction_fallback', from: provider.name.toLowerCase(),
                    to: attempts[index + 1].name.toLowerCase(), status: error.status || null, errorCode: error.code, cooldownMs });
            }
        }
        throw new Error('NO_EXTRACTION_PROVIDER');
    };
}

module.exports = { createResumeExtractor };
