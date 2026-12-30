const { policyFor } = require('./modelPolicy');
const { adaptSystemPrompt } = require('./promptAdapters');
const { createAiGateway } = require('../ai/gateway');

// Kimi's reasoning models bill hidden reasoning tokens against the SAME completion
// budget as visible output. Measured on the JD-analysis call: 3497 completion
// tokens, of which 2524 (72%) were reasoning. A cap sized for the output alone
// therefore truncates mid-JSON, and the failure looks like malformed JSON rather
// than truncation. Size the budget for reasoning + output.
const DEFAULT_MAX_TOKENS = 16000;

function maxTokensFor(callType) {
  const override = process.env[`SCREENING_MAX_TOKENS_${callType}`];
  return override ? Number(override) : DEFAULT_MAX_TOKENS;
}

// Domain-specific wrapper around the single AI call path (services/ai/gateway.js):
// resolves which provider/model/temperature a call type gets (modelPolicy)
// and hands off. This is the seam screeningPipeline.js is injected with, so the
// pipeline itself never knows about providers, HTTP, or retries.
function createScreeningModelGateway(aiGateway) {
  async function callModel({ callType, system, prompt, meta }) {
    const policy = policyFor(callType);
    return aiGateway.runStructuredCall({
      callType,
      // Output discipline for the model that will actually receive this, appended
      // to the tuned prompt rather than edited into it (see promptAdapters.js).
      // Resolved from the POLICY's provider, so switching a tier's provider by env
      // var carries its prompt adaptation with it automatically — the adaptation
      // can never end up aimed at a model that is no longer serving the call.
      system: adaptSystemPrompt(system, policy.provider),
      prompt,
      meta,
      provider: policy.provider,
      model: policy.model,
      temperature: policy.temperature,
      reasoningEffort: policy.reasoningEffort,
      maxTokens: maxTokensFor(callType),
      fallbacks: policy.fallbacks,
    });
  }

  return { callModel };
}

// Lazy default singleton, mirroring how the reference module exposed a ready-to-use
// `runStructuredCall`. Deferred construction (not called eagerly at module load)
// so requiring this file never throws even before AI env vars are set — only
// calling `callModel` does, and only if that path is actually exercised.
let defaultGateway;
function defaultCallModel(args) {
  if (!defaultGateway) {
    defaultGateway = createScreeningModelGateway(createAiGateway());
  }
  return defaultGateway.callModel(args);
}

module.exports = { createScreeningModelGateway, callModel: defaultCallModel };
