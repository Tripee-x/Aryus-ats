/**
 * The one gate every model call passes in the demo.
 *
 * It sits at the seams below which there is only the network: the gateway's HTTP
 * client (services/ai/gateway.js), the interview router and audio client
 * (services/groq.js), embeddings (services/ragService.js) and the balance check.
 * Outside the demo it is a plain pass-through.
 *
 * BUDGET. DEMO_AI_DAILY_BUDGET_USD is per UTC day. Before each call the most it
 * could cost is written as a 'reserved' AiUsageLog row, inside a transaction that
 * holds an advisory lock while it adds up the day, so two calls (or two
 * instances) cannot both take the last cents. The row is removed once the
 * call's own usage row has had time to land; if the process dies first it stays
 * and counts as spent, which errs on the safe side.
 *
 * A call with no known price is counted at UNPRICED_CALL_USD, never as free.
 */
'use strict';

const { isDemoMode, DemoError } = require('./config');
const { resolveProviderConfig } = require('../ai/providers');
const { priceFor } = require('../ai/pricing');
const { aiShare: sharedAiShare } = require('./visitorLimits');

const RESERVED = 'reserved';
const UNPRICED_CALL_USD = 0.02;
const MIN_RESERVE_USD = 0.0005;
// How long a finished call's reservation outlives it: the usage loggers write
// without being awaited.
const RELEASE_DELAY_MS = 5000;
const LOCK_KEY = 748201;
const OTHER_PROVIDER = 'This feature uses an AI service that is not set up in this demo. Scoring a resume does work here.';

const budgetUsd = (env) => {
    const n = Number(env.DEMO_AI_DAILY_BUDGET_USD);
    return Number.isFinite(n) && n > 0 ? n : 0;
};

const hasKey = (provider, env) => {
    try {
        const { apiKey } = resolveProviderConfig(provider, env);
        return Boolean(apiKey) && !/^your[_-]/i.test(apiKey);
    } catch {
        return false;
    }
};

const startOfUtcDay = (at) => new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));

/** The most a token-priced call can cost. Characters / 2 over-states the prompt on purpose. */
function maxCostUsd({ provider, model, promptChars = 0, maxTokens = 8000, at }) {
    const price = priceFor(provider, model, at);
    if (price.unpriced) return UNPRICED_CALL_USD;
    return ((promptChars / 2) * price.input + maxTokens * price.output) / 1_000_000;
}

function createAiGate({
    env = process.env, getPrisma, aiShare = sharedAiShare, now = () => new Date(), releaseDelayMs = RELEASE_DELAY_MS,
    schedule = (fn, ms) => { const t = setTimeout(fn, ms); if (t.unref) t.unref(); },
} = {}) {
    async function spentToday(db) {
        const since = startOfUtcDay(now());
        const createdAt = { gte: since };
        const [usage, usageUnknown, legacy, legacyUnknown] = await Promise.all([
            db.aiUsageLog.aggregate({ _sum: { estimatedCostUsd: true }, where: { createdAt } }),
            // A timed-out or dropped call reports no tokens, but may well be billed.
            db.aiUsageLog.count({ where: { createdAt, OR: [{ unpriced: true }, { outcome: { in: ['timeout', 'network_error'] } }] } }),
            db.aILog.aggregate({ _sum: { estimatedCostUsd: true }, where: { createdAt } }),
            // AILog has no "unpriced" flag: tokens used at zero cost is how one looks.
            db.aILog.count({ where: { createdAt, estimatedCostUsd: { lte: 0 }, totalTokens: { gt: 0 } } }),
        ]);
        return (usage._sum.estimatedCostUsd || 0) + (legacy._sum.estimatedCostUsd || 0)
            + (usageUnknown + legacyUnknown) * UNPRICED_CALL_USD;
    }

    /** Refuses when AI is off. Costs no query. */
    function assertEnabled(provider = 'deepseek') {
        if (!isDemoMode(env)) return;
        if (!budgetUsd(env)) throw new DemoError('DEMO_AI_DISABLED');
        if (hasKey(provider, env)) return;
        // The demo may hold a key for scoring only; then live AI is not off as a whole.
        throw new DemoError('DEMO_AI_DISABLED', hasKey('deepseek', env) ? OTHER_PROVIDER : undefined);
    }

    /** For a route about to start or queue AI work: refuses when AI is off or today's budget is gone. */
    async function assertAvailable(provider = 'deepseek') {
        if (!isDemoMode(env)) return;
        assertEnabled(provider);
        if (await spentToday(getPrisma()) + MIN_RESERVE_USD > budgetUsd(env)) throw new DemoError('DEMO_AI_BUDGET_REACHED');
    }

    async function reserve({ provider, model, usd }) {
        const amount = Math.max(MIN_RESERVE_USD, usd);
        return getPrisma().$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_KEY}::bigint)`;
            if (await spentToday(tx) + amount > budgetUsd(env)) throw new DemoError('DEMO_AI_BUDGET_REACHED');
            const row = await tx.aiUsageLog.create({
                data: { feature: 'demo_reservation', provider, model: String(model || 'unknown'), estimatedCostUsd: amount, outcome: RESERVED },
                select: { id: true },
            });
            return row.id;
        }, { maxWait: 15000, timeout: 15000 });
    }

    function release(id) {
        schedule(() => getPrisma().aiUsageLog.deleteMany({ where: { id, outcome: RESERVED } })
            .catch((err) => console.error('[demo] could not release an AI reservation:', err && err.message)), releaseDelayMs);
    }

    /**
     * Runs one provider call.
     * @param {object}  call
     * @param {number}  [call.usd]   a flat ceiling, for calls not priced per token
     * @param {boolean} [call.keep]  leave the reservation as the record of the
     *                               spend, for a call nothing else logs
     * @param {Function} [call.keepOnError]  (err) => true when a failed call may still be billed
     *                               and nothing else logs it
     */
    async function run({ provider, model, promptChars, maxTokens, usd, keep = false, keepOnError = () => false }, fn) {
        if (!isDemoMode(env)) return fn();
        assertEnabled(provider);
        // Before the reservation: a visitor without a share left must not take from the day's budget.
        const undoClaim = aiShare.claimForModelCall();
        const id = await reserve({ provider, model, usd: usd ?? maxCostUsd({ provider, model, promptChars, maxTokens, at: now() }) })
            .catch((err) => { undoClaim(); throw err; });
        let kept = keep;
        aiShare.noteModelCall();
        try {
            return await fn();
        } catch (err) {
            kept = keep || keepOnError(err);
            throw err;
        } finally {
            if (!kept) release(id);
        }
    }

    return { run, assertEnabled, assertAvailable, spentToday, isLive: () => { try { assertEnabled(); return isDemoMode(env); } catch { return false; } } };
}

// Lazily bound: utils/prismaClient reads DATABASE_URL when it loads.
const aiGate = createAiGate({ getPrisma: () => require('../../utils/prismaClient') });

module.exports = { createAiGate, aiGate, maxCostUsd, UNPRICED_CALL_USD, RESERVED };
