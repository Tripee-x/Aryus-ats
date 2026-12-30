const { MODEL_ALIASES } = require('./pricing');

// Per-provider request quirks + defaults. Every provider here speaks the
// OpenAI-compatible chat/completions HTTP shape — that's the only shape the
// gateway (gateway.js) knows how to call.
const PROVIDER_DEFAULTS = {
  kimi: {
    baseUrl: 'https://api.moonshot.ai/v1',
    apiKeyEnv: 'KIMI_API_KEY',
    defaultModel: 'moonshot-v1-auto',
    // Moonshot bills a model's internal reasoning tokens against the same
    // completion budget as visible output — leave headroom in max_tokens.
    reasoningTokensCountAgainstCompletion: true,
    // Kimi's measured output on the heaviest call (JD_ANALYSIS) is 1954-4543
    // tokens, so an 8000 budget is ample. Stated explicitly rather than
    // inherited so a change to another provider's budget can never move it.
    defaultMaxTokens: 8000,
  },
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    apiKeyEnv: 'OPENAI_API_KEY',
    defaultModel: 'gpt-4o-mini',
    reasoningTokensCountAgainstCompletion: false,
  },
  groq: {
    baseUrl: 'https://api.groq.com/openai/v1',
    apiKeyEnv: 'GROQ_API_KEY',
    defaultModel: 'llama-3.3-70b-versatile',
    reasoningTokensCountAgainstCompletion: false,
  },
  // DeepSeek — OpenAI-compatible. GET /v1/models lists two models: deepseek-v4-pro
  // and deepseek-flash (DeepSeek-V4.1-Flash). The old name deepseek-v4-flash is
  // retired and is answered as deepseek-flash, so the measurements below that name
  // it apply to the model this default names directly.
  //
  // NOTE: candidate PII is masked (services/screening/piiMask.js) before any call,
  // because DeepSeek is off-region — no name/phone/email/URL is sent.
  //
  // THREE MEASURED QUIRKS, each of which breaks calls without the settings here.
  //
  // 1. VERBOSITY. On the JD_ANALYSIS prompt, flash emitted 8725 output tokens and
  //    pro emitted 4555, against Kimi's 1954-4543 for the same prompt. At an
  //    8000-token budget flash is cut off mid-JSON (finish_reason 'length'). The
  //    safe budget lives with the provider it describes, so every caller of the
  //    gateway gets it. 16000 clears the measured worst case with headroom.
  // 2. JSON MODE. DeepSeek honours OpenAI's response_format: {type:'json_object'},
  //    which removes the "model wrapped its JSON in prose" failure class entirely
  //    rather than relying on extractJson to dig the object back out.
  // 3. REASONING COUNTS AGAINST THE COMPLETION BUDGET, same as Kimi. Measured
  //    against deepseek-v4-flash with max_tokens 2000: the response came back with
  //    usage.completion_tokens_details.reasoning_tokens = 2000 (the entire budget),
  //    completion_tokens = 2000, and `content` was 0 characters — the model spent
  //    every token thinking and returned no answer at all. So max_tokens has to
  //    cover reasoning + output, not output alone, and the flag here must say so for
  //    anyone who lowers the budget. The 16000 default leaves enough headroom.
  // REASONING EFFORT CONTROL. DeepSeek accepts an OpenAI-style `reasoning_effort`
  // field that gates how much hidden reasoning the model does before answering.
  // Measured live against deepseek-v4-flash, identical prompt, max_tokens 3000:
  //
  //   variant                      latency  completion_tok  reasoning_tok  content
  //   baseline (no flag)           10.5s    1650            1494 (91%)     624 chars
  //   reasoning_effort: "none"      1.6s     122               0 (0%)     445 chars
  //   thinking: {type:"disabled"}   1.6s     123               0 (0%)     452 chars
  //   reasoning_effort: "minimal"  13.5s    2434            2293 (94%)    531 chars
  //   reasoning_effort: "low"       5.2s     922             741 (80%)    580 chars
  //
  // "none" eliminates reasoning entirely and cuts latency ~6.5x with comparable
  // content. The values are NOT monotonic — "minimal" is slower than sending no
  // flag at all — so never assume ordering; only "none" is trusted as the fast
  // path here. Gated behind supportsReasoningEffort because sending an unknown
  // field to a provider that doesn't recognise it is a 400 on the whole request,
  // same failure class as response_format.
  deepseek: {
    baseUrl: 'https://api.deepseek.com/v1',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    defaultModel: 'deepseek-flash',
    reasoningTokensCountAgainstCompletion: true,
    defaultMaxTokens: 16000,
    supportsJsonMode: true,
    supportsReasoningEffort: true,
    // The DeepSeek model list: GET /v1/models returns exactly these two ids. It is
    // authoritative: any other id 400s every call, so isListedModel() below refuses
    // it everywhere a DeepSeek id is chosen — the interview picker and router
    // (services/groq.js), the screening policy's env overrides
    // (services/screening/modelPolicy.js). The retired name deepseek-v4-flash is not
    // listed here: it is an alias in config/modelPrices.json, accepted and read as
    // deepseek-flash. Context windows are the provider's published API limit, not a
    // measured figure.
    models: [
      { id: 'deepseek-flash',  name: 'DeepSeek V4.1 Flash', contextWindow: 128000 },
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro',     contextWindow: 128000 },
    ],
  },
};

// A retired model id -> the id the provider serves for it (config/modelPrices.json
// `aliases`, the same table pricing reads). One alias table, so a retired id means
// the same model for pricing, usage logs, the picker and the screening policy.
function canonicalModelId(providerName, model) {
  const provider = String(providerName || '').toLowerCase();
  const served = MODEL_ALIASES[`${provider}:${model}`];
  return served ? served.slice(served.indexOf(':') + 1) : model;
}

// The provider's authoritative model list, or null when it publishes none here
// (Groq's gate lives in services/groq.js's catalogue; Kimi and OpenAI are not
// judged by id).
function listedModels(providerName) {
  const entry = PROVIDER_DEFAULTS[String(providerName || '').toLowerCase()];
  return entry && Array.isArray(entry.models) ? entry.models : null;
}

// True when `model` (or the id its alias resolves to) is on the provider's list.
// A provider with no list is not judged here and always passes.
function isListedModel(providerName, model) {
  const listed = listedModels(providerName);
  if (!listed) return true;
  if (typeof model !== 'string' || !model) return false;
  const id = canonicalModelId(providerName, model);
  return listed.some((m) => m.id === id);
}

// Model-level request quirks, keyed "<provider>:<model>". Confirmed empirically:
// kimi-k2.6 and kimi-k3 both reject any temperature other than 1 ("invalid
// temperature: only 1 is allowed for this model") — they are always-reasoning
// models where "temperature" isn't a tunable in the usual sense. CALL_TEMPERATURES
// in modelPolicy.js still asks for 0 (repeatability intent); this table is what
// actually goes over the wire.
const MODEL_QUIRKS = {
  'kimi:kimi-k2.6': { fixedTemperature: 1 },
  'kimi:kimi-k3': { fixedTemperature: 1 },
  'kimi:kimi-k2.7-code': { fixedTemperature: 1 },
  'kimi:kimi-k2.7-code-highspeed': { fixedTemperature: 1 },
};

function getModelQuirks(providerName, model) {
  return MODEL_QUIRKS[`${String(providerName || '').toLowerCase()}:${model}`] || {};
}

// Env override pattern per provider: <PROVIDER>_BASE_URL, <PROVIDER>_API_KEY
// (e.g. KIMI_BASE_URL to switch region, KIMI_API_KEY for the credential).
function resolveProviderConfig(providerName, env = process.env) {
  const key = String(providerName || '').toLowerCase();
  const defaults = PROVIDER_DEFAULTS[key] || {};
  const prefix = key.toUpperCase();

  const baseUrl = env[`${prefix}_BASE_URL`] || defaults.baseUrl;
  const apiKey = env[`${prefix}_API_KEY`] || (defaults.apiKeyEnv ? env[defaults.apiKeyEnv] : undefined);

  if (!baseUrl) {
    throw new Error(`No base URL configured for AI provider "${providerName}". Set ${prefix}_BASE_URL.`);
  }
  if (!apiKey) {
    throw new Error(`No API key configured for AI provider "${providerName}". Set ${prefix}_API_KEY.`);
  }

  // No provider in the table declares a ceiling today. The mechanism stays because
  // it is the only thing standing between a tier-capped plan and total failure:
  // some OpenAI-compatible providers reject the ENTIRE request with a 400 when
  // max_tokens exceeds their subscription tier, rather than simply returning a
  // shorter answer. <PROVIDER>_MAX_TOKENS is the one-env-var fix when that is met.
  const ceilingOverride = env[`${prefix}_MAX_TOKENS`];
  const maxTokensCeiling = ceilingOverride ? Number(ceilingOverride) : defaults.maxTokensCeiling;

  // How much output budget this provider needs when the caller does not ask for a
  // specific figure. A ceiling and a default are different things: the ceiling is
  // what the provider REFUSES to exceed (a 400 on the whole request), the default
  // is what the provider NEEDS to finish its answer. Getting the default too low is the
  // quieter fault of the two — the request succeeds and returns truncated JSON.
  const defaultOverride = env[`${prefix}_DEFAULT_MAX_TOKENS`];
  const defaultMaxTokens = defaultOverride ? Number(defaultOverride) : defaults.defaultMaxTokens;

  // The model a failover hop uses when SCREENING_FALLBACK_* names only the
  // provider. <PROVIDER>_DEFAULT_MODEL overrides the table.
  const defaultModel = env[`${prefix}_DEFAULT_MODEL`] || defaults.defaultModel || null;

  return {
    provider: key,
    baseUrl,
    apiKey,
    defaultModel,
    reasoningTokensCountAgainstCompletion: Boolean(defaults.reasoningTokensCountAgainstCompletion),
    maxTokensCeiling: maxTokensCeiling || null,
    defaultMaxTokens: defaultMaxTokens || null,
    supportsJsonMode: Boolean(defaults.supportsJsonMode),
    supportsReasoningEffort: Boolean(defaults.supportsReasoningEffort),
  };
}

module.exports = {
  resolveProviderConfig, getModelQuirks, PROVIDER_DEFAULTS,
  listedModels, isListedModel, canonicalModelId,
};
