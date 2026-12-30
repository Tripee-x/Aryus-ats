const test = require('node:test');
const assert = require('node:assert/strict');

const { createDbUsageLogger } = require('./dbUsageLogger');
const { costFor } = require('./pricing');

/**
 * Spend has to be countable AND attributable. Two rules are pinned here:
 *
 *   - a row carries what the call was FOR (job, candidate, step), taken from `meta`
 *   - a call the provider billed for and the engine rejected is recorded too, or the
 *     runs that fail repeatedly — the expensive ones — are invisible
 *
 * A third condition, that screeningPipeline is wired to a gateway that has a usage
 * logger, is asserted in screeningRunner's own tests.
 */

const usage = { prompt_tokens: 1000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 400 } };

const capture = () => {
  const rows = [];
  const logger = createDbUsageLogger({
    aiUsageRepo: { create: async (data) => { rows.push(data); return data; } },
    consoleLogger: null,
  });
  return { rows, logger };
};

test('a usage row records which job, which candidate and who asked for it', async () => {
  const { rows, logger } = capture();

  await logger({
    callType: 'CANDIDATE_SCORE',
    provider: 'deepseek',
    model: 'deepseek-v4-flash',
    latencyMs: 900,
    usage,
    meta: {
      jobId: 'job-1',
      applicationId: 'app-1',
      rubricVersionId: 'rubric-1',
      actorId: 'user-1',
      stage: 'candidate_score',
    },
  });

  assert.equal(rows.length, 1);
  assert.equal(rows[0].jobId, 'job-1');
  assert.equal(rows[0].applicationId, 'app-1');
  assert.equal(rows[0].rubricVersionId, 'rubric-1');
  assert.equal(rows[0].actorId, 'user-1');
  assert.equal(rows[0].stage, 'candidate_score');
});

test('cost is recorded in rupees, with the rate that produced it', async (t) => {
  // Pinned so the logger and the expected figure cannot straddle a DeepSeek
  // peak/off-peak boundary and be priced at different rates.
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-27T02:00:00Z') });
  const { rows, logger } = capture();

  await logger({ callType: 'CANDIDATE_SCORE', provider: 'deepseek', model: 'deepseek-v4-flash', usage, meta: {} });

  const expected = costFor('deepseek', 'deepseek-v4-flash', usage);
  assert.equal(rows[0].estimatedCostInr, expected.inr);
  assert.ok(rows[0].usdInrRate > 0, 'the conversion rate travels with the row');
  // The rupee figure must be the dollar figure at the stored rate, so a later rate
  // change cannot silently restate history.
  assert.ok(
    Math.abs(rows[0].estimatedCostUsd * rows[0].usdInrRate - rows[0].estimatedCostInr) < 1e-6,
    'INR must equal USD x the stored rate'
  );
});

// Every cost written is rupees, the cache saving included.
test('the cache saving is recorded in rupees too, at the same stored rate', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-27T02:00:00Z') });
  const { rows, logger } = capture();

  await logger({ callType: 'CANDIDATE_SCORE', provider: 'deepseek', model: 'deepseek-v4-flash', usage, meta: {} });

  assert.ok(rows[0].cacheSavingsInr > 0, '400 cached tokens were billed at the hit rate, so something was saved');
  assert.ok(Math.abs(rows[0].cacheSavingsUsd * rows[0].usdInrRate - rows[0].cacheSavingsInr) < 1e-6);
  assert.ok(rows[0].estimatedCostInr > 0);
});

test('a call the provider billed for and the engine rejected is still counted', async () => {
  const { rows, logger } = capture();

  await logger({
    callType: 'RUBRIC_BUILD',
    provider: 'deepseek',
    model: 'deepseek-v4-flash',
    usage,
    meta: { outcome: 'truncated', attempt: 2, jobId: 'job-1' },
  });

  assert.equal(rows[0].outcome, 'truncated');
  assert.equal(rows[0].attempt, 2);
  assert.ok(rows[0].estimatedCostUsd > 0, 'a truncated response still costs full price');
});

test('a row with no meta still records, defaulting to a successful first attempt', async () => {
  const { rows, logger } = capture();
  await logger({ callType: 'JD_ANALYSIS', provider: 'deepseek', model: 'deepseek-v4-flash', usage });

  assert.equal(rows[0].outcome, 'ok');
  assert.equal(rows[0].attempt, 1);
  assert.equal(rows[0].jobId, null);
});

test('a failed insert never breaks the call it is reporting on', async () => {
  const errors = [];
  const logger = createDbUsageLogger({
    aiUsageRepo: { create: async () => { throw new Error('database is down'); } },
    consoleLogger: null,
    onError: (err) => errors.push(err),
  });

  await assert.doesNotReject(() => logger({
    callType: 'CANDIDATE_SCORE', provider: 'deepseek', model: 'deepseek-v4-flash', usage, meta: {},
  }));
  assert.equal(errors.length, 1);
});
