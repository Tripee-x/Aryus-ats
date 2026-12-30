'use strict';

/**
 * The v3 score scale (scoreModel.SCORE_SCALE_VERSION).
 *
 * One marker, `scoring_config.scale_version: 3`, written by every compile, switches three things together:
 *   - the requirements' share of the 100 depends on the level (60 / 55 / 45 / 35)
 *   - the headline IS the computed score: no banding, no cliff at the threshold
 *   - a missed stated requirement costs its own marks, raises a review reason and caps nothing
 * A frozen rubric without the marker must keep its own maths; scoreModel.test.js pins that
 * with fixtures stripped of the marker, and the first group below pins it against the same rubric WITH the marker.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { computeScore, scoringConfigOf, SCORE_SCALE_VERSION } = require('./scoreModel');
const {
    compileRubric, buildScoringConfig, levelOf, LEVEL_MUST_HAVE_SHARE, LEVEL_DEFAULTS, SCORING_CONFIG_DEFAULTS,
} = require('./rubricCompiler');
const { applyRuleRowsToDsl } = require('./rubricOverlay');

const verdicts = (map) => Object.entries(map).map(([rule_id, verdict]) => ({ rule_id, verdict, quote_verified: true }));

const sample = (extra = {}) => ({
    ...extra,
    scoring_rubric: {
        baseline_checks: [
            { rule_id: 'R1', check: 'Production Postgres work', weight: 5 },
            { rule_id: 'R2', check: 'Ships in a typed language', weight: 5 },
            { rule_id: 'R3', check: 'Has run on-call', weight: 5 },
        ],
        p0_weights: [
            { rule_id: 'P1', signal: 'Owned a service', weight: 60, resume_field: 'work_experience' },
            { rule_id: 'P2', signal: 'Shipped a migration', weight: 40, resume_field: 'work_experience' },
        ],
        red_flag_checks: [],
    },
});

// The same rubric as a frozen one carries it: a scoring_config with no scale_version, and the flat 30 share.
const asFrozenBeforeTheMarker = (config) => {
    const copy = JSON.parse(JSON.stringify(config));
    delete copy.scoring_config.scale_version;
    return copy;
};

const sumOf = (config, type) => config.rubric_dsl.rules
    .filter((r) => r.type === type && r.status !== 'disabled')
    .reduce((a, r) => a + Number(r.weight), 0);

// ── The marker and the level shares ──────────────────────────────────────────

test('a fresh compile carries the scale marker and the share of its level', () => {
    assert.equal(SCORE_SCALE_VERSION, 3);
    for (const [level, share] of [['entry', 60], ['mid', 55], ['senior', 45], ['staff', 35]]) {
        const config = compileRubric(sample(), { level });
        assert.equal(config.scoring_config.scale_version, SCORE_SCALE_VERSION, level);
        assert.equal(config.scoring_config.must_have_weight_share, share, level);
        // The pools follow the share: requirements hold `share` of the 100, the P0 signals the rest.
        assert.ok(Math.abs(sumOf(config, 'baseline') - share) < 0.5, `${level} requirements ${sumOf(config, 'baseline')}`);
        assert.ok(Math.abs(sumOf(config, 'p0') - (100 - share)) < 0.5, `${level} p0 ${sumOf(config, 'p0')}`);
    }
    assert.deepEqual({ ...LEVEL_MUST_HAVE_SHARE }, { entry: 60, mid: 55, senior: 45, staff: 35 });
});

test('a compile with no level named is a senior compile, as before', () => {
    assert.equal(compileRubric(sample()).scoring_config.must_have_weight_share, 45);
});

test('a recruiter-supplied share still wins over the level default', () => {
    const config = compileRubric(sample({ scoring_config: { must_have_weight_share: 20 } }), { level: 'entry' });
    assert.equal(config.scoring_config.must_have_weight_share, 20);
    assert.equal(config.scoring_config.scale_version, SCORE_SCALE_VERSION);
});

test('a carried or supplied scale_version cannot downgrade a compile: the compiler writes the marker, never reads it', () => {
    const config = compileRubric(sample({ scoring_config: { scale_version: 2 } }), { level: 'mid' });
    assert.equal(config.scoring_config.scale_version, SCORE_SCALE_VERSION);
});

test('levelOf: staff and above is 10 years or more asked for; the other cuts and unknown = mid are unchanged', () => {
    assert.equal(levelOf({ minExperience: 10 }), 'staff');
    assert.equal(levelOf({ minExperience: '12' }), 'staff');
    assert.equal(levelOf({ minExperience: 9 }), 'senior');
    assert.equal(levelOf({ minExperience: 7 }), 'senior');
    assert.equal(levelOf({ minExperience: 3 }), 'mid');
    assert.equal(levelOf({ minExperience: 1 }), 'entry');
    assert.equal(levelOf({ minExperience: 0 }), 'entry');
    for (const unknown of [{}, undefined, { minExperience: null }, { minExperience: '' }]) assert.equal(levelOf(unknown), 'mid');
});

test('staff judges on the senior thresholds: the level only changes the requirements share', () => {
    assert.deepEqual({ ...LEVEL_DEFAULTS.staff }, { ...SCORING_CONFIG_DEFAULTS });
    const staff = compileRubric(sample(), { level: 'staff' }).scoring_config;
    const senior = compileRubric(sample(), { level: 'senior' }).scoring_config;
    assert.equal(staff.p0_threshold, senior.p0_threshold);
    assert.equal(staff.min_coverage, senior.min_coverage);
});

test('buildScoringConfig with no scale named is the old config exactly: no marker, the flat 30', () => {
    assert.deepEqual(buildScoringConfig({}, 'entry'), { p0_threshold: 65, min_coverage: 0.5, must_have_credit_floor: 0.6, must_have_weight_share: 30 });
    assert.equal(buildScoringConfig({}, 'staff').must_have_weight_share, 30);
});

test('scoringConfigOf reads the seam: v1 has no config, v2 a config without the marker, v3 the marker', () => {
    assert.deepEqual([scoringConfigOf({}).graded, scoringConfigOf({}).scaled, scoringConfigOf({}).scaleVersion], [false, false, 1]);
    const frozen = asFrozenBeforeTheMarker(compileRubric(sample()));
    assert.deepEqual([scoringConfigOf(frozen).graded, scoringConfigOf(frozen).scaled, scoringConfigOf(frozen).scaleVersion], [true, false, 2]);
    const fresh = compileRubric(sample());
    assert.deepEqual([scoringConfigOf(fresh).graded, scoringConfigOf(fresh).scaled, scoringConfigOf(fresh).scaleVersion], [true, true, 3]);
});

test('the marker survives a recruiter edit of the draft (rows synced back onto the DSL)', () => {
    const config = compileRubric(sample(), { level: 'mid' });
    const rows = config.rubric_dsl.rules.map((r) => ({ ruleId: r.rule_id, status: r.status, description: r.description, weight: r.weight, hardFilter: Boolean(r.hard_filter) }));
    const synced = applyRuleRowsToDsl(config, rows);
    assert.equal(synced.scoring_config.scale_version, SCORE_SCALE_VERSION);
    assert.equal(synced.scoring_config.must_have_weight_share, 55);
});

// ── A rubric without the marker keeps the earlier maths ──────────────────────

test('a rubric without the marker scores byte-identically: banded headline, caps, no scale_version in the thresholds', () => {
    const config = asFrozenBeforeTheMarker(compileRubric(sample({ scoring_config: { must_have_weight_share: 30 } }), { level: 'mid' }));
    const everyRule = { R1: 'pass', R2: 'pass', R3: 'pass', P1: 'partial', P2: 'partial' };
    const out = computeScore({ result: { baseline_pass: true }, rubricConfig: config, evidenceItems: verdicts(everyRule) });
    // Baseline band: 30 + 0.39 x the computed score, whatever the share the rubric was frozen with.
    assert.equal(out.classification, 'Baseline');
    assert.equal(out.overallScore, Math.round(30 + (out.p0Score / 100) * 39));
    assert.notEqual(out.overallScore, out.p0Score);
    assert.equal('scale_version' in out.thresholds, false);
    assert.equal(out.statedMustHaveForcesReview, false);

    // The marker is the ONLY difference between the two rubrics, and it changes only the headline and what a miss does.
    const fresh = computeScore({ result: { baseline_pass: true }, rubricConfig: { ...config, scoring_config: { ...config.scoring_config, scale_version: 3 } }, evidenceItems: verdicts(everyRule) });
    for (const field of ['p0Score', 'realizedScore', 'evaluatedScore', 'coverage', 'mustHaveCredit', 'confidence', 'perRule']) {
        assert.deepEqual(fresh[field], out[field], field);
    }
    assert.equal(fresh.overallScore, fresh.p0Score);
});

// ── The headline is the computed score ───────────────────────────────────────

test('on the v3 scale the headline IS the computed score, whatever the verdicts', () => {
    const config = compileRubric(sample(), { level: 'mid' });
    const mixes = [
        { R1: 'pass', R2: 'pass', R3: 'pass', P1: 'pass', P2: 'pass' },
        { R1: 'pass', R2: 'pass', R3: 'pass', P1: 'partial', P2: 'partial' },
        { R1: 'pass', R2: 'partial', R3: 'fail', P1: 'partial', P2: 'fail' },
        { R1: 'fail', R2: 'fail', R3: 'fail', P1: 'fail', P2: 'fail' },
    ];
    for (const mix of mixes) {
        const out = computeScore({ result: { baseline_pass: true }, rubricConfig: config, evidenceItems: verdicts(mix) });
        assert.equal(out.overallScore, out.p0Score, JSON.stringify(mix));
        assert.equal(out.thresholds.scale_version, SCORE_SCALE_VERSION);
    }
});

test('a candidate who meets every requirement but is not exceptional does not score in the 50s', () => {
    const fresh = compileRubric(sample(), { level: 'mid' });
    const frozen = asFrozenBeforeTheMarker(compileRubric(sample({ scoring_config: { must_have_weight_share: 30 } }), { level: 'mid' }));
    const meetsAllNotExceptional = { R1: 'pass', R2: 'pass', R3: 'pass', P1: 'partial', P2: 'partial' };
    const before = computeScore({ result: { baseline_pass: true }, rubricConfig: frozen, evidenceItems: verdicts(meetsAllNotExceptional) });
    const after = computeScore({ result: { baseline_pass: true }, rubricConfig: fresh, evidenceItems: verdicts(meetsAllNotExceptional) });
    assert.ok(before.overallScore <= 60, `before: ${before.overallScore}`);
    assert.ok(after.overallScore >= 70, `after: ${after.overallScore}`);
});

test('no cliff at the threshold: 71 and 72 around a 72 bar read 71 and 72', () => {
    // P0-only rubric so the weights are exactly the marks; the 72 bar is the mid level's.
    const cliff = (passing) => compileRubric({
        scoring_rubric: { baseline_checks: [], p0_weights: [
            { rule_id: 'P1', signal: 'Owned a service', weight: passing, resume_field: 'work_experience' },
            { rule_id: 'P2', signal: 'Shipped a migration', weight: 100 - passing, resume_field: 'work_experience' },
        ] },
    }, { level: 'mid' });
    const at = (n) => computeScore({ result: { baseline_pass: true }, rubricConfig: cliff(n), evidenceItems: verdicts({ P1: 'pass', P2: 'fail' }) });
    const [under, over] = [at(71), at(72)];
    assert.equal(under.p0Score, 71);
    assert.equal(over.p0Score, 72);
    assert.equal(under.overallScore, 71);
    assert.equal(over.overallScore, 72);
    // The classification is still computed, for the stored enum, the sort and the second-opinion margin; it is just not a number.
    assert.equal(under.classification, 'Baseline');
    assert.equal(over.classification, 'P0');
    // The earlier scale shows 58 and 70 for the same two candidates.
    const old = (n) => computeScore({ result: { baseline_pass: true }, rubricConfig: asFrozenBeforeTheMarker(cliff(n)), evidenceItems: verdicts({ P1: 'pass', P2: 'fail' }) });
    assert.deepEqual([old(71).overallScore, old(72).overallScore], [58, 70]);
});

// ── A missed stated requirement costs its own marks and caps nothing ─────────

const statedRubric = (level = 'mid') => {
    const config = compileRubric({
        scoring_rubric: {
            baseline_checks: [
                { rule_id: 'M1', check: 'Domain: O2C, ERP, fintech, accounts receivable', weight: 7 },
                { rule_id: 'M2', check: 'Workflow management features', weight: 7 },
                { rule_id: 'M3', check: 'Data exchange modes', weight: 4.6 },
                { rule_id: 'M4', check: 'Analytical mindset', weight: 4.6 },
            ],
            p0_weights: [{ rule_id: 'P1', signal: 'Owned a module', weight: 100, resume_field: 'work_experience' }],
        },
    }, { level });
    for (const rule of config.rubric_dsl.rules) {
        if (rule.rule_id === 'M1') rule.required_by_description = { phrase: 'skills: O2C, ERP, Fintech, Account receivable experience.', matched: ['erp'] };
    }
    return config;
};
const allPass = { M1: 'pass', M2: 'pass', M3: 'pass', M4: 'pass', P1: 'pass' };

test('a stated must-have miss costs exactly its own weight, raises the review flag and caps nothing', () => {
    const config = statedRubric();
    const m1 = config.rubric_dsl.rules.find((r) => r.rule_id === 'M1');
    const met = computeScore({ result: { baseline_pass: true }, rubricConfig: config, evidenceItems: verdicts(allPass) });
    const missed = computeScore({ result: { baseline_pass: true }, rubricConfig: config, evidenceItems: verdicts({ ...allPass, M1: 'fail' }) });

    assert.equal(met.p0Score, 100);
    assert.equal(missed.p0Score, Math.round(100 - Number(m1.weight)), 'it cost its own marks and nothing else');
    assert.equal(missed.perRule.find((r) => r.rule_id === 'M1').earned, 0);
    assert.equal(missed.overallScore, missed.p0Score);

    // Recorded for the summary to explain, with the employer's phrase...
    assert.equal(missed.statedMustHaveMissed, true);
    assert.equal(missed.failedStatedMustHaves.length, 1);
    assert.match(missed.failedStatedMustHaves[0].phrase, /O2C, ERP, Fintech/);
    // ...routed to a person...
    assert.equal(missed.statedMustHaveForcesReview, true);
    assert.equal(met.statedMustHaveForcesReview, false);
    // ...and not a cap: the band is the ordinary one and the reason names no cap that did not happen.
    assert.equal(missed.classification, 'P0');
    assert.equal(missed.capReason, 'cleared_every_gate');
    assert.notEqual(missed.capReason, 'stated_must_have_missing');

    // The earlier scale caps the same candidate at Baseline.
    const old = computeScore({ result: { baseline_pass: true }, rubricConfig: asFrozenBeforeTheMarker(config), evidenceItems: verdicts({ ...allPass, M1: 'fail' }) });
    assert.equal(old.classification, 'Baseline');
    assert.equal(old.capReason, 'stated_must_have_missing');
    assert.equal(old.statedMustHaveForcesReview, false);
});

test('a miss that leaves the score under the bar says the score is under the bar, not that a cap held it', () => {
    const config = statedRubric();
    const out = computeScore({ result: { baseline_pass: true }, rubricConfig: config, evidenceItems: verdicts({ M1: 'fail', M2: 'fail', M3: 'pass', M4: 'pass', P1: 'partial' }) });
    assert.equal(out.statedMustHaveMissed, true);
    assert.equal(out.classification, 'Baseline');
    assert.equal(out.capReason, 'score_below_threshold');
});

test('a must-have credit floor miss caps nothing on the v3 scale, and is still measured', () => {
    const config = compileRubric({
        scoring_config: { must_have_credit_floor: 0.9 },
        scoring_rubric: {
            baseline_checks: [
                { rule_id: 'R1', check: 'Production Postgres work', weight: 5 },
                { rule_id: 'R2', check: 'Ships in a typed language', weight: 5 },
            ],
            p0_weights: [{ rule_id: 'P1', signal: 'Owned a service', weight: 100, resume_field: 'work_experience' }],
        },
    }, { level: 'mid' });
    const evidenceItems = verdicts({ R1: 'partial', R2: 'partial', P1: 'pass' });
    const out = computeScore({ result: { baseline_pass: true }, rubricConfig: config, evidenceItems });
    assert.ok(out.mustHaveCredit < out.mustHaveCreditFloor);
    assert.equal(out.mustHaveFloorMissed, true, 'still reported, for the summary to explain');
    assert.equal(out.classification, 'P0', 'but it holds no band down');
    assert.notEqual(out.capReason, 'must_have_credit_below_floor');
    assert.equal(out.capReason, 'cleared_every_gate');

    const old = computeScore({ result: { baseline_pass: true }, rubricConfig: asFrozenBeforeTheMarker(config), evidenceItems });
    assert.equal(old.classification, 'Baseline');
    assert.equal(old.capReason, 'must_have_credit_below_floor');
});

test('a gate ceiling still holds a candidate down on the v3 scale: only requirement misses do not cap', () => {
    const config = statedRubric();
    const out = computeScore({ result: { baseline_pass: true, gate_ceiling: 'Baseline' }, rubricConfig: config, evidenceItems: verdicts(allPass) });
    assert.equal(out.classification, 'Baseline');
    assert.equal(out.overallScore, out.p0Score, 'and the headline is still the computed score');
});
