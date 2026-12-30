const test = require('node:test');
const assert = require('node:assert/strict');
const { applyRuleRowsToDsl } = require('./rubricOverlay');
const { hardFilterRules, hardFilterBudget } = require('./rubricCompiler');
const { enforceHardFilters } = require('./hardFilterGate');

const dsl = () => ({
    version: 'rubric-dsl-v2',
    rubric_dsl: {
        rules: [
            { rule_id: 'R1', type: 'baseline', description: 'Three years backend', weight: 10, hard_filter: false, status: 'active' },
            { rule_id: 'P1', type: 'p0', description: 'Owned a service', weight: 60.5, hard_filter: false, status: 'active' },
            { rule_id: 'RF1', type: 'red_flag', description: 'Coordination language', weight: null, score_penalty: 10, hard_filter: false, status: 'active' },
        ],
    },
    scoring_config: { p0_threshold: 75 },
});

const row = (over) => ({ ruleId: 'R1', type: 'baseline', description: '', weight: null, hardFilter: false, status: 'active', scorePenalty: null, ...over });

test('a disabled row disables the DSL rule', () => {
    const out = applyRuleRowsToDsl(dsl(), [row({ ruleId: 'P1', type: 'p0', status: 'disabled', weight: 60 })]);
    assert.equal(out.rubric_dsl.rules.find((r) => r.rule_id === 'P1').status, 'disabled');
});

test('making a row mandatory sets hard_filter and drops its weight from the scored pool', () => {
    const out = applyRuleRowsToDsl(dsl(), [row({ ruleId: 'R1', hardFilter: true, weight: 10 })]);
    const r1 = out.rubric_dsl.rules.find((r) => r.rule_id === 'R1');
    assert.equal(r1.hard_filter, true);
    assert.equal(r1.weight, null);
});

test('a row weight replaces the compiled weight', () => {
    const out = applyRuleRowsToDsl(dsl(), [row({ ruleId: 'P1', type: 'p0', weight: 20 })]);
    assert.equal(out.rubric_dsl.rules.find((r) => r.rule_id === 'P1').weight, 20);
});

test('a null row weight keeps the compiled weight — the compiler wrote a decimal the row rounded away', () => {
    const out = applyRuleRowsToDsl(dsl(), [row({ ruleId: 'P1', type: 'p0', weight: null })]);
    assert.equal(out.rubric_dsl.rules.find((r) => r.rule_id === 'P1').weight, 60.5);
});

test('a red-flag row penalty replaces the compiled score_penalty; null keeps it', () => {
    const edited = applyRuleRowsToDsl(dsl(), [row({ ruleId: 'RF1', type: 'red_flag', scorePenalty: 7 })]);
    assert.equal(edited.rubric_dsl.rules.find((r) => r.rule_id === 'RF1').score_penalty, 7);
    const kept = applyRuleRowsToDsl(dsl(), [row({ ruleId: 'RF1', type: 'red_flag', scorePenalty: null })]);
    assert.equal(kept.rubric_dsl.rules.find((r) => r.rule_id === 'RF1').score_penalty, 10);
});

test('scorePenalty on a non-red-flag row is ignored', () => {
    const out = applyRuleRowsToDsl(dsl(), [row({ ruleId: 'P1', type: 'p0', scorePenalty: 9, weight: 60 })]);
    assert.equal(out.rubric_dsl.rules.find((r) => r.rule_id === 'P1').score_penalty, undefined);
});

test('a reworded row replaces the description; an empty one does not blank it', () => {
    const out = applyRuleRowsToDsl(dsl(), [
        row({ ruleId: 'R1', description: 'At least three years of backend work', weight: 10 }),
        row({ ruleId: 'P1', type: 'p0', description: '   ', weight: 60 }),
    ]);
    assert.equal(out.rubric_dsl.rules.find((r) => r.rule_id === 'R1').description, 'At least three years of backend work');
    assert.equal(out.rubric_dsl.rules.find((r) => r.rule_id === 'P1').description, 'Owned a service');
});

test('rows the DSL does not know are ignored; rule order and untouched rules survive; input is not mutated', () => {
    const input = dsl();
    const before = JSON.stringify(input);
    const out = applyRuleRowsToDsl(input, [row({ ruleId: 'GHOST', weight: 99 })]);
    assert.equal(JSON.stringify(input), before);
    assert.deepEqual(out.rubric_dsl.rules.map((r) => r.rule_id), ['R1', 'P1', 'RF1']);
    assert.equal(out.scoring_config.p0_threshold, 75);
});

test('no rows or no DSL rules returns an equivalent DSL, never throws', () => {
    assert.deepEqual(applyRuleRowsToDsl(dsl(), []), dsl());
    assert.deepEqual(applyRuleRowsToDsl({ rubric_dsl: {} }, [row({})]), { rubric_dsl: {} });
    assert.equal(applyRuleRowsToDsl(null, [row({})]), null);
});

// ─────────────────────────────────────────────────────────────────────────────
// The knockout decision lives twice: scoring_rubric.baseline_checks[]
// .reject_if_missing, read by hardFilterRules (the scoring-time gate in
// screeningPipeline.js), and rubric_dsl.rules[].hard_filter, read by the freeze
// gate (hardFilterBudget). applyRuleRowsToDsl has to write both, or a
// recruiter's demote/promote/disable reaches the freeze screen and never the
// gate that scores candidates.
// ─────────────────────────────────────────────────────────────────────────────

// The shape the compiler persists: scoring_rubric and rubric_dsl are siblings
// on one config object. B1 is a knockout, B2 is a scored preference.
const configWithBaselineChecks = () => ({
    scoring_rubric: {
        baseline_checks: [
            { rule_id: 'B1', check: 'Must hold a valid work permit', reject_if_missing: true, status: 'active' },
            { rule_id: 'B2', check: 'Has shipped a product to production', reject_if_missing: false, status: 'active' },
        ],
    },
    rubric_dsl: {
        rules: [
            { rule_id: 'B1', type: 'baseline', description: 'Must hold a valid work permit', hard_filter: true, weight: null, status: 'active' },
            { rule_id: 'B2', type: 'baseline', description: 'Has shipped a product to production', hard_filter: false, weight: 30, status: 'active' },
        ],
    },
});

const baselineRow = (over) => ({
    ruleId: 'B1', type: 'baseline', description: 'Must hold a valid work permit',
    hardFilter: true, weight: null, status: 'active', scorePenalty: null, ...over,
});

test('demoting a knockout to a scored preference clears reject_if_missing to match hard_filter', () => {
    const edited = applyRuleRowsToDsl(configWithBaselineChecks(), [
        baselineRow({ ruleId: 'B1', hardFilter: false, weight: 20 }),
    ]);
    const dslRule = edited.rubric_dsl.rules.find((r) => r.rule_id === 'B1');
    const baselineCheck = edited.scoring_rubric.baseline_checks.find((r) => r.rule_id === 'B1');
    assert.equal(dslRule.hard_filter, false);
    assert.equal(baselineCheck.reject_if_missing, false, 'the scoring-time copy must follow the freeze-gate copy down');
    // The gate that actually rejects candidates must agree it is no longer a knockout.
    assert.deepEqual(hardFilterRules(edited).map((r) => r.ruleId), []);
    assert.equal(hardFilterBudget(edited).count, 0);
});

test('promoting a scored check to a hard filter sets reject_if_missing to match hard_filter', () => {
    const edited = applyRuleRowsToDsl(configWithBaselineChecks(), [
        baselineRow({ ruleId: 'B2', description: 'Has shipped a product to production', hardFilter: true, weight: null }),
    ]);
    const dslRule = edited.rubric_dsl.rules.find((r) => r.rule_id === 'B2');
    const baselineCheck = edited.scoring_rubric.baseline_checks.find((r) => r.rule_id === 'B2');
    assert.equal(dslRule.hard_filter, true);
    assert.equal(baselineCheck.reject_if_missing, true, 'the scoring-time copy must follow the freeze-gate copy up');
    assert.deepEqual(hardFilterRules(edited).map((r) => r.ruleId).sort(), ['B1', 'B2']);
    assert.equal(hardFilterBudget(edited).count, 2);
});

test('disabling a knockout stops both gates from enforcing it', () => {
    const edited = applyRuleRowsToDsl(configWithBaselineChecks(), [
        baselineRow({ ruleId: 'B1', status: 'disabled' }),
    ]);
    const dslRule = edited.rubric_dsl.rules.find((r) => r.rule_id === 'B1');
    const baselineCheck = edited.scoring_rubric.baseline_checks.find((r) => r.rule_id === 'B1');
    assert.equal(dslRule.status, 'disabled');
    assert.equal(baselineCheck.status, 'disabled', 'baseline_checks status must follow the row too — hardFilterRules gates on it');
    assert.deepEqual(hardFilterRules(edited).map((r) => r.ruleId), []);
    assert.equal(hardFilterBudget(edited).count, 0);
});

test('a rule the rows do not mention keeps its baseline_checks entry untouched', () => {
    const edited = applyRuleRowsToDsl(configWithBaselineChecks(), [
        baselineRow({ ruleId: 'B1', hardFilter: false, weight: 20 }),
    ]);
    const untouched = edited.scoring_rubric.baseline_checks.find((r) => r.rule_id === 'B2');
    assert.equal(untouched.reject_if_missing, false);
    assert.equal(untouched.status, 'active');
});

test('a rubric with rubric_dsl but no scoring_rubric.baseline_checks yet does not crash', () => {
    const noBaselineChecks = {
        rubric_dsl: {
            rules: [{ rule_id: 'B1', type: 'baseline', description: 'x', hard_filter: true, weight: null, status: 'active' }],
        },
    };
    const edited = applyRuleRowsToDsl(noBaselineChecks, [baselineRow({ ruleId: 'B1', hardFilter: false, weight: 10 })]);
    assert.equal(edited.rubric_dsl.rules.find((r) => r.rule_id === 'B1').hard_filter, false);
    assert.equal(edited.scoring_rubric, undefined);

    const emptyBaselineChecks = {
        scoring_rubric: {},
        rubric_dsl: {
            rules: [{ rule_id: 'B1', type: 'baseline', description: 'x', hard_filter: true, weight: null, status: 'active' }],
        },
    };
    assert.doesNotThrow(() => applyRuleRowsToDsl(emptyBaselineChecks, [baselineRow({ ruleId: 'B1', hardFilter: false, weight: 10 })]));
});

test('end to end: a candidate the stale copy would have recorded as a miss is no longer flagged once the overlay syncs both copies', () => {
    const base = configWithBaselineChecks();
    const candidate = () => ({
        candidate_name: 'Jane Doe',
        baseline_pass: true,
        p0_score: 85,
        overall_score: 88,
        classification: 'P0',
        confidence: 'high',
        reasoning: 'Strong ownership signals.',
        field_matches: [{ rule_id: 'B1', match: 'fail', value_from_resume: 'No work permit on file' }],
    });

    // Before any edit: B1 is a real knockout and the candidate fails it (recorded as a miss, not as a band).
    const [beforeEdit] = enforceHardFilters([candidate()], base);
    assert.equal(beforeEdit.baseline_pass, false);

    // The recruiter demotes B1 to a scored preference — exactly the remedy the
    // over-cap-budget message recommends.
    const edited = applyRuleRowsToDsl(base, [baselineRow({ ruleId: 'B1', hardFilter: false, weight: 20 })]);

    const [afterEdit] = enforceHardFilters([candidate()], edited);
    assert.notEqual(afterEdit.classification, 'Reject');
    assert.equal(afterEdit.baseline_pass, true);
    assert.equal(afterEdit.classification, 'P0', 'no hard filter is active on B1 any more, so the gate is a no-op');
});
