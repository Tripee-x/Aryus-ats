const test = require('node:test');
const assert = require('node:assert/strict');
const { createScreeningModelGateway } = require('./modelGateway');
const { CALL_TYPES } = require('./modelPolicy');

test('callModel resolves provider/model/temperature from modelPolicy and forwards them', async () => {
  let received;
  const fakeAiGateway = {
    runStructuredCall: async (args) => {
      received = args;
      return { data: { ok: true }, model: args.model, provider: args.provider, latencyMs: 1, usage: {} };
    },
  };

  const gateway = createScreeningModelGateway(fakeAiGateway);
  await gateway.callModel({ callType: CALL_TYPES.CANDIDATE_SCORE, system: 'sys', prompt: 'prompt' });

  assert.equal(received.callType, CALL_TYPES.CANDIDATE_SCORE);
  assert.equal(received.temperature, 0);
  assert.ok(received.provider);
  assert.ok(received.model);
  assert.equal(received.maxTokens, 16000);
});

test('SCREENING_MAX_TOKENS_<CALL_TYPE> overrides the default cap', async () => {
  process.env.SCREENING_MAX_TOKENS_JD_ANALYSIS = '12000';
  try {
    let received;
    const fakeAiGateway = { runStructuredCall: async (args) => { received = args; return { data: {} }; } };
    const gateway = createScreeningModelGateway(fakeAiGateway);
    await gateway.callModel({ callType: CALL_TYPES.JD_ANALYSIS, system: 's', prompt: 'p' });
    assert.equal(received.maxTokens, 12000);
  } finally {
    delete process.env.SCREENING_MAX_TOKENS_JD_ANALYSIS;
  }
});
