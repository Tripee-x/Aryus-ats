'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { secondOpinionRates } = require('./secondOpinionRates');

const ran = (reason, extra = {}) => ({ secondOpinionJson: { ran: true, reason, samples: 3, samples_failed: 0, agreed: true, rules_disagreed: 0, rules_softened: 0, rules_outvoted: 0, ...extra } });

test('each mode\'s escalation count comes from the stored reason, counts only', () => {
  const rows = [
    { secondOpinionJson: null },
    { secondOpinionJson: null },
    ran('computed P0 score 71 sits within 12 points of the 75 threshold'),
    ran('first pass was low confidence'),
    ran('flagged for human review on the first pass', { rules_outvoted: 1 }),
    // An escalation whose extra passes all failed still cost a call attempt.
    { secondOpinionJson: { ran: false, reason: 'computed P0 score 80 sits within 12 points of the 75 threshold', failed: 'provider down' } },
  ];
  const out = secondOpinionRates(rows);
  assert.equal(out.scored, 6);
  assert.deepEqual(out.modes.always, { escalated: 4, rate: 4 / 6 });
  assert.deepEqual(out.modes.near_threshold, { escalated: 2, rate: 2 / 6 });
  assert.deepEqual(out.modes.off, { escalated: 0, rate: 0 });
  // The stored passes that changed a rule, of the ones that ran.
  assert.equal(out.ranWithRuleChanges, 1);
  assert.equal(out.ran, 3);
});

test('an empty table reports zero rates, not NaN', () => {
  const out = secondOpinionRates([]);
  assert.equal(out.scored, 0);
  assert.equal(out.modes.always.rate, 0);
});

test('a run whose only change was a median resolution counts as a run with rule changes', () => {
  const out = secondOpinionRates([ran('first pass was low confidence', { rules_medianed: 1 })]);
  assert.equal(out.ranWithRuleChanges, 1);
});
