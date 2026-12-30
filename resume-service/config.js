const path = require('path');
function configFromEnv(env = process.env) {
    function number(name, fallback, min, max, integer = false) {
        const value = Number(env[name] ?? fallback);
        if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
            throw new Error(`Invalid ${name}: expected ${integer ? 'integer' : 'number'} between ${min} and ${max}`);
        }
        return value;
    }
    if (!env.RESUME_INPUT_DIR) throw new Error('RESUME_INPUT_DIR must identify the folder containing resumes');
    if (env.RESUME_RECURSIVE && !['true', 'false'].includes(env.RESUME_RECURSIVE)) throw new Error('RESUME_RECURSIVE must be true or false');
    if (env.RESUME_SYNC_NAUKRI && !['true', 'false'].includes(env.RESUME_SYNC_NAUKRI)) throw new Error('RESUME_SYNC_NAUKRI must be true or false');
    return {
        syncNaukri: env.RESUME_SYNC_NAUKRI === 'true',
        inputDir: path.resolve(env.RESUME_INPUT_DIR), recursive: env.RESUME_RECURSIVE === 'true',
        pollMs: number('RESUME_POLL_MS', 15000, 1000, 3600000, true),
        stableMs: number('RESUME_STABLE_MS', 3000, 1000, 60000, true),
        maxBytes: number('RESUME_MAX_BYTES', 10485760, 1024, 52428800, true),
        concurrency: number('RESUME_CONCURRENCY', 1, 1, 4, true),
        maxAttempts: number('RESUME_MAX_ATTEMPTS', 3, 1, 10, true),
        requestGapMs: number('RESUME_REQUEST_GAP_MS', 1000, 0, 60000, true),
        similarityThreshold: number('RESUME_SIMILARITY_THRESHOLD', 0.65, 0, 1),
        scoreThreshold: number('RESUME_SCORE_THRESHOLD', 0.60, 0, 1),
        dedupThreshold: number('RESUME_ROLE_DEDUP_THRESHOLD', 0.90, 0, 1),
    };
}
module.exports = { configFromEnv };
