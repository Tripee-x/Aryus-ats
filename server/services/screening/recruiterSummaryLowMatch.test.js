const test = require('node:test');
const assert = require('node:assert/strict');
const { buildRecruiterSummary } = require('./recruiterSummary');

// The label and the sentences beside it must agree.
//  - a Baseline row below 0.4 x the bar reads "Low match", and never "a maybe";
//  - "N% of the role's must-have weight met" is left out at 0 and beside a Low match (two percentages beside one
//    score confuse the reader);
//  - "Rubric score before the requirement" is for a legacy stored 'Reject' row only.
const build = (over = {}, metricsOver = {}) => buildRecruiterSummary({
    classification: 'Baseline',
    overall_score: 30,
    p0_score: 40,
    confidence: 'medium',
    field_matches: [],
    evidence_items: [],
    score_metrics: {
        coverage: 0.9, must_have_credit: 0.61, realized_score: 40,
        cap_reason: 'must_have_credit_below_floor',
        thresholds: { p0_threshold: 72 }, per_rule: [],
        ...metricsOver,
    },
    red_flags: [],
    strengths: [],
    ...over,
}, { candidateName: 'Priya Menon', rubricConfig: {} });

test('a Baseline row at 40 against a bar of 72 reads "Partial match", with the maybe sentence and the must-have weight percentage', () => {
    const s = build();
    // The band word is always beside the number.
    assert.equal(s.provisionalVerdict, '40/100 · Partial match');
    assert.match(s.reason, /essential requirements only partly \(61% of the role's must-have weight met\), so this is a maybe rather than a strong match\./);
    assert.doesNotMatch(s.reason, /of what the role requires/);
});

test('a Baseline row at 0 against a bar of 72 reads "Low match", with no "maybe" and no percentage', () => {
    const s = build({ p0_score: 0, overall_score: 30 }, { must_have_credit: 0.14, realized_score: 0 });
    assert.equal(s.provisionalVerdict, '0/100 · Low match');
    assert.equal(s.verdictLabel, '0/100 · Low match');
    assert.equal(s.reason, "0/100. Meets few of the role's essential requirements.");
    assert.doesNotMatch(JSON.stringify(s), /maybe rather|of what the role requires|must-have weight met/);
});

test('a 0% credit is left out rather than printed as "(0% ...)"', () => {
    const s = build({}, { must_have_credit: 0 });
    assert.equal(s.provisionalVerdict, '40/100 · Partial match');
    assert.equal(s.reason, "40/100. Meets the role's essential requirements only partly, so this is a maybe rather than a strong match.");
});

test('a Low match on the score-below-bar sentence drops "a reasonable fit, not a standout"', () => {
    const low = build({ p0_score: 12 }, { cap_reason: 'score_below_threshold' });
    assert.equal(low.reason, '12/100. Below the strong-match bar of 72.');
    const partial = build({ p0_score: 40 }, { cap_reason: 'score_below_threshold' });
    assert.match(partial.reason, /a reasonable fit, not a standout\.$/);
});

test('"Rubric score before the requirement" is printed for a legacy Reject row and for no other', () => {
    const metrics = { cap_reason: 'hard_requirement_failed', realized_score: 14 };
    const legacy = build({ classification: 'Reject', p0_score: 4 }, metrics);
    assert.match(legacy.reason, /Rubric score before the requirement: 14 out of 100\./);
    const current = build({ classification: 'Baseline', p0_score: 14 }, metrics);
    assert.doesNotMatch(current.reason, /Rubric score before/);
    assert.match(current.reason, /^14\/100\. Requirement not met: /);
});
