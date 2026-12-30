/**
 * Central per-call model policy — "which model does which job".
 *
 * Tiers:
 *   PRO       — foundational, run-once-per-job calls (JD analysis, rubric build).
 *               Cost is amortised across every candidate for that job. By default it
 *               runs the same flash model as the other tiers, with reasoning off
 *               (see the measurements below). It stays a separate tier so these calls
 *               can be moved to the pro model by env var alone.
 *   WORKHORSE — per-candidate volume calls (lens, first-pass scoring). This tier is
 *               multiplied by every resume, so it must be cheap AND instruction-
 *               faithful. Do not put the cheapest tier here.
 *   LITE      — trivial short calls and mechanical extraction.
 *
 * Everything is env-overridable so a provider or price change is config, not code:
 *   SCREENING_PROVIDER_PRO / _WORKHORSE / _LITE
 *   SCREENING_MODEL_PRO    / _WORKHORSE / _LITE
 *   SCREENING_PROVIDER_<CALL_TYPE>   e.g. SCREENING_PROVIDER_CANDIDATE_SCORE=openai
 *   SCREENING_MODEL_<CALL_TYPE>      e.g. SCREENING_MODEL_CANDIDATE_SCORE=gpt-5.1
 */

const { PROVIDER_DEFAULTS, listedModels, isListedModel, canonicalModelId } = require('../ai/providers');

const TIERS = Object.freeze({
    PRO: 'pro',
    WORKHORSE: 'workhorse',
    LITE: 'lite',
});

const CALL_TYPES = Object.freeze({
    JD_ANALYSIS: 'JD_ANALYSIS',
    RUBRIC_BUILD: 'RUBRIC_BUILD',
    RESUME_LENS: 'RESUME_LENS',
    CANDIDATE_SCORE: 'CANDIDATE_SCORE',
    // Mechanical extraction, not judgement: turning a document into structured
    // fields, and reading text off a scanned page.
    STRUCTURED_PARSE: 'STRUCTURED_PARSE',
    OCR: 'OCR',
    // A recruiter's plain-English talent-pool search, read into filters. Only the
    // query text is sent, and a person is waiting on it, so it defaults to Groq
    // rather than the tier's DeepSeek. See CALL_DEFAULTS.
    POOL_SEARCH: 'POOL_SEARCH',
});

// DEFAULTS: deepseek-flash (DeepSeek-V4.1-Flash), reasoning off, on every tier.
//
// Tiers are split by how many times a call runs, not by how hard it looks:
//
//   PRO        once per job: JD analysis and rubric build. The frozen rubric they
//              produce judges every candidate for the role, so a defect here affects
//              every screening for that job, while the cost is negligible per candidate.
//   WORKHORSE  once per candidate: the resume lens and the candidate score, repeated on
//              borderline candidates. This is where the cost and latency of a batch lie.
//   LITE       mechanical extraction, which decides nothing about a candidate.
//
// ── Why flash with reasoning off ──────────────────────────────────────────────
//
// Published price, USD per 1M tokens (in / cached-in / out):
//
//   deepseek-v4-flash           0.14  / 0.0028   / 0.28
//   deepseek-v4-pro             0.435 / 0.003625 / 0.87
//   kimi-k2.7-code-highspeed    1.90  / 0.38     / 8.00
//
// Output is the cost driver in this pipeline. The measurements below were taken under
// the older model name deepseek-v4-flash, which DeepSeek answers with deepseek-flash.
//
// Per job, same JD and same prompts:
//
//   JD_ANALYSIS    pro, reasoning on     77.8s
//                  pro, reasoning off    18.4s
//                  flash, reasoning off  10.0s
//   RUBRIC_BUILD   pro, reasoning on    187.3s   6 checks, 5 hard filters, 5 P0 signals
//                  pro, reasoning off    37.0s   6 checks, 2 hard filters, 5 P0 signals
//                  flash, reasoning off  18.7s   6 checks, 5 hard filters, 5 P0 signals
//
// Do not run RUBRIC_BUILD on pro with reasoning off: it silently dropped more than half
// of the hard filters. Reasoning on does not fit this pair either, because compileForJob
// is synchronous and a recruiter is waiting on it; one full compile took 417s that way.
// These counts show the same structure, not the same judgement.
//
// Per candidate: flash with reasoning off took about 11s per resume, at $0.39 per 100
// resumes plus one compile off-peak. Pro with high reasoning took 218s per resume at
// $7.18 for no accuracy gain. Flash at max reasoning fails at the 16k
// SCREENING_MAX_TOKENS default. Flash sometimes quotes a word in a different form
// ("payment" for "payments"); evidenceGate.js grades that as NEAR rather than as
// fabrication, so it does not cost the candidate the rule.
//
// Do not turn reasoning on or move a call to pro without a new measurement on the
// labelled golden set:
//
//     node evals/run.js --job <jobId>
//
// ── Temperature ───────────────────────────────────────────────────────────────
//
// DeepSeek accepts temperature 0, so CALL_TEMPERATURES below is what goes over the wire.
// Every Kimi model accepts only 1, which forces sampling. Temperature 0 does not
// guarantee determinism on any provider.
//
// ── Privacy ───────────────────────────────────────────────────────────────────
//
// Both wired default providers (DeepSeek, Kimi) are outside India, and no India-hosted
// provider is wired. piiMask.js runs before every candidate-facing call, so no name,
// phone, email or URL is transmitted. The mask is the only thing keeping candidate PII
// in-country, not an extra layer on top of a residency guarantee.
//
// ── Changing a model ──────────────────────────────────────────────────────────
//
// Use env vars rather than editing the tables, so an override is visible in the
// deployment:
//
//   Whole engine on Kimi:   SCREENING_PROVIDER_PRO=kimi
//                           SCREENING_MODEL_PRO=kimi-k2.7-code-highspeed
//                           (and _WORKHORSE / _LITE likewise)
//   One call only:          SCREENING_PROVIDER_<CALL_TYPE> / SCREENING_MODEL_<CALL_TYPE>
//   Reasoning on:           SCREENING_REASONING_EFFORT_<CALL_TYPE> or _<TIER>
//   Per-job calls on pro:   SCREENING_MODEL_PRO=deepseek-v4-pro
//                           SCREENING_REASONING_EFFORT_PRO=high
//
// No env value reproduces "send no reasoning_effort field at all"; that needs a change
// to CALL_REASONING_EFFORT below.
//
// kimi-k3 (1M context) is available but scoped to a "staff" permission group on the
// account, so it is opt-in through env and never a default: staff-scoped models are
// likelier to be revoked or rate-limited than generally available ones.
//
// config/modelPrices.json keeps the deepseek-v4-flash alias so old usage rows still price.
const TIER_DEFAULTS = {
    [TIERS.PRO]:       { provider: 'deepseek', model: 'deepseek-flash' },
    [TIERS.WORKHORSE]: { provider: 'deepseek', model: 'deepseek-flash' },
    [TIERS.LITE]:      { provider: 'deepseek', model: 'deepseek-flash' },
};

const CALL_TIERS = {
    // ONCE PER JOB — PRO tier. Both of these feed the frozen rubric that every
    // candidate for the role is then judged against, so their cost, and any
    // defect, is spread across the entire batch.
    // RUBRIC_BUILD also carries the recruiter-feedback synthesis call, which
    // rewrites live hiring criteria. They keep their own tier, although it resolves
    // to the same model as WORKHORSE, so they can be moved to the pro model without
    // dragging RESUME_LENS/CANDIDATE_SCORE along.
    [CALL_TYPES.JD_ANALYSIS]:              TIERS.PRO,
    [CALL_TYPES.RUBRIC_BUILD]:             TIERS.PRO,

    // ONCE PER CANDIDATE — flash. These two run for every resume in a batch and run
    // again on borderline candidates, so they are where per-candidate cost is
    // actually decided.
    //
    // A cheaper model is defensible because the score call does not have to reason
    // its way to the facts. Deterministic timeline metrics (ingestion/timeline.js)
    // and pre-verified evidence cards (evidenceCards.js) hand it the grounding, and
    // the arithmetic on top of its verdicts happens in code (scoreModel.js), not in
    // the model. The model is left with per-rule judgement, which is the part a
    // cheaper tier is most likely to hold.
    [CALL_TYPES.RESUME_LENS]:              TIERS.WORKHORSE,
    [CALL_TYPES.CANDIDATE_SCORE]:          TIERS.WORKHORSE,

    // MECHANICAL — flash. Structured parse turns a document into fields and decides
    // nothing about a candidate, so it belongs on the cheapest tier that can finish
    // the job. The constraint that matters is completion, not intelligence: a
    // reasoning model on a small token budget spends the whole budget thinking and
    // returns empty content, which is why the LITE default is a NON-reasoning model.
    // OCR proper is handled locally (services/ingestion/ocr.js, poppler + tesseract,
    // no model call); this entry only governs the model-assisted fallback.
    [CALL_TYPES.STRUCTURED_PARSE]:         TIERS.LITE,
    [CALL_TYPES.OCR]:                      TIERS.LITE,
    [CALL_TYPES.POOL_SEARCH]:              TIERS.LITE,
};

// Per-call default: beats the tier default, loses to any env override. Groq for the
// pool search, a short query-to-JSON read where its speed matters; DeepSeek (the
// tier default) is the failover if Groq errors.
const CALL_DEFAULTS = {
    [CALL_TYPES.POOL_SEARCH]: { provider: 'groq', model: 'openai/gpt-oss-120b', fallbacks: 'deepseek' },
};

// Scoring and rubric compilation must be as repeatable as the provider allows.
// Extraction is not creative work at all, so it runs at 0.
//
// DeepSeek honours these values. Every Kimi model rejects any temperature but 1
// ("invalid temperature: only 1 is allowed for this model"), so on Kimi
// providers.js MODEL_QUIRKS rewrites them to 1 on the wire and the engine is
// forced to sample. The measured cost of that: the same candidate against the same
// frozen rubric, scored five times, came back 80/P0, 76/P0, 69/Baseline,
// 68/Baseline, 55/Baseline.
//
// Temperature 0 is not a guarantee of determinism on any provider, so read a single
// score as a sample rather than a constant. evals/consistency.js measures it.
const CALL_TEMPERATURES = {
    [CALL_TYPES.JD_ANALYSIS]:              0.1,
    // 0, not 0.1. The rubric is one job-level artefact, frozen and
    // reconciled from three builds. The three reading stances (compileLenses.js) already supply the diversity consensus
    // needs; sampling noise INSIDE one stance is exactly what consensus exists to fight, so it only costs agreement. This
    // also governs RUBRIC_SYNTHESIZE (same call type), where "byte-identical when untouched" is the contract.
    [CALL_TYPES.RUBRIC_BUILD]:             0,
    [CALL_TYPES.RESUME_LENS]:              0,
    [CALL_TYPES.CANDIDATE_SCORE]:          0,
    [CALL_TYPES.STRUCTURED_PARSE]:         0,
    [CALL_TYPES.OCR]:                      0,
    [CALL_TYPES.POOL_SEARCH]:              0,
};

// REASONING EFFORT — per call type, not per tier. Off for every call. Only DeepSeek
// declares supportsReasoningEffort (services/ai/providers.js), so this value is a
// no-op on every other provider: gateway.js drops the field rather than sending it to
// a provider that would 400 on it.
//
// On deepseek-v4-flash, "none" cuts latency about 6.5x (10.5s -> 1.6s) for comparable
// content. For the per-candidate calls that saving is multiplied by batch size; the
// per-job calls sit on a synchronous path a recruiter is waiting on; the extraction
// calls have nothing to reason about.
//
// Changing one of these affects quality, not only latency: the measurements behind them
// compare output length and structure, not judgement. Check a change against the labelled
// golden set first (node evals/run.js), and make it with the env override
// SCREENING_REASONING_EFFORT_<CALL_TYPE> rather than by editing this table.
const CALL_REASONING_EFFORT = {
    [CALL_TYPES.JD_ANALYSIS]:              'none',
    [CALL_TYPES.RUBRIC_BUILD]:             'none',
    [CALL_TYPES.RESUME_LENS]:              'none',
    [CALL_TYPES.CANDIDATE_SCORE]:          'none',
    [CALL_TYPES.STRUCTURED_PARSE]:         'none',
    [CALL_TYPES.OCR]:                      'none',
    [CALL_TYPES.POOL_SEARCH]:              'none',
};

// QUALITY FLOORS — what a model configuration has to clear on the golden run
// (evals/run.js) before it is trusted in production. The runner exits non-zero when
// one is breached and prints the env line that moves the call. Measured on one job,
// flash at reasoning 'none': verified-quote rate 1.0 on 10/10 candidates, 0 errors,
// 0-1 needs_review, so these sit under what the current default delivers.
const FLOORS = Object.freeze({
    // Share of checked quotes that traced (median across candidates).
    minVerifiedQuoteRate: 0.9,
    // Share of candidates the engine could not settle without a human.
    maxNeedsReviewShare: 0.3,
    // Candidates that errored out entirely.
    maxErrorShare: 0,
});

const parseFallbacks = (raw) => String(raw || '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
        const [provider, model] = part.split(':').map((x) => x.trim());
        return { provider, model: model || null };
    })
    .filter((f) => f.provider);

const tierEnv = (tier, kind) => process.env[`SCREENING_${kind}_${tier.toUpperCase()}`];
const callEnv = (callType, kind) => process.env[`SCREENING_${kind}_${callType.toUpperCase()}`];

// ── Only model ids the provider lists ──────────────────────────────────────────
// DeepSeek lists exactly deepseek-flash and deepseek-v4-pro (services/ai/
// providers.js holds the one list); deepseek-v4-flash is a legacy alias it answers
// with deepseek-flash. A SCREENING_MODEL_* override naming anything else would
// 400 EVERY screening call, so it is read as the default instead, and one warning
// names the variable, the bad value and what is used: at startup
// (checkScreeningModels, from index.js), not per call.
// A provider with no published list (Kimi, OpenAI, Groq here) is not judged.
const warnedModelVars = new Set();
const warnUnlistedModelOnce = (variable, value, provider, using) => {
    const key = `${variable}=${value}`;
    if (warnedModelVars.has(key)) return;
    warnedModelVars.add(key);
    const listed = (listedModels(provider) || []).map((m) => m.id).join(', ');
    console.warn(`[modelPolicy] ${variable}=${value} is not a model ${provider} lists (${listed}); using ${using || `${provider}'s default model`} instead. Fix the variable.`);
};
const resetModelWarningsForTests = () => { warnedModelVars.clear(); };

// The primary model for a call, before load balancing. `rejected` is set when an
// env override named an id its provider does not list.
const resolveModel = (safeCallType, tier, provider) => {
    const defaults = TIER_DEFAULTS[tier];
    const callVar = `SCREENING_MODEL_${safeCallType.toUpperCase()}`;
    const tierVar = `SCREENING_MODEL_${tier.toUpperCase()}`;
    const variable = process.env[callVar] ? callVar : (process.env[tierVar] ? tierVar : null);
    // A call default's model belongs to its own provider; env repointing the provider drops it.
    const callDefaults = CALL_DEFAULTS[safeCallType];
    const requested = variable ? process.env[variable]
        : (callDefaults && provider === callDefaults.provider ? callDefaults.model : defaults.model);
    if (isListedModel(provider, requested)) {
        return { model: canonicalModelId(provider, requested), rejected: null };
    }
    const fallbackModel = String(provider).toLowerCase() === defaults.provider
        ? defaults.model
        : PROVIDER_DEFAULTS[String(provider).toLowerCase()].defaultModel;
    return {
        model: fallbackModel,
        rejected: variable ? { variable, value: requested, provider: String(provider).toLowerCase(), using: fallbackModel } : null,
    };
};

// A failover hop naming an unlisted model uses that provider's default model
// (model null, the same as naming the provider alone); the alias is read as the
// id it resolves to.
const checkFallbackModels = (fallbacks, variable) => fallbacks.map((f) => {
    if (f.model === null) return f;
    if (isListedModel(f.provider, f.model)) return { ...f, model: canonicalModelId(f.provider, f.model) };
    warnUnlistedModelOnce(variable, `${f.provider}:${f.model}`, String(f.provider).toLowerCase(), null);
    return { ...f, model: null };
});

// Load balancing for the per-candidate calls: split scoring across a second
// provider when raising worker concurrency is not enough. It has not been
// exercised against a real second provider. Off unless BOTH env vars below are set.
//
//     SCREENING_WORKHORSE_LOAD_BALANCE=true
//     SCREENING_FALLBACK_WORKHORSE=groq:llama-3.3-70b-versatile
//
// It splits load across a DIFFERENT PROVIDER only. services/ai/providers.js
// resolves the key as <PROVIDER>_API_KEY, and services/ai/gateway.js keys its
// HTTP client and circuit breaker by provider name too, so a fallback naming
// the primary's own provider ("deepseek:..." behind a deepseek primary) would
// send the "other" half to the same key and the same account. A second account
// of the SAME provider needs per-hop credentials in the gateway, which is not
// a config change; until then such a fallback is ignored for balancing (it
// still works as a failover hop) and a warning says so once.
//
// With both set, every OTHER workhorse-tier call alternates onto the first
// configured WORKHORSE fallback, and the primary becomes that call's first
// failover hop, so a failure there still reaches the real primary. A plain 1:1
// split, not a weighted balancer: there is no measurement yet of what split
// two real providers would want.
let workhorseLoadBalanceCounter = 0;
const workhorseLoadBalanceEnabled = () => String(process.env.SCREENING_WORKHORSE_LOAD_BALANCE || '').toLowerCase() === 'true';
// Test-only: policyFor's alternation is a module-level counter so it splits
// traffic across CALLS, not just within one; tests that care which call gets
// the fallback need to start from a known parity.
let warnedSameProviderBalance = false;
const warnSameProviderBalanceOnce = (provider) => {
    if (warnedSameProviderBalance) return;
    warnedSameProviderBalance = true;
    console.warn(`[modelPolicy] SCREENING_WORKHORSE_LOAD_BALANCE is on, but the first WORKHORSE fallback is the primary's own provider (${provider}). Keys resolve per provider, so there is nothing to split onto; balancing is off. Name a different provider.`);
};
const resetWorkhorseLoadBalanceForTests = () => { workhorseLoadBalanceCounter = 0; warnedSameProviderBalance = false; };

const policyFor = (callType) => {
    // Coerce to safe string; null/undefined/non-string become empty string
    // which won't match any known call types, so falls through to WORKHORSE
    const safeCallType = String(callType ?? '');

    const tier = CALL_TIERS[safeCallType] || TIERS.WORKHORSE;
    const defaults = TIER_DEFAULTS[tier];
    const callDefaults = CALL_DEFAULTS[safeCallType];

    const provider =
        callEnv(safeCallType, 'PROVIDER') ||
        tierEnv(tier, 'PROVIDER') ||
        callDefaults?.provider ||
        defaults.provider;

    const { model, rejected } = resolveModel(safeCallType, tier, provider);
    if (rejected) warnUnlistedModelOnce(rejected.variable, rejected.value, rejected.provider, rejected.using);

    // FAILOVER CHAIN. "provider:model,provider" — model optional (the provider's
    // default). Call-type list beats tier list; the primary is never its own
    // fallback. Walked by services/ai/gateway.js on a network or HTTP failure.
    //     SCREENING_FALLBACK_WORKHORSE=groq:llama-3.3-70b-versatile,kimi
    //     SCREENING_FALLBACK_CANDIDATE_SCORE=openai:gpt-4o-mini
    const fallbackVar = callEnv(safeCallType, 'FALLBACK')
        ? `SCREENING_FALLBACK_${safeCallType.toUpperCase()}`
        : `SCREENING_FALLBACK_${tier.toUpperCase()}`;
    const fallbacks = checkFallbackModels(parseFallbacks(process.env[fallbackVar] || callDefaults?.fallbacks), fallbackVar)
        .filter((f) => !(f.provider === provider && (f.model === null || f.model === model)));

    const temperature = CALL_TEMPERATURES[safeCallType] ?? 0;

    // Same override precedence as provider/model: per-call env wins, then
    // per-tier env, then the CALL_REASONING_EFFORT default above. That default is
    // 'none' for every call type, so env is the only way to request reasoning, and
    // there is no string an env var can hold that resolves to "send no
    // reasoning_effort field at all".
    const reasoningEffort =
        callEnv(safeCallType, 'REASONING_EFFORT') ||
        tierEnv(tier, 'REASONING_EFFORT') ||
        CALL_REASONING_EFFORT[safeCallType];

    // Load-balance ONLY the two per-resume WORKHORSE calls, and only when a
    // fallback actually exists to split onto. With no fallback configured
    // this is exactly the failover chain's existing no-op default.
    let finalProvider = provider;
    let finalModel = model;
    let finalFallbacks = fallbacks;
    if (tier === TIERS.WORKHORSE && workhorseLoadBalanceEnabled() && fallbacks.length > 0) {
        const [other, ...rest] = fallbacks;
        if (String(other.provider).toLowerCase() === String(provider).toLowerCase()) {
            warnSameProviderBalanceOnce(provider);
        } else {
            workhorseLoadBalanceCounter += 1;
            if (workhorseLoadBalanceCounter % 2 === 0) {
                finalProvider = other.provider;
                // A fallback with no model means that provider's own default
                // model (services/ai/gateway.js), never the primary's model id.
                finalModel = other.model;
                finalFallbacks = [{ provider, model }, ...rest];
            }
        }
    }

    return {
        callType: safeCallType, tier, provider: finalProvider, model: finalModel,
        temperature, reasoningEffort, fallbacks: finalFallbacks,
    };
};

// Startup check (index.js): resolves every call type's primary model the way
// policyFor does, so a bad SCREENING_MODEL_* override is warned about when the
// server boots rather than on the first screening call. Returns what it found.
// It does not call policyFor, so it never advances the load-balance counter.
const checkScreeningModels = () => {
    const found = [];
    const seen = new Set();
    for (const callType of Object.values(CALL_TYPES)) {
        const tier = CALL_TIERS[callType] || TIERS.WORKHORSE;
        const provider = callEnv(callType, 'PROVIDER') || tierEnv(tier, 'PROVIDER') || CALL_DEFAULTS[callType]?.provider || TIER_DEFAULTS[tier].provider;
        const { rejected } = resolveModel(callType, tier, provider);
        if (!rejected || seen.has(rejected.variable)) continue;
        seen.add(rejected.variable);
        warnUnlistedModelOnce(rejected.variable, rejected.value, rejected.provider, rejected.using);
        found.push(rejected);
    }
    return found;
};

module.exports = {
    FLOORS, TIERS, CALL_TYPES, policyFor, resetWorkhorseLoadBalanceForTests,
    checkScreeningModels, resetModelWarningsForTests };
