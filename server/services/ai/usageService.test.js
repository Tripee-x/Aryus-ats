'use strict';
// The attribution endpoint speaks rupees, and it is wired: getServices() must build aiUsageService, or
// GET /ai-usage/attribution answers 500.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAiUsageService } = require('./usageService');
const { createAiUsageRepository } = require('../../db/repositories/aiUsageRepository');

const fakeDb = (calls) => ({
  aiUsageLog: { groupBy: async (args) => { calls.push(args); return []; } },
  job: { findMany: async () => [] },
  application: { findMany: async () => [] },
});

test('attribution turns the range key into a window and sums rupees only', async () => {
  const calls = [];
  const service = createAiUsageService({ aiUsageRepo: createAiUsageRepository(fakeDb(calls)), now: () => new Date('2026-09-30T10:00:00Z') });
  await service.attribution({ range: '7d' });
  assert.equal(calls.length, 2);
  for (const c of calls) {
    assert.equal(c.where.createdAt.gte.toISOString(), '2026-09-23T10:00:00.000Z');
    assert.deepEqual(Object.keys(c._sum).sort(), ['estimatedCostInr', 'totalTokens']);
  }
});

test('byOutcome sums rupees only', async () => {
  const calls = [];
  await createAiUsageRepository(fakeDb(calls)).byOutcome({});
  assert.deepEqual(Object.keys(calls[0]._sum).sort(), ['estimatedCostInr', 'totalTokens']);
});
