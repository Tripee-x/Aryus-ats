'use strict';
// The console line a person tails during a run shows rupees, never dollars.
const test = require('node:test');
const assert = require('node:assert/strict');
const { consoleUsageLogger } = require('./usageLogger');

const capture = (fn) => {
  const lines = [];
  const orig = console.log;
  console.log = (l) => lines.push(l);
  try { fn(); } finally { console.log = orig; }
  return lines;
};

test('the call log line prices the call and the cache saving in rupees', () => {
  const [line] = capture(() => consoleUsageLogger({
    callType: 'CANDIDATE_SCORE', provider: 'deepseek', model: 'deepseek-flash', latencyMs: 4700,
    usage: { prompt_tokens: 10100, completion_tokens: 1200, prompt_cache_hit_tokens: 8400, prompt_cache_miss_tokens: 1700 },
  }));
  assert.match(line, /₹\d/, line);
  assert.match(line, /saved ₹\d/, line);
  assert.equal(line.includes('$'), false, `no dollar sign in: ${line}`);
});
