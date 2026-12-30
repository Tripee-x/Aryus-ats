'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { applyStructuredKnockouts, disableUntraceable } = require('./knockouts');
const rule = (id, extra = {}) => ({ rule_id: id, type: 'baseline', status: 'active', weight: 5, label: id, description: 'work_experience shows x', field_target: 'work_experience', field_targets: ['work_experience'], evaluator: 'llm', ...extra });

test('LLM-judged knockouts become scored rules; the min-years knockout comes from the job', () => {
    const cfg = { rubric_dsl: { rules: [rule('R1', { hard_filter: true, weight: null }), rule('R2', { hard_filter: true, weight: null, evaluator: 'deterministic', predicate: { type: 'min_years', field: 'total_experience_years', value: 4 } })] } };
    const out = applyStructuredKnockouts(cfg, { minExperience: 3 });
    const r1 = cfg.rubric_dsl.rules.find((r) => r.rule_id === 'R1');
    const r2 = cfg.rubric_dsl.rules.find((r) => r.rule_id === 'R2');
    assert.equal(r1.hard_filter, false);
    assert.ok(r1.weight > 0);
    assert.equal(r2.predicate.value, 3);
    assert.deepEqual(out.demoted, ['R1']);
});
test('a job with a minimum and no years knockout gets one', () => {
    const cfg = { rubric_dsl: { rules: [rule('R1')] } };
    const out = applyStructuredKnockouts(cfg, { minExperience: 2 });
    assert.equal(out.added.length, 1);
    assert.equal(cfg.rubric_dsl.rules.find((r) => r.rule_id === out.added[0]).predicate.value, 2);
});
test('rules whose jd_quote is not in the JD start disabled', () => {
    const cfg = { rubric_dsl: { rules: [rule('R1', { jd_quote: '3+ years building backend services' }), rule('R2', { jd_quote: 'at a product company, not services firms' }), rule('R3')] } };
    const { disabled } = disableUntraceable(cfg, 'Must have: 3+ years building backend services that run in production.');
    assert.deepEqual(disabled, ['R2', 'R3']);
});

// ── The knockout decision lives twice ──────────────────────────────────────────
//
// rubric_dsl.rules[].hard_filter is what the freeze screen counts, but the gate
// that rejects at scoring time (hardFilterRules) reads
// scoring_rubric.baseline_checks[].reject_if_missing. A change made to one copy
// only is a knockout the recruiter is told is gone while the scorer keeps
// rejecting on it (see rubricOverlay.js).
const { hardFilterRules } = require('./rubricCompiler');
const withChecks = (rules) => ({
    scoring_config: { must_have_weight_share: 30 },
    scoring_rubric: {
        baseline_checks: rules.filter((r) => r.type === 'baseline').map((r) => ({
            rule_id: r.rule_id, check: r.description, reject_if_missing: Boolean(r.hard_filter), status: r.status,
        })),
        p0_weights: rules.filter((r) => r.type === 'p0').map((r) => ({ rule_id: r.rule_id, signal: r.description, weight: r.weight, status: r.status })),
        red_flag_checks: [],
    },
    rubric_dsl: { rules },
});

test('a demoted knockout stops rejecting at scoring time, and the job-field knockout starts', () => {
    const cfg = withChecks([rule('R1', { hard_filter: true, weight: null }), rule('P1', { type: 'p0', weight: 100 })]);
    const { added } = applyStructuredKnockouts(cfg, { minExperience: 3 });
    assert.deepEqual(hardFilterRules(cfg).map((r) => r.ruleId), added);
    const check = cfg.scoring_rubric.baseline_checks.find((c) => c.rule_id === added[0]);
    assert.equal(check.predicate.value, 3);
});

test('the job minimum reaches the years knockout in the copy the gate reads', () => {
    const years = { type: 'min_years', field: 'total_experience_years', value: 5 };
    const cfg = withChecks([rule('R1', { hard_filter: true, weight: null, evaluator: 'deterministic', predicate: years })]);
    cfg.scoring_rubric.baseline_checks[0].predicate = years;
    applyStructuredKnockouts(cfg, { minExperience: 2 });
    assert.equal(cfg.scoring_rubric.baseline_checks[0].predicate.value, 2);
    assert.equal(cfg.scoring_rubric.baseline_checks[0].reject_if_missing, true);
});

test('a demoted knockout joins the scored pools where compile would have put it', () => {
    // Compile gives the graded must-haves must_have_weight_share of the 100 and
    // the P0 rules the rest. A demoted knockout that simply borrowed a weight would
    // leave the rubric summing to more than 100.
    const cfg = withChecks([rule('R1', { hard_filter: true, weight: null }), rule('P1', { type: 'p0', weight: 100 })]);
    applyStructuredKnockouts(cfg, {});
    const byId = Object.fromEntries(cfg.rubric_dsl.rules.map((r) => [r.rule_id, r.weight]));
    assert.equal(byId.R1, 30);
    assert.equal(byId.P1, 70);
});

test('a quote too short for the evidence gate to check must still be in the JD', () => {
    // verifyQuote waves through anything under three words (a resume quote that
    // short proves nothing either way). A JD citation that short is still a
    // claim about the JD, and "services firms" is exactly the invented knockout.
    const cfg = { rubric_dsl: { rules: [rule('R1', { jd_quote: 'services firms' }), rule('R2', { jd_quote: 'backend services' })] } };
    const { disabled } = disableUntraceable(cfg, 'Must have: 3+ years building backend services that run in production.');
    assert.deepEqual(disabled, ['R1']);
});

test('an untraceable rule is disabled in the copy the hard-filter gate reads', () => {
    const cfg = withChecks([
        rule('R1', { hard_filter: true, weight: null, evaluator: 'deterministic', predicate: { type: 'min_years', field: 'total_experience_years', value: 3 }, jd_quote: 'at a product company, not services firms' }),
        rule('P1', { type: 'p0', weight: 100 }),
    ]);
    disableUntraceable(cfg, 'Must have: 3+ years building backend services that run in production.');
    assert.deepEqual(hardFilterRules(cfg), []);
    assert.equal(cfg.scoring_rubric.p0_weights[0].status, 'disabled');
});

test('the job-field knockout is never disabled for citing no JD line', () => {
    const cfg = withChecks([rule('P1', { type: 'p0', weight: 100, jd_quote: 'building backend services' })]);
    const { added } = applyStructuredKnockouts(cfg, { minExperience: 3 });
    const { disabled } = disableUntraceable(cfg, 'Must have: 3+ years building backend services that run in production.');
    assert.deepEqual(disabled, []);
    assert.deepEqual(hardFilterRules(cfg).map((r) => r.ruleId), added);
});

test('a years knockout set from the job is not disabled for citing no JD line', () => {
    // Its threshold is the job's now, not the model's reading. Disabling it would
    // drop the job's minimum altogether, and no job-field knockout is added while
    // a years knockout exists.
    const cfg = withChecks([
        rule('R1', { hard_filter: true, weight: null, evaluator: 'deterministic', predicate: { type: 'min_years', field: 'total_experience_years', value: 5 } }),
        rule('P1', { type: 'p0', weight: 100, jd_quote: 'building backend services' }),
    ]);
    applyStructuredKnockouts(cfg, { minExperience: 3 });
    const { disabled } = disableUntraceable(cfg, 'Must have: 3+ years building backend services that run in production.');
    assert.deepEqual(disabled, []);
    assert.deepEqual(hardFilterRules(cfg).map((r) => r.ruleId), ['R1']);
});

// ── Quotes are traced honestly, and an invented knockout does not trace ─────────

test('an invented knockout is disabled', () => {
    // The JD never mentions product companies or services firms, so however it is
    // cited the rule cannot trace.
    const b13 = '3+ years backend at a product company (not consulting/services firms)';
    const cfg = withChecks([
        rule('R1', { hard_filter: true, weight: null, label: b13, description: b13, jd_quote: b13 }),
        rule('P1', { type: 'p0', weight: 100, jd_quote: 'building backend services that run in production' }),
    ]);
    const { disabled } = disableUntraceable(cfg, 'Must have: 3+ years building backend services that run in production.');
    assert.deepEqual(disabled, ['R1']);
    assert.deepEqual(hardFilterRules(cfg), []);
});

test('a quote that differs from the JD only in dashes, bullets or an ellipsis keeps its rule', () => {
    const jd = 'What you will do\n• Own services in production: on-call rotation, dashboards, alerts.\n'
        + '- Write the data model and the migrations, and keep queries fast as tenants grow.';
    const cfg = { rubric_dsl: { rules: [
        rule('R1', { jd_quote: 'on call rotation, dashboards, alerts' }),
        rule('R2', { jd_quote: 'Write the data model … keep queries fast as tenants grow' }),
    ] } };
    assert.deepEqual(disableUntraceable(cfg, jd).disabled, []);
});

test('a rule disabled for its quote records the share of the scored weight it took with it', () => {
    const cfg = withChecks([
        rule('R1', { weight: 30, jd_quote: 'building backend services' }),
        rule('P1', { type: 'p0', weight: 50, jd_quote: 'a paraphrase the JD never says' }),
        rule('P2', { type: 'p0', weight: 20, jd_quote: 'building backend services' }),
        rule('F1', { type: 'red_flag', weight: null }),
    ]);
    disableUntraceable(cfg, 'Must have: 3+ years building backend services that run in production.');
    const byId = Object.fromEntries(cfg.rubric_dsl.rules.map((r) => [r.rule_id, r]));
    assert.equal(byId.P1.untraceable, true);
    assert.equal(byId.P1.untraceable_weight_share, 0.5);
    assert.equal(byId.R1.untraceable, undefined);
    assert.equal(byId.F1.status, 'active');
});
