
const {
    invalidateModelCache,
    INTERVIEW_MODELS,
    modelPricing,
    parseModelSelection,
    formatModelSelection,
    isModelAvailable,
    DEFAULT_MODEL_ID,
} = require('../services/groq');

const prisma = require('../utils/prismaClient');
const { toInr, rowInr } = require('../utils/money');
const { summariseUsage } = require('../services/ai/usageStats');
const { getServices } = require('../services/screeningBridge');

/**
 * Two AI spend ledgers, one screen.
 *
 * The interview features (chat, MCQ generation, video analysis, JD parse) log to AILog.
 * The screening engine logs to AiUsageLog, which carries what AILog has no columns for:
 * the prompt-cache split, the cache saving in INR at the rate that applied, per-job and
 * per-candidate attribution, and the call's outcome.
 *
 * Most of the spend is in the screening pipeline, so reporting AILog alone would hide
 * it. Both ledgers are merged here, tagged by engine, and pushed through the same
 * summariser.
 */
const ENGINE_LEGACY = 'legacy';
const ENGINE_ADVANCED = 'advanced';

// services/groq.js writes the provider into AILog's metadata blob. The interview stack
// can run on more than one provider, so hardcoding 'groq' here would put the wrong
// provider on rows people read costs off. A row with no provider recorded was Groq's.
const legacyMetadata = (raw) => {
    if (typeof raw !== 'string' || !raw) return {};
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
};

// The AILog cost already has the prompt-cache split applied where the provider bills one
// (services/groq.js prices through services/ai/pricing.js). The token split is not read
// here, so the cache saving stays zero rather than being filled with a guess. The rupee
// cost is the stored one, or the USD figure converted; rupees are what this screen shows,
// and estimatedCostUsd stays on the row as the audit column only.
const normaliseLegacyRow = (row) => ({
    id: row.id,
    engine: ENGINE_LEGACY,
    createdAt: row.createdAt,
    feature: row.feature,
    provider: legacyMetadata(row.metadata).provider || 'groq',
    model: row.model,
    durationMs: row.durationMs || 0,
    promptTokens: row.promptTokens || 0,
    cachedTokens: 0,
    completionTokens: row.completionTokens || 0,
    reasoningTokens: 0,
    totalTokens: row.totalTokens || 0,
    estimatedCostUsd: row.estimatedCostUsd || 0,
    estimatedCostInr: rowInr(row, { inr: 'estimatedCostInr', usd: 'estimatedCostUsd' }),
    cacheSavingsUsd: 0,
    cacheSavingsInr: 0,
    unpriced: false,
    outcome: 'ok',
    metadata: row.metadata || null,
});

// Rows written before cacheSavingsInr existed carry only the USD saving; it is converted at the row's own stored
// rate, so the screen never restates history.
const normaliseAdvancedRow = (row) => ({
    ...row,
    engine: ENGINE_ADVANCED,
    estimatedCostInr: rowInr(row, { inr: 'estimatedCostInr', usd: 'estimatedCostUsd' }),
    cacheSavingsInr: rowInr(row, { inr: 'cacheSavingsInr', usd: 'cacheSavingsUsd' }),
});

const emptyTotals = () => ({ calls: 0, tokens: 0, costInr: 0 });
const addTo = (totals, row) => {
    totals.calls += 1;
    totals.tokens += Number(row.totalTokens) || 0;
    totals.costInr += Number(row.estimatedCostInr) || 0;
    return totals;
};

// The models the interview stack can be pointed at, built from the catalogue in
// services/groq.js so the screen cannot offer a model the wiring cannot reach. Ids are
// "<provider>:<model>", because the list spans two providers and a bare id does not say
// which one. The rates come from one lookup that reads services/ai/pricing.js first, so
// no number on this screen is a second copy. `pricing` is the provider's published USD
// rate (a conversion input, kept for the tests that check it against the published
// table); the payload the screen gets carries `pricingInr`, rupees per 1M tokens, and
// not the USD one.
//
// The screening engine picks its own provider per call type in
// services/screening/modelPolicy.js and is not configured from this screen.
const pricingInrOf = (pricing) => ({
    input: toInr(pricing.input),
    output: toInr(pricing.output),
    cachedInput: toInr(pricing.cachedInput),
    unpriced: Boolean(pricing.unpriced),
});
const AVAILABLE_MODELS = INTERVIEW_MODELS.map((entry) => ({
    id: formatModelSelection(entry.provider, entry.model),
    provider: entry.provider,
    model: entry.model,
    name: entry.name,
    contextWindow: entry.contextWindow,
    pricing: modelPricing(entry.provider, entry.model),
    pricingInr: pricingInrOf(modelPricing(entry.provider, entry.model)),
    // Only present when the catalogue gates this model.
    ...(entry.access ? { access: entry.access } : {}),
}));

// What this env can actually offer right now: every entry, minus whichever ones
// are gated behind a plan this env's GROQ_ENTERPRISE flag does not claim. This is
// the one list getConfig shows and updateConfig validates against — a model the
// catalogue merely knows about but this env cannot reach is not "available".
const availableModelsFor = (env = process.env) =>
    AVAILABLE_MODELS.filter((m) => isModelAvailable(m.provider, m.model, env));

// What an admin posted, as the id this screen actually offers right now, or null if it
// offers no such model. A client sending a bare id is posting a valid pick, so it is
// normalised rather than rejected; anything else (an unknown model, a decommissioned
// one, or one gated behind a plan this env does not have) cannot be stored.
const normaliseModelId = (posted, env = process.env) => {
    if (typeof posted !== 'string' || !posted.trim()) return null;
    const { provider, model } = parseModelSelection(posted);
    const id = formatModelSelection(provider, model);
    return availableModelsFor(env).some((m) => m.id === id) ? id : null;
};

// The stored value as an id the screen can match. Older AIConfig rows hold a bare Groq
// model id, and the page finds the active entry by id: without this the card falls back
// to printing a raw string and the selector highlights nothing.
const activeModelId = (stored) => {
    const { provider, model } = parseModelSelection(stored);
    return formatModelSelection(provider, model);
};

// GET /api/ai-usage/stats?range=7d|30d|today
// Every amount in the payload is rupees; the USD columns stay in the database as the audit trail.
const createGetStats = ({ prisma: db = prisma, services = getServices, now = () => new Date() } = {}) => async (req, res) => {
    try {
        const range = req.query.range || '30d';
        const at = now();
        let since;
        if (range === 'today') {
            since = new Date(at.getFullYear(), at.getMonth(), at.getDate());
        } else if (range === '7d') {
            since = new Date(at - 7 * 86400000);
        } else {
            since = new Date(at - 30 * 86400000);
        }

        const [legacyLogs, advancedLogs, currentConfig] = await Promise.all([
            db.aILog.findMany({
                where: { createdAt: { gte: since } },
                orderBy: { createdAt: 'desc' },
            }),
            services().db.aiUsageLog.findMany({
                where: { createdAt: { gte: since } },
                orderBy: { createdAt: 'desc' },
            }),
            db.aIConfig.findUnique({ where: { key: 'primary_model' } }),
        ]);

        const legacyRows = legacyLogs.map(normaliseLegacyRow);
        const advancedRows = advancedLogs.map(normaliseAdvancedRow);

        // The screening pipeline's own summariser, fed both ledgers. Emits
        // totalCalls/totalTokens/promptTokens/completionTokens/estimatedCostInr/
        // byFeature/daily, which is what this page reads. The rupee figure is summed
        // per row, so a later rate change cannot restate what last quarter cost.
        const summary = summariseUsage([...legacyRows, ...advancedRows], {
            activeModel: activeModelId(currentConfig?.value),
        });

        // Which engine spent it. A single blended total hides the thing the split
        // exists to answer: what the rubric-based screening actually costs per run
        // versus what the interview and JD features cost.
        const byEngine = {
            [ENGINE_LEGACY]: legacyRows.reduce(addTo, emptyTotals()),
            [ENGINE_ADVANCED]: advancedRows.reduce(addTo, emptyTotals()),
        };

        res.json({
            ...summary,
            range,
            since: since.toISOString(),
            byEngine,
        });
    } catch (err) {
        console.error('[getStats] Error:', err);
        res.status(500).json({ error: err.message });
    }
};
const getStats = createGetStats();

// GET /api/ai-usage/logs?page=1&limit=50&feature=
const createGetLogs = ({ prisma: db = prisma, services = getServices } = {}) => async (req, res) => {
    try {
        const page  = Math.max(1, parseInt(req.query.page)  || 1);
        const limit = Math.min(100, parseInt(req.query.limit) || 50);
        const skip  = (page - 1) * limit;
        const where = req.query.feature ? { feature: req.query.feature } : {};
        const engine = req.query.engine;

        // Paginating a union of two tables means reading both and slicing in
        // code. The alternative is two independent page cursors, which makes a
        // merged log jump rows when you page through it.
        const [legacyLogs, advancedLogs] = await Promise.all([
            engine === ENGINE_ADVANCED ? [] : db.aILog.findMany({ where, orderBy: { createdAt: 'desc' } }),
            engine === ENGINE_LEGACY ? [] : services().db.aiUsageLog.findMany({ where, orderBy: { createdAt: 'desc' } }),
        ]);

        const merged = [
            ...legacyLogs.map(normaliseLegacyRow),
            ...advancedLogs.map(normaliseAdvancedRow),
        ].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

        const total = merged.length;
        res.json({
            logs: merged.slice(skip, skip + limit),
            total,
            page,
            pages: Math.ceil(total / limit),
        });
    } catch (err) {
        console.error('[getLogs] Error:', err);
        res.status(500).json({ error: err.message });
    }
};
const getLogs = createGetLogs();

// GET /api/ai-usage/config
const createGetConfig = ({ db, env = process.env }) => async (req, res) => {
    try {
        const cfg = await db.aIConfig.findUnique({ where: { key: 'primary_model' } });
        const activeModel = activeModelId(cfg?.value);
        const availableModels = availableModelsFor(env);
        // A stored pick that Groq decommissioned, or that needs a plan this account
        // does not have, still resolves to some id, but not one the screen offers.
        // The router falls back to DEFAULT_MODEL_ID for these calls
        // (services/groq.js), so the screen shows that model.
        const activeModelAvailable = availableModels.some((m) => m.id === activeModel);
        res.json({
            activeModel,
            // eslint-disable-next-line no-unused-vars -- the USD `pricing` stays server-side
            availableModels: availableModels.map(({ pricing, ...publicModel }) => publicModel),
            activeModelAvailable,
            fallbackModel: DEFAULT_MODEL_ID,
        });
    } catch (err) {
        console.error('[getConfig] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// PUT /api/ai-usage/config
const createUpdateConfig = ({ db, onChange = invalidateModelCache, env = process.env }) => async (req, res) => {
    try {
        const id = normaliseModelId(req.body?.model, env);
        if (!id) {
            return res.status(400).json({ error: 'Invalid model selection', valid: availableModelsFor(env).map((m) => m.id) });
        }
        // Stored provider-qualified, so the interview stack knows which endpoint
        // and which key the selection means, not just which model id.
        await db.aIConfig.upsert({
            where: { key: 'primary_model' },
            update: { value: id },
            create: { key: 'primary_model', value: id },
        });
        onChange();
        res.json({ success: true, activeModel: id });
    } catch (err) {
        console.error('[updateConfig] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const getConfig = createGetConfig({ db: prisma });
const updateConfig = createUpdateConfig({ db: prisma });

// GET /api/ai-usage/attribution?range=7d|30d|today
//
// Where the money went: per job, per candidate, per outcome. Only the screening
// engine records this. AILog has a free-text `metadata` blob and no job or
// application column, so it cannot answer "which job" or "which candidate" at all.
const getAttribution = async (req, res) => {
    try {
        const { aiUsageService } = getServices();
        res.json(await aiUsageService.attribution({ range: req.query.range || '30d' }));
    } catch (err) {
        console.error('[getAttribution] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// GET /api/ai-usage/balance
//
// Read-only view onto the process-wide watchdog (index.js). There is no fetch here,
// just the last polled figure, so loading an admin page makes no provider call.
// Rupees: the balance, the alert line, and the provider's own figure in `original`.
const getBalance = (req, res) => {
    res.json(req.app.locals.balanceMonitor?.lastBalance() || null);
};

module.exports = {
    getStats, getLogs, createGetStats, createGetLogs, getConfig, updateConfig, getAttribution, getBalance, AVAILABLE_MODELS,
    // The id rules, the row shape, and the injection seams their tests use.
    normaliseModelId, activeModelId, normaliseLegacyRow, createGetConfig, createUpdateConfig,
    availableModelsFor,
};
