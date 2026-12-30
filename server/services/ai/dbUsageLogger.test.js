const test = require('node:test');
const assert = require('node:assert/strict');
const { createDbUsageLogger } = require('./dbUsageLogger');

const USAGE_WITH_CACHE = {
  prompt_tokens: 1244,
  completion_tokens: 62,
  prompt_tokens_details: { cached_tokens: 1152 },
  prompt_cache_hit_tokens: 1152,
  prompt_cache_miss_tokens: 92,
};

const entry = (over = {}) => ({
  callType: 'CANDIDATE_SCORE',
  provider: 'deepseek',
  model: 'deepseek-v4-flash',
  latencyMs: 8319,
  usage: USAGE_WITH_CACHE,
  reasoningTokens: 56,
  ...over,
});

const fakeRepo = () => {
  const rows = [];
  return { rows, create: async (data) => { rows.push(data); return data; } };
};

test('a call is persisted with its cache split, not just a token total', async () => {
  const repo = fakeRepo();
  await createDbUsageLogger({ aiUsageRepo: repo, consoleLogger: null })(entry());

  assert.equal(repo.rows.length, 1);
  const [r] = repo.rows;
  assert.equal(r.feature, 'CANDIDATE_SCORE');
  assert.equal(r.promptTokens, 1244);
  assert.equal(r.cachedTokens, 1152);
  assert.equal(r.freshInputTokens, 92);
  assert.equal(r.completionTokens, 62);
  assert.equal(r.reasoningTokens, 56);
  assert.equal(r.totalTokens, 1306);
  assert.equal(r.durationMs, 8319);
});

test('the row can reproduce its own cost — the reason the split is stored', async (t) => {
  // The rate depends on when the call was logged (DeepSeek peak vs off-peak), so the
  // clock is pinned to a Sunday: off-peak flash, $0.15 miss / $0.003 hit / $0.60 out.
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-27T02:00:00Z') });
  const repo = fakeRepo();
  await createDbUsageLogger({ aiUsageRepo: repo, consoleLogger: null })(entry());
  const [r] = repo.rows;

  const recomputed = (r.freshInputTokens * 0.15 + r.cachedTokens * 0.003 + r.completionTokens * 0.60) / 1e6;
  assert.ok(Math.abs(r.estimatedCostUsd - recomputed) < 1e-12);
  assert.ok(Math.abs(r.cacheSavingsUsd - (r.cachedTokens * (0.15 - 0.003)) / 1e6) < 1e-12);
});

test('job and application ids are carried through from call meta for attribution', async () => {
  const repo = fakeRepo();
  await createDbUsageLogger({ aiUsageRepo: repo, consoleLogger: null })(
    entry({ meta: { jobId: 'job-1', applicationId: 'app-1' } })
  );

  assert.equal(repo.rows[0].jobId, 'job-1');
  assert.equal(repo.rows[0].applicationId, 'app-1');
});

test('an unpriced model is flagged so its zero cost is not read as free', async () => {
  const repo = fakeRepo();
  await createDbUsageLogger({ aiUsageRepo: repo, consoleLogger: null })(
    entry({ provider: 'newprovider', model: 'unknown-model' })
  );

  assert.equal(repo.rows[0].unpriced, true);
  assert.equal(repo.rows[0].estimatedCostUsd, 0);
  assert.equal(repo.rows[0].promptTokens, 1244, 'tokens are still recorded; only the price is unknown');
});

test('a database failure NEVER breaks the model call it is reporting on', async () => {
  const errors = [];
  const brokenRepo = { create: async () => { throw new Error('connection refused'); } };
  const log = createDbUsageLogger({
    aiUsageRepo: brokenRepo,
    consoleLogger: null,
    onError: (err) => errors.push(err.message),
  });

  await log(entry()); // must resolve, not reject
  assert.deepEqual(errors, ['connection refused']);
});

test('the console line is still written even when persistence is unavailable', async () => {
  const lines = [];
  await createDbUsageLogger({
    aiUsageRepo: null,
    consoleLogger: (e) => lines.push(e.callType),
  })(entry());

  assert.deepEqual(lines, ['CANDIDATE_SCORE']);
});

test('a throwing console logger does not stop the row being persisted', async () => {
  const repo = fakeRepo();
  const errors = [];
  await createDbUsageLogger({
    aiUsageRepo: repo,
    consoleLogger: () => { throw new Error('stdout gone'); },
    onError: (err) => errors.push(err.message),
  })(entry());

  assert.equal(repo.rows.length, 1);
  assert.deepEqual(errors, ['stdout gone']);
});

test('a call with no cache hit records zero cached tokens rather than omitting the field', async () => {
  const repo = fakeRepo();
  await createDbUsageLogger({ aiUsageRepo: repo, consoleLogger: null })(
    entry({ usage: { prompt_tokens: 500, completion_tokens: 20 } })
  );

  assert.equal(repo.rows[0].cachedTokens, 0);
  assert.equal(repo.rows[0].freshInputTokens, 500);
  assert.equal(repo.rows[0].cacheSavingsUsd, 0);
});

// Every call of one rubric compile carries the same correlation id, so the usage
// page can count compiles, failed ones included.
test('the compile correlation id is persisted for grouping', async () => {
  const repo = fakeRepo();
  const log = createDbUsageLogger({ aiUsageRepo: repo, consoleLogger: null });
  await log(entry({ callType: 'JD_ANALYSIS', meta: { jobId: 'job-1', correlationId: 'compile-1' } }));
  await log(entry({ callType: 'CANDIDATE_SCORE', meta: { jobId: 'job-1' } }));
  assert.equal(repo.rows[0].correlationId, 'compile-1');
  assert.equal(repo.rows[1].correlationId, null);
});
