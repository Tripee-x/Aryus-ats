'use strict';

// The years-shortfall red flag is made in code and must survive the absence-flag classifier. The classifier only drops
// RUBRIC red_flag rules phrased as an absence ("No role ..."); the years flag is built from role dates and the computed
// figure AFTER computeScore, never from a rubric rule, so it must never be classified, even though its rule (a years
// floor) is described with "no" / "short" wording.
const test = require('node:test');
const assert = require('node:assert/strict');
const { isAbsenceFlag } = require('./absenceFlag');
const { derivedYearsRedFlagsFor } = require('./yearsGap');

test('the derived years-shortfall flag is not an absence flag, whichever way the rule is worded', () => {
    const evidenceItems = [{ rule_id: 'R1', verdict: 'partial', years_gap: { observed: 3.2, required: 4, shortfall: 0.8, verdict: 'partial', credit: 0.8 } }];
    const rulesById = new Map([['R1', { rule_id: 'R1', type: 'red_flag', description: 'No full-time role with 4+ years of experience' }]]);
    const flags = derivedYearsRedFlagsFor({ evidenceItems, rulesById, facts: { total_experience_years: 3.2 } });
    assert.equal(flags.length, 1);
    assert.equal(flags[0].derived, true);
    assert.equal(flags[0].score_penalty, 0);
    // The flag itself, and a rule row that carries it, are never dropped as an absence.
    assert.equal(isAbsenceFlag({ ...flags[0], type: 'red_flag', description: flags[0].note }), false);
    assert.equal(isAbsenceFlag({ ...flags[0], type: 'red_flag', description: 'No full-time role with 4+ years of experience' }), false);
});
