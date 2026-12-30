const test = require('node:test');
const assert = require('node:assert/strict');

const {
    computeScore, scoreDrift, numberOrNull, P0_THRESHOLD, MIN_P0_COVERAGE, MAX_TOTAL_RED_FLAG_PENALTY,
} = require('./scoreModel');
const { compileRubric: compileCurrentRubric } = require('./rubricCompiler');
const { demoteOptionalSignals } = require('./demoteOptionalSignals');

// Every rubric in this file is built the way a frozen v2 rubric looks: a scoring_config with no `scale_version`.
// Frozen rubrics never recompile, so these tests pin the maths they keep being scored with. The v3 scale has its
// own tests in scoreScale.test.js, which compile for real.
const compileRubric = (input, ...rest) => {
    // The flat 30 share for every level, unless the fixture names a share of its own.
    const config = compileCurrentRubric({ ...input, scoring_config: { must_have_weight_share: 30, ...(input && input.scoring_config) } }, ...rest);
    delete config.scoring_config.scale_version;
    return config;
};

const rubric = (weights = [50, 30, 20]) => compileRubric({
    scoring_rubric: {
        baseline_checks: [{ rule_id: 'R1', check: 'Three years backend', reject_if_missing: true }],
        p0_weights: weights.map((weight, i) => ({
            rule_id: `P${i + 1}`, signal: `Signal ${i + 1}`, weight, resume_field: 'work_experience',
        })),
    },
});

const verdicts = (map) => Object.entries(map).map(([rule_id, verdict]) => ({
    rule_id, verdict, quote_verified: true,
}));

test('p0Score is the weighted share of rules passed, computed in code', () => {
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: rubric([50, 30, 20]),
        evidenceItems: verdicts({ P1: 'pass', P2: 'pass', P3: 'fail' }),
    });
    // 50 + 30 earned of 100 evaluated.
    assert.equal(out.p0Score, 80);
    assert.equal(out.coverage, 1);
});

test('a partial verdict earns half its weight', () => {
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: rubric([50, 50]),
        evidenceItems: verdicts({ P1: 'pass', P2: 'partial' }),
    });
    assert.equal(out.p0Score, 75);
});

test('the same verdicts always produce the same score', () => {
    const args = {
        result: { baseline_pass: true },
        rubricConfig: rubric([40, 35, 25]),
        evidenceItems: verdicts({ P1: 'pass', P2: 'partial', P3: 'pass' }),
    };
    const runs = Array.from({ length: 5 }, () => computeScore(args));
    assert.equal(new Set(runs.map(r => r.p0Score)).size, 1);
    assert.equal(new Set(runs.map(r => r.classification)).size, 1);
    assert.equal(new Set(runs.map(r => r.overallScore)).size, 1);
});

test('an unevaluated rule costs BOTH coverage and the realized score', () => {
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: rubric([50, 30, 20]),
        evidenceItems: verdicts({ P1: 'pass', P2: 'pass' }),
    });
    // P3 was never answered. Both readings are published and they differ, which is
    // the whole point: 80 of the 80 that could be judged, but only 80 of the 100 the
    // rubric actually asks for.
    assert.equal(out.evaluatedScore, 100);
    assert.equal(out.realizedScore, 80);
    assert.equal(out.p0Score, 80, 'the published number is the realized one');
    assert.equal(out.coverage, 0.8);
    assert.equal(out.evaluatedWeight, 80);
    assert.equal(out.perRule.find(r => r.rule_id === 'P3').verdict, 'not_evaluated');
});

test('needs_review earns nothing and still does not count as a failure', () => {
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: rubric([50, 50]),
        evidenceItems: verdicts({ P1: 'pass', P2: 'needs_review' }),
    });
    assert.equal(out.evaluatedScore, 100); // of what was decided, everything passed
    assert.equal(out.realizedScore, 50);   // of the whole rubric, half was shown
    assert.equal(out.coverage, 0.5);
    // Still not a failure: an undecided rule is reported as undecided, not as fail.
    assert.equal(out.perRule.find(r => r.rule_id === 'P2').verdict, 'needs_review');
    assert.equal(out.perRule.find(r => r.rule_id === 'P2').counted, false);
});

test('a high score on too little of the rubric cannot be P0', () => {
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: rubric([20, 40, 40]),
        evidenceItems: verdicts({ P1: 'pass' }),
    });
    assert.equal(out.evaluatedScore, 100);
    assert.equal(out.realizedScore, 20);
    assert.ok(out.coverage < MIN_P0_COVERAGE);
    assert.equal(out.classification, 'Baseline');
});

// A missed hard requirement is not a band of its own. The candidate is scored
// normally and banded by that score; the requirement's own marks are the only thing it costs.
test('a failed hard requirement is scored and banded like anyone else, never collapsed into 0-29', () => {
    const strong = computeScore({
        result: { baseline_pass: false },
        rubricConfig: rubric(),
        evidenceItems: verdicts({ P1: 'pass', P2: 'pass', P3: 'pass' }),
    });
    const empty = computeScore({
        result: { baseline_pass: false },
        rubricConfig: rubric(),
        evidenceItems: verdicts({ P1: 'fail', P2: 'fail', P3: 'fail' }),
    });

    assert.equal(strong.classification, 'P0', 'banded by score, not by the miss');
    assert.equal(strong.p0Score, 100);
    assert.equal(strong.overallScore, 100, 'the headline and the sort key are the ordinary ones');
    assert.equal(empty.classification, 'Baseline');
    assert.equal(empty.p0Score, 0);
    assert.equal(empty.overallScore, 30, 'the ordinary Baseline floor, not a 0-29 collapse');
    // The miss is still recorded, and still lowers confidence (a person should look).
    assert.equal(strong.baselinePass, false);
    assert.equal(strong.confidence, 'low');
});

test('overall score stays inside the band its classification implies', () => {
    const p0 = computeScore({
        result: { baseline_pass: true },
        rubricConfig: rubric([100]),
        evidenceItems: verdicts({ P1: 'pass' }),
    });
    assert.equal(p0.classification, 'P0');
    assert.ok(p0.overallScore >= 70 && p0.overallScore <= 100, String(p0.overallScore));

    const baseline = computeScore({
        result: { baseline_pass: true },
        rubricConfig: rubric([100]),
        evidenceItems: verdicts({ P1: 'partial' }),
    });
    assert.equal(baseline.classification, 'Baseline');
    assert.ok(baseline.overallScore >= 30 && baseline.overallScore <= 69, String(baseline.overallScore));
});

test('overall score is monotone in p0 score within a band', () => {
    const at = (verdictMap) => computeScore({
        result: { baseline_pass: true },
        rubricConfig: rubric([50, 30, 20]),
        evidenceItems: verdicts(verdictMap),
    });
    const weak = at({ P1: 'partial', P2: 'fail', P3: 'fail' });
    const better = at({ P1: 'pass', P2: 'fail', P3: 'fail' });
    assert.ok(better.p0Score > weak.p0Score);
    assert.ok(better.overallScore > weak.overallScore);
});

test('a hard-filter-only rubric scores a candidate who cleared the filters', () => {
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: compileRubric({
            scoring_rubric: { baseline_checks: [{ rule_id: 'R1', check: 'Licence', reject_if_missing: true }] },
        }),
        evidenceItems: verdicts({ R1: 'pass' }),
    });
    assert.equal(out.classification, 'P0');
    assert.equal(out.p0Score, 100);
});

test('confidence is derived from coverage and verification, not self-reported', () => {
    const strong = computeScore({
        result: { baseline_pass: true, confidence: 'low' },
        rubricConfig: rubric([50, 50]),
        evidenceItems: verdicts({ P1: 'pass', P2: 'pass' }),
    });
    assert.equal(strong.confidence, 'high');
    assert.equal(strong.modelReported.confidence, 'low');

    const unverified = computeScore({
        result: { baseline_pass: true, confidence: 'high' },
        rubricConfig: rubric([50, 50]),
        evidenceItems: [
            { rule_id: 'P1', verdict: 'pass', quote_verified: false },
            { rule_id: 'P2', verdict: 'pass', quote_verified: false },
        ],
    });
    assert.equal(unverified.confidence, 'low');
});

test('a degraded lens caps confidence at medium, never high', () => {
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: rubric([50, 50]),
        evidenceItems: verdicts({ P1: 'pass', P2: 'pass' }),
        lensDegraded: true,
    });
    // Pristine on every other axis — coverage, verification, no integrity flags,
    // no red flags — so without the lens degradation this would be 'high'.
    assert.equal(out.confidence, 'medium');
});

test('lensDegraded: false leaves the existing high path untouched', () => {
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: rubric([50, 50]),
        evidenceItems: verdicts({ P1: 'pass', P2: 'pass' }),
        lensDegraded: false,
    });
    assert.equal(out.confidence, 'high');
});

test('a degraded lens does not raise a low earned on other grounds', () => {
    // Failed baseline already forces 'low'. The lens cap must never overturn a
    // floor that was earned for a stronger reason — it only ever pulls 'high'
    // down to 'medium', it never pushes 'low' up.
    const out = computeScore({
        result: { baseline_pass: false },
        rubricConfig: rubric([50, 50]),
        evidenceItems: verdicts({ P1: 'pass', P2: 'pass' }),
        lensDegraded: true,
    });
    assert.equal(out.confidence, 'low');
});

test('a blocking resume-quality finding forces low confidence', () => {
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: rubric([100]),
        evidenceItems: verdicts({ P1: 'pass' }),
        quality: { blocking: ['No employment dates could be parsed'] },
    });
    assert.equal(out.confidence, 'low');
});

test('the model claim is preserved and its drift is measurable', () => {
    const out = computeScore({
        result: { baseline_pass: true, classification: 'P0', p0_score: 95, overall_score: 96 },
        rubricConfig: rubric([50, 30, 20]),
        evidenceItems: verdicts({ P1: 'pass', P2: 'fail', P3: 'fail' }),
    });
    assert.equal(out.p0Score, 50);
    assert.equal(out.classification, 'Baseline');
    assert.equal(out.modelReported.p0Score, 95);

    const drift = scoreDrift(out);
    assert.equal(drift.classificationChanged, true);
    assert.equal(drift.p0Delta, -45);
});

test('quote verification rate is reported over what was actually checked', () => {
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: rubric([50, 50]),
        evidenceItems: [
            { rule_id: 'P1', verdict: 'pass', quote_verified: true },
            { rule_id: 'P2', verdict: 'pass', quote_verified: false },
            { rule_id: 'R1', verdict: 'pass', quote_verified: null },
        ],
    });
    assert.equal(out.quotesChecked, 2);
    assert.equal(out.quotesVerified, 1);
    assert.equal(out.verifiedQuoteRate, 0.5);
});

test('computeScore never throws on malformed input', () => {
    assert.doesNotThrow(() => computeScore({ result: null, rubricConfig: null, evidenceItems: null }));
    assert.doesNotThrow(() => computeScore({ result: 'x', rubricConfig: [], evidenceItems: [1, 2] }));
});

test('P0 requires clearing the stated threshold, not merely leading the field', () => {
    const justUnder = computeScore({
        result: { baseline_pass: true },
        rubricConfig: rubric([70, 30]),
        evidenceItems: verdicts({ P1: 'pass', P2: 'fail' }),
    });
    assert.equal(justUnder.p0Score, 70);
    assert.ok(justUnder.p0Score < P0_THRESHOLD);
    assert.equal(justUnder.classification, 'Baseline');
});

test('a gate ceiling caps the computed classification', () => {
    const out = computeScore({
        result: { baseline_pass: true, gate_ceiling: 'Baseline' },
        rubricConfig: rubric([50, 30, 20]),
        evidenceItems: verdicts({ P1: 'pass', P2: 'pass', P3: 'pass' }),
    });
    assert.equal(out.p0Score, 100);
    assert.equal(out.classification, 'Baseline');
    assert.ok(out.overallScore <= 69);
});

test('the model saying Baseline does NOT cap a genuinely earned P0', () => {
    // The model's headline call is the unreliable thing being replaced. Only a
    // gate may hold a candidate down.
    const out = computeScore({
        result: { baseline_pass: true, classification: 'Baseline', p0_score: 40 },
        rubricConfig: rubric([50, 30, 20]),
        evidenceItems: verdicts({ P1: 'pass', P2: 'pass', P3: 'pass' }),
    });
    assert.equal(out.classification, 'P0');
});

test('a legacy Reject ceiling does not collapse a score into the low band', () => {
    // A stored or stubbed Reject ceiling must not collapse the score.
    const out = computeScore({
        result: { baseline_pass: false, gate_ceiling: 'Reject' },
        rubricConfig: rubric([100]),
        evidenceItems: verdicts({ P1: 'pass' }),
    });
    assert.notEqual(out.classification, 'Reject');
    assert.equal(out.p0Score, 100);
});

test('a rubric with NO rules endorses nobody', () => {
    // Reachable: the JD-analysis prompt returns empty signal arrays for a job
    // description it rates below 4/10, which compiles to an empty rubric. Without a
    // guard every applicant would come out P0/100/high because the engine had been
    // given nothing to check.
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: compileRubric({ scoring_rubric: { baseline_checks: [], p0_weights: [] } }),
        evidenceItems: [],
    });
    assert.equal(out.emptyRubric, true);
    assert.equal(out.classification, 'Baseline');
    assert.notEqual(out.classification, 'P0');
    assert.equal(out.confidence, 'low');
    assert.equal(out.coverage, 0);
});

test('a hard-filter-only rubric is still a real rubric', () => {
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: compileRubric({
            scoring_rubric: { baseline_checks: [{ rule_id: 'R1', check: 'Licence', reject_if_missing: true }] },
        }),
        evidenceItems: [{ rule_id: 'R1', verdict: 'pass', quote_verified: true }],
    });
    assert.equal(out.emptyRubric, false);
    assert.equal(out.classification, 'P0');
});

// ── The v1 guarantee ──────────────────────────────────────────────────────────
//
// A frozen rubric is never recompiled: its stored config is replayed exactly as it
// was written. So a v1 config carries no `scoring_config`, no rule carries a
// `predicate`, and no baseline rule carries a weight — and on that shape every v2
// behaviour must switch itself off. These tests are the byte-identity guarantee,
// pinned against hand-written v1 configs rather than against anything the current
// compiler produces (which would drift with it and prove nothing).

const V1_FROZEN = Object.freeze({
    rubric_dsl: {
        version: 'rubric-dsl-v1',
        rules: [
            { rule_id: 'R1', type: 'baseline', field_target: 'work_experience', description: 'Three years backend', weight: null, hard_filter: true, status: 'active' },
            { rule_id: 'R2', type: 'baseline', field_target: 'skills', description: 'Knows Postgres', weight: null, hard_filter: false, status: 'active' },
            { rule_id: 'P1', type: 'p0', field_target: 'work_experience', description: 'Owned a service', weight: 60, hard_filter: false, status: 'active' },
            { rule_id: 'P2', type: 'p0', field_target: 'work_experience', description: 'Shipped a migration', weight: 40, hard_filter: false, status: 'active' },
        ],
    },
    scoring_rubric: {
        baseline_checks: [
            { rule_id: 'R1', check: 'Three years backend', reject_if_missing: true },
            { rule_id: 'R2', check: 'Knows Postgres', reject_if_missing: false },
        ],
        p0_weights: [
            { rule_id: 'P1', signal: 'Owned a service', weight: 60 },
            { rule_id: 'P2', signal: 'Shipped a migration', weight: 40 },
        ],
    },
});

test('a frozen v1 rubric scores on evaluated weight, exactly as it always did', () => {
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: V1_FROZEN,
        evidenceItems: verdicts({ P1: 'pass' }), // P2 never answered
    });

    // The v1 answer: 60 of the 60 that could be judged. NOT the realized 60/100.
    assert.equal(out.p0Score, 100);
    assert.equal(out.coverage, 0.6);
    assert.equal(out.thresholds.graded, false);
    // Both readings are still surfaced — reporting them is not the same as scoring
    // on them, and a v1 rubric must keep scoring on the evaluated one.
    assert.equal(out.evaluatedScore, 100);
    assert.equal(out.realizedScore, 60);
});

test('a frozen v1 rubric never gives its baseline rules weight', () => {
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: V1_FROZEN,
        evidenceItems: verdicts({ P1: 'pass', P2: 'pass', R2: 'fail' }),
    });

    // R2 is a non-knockout baseline rule. Under v2 it would carry weight and its
    // `fail` would cost points; under v1 it is worth nothing and must stay so.
    assert.equal(out.totalWeight, 100);
    assert.equal(out.p0Score, 100);
    assert.equal(out.classification, 'P0');
    assert.equal(out.mustHaveCredit, null);
    assert.equal(out.mustHaveFloorMissed, false);
    assert.ok(!out.perRule.some((r) => r.rule_id === 'R2'));
});

test('a frozen v1 rubric uses the global thresholds, not per-rubric ones', () => {
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: V1_FROZEN,
        evidenceItems: verdicts({ P1: 'pass', P2: 'partial' }),
    });
    assert.equal(out.thresholds.p0_threshold, P0_THRESHOLD);
    assert.equal(out.thresholds.min_coverage, MIN_P0_COVERAGE);
    assert.equal(out.thresholds.must_have_credit_floor, null);
});

test('a v1 rubric ignores red-flag penalties entirely', () => {
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: V1_FROZEN,
        evidenceItems: verdicts({ P1: 'pass', P2: 'pass' }),
        redFlags: [{ rule_id: 'RF1', score_penalty: 15, evidence_quote: 'x' }],
    });
    assert.equal(out.redFlagPenalty, 0);
    assert.equal(out.p0Score, 100);
    // The flag's only effect here is to route to a human.
    assert.equal(out.redFlagsForceReview, true);
});

// ── The v2 behaviours, on a v2 rubric ────────────────────────────────────────

const v2Rubric = (overrides = {}) => compileRubric({
    scoring_config: overrides.scoring_config,
    scoring_rubric: {
        baseline_checks: [
            { rule_id: 'R1', check: 'Holds the licence the work requires', reject_if_missing: true },
            { rule_id: 'R2', check: 'Production Postgres work', reject_if_missing: false },
            { rule_id: 'R3', check: 'Ships in a typed language', reject_if_missing: false },
        ],
        p0_weights: [
            { rule_id: 'P1', signal: 'Owned a service', weight: 60, resume_field: 'work_experience' },
            { rule_id: 'P2', signal: 'Shipped a migration', weight: 40, resume_field: 'work_experience' },
        ],
        red_flag_checks: overrides.red_flag_checks || [],
    },
});

test('graded must-haves separate a candidate who clears the bar from one who scrapes past', () => {
    const config = v2Rubric();
    const strong = computeScore({
        result: { baseline_pass: true },
        rubricConfig: config,
        evidenceItems: verdicts({ R2: 'pass', R3: 'pass', P1: 'pass', P2: 'pass' }),
    });
    const scraped = computeScore({
        result: { baseline_pass: true },
        rubricConfig: config,
        evidenceItems: verdicts({ R2: 'partial', R3: 'partial', P1: 'pass', P2: 'pass' }),
    });

    // Under v1 these two scored identically — baseline checks were worth zero.
    assert.ok(strong.p0Score > scraped.p0Score, `${strong.p0Score} should beat ${scraped.p0Score}`);
    assert.equal(strong.mustHaveCredit, 1);
    assert.equal(scraped.mustHaveCredit, 0.5);
});

test('below the must-have credit floor a candidate cannot exceed Baseline', () => {
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: v2Rubric(),
        // Perfect on both P0 signals, weak on what the role actually requires.
        evidenceItems: verdicts({ R2: 'partial', R3: 'fail', P1: 'pass', P2: 'pass' }),
    });

    assert.ok(out.mustHaveCredit < out.mustHaveCreditFloor);
    assert.equal(out.mustHaveFloorMissed, true);
    assert.equal(out.classification, 'Baseline');
    assert.equal(out.capReason, 'must_have_credit_below_floor');
});

test('a knockout stays a pure gate and is never scored', () => {
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: v2Rubric(),
        evidenceItems: verdicts({ R1: 'pass', R2: 'pass', R3: 'pass', P1: 'pass', P2: 'pass' }),
    });
    assert.ok(!out.perRule.some((r) => r.rule_id === 'R1'), 'the knockout carries no weight');
    assert.equal(out.p0Score, 100);
    assert.equal(out.classification, 'P0');
});

test('per-rubric thresholds override the globals and travel with the rubric', () => {
    const lenient = v2Rubric({ scoring_config: { p0_threshold: 50, must_have_credit_floor: 0.2 } });
    const strict = v2Rubric({ scoring_config: { p0_threshold: 95, must_have_credit_floor: 0.2 } });
    const items = verdicts({ R2: 'pass', R3: 'partial', P1: 'pass', P2: 'partial' });

    const a = computeScore({ result: { baseline_pass: true }, rubricConfig: lenient, evidenceItems: items });
    const b = computeScore({ result: { baseline_pass: true }, rubricConfig: strict, evidenceItems: items });

    assert.equal(a.p0Score, b.p0Score, 'same evidence, same number');
    assert.equal(a.classification, 'P0');
    assert.equal(b.classification, 'Baseline');
    assert.equal(b.capReason, 'score_below_threshold');
    assert.equal(a.thresholds.p0_threshold, 50);
    assert.equal(b.thresholds.p0_threshold, 95);
});

test('a verified red flag can cost points, and the cost is bounded', () => {
    const config = v2Rubric({
        red_flag_checks: [{ rule_id: 'RF1', check: 'Passive contribution language', score_penalty: 10 }],
    });
    const items = verdicts({ R2: 'pass', R3: 'pass', P1: 'pass', P2: 'pass' });

    const clean = computeScore({ result: { baseline_pass: true }, rubricConfig: config, evidenceItems: items });
    const flagged = computeScore({
        result: { baseline_pass: true }, rubricConfig: config, evidenceItems: items,
        redFlags: [{ rule_id: 'RF1', score_penalty: 10, evidence_quote: 'x' }],
    });

    assert.equal(clean.p0Score, 100);
    assert.equal(flagged.p0Score, 90);
    assert.equal(flagged.redFlagPenalty, 10);

    // Bounded: a pile of flags can lower a score, never reject on arithmetic alone.
    const swarm = computeScore({
        result: { baseline_pass: true }, rubricConfig: config, evidenceItems: items,
        redFlags: Array.from({ length: 20 }, () => ({ rule_id: 'RF1', score_penalty: 15, evidence_quote: 'x' })),
    });
    assert.equal(swarm.redFlagPenalty, MAX_TOTAL_RED_FLAG_PENALTY);
    assert.notEqual(swarm.classification, 'Reject');
});

test('a penalised red flag forces review only when the candidate still lands P0', () => {
    const config = v2Rubric({
        red_flag_checks: [{ rule_id: 'RF1', check: 'Passive contribution language', score_penalty: 10 }],
    });
    const flag = [{ rule_id: 'RF1', score_penalty: 10, evidence_quote: 'x' }];

    // 100 - 10 = 90: still P0 with a verified risk on it — a human should look.
    const strong = computeScore({
        result: { baseline_pass: true }, rubricConfig: config, redFlags: flag,
        evidenceItems: verdicts({ R2: 'pass', R3: 'pass', P1: 'pass', P2: 'pass' }),
    });
    assert.equal(strong.classification, 'P0');
    assert.equal(strong.redFlagsForceReview, true);

    // 60 - 10 = 50: Baseline. The flag already cost its points; it is reported in
    // the summary, not escalated on top of the penalty.
    const middling = computeScore({
        result: { baseline_pass: true }, rubricConfig: config, redFlags: flag,
        evidenceItems: verdicts({ R2: 'pass', R3: 'pass', P1: 'pass', P2: 'fail' }),
    });
    assert.equal(middling.classification, 'Baseline');
    assert.equal(middling.redFlagPenalty, 10);
    assert.equal(middling.redFlagsForceReview, false);

    // A flag the rubric gave NO penalty to has done nothing yet — review is its
    // only effect, so it still forces one at any band.
    const unpriced = computeScore({
        result: { baseline_pass: true }, rubricConfig: config,
        redFlags: [{ rule_id: 'RF1', score_penalty: 0, evidence_quote: 'x' }],
        evidenceItems: verdicts({ R2: 'pass', R3: 'pass', P1: 'pass', P2: 'fail' }),
    });
    assert.equal(unpriced.redFlagsForceReview, true);
});

test('the cap reason names the one thing that decided the band', () => {
    const cleared = computeScore({
        result: { baseline_pass: true },
        rubricConfig: v2Rubric(),
        evidenceItems: verdicts({ R2: 'pass', R3: 'pass', P1: 'pass', P2: 'pass' }),
    });
    assert.equal(cleared.capReason, 'cleared_every_gate');

    const rejected = computeScore({
        result: { baseline_pass: false },
        rubricConfig: v2Rubric(),
        evidenceItems: verdicts({ R2: 'pass', R3: 'pass', P1: 'pass', P2: 'pass' }),
    });
    assert.equal(rejected.capReason, 'hard_requirement_failed');
});

/**
 * A requirement the DESCRIPTION ITSELF marked mandatory.
 *
 * The credit floor gates on the must-have pool as a fraction, so a single
 * requirement only reaches it by being heavy enough on its own. Here a "Must have
 * skills: ..." line compiles to one rule worth 6.939 of the 30-point pool, and
 * failing it alone leaves credit at 0.769 against a floor of 0.7. Without a separate
 * check, a candidate with none of what the employer called mandatory would stay
 * eligible for top match.
 */
const statedMustHaveRubric = () => {
    // Six graded must-haves, so the pool arithmetic is realistic: R2 is 6.939 of 30,
    // and failing it alone clears the 0.7 floor.
    const config = compileRubric({
        scoring_rubric: {
            baseline_checks: [
                { rule_id: 'M1', check: 'Domain: O2C, ERP, fintech, accounts receivable', weight: 7 },
                { rule_id: 'M2', check: 'Workflow management features', weight: 7 },
                { rule_id: 'M3', check: 'Data exchange modes', weight: 4.6 },
                { rule_id: 'M4', check: 'Analytical mindset', weight: 4.6 },
                { rule_id: 'M5', check: 'Customer-facing discovery', weight: 4.6 },
                { rule_id: 'M6', check: 'Documentation', weight: 2.3 },
            ],
            p0_weights: [{ rule_id: 'P1', signal: 'Owned a module', weight: 100, resume_field: 'work_experience' }],
        },
    });
    return config;
};

const markRule = (config, ruleId, phrase) => {
    for (const rule of config.rubric_dsl.rules) {
        if (rule.rule_id === ruleId) rule.required_by_description = { phrase, matched: ['erp', 'fintech'] };
    }
    return config;
};

const allPass = (ids) => verdicts(Object.fromEntries(ids.map((id) => [id, 'pass'])));

test('the must-have credit floor alone does NOT catch a single failed requirement', () => {
    // The gap this exists to close, pinned as a fact rather than described.
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: statedMustHaveRubric(),
        evidenceItems: [...allPass(['M2', 'M3', 'M4', 'M5', 'M6', 'P1']), { rule_id: 'M1', verdict: 'fail', quote_verified: true }],
    });

    assert.ok(out.mustHaveCredit > out.mustHaveCreditFloor, `credit ${out.mustHaveCredit} should clear the floor`);
    assert.equal(out.mustHaveFloorMissed, false);
    assert.equal(out.classification, 'P0');
});

test('failing a requirement the description called mandatory caps the candidate at Baseline', () => {
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: markRule(statedMustHaveRubric(), 'M1', 'skills: O2C, ERP, Fintech, Account receivable experience.'),
        evidenceItems: [...allPass(['M2', 'M3', 'M4', 'M5', 'M6', 'P1']), { rule_id: 'M1', verdict: 'fail', quote_verified: true }],
    });

    assert.equal(out.statedMustHaveMissed, true);
    assert.equal(out.classification, 'Baseline');
    assert.equal(out.capReason, 'stated_must_have_missing');
    // The employer's own phrase travels with the cap, so it can be explained by
    // quoting the description rather than by quoting a fraction.
    assert.equal(out.failedStatedMustHaves.length, 1);
    assert.equal(out.failedStatedMustHaves[0].rule_id, 'M1');
    assert.match(out.failedStatedMustHaves[0].phrase, /O2C, ERP, Fintech/);
});

test('a candidate who MEETS the stated must-have is not capped by it', () => {
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: markRule(statedMustHaveRubric(), 'M1', 'skills: O2C, ERP, Fintech.'),
        evidenceItems: allPass(['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'P1']),
    });

    assert.equal(out.statedMustHaveMissed, false);
    assert.equal(out.classification, 'P0');
    assert.deepEqual(out.failedStatedMustHaves, []);
});

test('a PARTIAL verdict on a stated must-have does not cap — it is credit, not absence', () => {
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: markRule(statedMustHaveRubric(), 'M1', 'skills: O2C, ERP, Fintech.'),
        evidenceItems: [...allPass(['M2', 'M3', 'M4', 'M5', 'M6', 'P1']), { rule_id: 'M1', verdict: 'partial', quote_verified: true }],
    });

    assert.equal(out.statedMustHaveMissed, false);
    assert.equal(out.classification, 'P0');
});

test('an UNDECIDED stated must-have does not cap — a parsing miss is not a missing requirement', () => {
    // It still costs coverage and the realized score, which is the honest price of
    // not knowing. Turning it into a cap would punish the candidate for the parser.
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: markRule(statedMustHaveRubric(), 'M1', 'skills: O2C, ERP, Fintech.'),
        evidenceItems: allPass(['M2', 'M3', 'M4', 'M5', 'M6', 'P1']),
    });

    assert.equal(out.statedMustHaveMissed, false);
    assert.deepEqual(out.failedStatedMustHaves, []);
    assert.ok(out.coverage < 1);
});

test('an unmarked rubric scores exactly as it did before the marker existed', () => {
    const evidence = [...allPass(['M2', 'M3', 'M4', 'M5', 'M6', 'P1']), { rule_id: 'M1', verdict: 'fail', quote_verified: true }];
    const before = computeScore({ result: { baseline_pass: true }, rubricConfig: statedMustHaveRubric(), evidenceItems: evidence });

    assert.equal(before.statedMustHaveMissed, false);
    assert.equal(before.classification, 'P0');
    assert.equal(before.capReason, 'cleared_every_gate');
});

// Number(null) and Number('') are both 0, so a model claim with no p0_score must
// not be recorded as a claim of 0, or scoreDrift would report the whole computed
// score as drift from a number the model never said.
test('numberOrNull: absent is null, not zero', () => {
    assert.equal(numberOrNull(null), null);
    assert.equal(numberOrNull(undefined), null);
    assert.equal(numberOrNull(''), null);
    assert.equal(numberOrNull('  '), null);
    assert.equal(numberOrNull(0), 0);
    assert.equal(numberOrNull('72'), 72);
    assert.equal(numberOrNull('not a number'), null);
});

test('a model claim with no p0_score records no claim and no drift', () => {
    const out = computeScore({
        result: { baseline_pass: true, classification: 'P0', p0_score: null, overall_score: '' },
        rubricConfig: rubric([50, 30, 20]),
        evidenceItems: verdicts({ P1: 'pass', P2: 'pass', P3: 'fail' }),
    });
    assert.equal(out.modelReported.p0Score, null);
    assert.equal(out.modelReported.overallScore, null);
    const drift = scoreDrift(out);
    assert.equal(drift.p0Delta, null);
    assert.equal(drift.overallDelta, null);
});

// ── A must-have the description calls optional is not a requirement ───────────
//
// A compile can turn "Python or R for analysis is a plus" into a graded must-have.
// A strong analyst without it could then fall below the must-have credit floor and
// be capped at Baseline for lacking what the employer called a plus.
// demoteOptionalSignals records the reading on the rule; the credit floor counts
// only what the role requires. The rule still earns points.
const optionalMustHaveRubric = () => compileRubric({
    scoring_config: { p0_threshold: 60, min_coverage: 0.6, must_have_credit_floor: 0.6 },
    scoring_rubric: {
        baseline_checks: [
            { rule_id: 'R2', check: 'Advanced SQL', weight: 7.5 },
            { rule_id: 'R3', check: 'A/B tests', weight: 7.5 },
            { rule_id: 'R6', check: 'Python or R, or fintech exposure', weight: 3.8 },
        ],
        p0_weights: [{ rule_id: 'P1', signal: 'Owned a funnel', weight: 100, resume_field: 'work_experience' }],
    },
});

const markOptional = (config, ruleId) => {
    for (const rule of config.rubric_dsl.rules) {
        if (rule.rule_id === ruleId) rule.demoted_as_optional = { from: rule.weight, because: 'Python or R for analysis' };
    }
    return config;
};

const analyst = verdicts({ R2: 'pass', R3: 'partial', R6: 'fail', P1: 'pass' });

test('a must-have the description calls optional does not count toward the must-have credit floor', () => {
    const control = computeScore({ result: { baseline_pass: true }, rubricConfig: optionalMustHaveRubric(), evidenceItems: analyst });
    assert.equal(control.capReason, 'must_have_credit_below_floor', 'the unmarked rubric caps this candidate');

    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: markOptional(optionalMustHaveRubric(), 'R6'),
        evidenceItems: analyst,
    });
    assert.equal(out.mustHaveFloorMissed, false);
    assert.equal(out.mustHaveCredit, 0.75);
    assert.equal(out.classification, 'P0');
    // Still scored: failing it costs the same points as before.
    assert.equal(out.p0Score, control.p0Score);
});

// The production path, not a hand-applied mark. demoteOptionalSignals runs on the
// reconciled config, where both copies of a weight share one scale. R6 compiles to
// 5.8, already at or below the demotion floor (half the lightest stated must-have,
// 12.1 x 0.5 = 6), so its weight does not move. It must still get the mark, or it
// keeps counting toward the credit floor.
const OPTIONAL_MUST_HAVE_JD = [
    'Requirements',
    '- Advanced SQL (window functions, CTEs) is mandatory.',
    '- Experience designing and analysing A/B tests.',
    '- Python or R for analysis is a plus.',
].join('\n');

const lightOptionalMustHaveRubric = () => {
    const config = compileRubric({
        scoring_config: { p0_threshold: 60, min_coverage: 0.6, must_have_credit_floor: 0.62 },
        scoring_rubric: {
            baseline_checks: [
                { rule_id: 'R2', check: 'Advanced SQL', weight: 7.5, jd_quote: 'Advanced SQL (window functions, CTEs) is mandatory.' },
                { rule_id: 'R3', check: 'A/B tests', weight: 7.5, jd_quote: 'Experience designing and analysing A/B tests.' },
                { rule_id: 'R6', check: 'Python or R used for analysis', weight: 3.6, jd_quote: 'Python or R for analysis is a plus.' },
            ],
            p0_weights: [{ rule_id: 'P1', signal: 'Owned a funnel', weight: 100, resume_field: 'work_experience' }],
        },
    });
    for (const check of config.scoring_rubric.baseline_checks) {
        check.weight = config.rubric_dsl.rules.find((r) => r.rule_id === check.rule_id).weight;
    }
    return config;
};

test('an optional must-have already below the demotion floor is still left out of the credit floor', () => {
    const control = computeScore({ result: { baseline_pass: true }, rubricConfig: lightOptionalMustHaveRubric(), evidenceItems: analyst });
    assert.equal(control.capReason, 'must_have_credit_below_floor', 'unmarked, R6 caps this candidate');

    const config = lightOptionalMustHaveRubric();
    assert.deepEqual(demoteOptionalSignals(config, OPTIONAL_MUST_HAVE_JD), [], 'already below the floor: no weight moves');
    const r6 = config.rubric_dsl.rules.find((r) => r.rule_id === 'R6');
    assert.equal(r6.weight, 5.8);
    assert.ok(r6.demoted_as_optional, 'the optional reading is still recorded');

    const out = computeScore({ result: { baseline_pass: true }, rubricConfig: config, evidenceItems: analyst });
    assert.equal(out.mustHaveFloorMissed, false);
    assert.equal(out.mustHaveCredit, 0.75);
    assert.equal(out.classification, 'P0');
    assert.equal(out.p0Score, control.p0Score);
});

test('an optional must-have is never a stated must-have, even if both marks are present', () => {
    const config = markOptional(optionalMustHaveRubric(), 'R6');
    for (const rule of config.rubric_dsl.rules) {
        if (rule.rule_id === 'R6') rule.required_by_description = { phrase: 'Python or R', matched: [] };
    }
    const out = computeScore({ result: { baseline_pass: true }, rubricConfig: config, evidenceItems: analyst });
    assert.equal(out.statedMustHaveMissed, false);
});

// ── A missed requirement cuts only its own marks ─────────────────────────────
//
// See docs/ATS_SCORING_STRATEGY.md. A years requirement that is not met loses that
// rule's marks and nothing else changes: same arithmetic, same bands, same headline
// as everyone. A separate low band would put a candidate one year short of the floor
// at 23 beside a comparable candidate who cleared it at 80.

const { BAND } = require('./scoreModel');
const { headlineScore } = require('./headlineScore');

const missed = (weights, map, extra = {}) => computeScore({
    result: { baseline_pass: false, ...extra },
    rubricConfig: rubric(weights),
    evidenceItems: verdicts(map),
});
const met = (weights, map) => computeScore({
    result: { baseline_pass: true },
    rubricConfig: rubric(weights),
    evidenceItems: verdicts(map),
});

test('the low-match formula is retired: no lowMatchScore export, and the band constant stays for old rows only', () => {
    assert.equal(require('./scoreModel').lowMatchScore, undefined);
    assert.deepEqual(BAND.REJECT, [0, 29], 'legacy stored rows still name this band');
});

test('strong but narrowly short: the headline is the normal score, not round(80 x 29 / 100) = 23', () => {
    const out = missed([80, 20], { P1: 'pass', P2: 'fail' });
    assert.equal(out.realizedScore, 80);
    assert.equal(out.p0Score, 80);
    assert.equal(out.overallScore, met([80, 20], { P1: 'pass', P2: 'fail' }).overallScore,
        'the same number a candidate who cleared the requirement with the same verdicts gets');
    assert.equal(out.classification, 'P0');
});

test('realised 6 with a missed requirement headlines at 6', () => {
    const out = missed([6, 94], { P1: 'pass', P2: 'fail' });
    assert.equal(out.realizedScore, 6);
    assert.equal(out.p0Score, 6);
    assert.equal(out.classification, 'Baseline');
    assert.equal(out.overallScore, met([6, 94], { P1: 'pass', P2: 'fail' }).overallScore);
    assert.equal(out.capReason, 'hard_requirement_failed', 'the miss is still named as the reason a person should look');
});

test('realised 0 is 0 because nothing was found, not because of the miss', () => {
    const out = missed([50, 50], { P1: 'fail', P2: 'fail' });
    assert.equal(out.realizedScore, 0);
    assert.equal(out.p0Score, 0);
});

test('a scored years rule at 0 costs exactly its own marks and nothing else', () => {
    // R1 is the years rule (weight 20, Not met); P1 and P2 are met. Same rubric, same other verdicts.
    const config = compileRubric({
        scoring_rubric: {
            baseline_checks: [{ rule_id: 'HF', check: 'Seven years', reject_if_missing: true }],
            p0_weights: [
                { rule_id: 'P1', signal: 'Years band', weight: 20, resume_field: 'work_experience' },
                { rule_id: 'P2', signal: 'Owned a system', weight: 50, resume_field: 'work_experience' },
                { rule_id: 'P3', signal: 'Mentored', weight: 30, resume_field: 'work_experience' },
            ],
        },
    });
    const yearsMet = computeScore({
        result: { baseline_pass: true }, rubricConfig: config,
        evidenceItems: verdicts({ P1: 'pass', P2: 'pass', P3: 'pass' }),
    });
    const yearsMissed = computeScore({
        result: { baseline_pass: false }, rubricConfig: config,
        evidenceItems: verdicts({ P1: 'fail', P2: 'pass', P3: 'pass' }),
    });
    assert.equal(yearsMet.p0Score, 100);
    assert.equal(yearsMissed.p0Score, 80, 'exactly the years rule\'s 20 marks are gone');
    assert.equal(yearsMissed.classification, 'P0', 'banded by the score it has, like anyone else');
    const perRule = Object.fromEntries(yearsMissed.perRule.map((r) => [r.rule_id, r.earned]));
    assert.deepEqual(perRule, { P1: 0, P2: 50, P3: 30 });
});

test('a verified red-flag penalty applies to a missed-requirement candidate exactly as to anyone', () => {
    // The red-flag penalty applies to a candidate who missed a requirement, as to anyone.
    const config = { ...rubric([50, 50]), scoring_config: { p0_threshold: 75, min_coverage: 0.6 } };
    const flag = [{ rule_id: 'RF1', score_penalty: 8 }];
    const a = computeScore({ result: { baseline_pass: false }, rubricConfig: config,
        evidenceItems: verdicts({ P1: 'pass', P2: 'fail' }), redFlags: flag });
    const b = computeScore({ result: { baseline_pass: true }, rubricConfig: config,
        evidenceItems: verdicts({ P1: 'pass', P2: 'fail' }), redFlags: flag });
    assert.equal(a.p0Score, b.p0Score);
    assert.equal(a.overallScore, b.overallScore);
});

test('coverage still limits a missed-requirement candidate the same way it limits anyone', () => {
    // A P0-strength score earned from 40% of the rubric is reported as what it is, not promoted:
    // the miss does not switch the coverage report off.
    // (Only a v1 rubric, which scores on what was evaluated, can do this: no scoring_config.)
    const rubricConfig = { rubric_dsl: { rules: [
        { rule_id: 'P1', type: 'p0', weight: 40, status: 'active' },
        { rule_id: 'P2', type: 'p0', weight: 60, status: 'active' },
    ] } };
    const out = computeScore({
        result: { baseline_pass: false }, rubricConfig, evidenceItems: verdicts({ P1: 'pass' }),
    });
    const same = computeScore({
        result: { baseline_pass: true }, rubricConfig, evidenceItems: verdicts({ P1: 'pass' }),
    });
    assert.equal(same.coverageLimited, true, 'fixture sanity: this is a coverage-limited score');
    assert.equal(out.coverageLimited, true);
    assert.equal(out.classification, same.classification);
});

test('headlineScore reads the ordinary number and the ordinary band for a missed-requirement candidate', () => {
    for (const [weights, map] of [
        [[80, 20], { P1: 'pass', P2: 'fail' }],
        [[6, 94], { P1: 'pass', P2: 'fail' }],
        [[50, 50], { P1: 'fail', P2: 'fail' }],
    ]) {
        const out = missed(weights, map);
        const row = { p0Score: out.p0Score, overallScore: out.overallScore, classification: out.classification };
        assert.equal(headlineScore(row).p0Score, out.p0Score);
        assert.notEqual(headlineScore(row).bandLabel, 'Low match', 'the low band belongs to old rows only');
    }
});

// The five stored fixture resumes, through computeScore, with their frozen rubric's
// own weights and the per-rule verdicts stored for each of them
// (CandidateScore.scoreMetricsJson.per_rule / red_flags).
const FIXTURE_RUBRIC = {
    scoring_config: { min_coverage: 0.6, p0_threshold: 75, must_have_credit_floor: 0.6667, must_have_weight_share: 30 },
    rubric_dsl: {
        rules: [
            { rule_id: 'R1', type: 'baseline', weight: 5, hard_filter: false, status: 'active' },
            { rule_id: 'R2', type: 'baseline', weight: 6, hard_filter: false, status: 'active' },
            { rule_id: 'R4', type: 'baseline', weight: 5, hard_filter: false, status: 'active' },
            { rule_id: 'R5', type: 'baseline', weight: 5, hard_filter: false, status: 'active' },
            { rule_id: 'R6', type: 'baseline', weight: 5, hard_filter: false, status: 'active' },
            { rule_id: 'R4b', type: 'baseline', weight: 5, hard_filter: false, status: 'disabled' },
            { rule_id: 'P1', type: 'p0', weight: 26, status: 'active' },
            { rule_id: 'P2', type: 'p0', weight: 22, status: 'active' },
            { rule_id: 'P3', type: 'p0', weight: 15, status: 'active' },
            { rule_id: 'P4', type: 'p0', weight: 11, status: 'active' },
            { rule_id: 'RF2', type: 'red_flag', weight: null, status: 'active', score_penalty: 8 },
            { rule_id: 'RF4', type: 'red_flag', weight: null, status: 'active', score_penalty: 8 },
            {
                rule_id: 'HF-MIN-YEARS-7', type: 'baseline', weight: null, hard_filter: true, status: 'active',
                evaluator: 'deterministic', predicate: { type: 'min_years', field: 'total_experience_years', value: 7 },
            },
        ],
    },
};
const AUDIT_FIVE = [
    { name: 'Rohan', met: true, flags: [], verdicts: 'pass pass pass pass pass | pass partial pass pass' },
    { name: 'Vikram', met: true, flags: [], verdicts: 'partial pass pass pass partial | partial partial pass partial' },
    { name: 'Sneha', met: true, flags: [], verdicts: 'pass pass pass pass partial | partial partial partial partial' },
    { name: 'Ananya', met: false, flags: ['RF4'], verdicts: 'fail pass fail fail fail | fail fail fail fail' },
    { name: 'Karan', met: false, flags: ['RF2', 'RF4'], verdicts: 'fail fail fail fail fail | fail fail fail fail' },
];
const auditScore = (c) => {
    const [must, p0] = c.verdicts.split('|').map((s) => s.trim().split(/\s+/));
    const map = {};
    ['R1', 'R2', 'R4', 'R5', 'R6'].forEach((id, i) => { map[id] = must[i]; });
    ['P1', 'P2', 'P3', 'P4'].forEach((id, i) => { map[id] = p0[i]; });
    return computeScore({
        result: { baseline_pass: c.met },
        rubricConfig: FIXTURE_RUBRIC,
        evidenceItems: verdicts(map),
        redFlags: c.flags.map((id) => ({ rule_id: id, score_penalty: 8 })),
    });
};

test('the five stored candidates: everyone is scored the same way; the miss costs only its own rule', () => {
    const out = Object.fromEntries(AUDIT_FIVE.map((c) => [c.name, auditScore(c)]));
    // The candidates who met the requirement.
    assert.equal(out.Rohan.p0Score, 89);
    assert.equal(out.Vikram.p0Score, 66);
    assert.equal(out.Sneha.p0Score, 61);
    // Ananya: realised 6 less the verified RF4 penalty (8) is the ordinary 0. Karan: realised 0. Neither number is
    // produced by the miss.
    assert.equal(out.Ananya.realizedScore, 6);
    assert.equal(out.Ananya.p0Score, 0);
    assert.equal(out.Ananya.overallScore, 30, 'the ordinary Baseline floor');
    assert.equal(out.Karan.realizedScore, 0);
    assert.equal(out.Karan.p0Score, 0);
    assert.notEqual(out.Ananya.classification, 'Reject');
    assert.notEqual(out.Karan.classification, 'Reject');
    // One order, whichever number is read.
    const order = (key) => AUDIT_FIVE.map((c) => c.name).sort((a, b) => out[b][key] - out[a][key]);
    assert.deepEqual(order('p0Score').slice(0, 3), ['Rohan', 'Vikram', 'Sneha']);
    assert.deepEqual(order('overallScore').slice(0, 3), ['Rohan', 'Vikram', 'Sneha']);
});

// ── Interview probes and the matched clause ──────────────────────────────────
//
// A probe is a question for the interviewer. It is never weighted, never a gate and never
// moves a score, a band or a coverage figure; a verdict that carries a matched clause scores
// exactly like one that does not.

const withProbe = (config, probe = {}) => ({
    ...config,
    rubric_dsl: {
        ...config.rubric_dsl,
        rules: [
            ...config.rubric_dsl.rules,
            {
                rule_id: 'IP1', type: 'interview_probe', status: 'active', weight: null, hard_filter: false,
                description: 'Ask what was tried and abandoned on the settlement engine, and why.',
                ...probe,
            },
        ],
    },
});

const stripVolatile = (out) => JSON.parse(JSON.stringify(out));

test('a probe changes nothing: score, band, coverage and per-rule rows are identical with and without one', () => {
    const base = rubric([50, 30, 20]);
    const args = (config) => ({
        result: { baseline_pass: true },
        rubricConfig: config,
        evidenceItems: verdicts({ P1: 'pass', P2: 'partial', P3: 'fail' }),
    });
    const without = computeScore(args(base));
    const withOne = computeScore(args(withProbe(base)));
    assert.deepEqual(stripVolatile(withOne), stripVolatile(without));
    assert.equal(withOne.perRule.some((r) => r.rule_id === 'IP1'), false, 'a probe never enters per_rule');
});

test('a probe carrying a weight, a hard_filter flag and a model verdict still changes nothing', () => {
    const base = rubric([50, 30, 20]);
    const evidence = [...verdicts({ P1: 'pass', P2: 'partial', P3: 'fail' }), { rule_id: 'IP1', verdict: 'fail', quote_verified: true }];
    const clean = computeScore({ result: { baseline_pass: true }, rubricConfig: base, evidenceItems: verdicts({ P1: 'pass', P2: 'partial', P3: 'fail' }) });
    const noisy = computeScore({
        result: { baseline_pass: true },
        rubricConfig: withProbe(base, { weight: 40, hard_filter: true, type: 'interview_probe' }),
        evidenceItems: evidence,
    });
    assert.equal(noisy.p0Score, clean.p0Score);
    assert.equal(noisy.classification, clean.classification);
    assert.equal(noisy.totalWeight, clean.totalWeight);
    assert.equal(noisy.coverage, clean.coverage);
    assert.equal(noisy.perRule.length, clean.perRule.length);
});

test('a rubric whose only rule is a probe asks nothing - it is an empty rubric, exactly as with no rules', () => {
    const empty = { rubric_dsl: { rules: [] }, scoring_rubric: {} };
    const probeOnly = withProbe(empty);
    const a = computeScore({ result: {}, rubricConfig: empty, evidenceItems: [] });
    const b = computeScore({ result: {}, rubricConfig: probeOnly, evidenceItems: [] });
    assert.equal(b.emptyRubric, true);
    assert.equal(b.capReason, 'empty_rubric');
    assert.equal(b.classification, a.classification);
    assert.equal(b.p0Score, a.p0Score);
    assert.equal(b.confidence, 'low');
});

test('the matched clause rides on per_rule when the verdict carries one, and is absent for an old verdict', () => {
    const out = computeScore({
        result: { baseline_pass: true },
        rubricConfig: rubric([50, 30, 20]),
        evidenceItems: [
            { rule_id: 'P1', verdict: 'pass', quote_verified: true, matched_clause: 'pass', clause_excerpt: 'owned the schema' },
            { rule_id: 'P2', verdict: 'partial', quote_verified: true, matched_clause: 'partial' },
            { rule_id: 'P3', verdict: 'fail', quote_verified: true },
        ],
    });
    const byId = Object.fromEntries(out.perRule.map((r) => [r.rule_id, r]));
    assert.equal(byId.P1.matched_clause, 'pass');
    assert.equal(byId.P2.matched_clause, 'partial');
    assert.equal(Object.prototype.hasOwnProperty.call(byId.P3, 'matched_clause'), false, 'an old verdict has no such key');
    // The excerpt is model text; scoreMetricsJson is "rule ids and verdicts only".
    assert.equal(Object.prototype.hasOwnProperty.call(byId.P1, 'clause_excerpt'), false);
});

test('a matched clause never moves the score: the same verdicts score the same with and without it', () => {
    const plain = verdicts({ P1: 'pass', P2: 'partial', P3: 'fail' });
    const clauses = { P1: 'pass', P2: 'partial', P3: 'fails' };
    const annotated = plain.map((e) => ({ ...e, matched_clause: clauses[e.rule_id], clause_excerpt: 'x' }));
    const a = computeScore({ result: { baseline_pass: true }, rubricConfig: rubric([50, 30, 20]), evidenceItems: plain });
    const b = computeScore({ result: { baseline_pass: true }, rubricConfig: rubric([50, 30, 20]), evidenceItems: annotated });
    for (const key of ['p0Score', 'overallScore', 'classification', 'coverage', 'realizedScore', 'evaluatedScore', 'confidence', 'capReason']) {
        assert.equal(b[key], a[key], key);
    }
});
