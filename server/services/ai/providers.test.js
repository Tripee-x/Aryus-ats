const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveProviderConfig, PROVIDER_DEFAULTS } = require('./providers');

// Measured against the DeepSeek API (deepseek-v4-flash, max_tokens 2000):
// the response came back with completion_tokens_details.reasoning_tokens = 2000
// (the entire budget), completion_tokens = 2000, and message.content was 0
// characters. DeepSeek reasoning tokens count against the completion budget
// exactly like Kimi's — this flag must be true, or nothing signals that
// max_tokens has to cover reasoning + output rather than output alone.
test('deepseek reports reasoningTokensCountAgainstCompletion true', () => {
  assert.equal(PROVIDER_DEFAULTS.deepseek.reasoningTokensCountAgainstCompletion, true);

  const config = resolveProviderConfig('deepseek', { DEEPSEEK_API_KEY: 'k' });
  assert.equal(config.reasoningTokensCountAgainstCompletion, true);
});

test('every wired provider declares a default model for bare failover hops, overridable by env', () => {
  const { resolveProviderConfig } = require('./providers');
  for (const [name, expected] of [['deepseek', 'deepseek-flash'], ['groq', 'llama-3.3-70b-versatile'], ['kimi', 'moonshot-v1-auto'], ['openai', 'gpt-4o-mini']]) {
    const cfg = resolveProviderConfig(name, { [`${name.toUpperCase()}_API_KEY`]: 'k' });
    assert.equal(cfg.defaultModel, expected, name);
  }
  assert.equal(resolveProviderConfig('groq', { GROQ_API_KEY: 'k', GROQ_DEFAULT_MODEL: 'llama-3.1-8b-instant' }).defaultModel, 'llama-3.1-8b-instant');
});

// DeepSeek's model list is authoritative. GET /v1/models returns exactly
// deepseek-flash and deepseek-v4-pro; the retired name deepseek-v4-flash is still
// answered, by deepseek-flash. Anything else is a 400 on every call, so it must not
// count as a DeepSeek model at all.
test('the DeepSeek model list is exactly the two ids the provider lists', () => {
  const { listedModels } = require('./providers');
  assert.deepEqual(listedModels('deepseek').map((m) => m.id), ['deepseek-flash', 'deepseek-v4-pro']);
  assert.deepEqual(listedModels('DeepSeek').map((m) => m.id), ['deepseek-flash', 'deepseek-v4-pro']);
});

test('isListedModel: the two listed ids and the legacy alias pass, an unknown DeepSeek id does not', () => {
  const { isListedModel } = require('./providers');
  assert.equal(isListedModel('deepseek', 'deepseek-flash'), true);
  assert.equal(isListedModel('deepseek', 'deepseek-v4-pro'), true);
  assert.equal(isListedModel('deepseek', 'deepseek-v4-flash'), true);
  assert.equal(isListedModel('deepseek', 'deepseek-v5-brand-new'), false);
  assert.equal(isListedModel('deepseek', ''), false);
  assert.equal(isListedModel('deepseek', null), false);
});

test('a provider with no published list is not judged by this check', () => {
  const { isListedModel, listedModels } = require('./providers');
  assert.equal(listedModels('kimi'), null);
  assert.equal(isListedModel('kimi', 'kimi-k2.7-code'), true);
  assert.equal(isListedModel('openai', 'gpt-4o-mini'), true);
});

test('the legacy alias resolves to deepseek-flash, and a listed id resolves to itself', () => {
  const { canonicalModelId } = require('./providers');
  assert.equal(canonicalModelId('deepseek', 'deepseek-v4-flash'), 'deepseek-flash');
  assert.equal(canonicalModelId('deepseek', 'deepseek-flash'), 'deepseek-flash');
  assert.equal(canonicalModelId('deepseek', 'deepseek-v4-pro'), 'deepseek-v4-pro');
  assert.equal(canonicalModelId('groq', 'openai/gpt-oss-120b'), 'openai/gpt-oss-120b');
});
