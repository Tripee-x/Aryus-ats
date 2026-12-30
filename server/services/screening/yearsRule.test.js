/**
 * ONE years rule per rubric.
 *
 * Years of experience is a requirement a candidate meets or misses, and above the top of a band is Met. Years are
 * computed from role dates, never from the resume's own sentence, and a miss cuts ONLY that rule's marks. A compile can
 * produce years TWICE (a scored `range 7-10` rule welded to "hands-on backend", plus the job-field knockout
 * HF-MIN-YEARS-7 with weight null). The recruiter would then read two years rules, and a miss would cost marks only if
 * the model happened to write the scored one. These tests hold the merge and the scoring effect. No model call.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { compileRubric, validateRubric, normaliseWeights } = require('./rubricCompiler');
const { applyStructuredKnockouts, ensureOneYearsRule } = require('./knockouts');
const { applyRuleLint } = require('./rubricRuleLint');
const { isScoredRule, isYearsFloorRule } = require('./ruleScope');
const { computeScore } = require('./scoreModel');
const { yearsRuleText } = require('./rubricRuleLint');

const check = (over) => ({ label: 'x', check: 'x', resume_field: 'work_experience', reject_if_missing: false, weight: 10, ...over });
const compile = (baseline, p0 = [{ rule_id: 'P1', signal: 'Owns a service. PARTIAL if: contributes.', weight: 100, resume_field: 'work_experience' }]) => compileRubric({
    scoring_calibration: { top: 't', mid: 'm', weak: 'w' },
    scoring_rubric: { baseline_checks: baseline, p0_weights: p0, red_flag_checks: [] },
}, { promoteYears: true });
const finish = (config, jobFacts) => {
    const knockouts = applyStructuredKnockouts(config, jobFacts);
    const years = ensureOneYearsRule(config, jobFacts);
    normaliseWeights(config.rubric_dsl.rules);
    return { knockouts, years };
};
const activeYears = (config) => config.rubric_dsl.rules.filter((r) => r.status !== 'disabled' && r.predicate
    && ['min_years', 'range'].includes(r.predicate.type) && (r.predicate.field || 'total_experience_years') === 'total_experience_years');

const sevenYearRubric = () => compile([
    // A scored band welded to a qualifier, and a mandatory floor beside it.
    check({ rule_id: 'R1', label: 'Hands-on backend career', check: 'total_experience_years in the 7-10 band and hands-on backend roles. PARTIAL if: 5-7 years. FAILS if: fewer than 5 years.', weight: 5, predicate: { type: 'range', field: 'total_experience_years', min: 7, max: 10 } }),
    check({ rule_id: 'HF1', label: 'Years floor', check: 'At least 7 years of experience', reject_if_missing: true, weight: 8, predicate: { type: 'min_years', field: 'total_experience_years', value: 7 } }),
    check({ rule_id: 'R2', label: 'Runs production services', check: 'Runs a backend service in production. PARTIAL if: deployed, ownership unclear. FAILS if: only side projects.', weight: 20 }),
]);

// ── The merge ───────────────────────────────────────────────────────────────────────────────

test('a scored band and a mandatory floor become exactly ONE active years rule: min_years, hard requirement, weighted, no partial text', () => {
    const config = sevenYearRubric();
    const { years } = finish(config, { minExperience: 7 });
    const rules = activeYears(config);
    assert.equal(rules.length, 1, JSON.stringify(rules.map((r) => r.rule_id)));
    const [rule] = rules;
    assert.deepEqual(rule.predicate, { type: 'min_years', field: 'total_experience_years', value: 7 });
    assert.equal(rule.hard_filter, true, 'a miss still raises "Requirement not met"');
    assert.equal(rule.evaluator, 'deterministic');
    assert.ok(Number(rule.weight) > 0, 'a real weight: a miss cuts that rule\'s marks');
    assert.doesNotMatch(rule.description, /PARTIAL|FAILS/i);
    assert.equal(rule.description, yearsRuleText(rule));
    assert.equal(rule.provenance.threshold_from, 'job_fields');
    assert.equal(years.kept, rule.rule_id);
    // The other one is kept for the record, not deleted, and is out of play.
    const merged = config.rubric_dsl.rules.filter((r) => r.disabled_reason === 'Merged into the one years rule');
    assert.equal(merged.length, 1);
    assert.equal(merged[0].status, 'disabled');
    assert.equal(merged[0].hard_filter, false, 'a disabled rule cannot be an active hard filter');
    assert.deepEqual(validateRubric(config).filter((e) => /years|hard filter|disabled/i.test(e)), []);
});

test('the scorer\'s copy of the rubric agrees with the rules: one years check, mandatory, with the same predicate and weight', () => {
    const config = sevenYearRubric();
    finish(config, { minExperience: 7 });
    const rule = activeYears(config)[0];
    const copy = config.scoring_rubric.baseline_checks.find((c) => c.rule_id === rule.rule_id);
    assert.equal(copy.reject_if_missing, true);
    assert.deepEqual(copy.predicate, rule.predicate);
    assert.equal(copy.check, rule.description);
    const stillActive = config.scoring_rubric.baseline_checks.filter((c) => c.status !== 'disabled' && c.predicate && c.predicate.type === 'range');
    assert.equal(stillActive.length, 0, 'no band survives in the scorer\'s copy');
});

test('the job\'s minimum experience decides the value; the band top is not a limit', () => {
    const config = compile([check({ rule_id: 'R1', check: 'At least 5 years of experience', predicate: { type: 'range', field: 'total_experience_years', min: 5, max: 8 } })]);
    const { years } = finish(config, { minExperience: 3 });
    const [rule] = activeYears(config);
    assert.equal(rule.predicate.value, 3, 'the field a recruiter typed wins');
    assert.equal(rule.predicate.type, 'min_years');
    assert.equal(years.mismatch, true, 'and the report says the description and the job field disagree');
    assert.deepEqual({ floor: years.floor, jdFloor: years.jdFloor, source: years.source }, { floor: 3, jdFloor: 5, source: 'job_fields' });
});

test('with no job field the model\'s own floor is used, and a band becomes its floor', () => {
    const config = compile([check({ rule_id: 'R1', check: 'At least 4 years', predicate: { type: 'range', field: 'total_experience_years', min: 4, max: 9 } })]);
    const { years } = finish(config, {});
    const [rule] = activeYears(config);
    assert.deepEqual(rule.predicate, { type: 'min_years', field: 'total_experience_years', value: 4 });
    assert.equal(years.source, 'jd');
    assert.equal(rule.provenance.threshold_from, undefined, 'the threshold is the JD\'s, not the job field\'s');
    assert.equal(rule.hard_filter, true);
});

test('when the compile wrote no years rule but the job has a minimum, the one rule is the job-field rule, with a real weight', () => {
    const config = compile([check({ rule_id: 'R1', check: 'Runs a service in production. PARTIAL if: a. FAILS if: b.', weight: 30 }), check({ rule_id: 'R2', check: 'Uses Kafka. PARTIAL if: a. FAILS if: b.', weight: 30 })]);
    finish(config, { minExperience: 6 });
    const [rule] = activeYears(config);
    assert.equal(rule.rule_id, 'HF-MIN-YEARS-6');
    assert.equal(rule.hard_filter, true);
    assert.ok(Number(rule.weight) > 0, 'it holds marks like any must-have');
    const others = config.rubric_dsl.rules.filter((r) => r.type === 'baseline' && r.rule_id !== rule.rule_id).map((r) => r.weight);
    const average = others.reduce((a, b) => a + b, 0) / others.length;
    assert.ok(Math.abs(rule.weight - average) / average < 0.5, `weight ${rule.weight} is in line with the must-have average ${average}`);
});

test('no years anywhere: nothing is invented', () => {
    const config = compile([check({ rule_id: 'R1', check: 'Runs a service. PARTIAL if: a. FAILS if: b.' })]);
    const { years } = finish(config, {});
    assert.equal(activeYears(config).length, 0);
    assert.equal(years.kept, null);
});

test('an "at most N years" rule is never a requirement: it is switched off, and no 8-year candidate is failed for it', () => {
    const config = compile([check({ rule_id: 'R1', check: 'No more than 3 years of experience', predicate: { type: 'range', field: 'total_experience_years', max: 3 } }), check({ rule_id: 'R2', check: 'Uses Kafka. PARTIAL if: a. FAILS if: b.' })]);
    const { years } = finish(config, {});
    assert.equal(activeYears(config).length, 0);
    const r1 = config.rubric_dsl.rules.find((r) => r.rule_id === 'R1');
    assert.equal(r1.status, 'disabled');
    assert.match(r1.disabled_reason, /upper limit on years/i);
    assert.equal(years.kept, null);
    assert.deepEqual(years.dropped, ['R1']);
    // With a job floor the same compile keeps only the floor, and the ceiling never comes back.
    const withFloor = compile([check({ rule_id: 'R1', check: 'No more than 3 years of experience', predicate: { type: 'range', field: 'total_experience_years', max: 3 } })]);
    finish(withFloor, { minExperience: 2 });
    assert.equal(activeYears(withFloor).length, 1);
    assert.equal(activeYears(withFloor)[0].predicate.value, 2);
    assert.equal(activeYears(withFloor)[0].predicate.max, undefined);
});

test('a second call changes nothing: the merge is idempotent (the final weight pass is run once, by the caller)', () => {
    const config = sevenYearRubric();
    finish(config, { minExperience: 7 });
    const once = JSON.stringify(config);
    const again = ensureOneYearsRule(config, { minExperience: 7 });
    assert.equal(JSON.stringify(config), once);
    assert.equal(again.kept, activeYears(config)[0].rule_id);
    assert.deepEqual(again.merged, []);
});

test('a rule about years of a SKILL, or the qualifier split off a years band, is not a years rule and is left alone', () => {
    const config = compile([
        check({ rule_id: 'R1', check: '7-10 years of experience in hands-on backend roles', predicate: { type: 'range', field: 'total_experience_years', min: 7, max: 10 } }),
        check({ rule_id: 'R2', check: 'Used Kafka within the last 36 months', predicate: { type: 'recency', evidence: 'Kafka', within_months: 36 } }),
    ]);
    finish(config, { minExperience: 7 });
    const ids = config.rubric_dsl.rules.filter((r) => r.status !== 'disabled').map((r) => r.rule_id);
    assert.ok(ids.includes('R2'));
    assert.ok(ids.includes('Q-R1'), 'the qualifier (hands-on backend roles) is its own prose check');
    assert.equal(activeYears(config).length, 1);
});

// ── The scoring effect ──────────────────────────────────────────────────────────────────────

test('isScoredRule: a weighted years floor counts in the pool although it is a hard requirement; no other hard filter does', () => {
    const yearsRule = { type: 'baseline', status: 'active', hard_filter: true, weight: 6, predicate: { type: 'min_years', field: 'total_experience_years', value: 7 } };
    assert.equal(isYearsFloorRule(yearsRule), true);
    assert.equal(isScoredRule(yearsRule), true);
    assert.equal(isScoredRule({ ...yearsRule, weight: null }), false, 'a stored rubric\'s null-weight gate scores exactly as before');
    assert.equal(isScoredRule({ ...yearsRule, status: 'disabled' }), false);
    assert.equal(isScoredRule({ type: 'baseline', status: 'active', hard_filter: true, weight: 6, predicate: null }), false, 'any other hard filter is a gate');
    assert.equal(isScoredRule({ type: 'baseline', status: 'active', hard_filter: false, weight: 6 }), true);
    assert.equal(isScoredRule({ type: 'p0', status: 'active', weight: 20 }), true);
    assert.equal(isScoredRule({ type: 'red_flag', status: 'active', weight: 20 }), false);
    assert.equal(isScoredRule({ type: 'interview_probe', status: 'active', weight: 20 }), false);
    assert.equal(isScoredRule({ type: 'p0', status: 'active', weight: 0 }), false);
    assert.equal(isScoredRule(null), false);
});

test('the scored weights add to 100 with the years rule inside them, and validateRubric agrees', () => {
    const config = sevenYearRubric();
    finish(config, { minExperience: 7 });
    const total = config.rubric_dsl.rules.filter(isScoredRule).reduce((a, r) => a + Number(r.weight), 0);
    assert.ok(Math.abs(total - 100) < 0.5, `scored weights sum to ${total}`);
    assert.deepEqual(validateRubric(config).filter((e) => /sum to/.test(e)), []);
});

test('a candidate one year short loses exactly the years rule\'s marks; nothing else moves, and no band collapse', () => {
    const config = sevenYearRubric();
    finish(config, { minExperience: 7 });
    const yearsRule = activeYears(config)[0];
    const scored = config.rubric_dsl.rules.filter(isScoredRule);
    const allPass = scored.map((r) => ({ rule_id: r.rule_id, verdict: 'pass', quote_verified: true }));
    const missYears = allPass.map((e) => (e.rule_id === yearsRule.rule_id ? { ...e, verdict: 'fail' } : e));
    const args = (evidenceItems, baselinePass) => ({ result: { baseline_pass: baselinePass }, rubricConfig: config, evidenceItems });
    const full = computeScore(args(allPass, true));
    const short = computeScore(args(missYears, false));
    assert.equal(full.p0Score, 100);
    assert.equal(short.p0Score, Math.round(100 - Number(yearsRule.weight)), `${short.p0Score} vs weight ${yearsRule.weight}`);
    assert.equal(short.perRule.find((r) => r.rule_id === yearsRule.rule_id).earned, 0);
    assert.equal(short.baselinePass, false, 'still recorded, so the recruiter is told');
    assert.ok(short.p0Score >= 60, 'a miss is not a 0-29 collapse');
});

test('a stored rubric whose years gate has weight null scores exactly as before: the gate is not in the pool', () => {
    const config = compile([check({ rule_id: 'R1', check: 'At least 7 years', reject_if_missing: true, predicate: { type: 'min_years', field: 'total_experience_years', value: 7 } })]);
    const gate = config.rubric_dsl.rules.find((r) => r.rule_id === 'R1');
    assert.equal(gate.weight, null);
    const out = computeScore({ result: { baseline_pass: false }, rubricConfig: config, evidenceItems: [{ rule_id: 'P1', verdict: 'pass', quote_verified: true }, { rule_id: 'R1', verdict: 'fail', quote_verified: true }] });
    assert.equal(out.p0Score, 100, 'the gate never carried marks');
});

// ── A prose years claim is promoted to the predicate ────────────────────────────────────────

const lintOf = (description, extra = {}) => {
    const rules = [{ rule_id: 'R1', type: 'baseline', status: 'active', hard_filter: false, evaluator: 'llm', predicate: null, weight: 10, label: 'Backend experience', description, field_target: 'work_experience', field_targets: ['work_experience'], ...extra }];
    const rubric = { baseline_checks: [{ rule_id: 'R1', check: description, resume_field: 'work_experience', weight: 10, reject_if_missing: false }] };
    const out = applyRuleLint({ rules, rubric, promoteYears: true });
    return { rules, rubric, out };
};

test('"at least 3 years backend experience" is promoted to min_years and its qualifier is split off', () => {
    const { rules, rubric, out } = lintOf('At least 3 years backend experience. PARTIAL if: 2 years. FAILS if: none.');
    const years = rules.find((r) => r.rule_id === 'R1');
    assert.deepEqual(years.predicate, { type: 'min_years', field: 'total_experience_years', value: 3 });
    assert.equal(years.evaluator, 'deterministic');
    assert.doesNotMatch(years.description, /PARTIAL|FAILS/i);
    const qualifier = rules.find((r) => r.rule_id === 'Q-R1');
    assert.ok(qualifier, 'the qualifier is its own model-graded rule');
    assert.equal(qualifier.evaluator, 'llm');
    assert.match(qualifier.description, /backend/i);
    assert.deepEqual(rubric.baseline_checks[0].predicate, years.predicate, 'the scorer\'s copy is promoted too');
    assert.equal(out.split.length, 1);
});

test('years phrases that are a floor of total experience are promoted; each keeps its number', () => {
    for (const [text, value] of [
        ['5+ years of experience in backend engineering', 5],
        ['Minimum 4 years of professional experience', 4],
        ['3-5 years of relevant experience', 3],
        ['At least 2 years of experience', 2],
        ['7 to 10 years of experience building services', 7],
    ]) {
        const { rules } = lintOf(`${text}. PARTIAL if: a bit less. FAILS if: none.`);
        assert.equal(rules[0].predicate && rules[0].predicate.value, value, text);
    }
});

test('a skill duration, a recency window and an upper limit are NOT promoted', () => {
    for (const text of [
        'At least 3 years of Kafka in production',
        '5+ years of Python and Django',
        'Has used Kafka within the last 3 years',
        'Shipped features over the past 2 years',
        'No more than 4 years of experience',
        'Up to 5 years of experience',
    ]) {
        const { rules } = lintOf(text);
        assert.equal(rules[0].predicate, null, text);
        assert.equal(rules[0].evaluator, 'llm', text);
    }
});

test('a rule that is already a predicate, or is not a baseline check, is untouched', () => {
    const { rules } = lintOf('At least 3 years of experience', { predicate: { type: 'corroborated', any_of: ['Go'], in: 'work_experience' }, evaluator: 'deterministic' });
    assert.equal(rules[0].predicate.type, 'corroborated');
    const p0 = lintOf('At least 3 years of experience', { type: 'p0' });
    assert.equal(p0.rules[0].predicate, null);
});

test('end to end: a prose years claim and the job field end up as ONE years rule', () => {
    const config = compile([check({ rule_id: 'R1', check: 'At least 3 years backend experience. PARTIAL if: 2 years. FAILS if: none.' })]);
    finish(config, { minExperience: 3 });
    assert.equal(activeYears(config).length, 1);
    assert.equal(activeYears(config)[0].hard_filter, true);
});

test('a skill-years phrase in a prose rule is reported as a warning: only total years are computed', () => {
    const config = compile([check({ rule_id: 'R1', check: 'At least 3 years of Kafka in production. PARTIAL if: 1 year. FAILS if: none.' })]);
    const warnings = validateRubric(config);
    assert.ok(warnings.some((w) => /R1/.test(w) && /duration for a skill/i.test(w)), warnings.join(' | '));
});

test('promotion is opt-in: compileRubric without the option hands a prose rule back as written', () => {
    const config = compileRubric({ scoring_rubric: { baseline_checks: [check({ rule_id: 'R1', check: 'At least 3 years backend experience' })], p0_weights: [], red_flag_checks: [] } });
    assert.equal(config.rubric_dsl.rules.length, 1);
    assert.equal(config.rubric_dsl.rules[0].predicate, null);
    assert.equal(config.rubric_dsl.rules[0].evaluator, 'llm');
});
