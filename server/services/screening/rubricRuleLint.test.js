const test = require('node:test');
const assert = require('node:assert/strict');

const {
    parseClause, evaluationModeOf, lintDeterministicRule, lintRubricRules, splitCompoundYears, applyRuleLint,
    isYearsRule, yearsRuleText, yearsRuleLabel, displayDescriptionOf, displayLabelOf,
} = require('./rubricRuleLint');
const { compileRubric, validateRubric } = require('./rubricCompiler');

// The R1 / R4 / R5 texts of fixtures/audit-2026-09-29/rubric.json, verbatim.
const R1_TEXT = 'work_experience shows the candidate has held hands-on backend/software engineering roles producing production backend code as their own professional output, with total_experience_years in the 7-10 band. PARTIAL if: total_experience_years is 5-7 or 10-13, or the backend work is real but the career is mostly adjacent engineering (data, platform, DevOps) rather than backend services. FAILS if: no role in work_experience is a hands-on engineering role producing backend code; the candidate\'s professional output is product management, QA, support, or another non-engineering function; total_experience_years is under 4.';
const R4_TEXT = 'work_experience or projects describes building event-driven systems with Kafka or an equivalent streaming platform (Pulsar, Kinesis, RabbitMQ, NATS) for real-time processing or inter-service communication, tied to a specific system and its operational consequences. PARTIAL if: used a message broker in production but only for simple queueing, or the description names the tool without describing the design or its consequences. FAILS if: Kafka appears only in skills with no role or project connecting it to a system; only academic or tutorial use; only consumed messages without designing the event architecture.';

const corroboratedRule = (over = {}) => ({
    rule_id: 'R4', type: 'baseline', evaluator: 'deterministic', status: 'active', weight: 5,
    description: R4_TEXT,
    predicate: { type: 'corroborated', in: 'work_experience', any_of: ['Kafka', 'Pulsar', 'Kinesis', 'RabbitMQ', 'NATS'] },
    ...over,
});
const yearsRule = (over = {}) => ({
    rule_id: 'R1', type: 'baseline', evaluator: 'deterministic', status: 'active', weight: 5, hard_filter: false,
    description: R1_TEXT, label: 'Hands-on backend engineering career', jd_quote: '7-10 years of experience in backend/software engineering roles.',
    predicate: { type: 'range', field: 'total_experience_years', min: 7, max: 10 },
    ...over,
});

// ── parseClause ──────────────────────────────────────────────────────────────

test('parseClause separates the claim from its PARTIAL and FAILS text', () => {
    const c = parseClause(R4_TEXT);
    assert.equal(c.hasClause, true);
    assert.match(c.claim, /^work_experience or projects describes building event-driven systems/);
    assert.doesNotMatch(c.claim, /PARTIAL if/);
    assert.match(c.partial, /^used a message broker in production/);
    assert.match(c.fails, /^Kafka appears only in skills/);
});

test('parseClause reports no clause for a plain sentence', () => {
    const c = parseClause('total_experience_years >= 7 (from the job\'s minimum experience field)');
    assert.equal(c.hasClause, false);
    assert.equal(c.partial, '');
    assert.equal(c.fails, '');
    assert.equal(parseClause(undefined).claim, '');
});

// ── evaluationModeOf ─────────────────────────────────────────────────────────

test('a corroborated rule that carries PARTIAL/FAILS text is hybrid: the gate is code, the clause is graded', () => {
    assert.equal(evaluationModeOf(corroboratedRule()), 'hybrid');
});

test('a corroborated rule with no clause text stays decided in code', () => {
    assert.equal(evaluationModeOf(corroboratedRule({ description: 'work_experience describes Kafka in production' })), 'code');
});

test('a recency rule with clause text is hybrid as well (a keyword presence gate)', () => {
    const rule = corroboratedRule({ predicate: { type: 'recency', evidence: 'Kafka', within_months: 36 } });
    assert.equal(evaluationModeOf(rule), 'hybrid');
});

test('numeric predicates and n_of_m stay in code however the text reads; llm rules are model', () => {
    assert.equal(evaluationModeOf(yearsRule()), 'code');
    assert.equal(evaluationModeOf(corroboratedRule({ evaluator: 'llm' })), 'model');
    assert.equal(evaluationModeOf(corroboratedRule({ predicate: null })), 'model');
    assert.equal(evaluationModeOf(null), 'model');
});

// ── lintDeterministicRule ────────────────────────────────────────────────────

test('lint: a hybrid-able rule is fine (its clause WILL be graded)', () => {
    assert.equal(lintDeterministicRule(corroboratedRule()), null);
});

test('lint: an unsplit compound years rule is an error, it carries text a years check cannot evaluate', () => {
    const err = lintDeterministicRule(yearsRule());
    assert.match(err, /range/);
    assert.match(err, /PARTIAL\/FAILS/);
});

test('lint: an n_of_m rule with PARTIAL/FAILS text is an error', () => {
    const rule = corroboratedRule({
        predicate: { type: 'n_of_m', n: 2, rule_ids: ['A', 'B', 'C'] },
        description: 'shows two datastores. PARTIAL if: used two but no selection decision. FAILS if: only one.',
    });
    assert.match(lintDeterministicRule(rule), /n_of_m/);
});

test('lint: a years rule advertising PARTIAL credit is an error, years are Met or Not met', () => {
    const rule = yearsRule({
        description: 'total_experience_years in the 7-10 band. PARTIAL if: total_experience_years is 5-7 or 10-13. FAILS if: total_experience_years is under 4.',
    });
    assert.match(lintDeterministicRule(rule), /partial credit/i);
    // A years rule that only says what fails is what the predicate does.
    assert.equal(lintDeterministicRule(yearsRule({ description: 'total_experience_years in the 7-10 band. FAILS if: total_experience_years is under 7.' })), null);
});

test('lint: an llm rule, a disabled-free plain deterministic rule and junk are never errors', () => {
    assert.equal(lintDeterministicRule(corroboratedRule({ evaluator: 'llm' })), null);
    assert.equal(lintDeterministicRule(yearsRule({ description: 'total_experience_years is at least 4' })), null);
    assert.equal(lintDeterministicRule(undefined), null);
});

test('lintRubricRules lists every offending active rule and skips disabled ones', () => {
    const errors = lintRubricRules([
        yearsRule(),
        corroboratedRule(),
        yearsRule({ rule_id: 'R9', status: 'disabled' }),
    ]);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /^Rule R1 /);
});

// ── splitCompoundYears ───────────────────────────────────────────────────────

test('split: a compound years rule becomes a plain years check plus a qualifier that keeps only the non-years text', () => {
    const split = splitCompoundYears(yearsRule());
    assert.ok(split, 'R1 is a compound years rule');
    assert.equal(split.yearsText, 'total_experience_years in the 7-10 band');
    assert.doesNotMatch(split.yearsText, /PARTIAL|FAILS|backend/i);

    assert.match(split.qualifierText, /^work_experience shows the candidate has held hands-on backend\/software engineering roles/);
    assert.doesNotMatch(split.qualifierText.split(/PARTIAL if:/)[0], /total_experience_years|7-10/);
    // PARTIAL / FAILS keep the qualifier items and lose every years item.
    assert.match(split.qualifierText, /PARTIAL if: the backend work is real but the career is mostly adjacent engineering \(data, platform, DevOps\) rather than backend services/);
    assert.match(split.qualifierText, /FAILS if: no role in work_experience is a hands-on engineering role producing backend code; the candidate's professional output is product management, QA, support, or another non-engineering function/);
    assert.doesNotMatch(split.qualifierText, /5-7|10-13|under 4|total_experience_years/);
});

test('split: "7+ years building backend services" is the plain example from the spec', () => {
    const split = splitCompoundYears({
        description: '7+ years building backend services',
        predicate: { type: 'min_years', field: 'total_experience_years', value: 7 },
    });
    assert.equal(split.yearsText, 'total_experience_years is at least 7');
    assert.match(split.qualifierText, /building backend services/);
    assert.match(split.qualifierText, /PARTIAL if:/, 'an llm baseline rule needs a PARTIAL anchor, so one is always written');
    assert.match(split.qualifierText, /FAILS if:/);
});

test('split: a years rule with no qualifier is left alone', () => {
    assert.equal(splitCompoundYears({
        description: '7+ years of professional experience',
        predicate: { type: 'min_years', field: 'total_experience_years', value: 7 },
    }), null);
    assert.equal(splitCompoundYears({
        description: 'total_experience_years >= 7 (from the job\'s minimum experience field)',
        predicate: { type: 'min_years', field: 'total_experience_years', value: 7 },
    }), null);
    assert.equal(splitCompoundYears({ description: 'total_experience_years is at least 4', predicate: { type: 'min_years', value: 4 } }), null);
});

test('split: only numeric predicates are split', () => {
    assert.equal(splitCompoundYears(corroboratedRule()), null);
});

test('split: a range with only a max and one with only a min read naturally', () => {
    const max = splitCompoundYears({ description: 'up to 3 years building backend services', predicate: { type: 'range', max: 3 } });
    assert.equal(max.yearsText, 'total_experience_years is at most 3');
    const min = splitCompoundYears({ description: 'at least 5 years building backend services', predicate: { type: 'range', min: 5 } });
    assert.equal(min.yearsText, 'total_experience_years is at least 5');
});

// ── applyRuleLint (the compile hook) ─────────────────────────────────────────

const compileInput = (baselineChecks) => ({
    final_evaluation_prompt: 'Evaluate. SCORING CALIBRATION: 80-100 top; 50-79 mid; <50 weak.',
    scoring_calibration: { top: 'top', mid: 'mid', weak: 'weak' },
    scoring_rubric: {
        baseline_checks: baselineChecks,
        p0_weights: [{ rule_id: 'P1', signal: 'Owned a service end to end. PARTIAL if: shared. FAILS if: none.', weight: 100, resume_field: 'work_experience' }],
        red_flag_checks: [],
    },
});

test('compile: the R1 rule is split into a years check and a model-graded qualifier, both in the DSL and in what the scorer reads', () => {
    const config = compileRubric(compileInput([{
        rule_id: 'R1', check: R1_TEXT, resume_field: 'work_experience', weight: 10, reject_if_missing: false,
        label: 'Hands-on backend engineering career', jd_quote: '7-10 years of experience in backend/software engineering roles.',
        predicate: { type: 'range', field: 'total_experience_years', min: 7, max: 10 },
    }]));
    const rules = config.rubric_dsl.rules;
    const years = rules.find((r) => r.rule_id === 'R1');
    const qual = rules.find((r) => r.rule_id === 'Q-R1');
    assert.ok(years && qual, 'both rules exist');

    assert.equal(years.evaluator, 'deterministic');
    assert.deepEqual(years.predicate, { type: 'range', field: 'total_experience_years', min: 7, max: 10 });
    assert.equal(years.description, 'total_experience_years in the 7-10 band');
    assert.equal(years.predicate_error, undefined);

    assert.equal(qual.evaluator, 'llm');
    assert.equal(qual.type, 'baseline');
    assert.equal(qual.hard_filter, false);
    assert.deepEqual(qual.field_targets, ['work_experience']);
    assert.match(qual.description, /^work_experience shows the candidate has held hands-on backend/);
    assert.equal(qual.provenance.split_from, 'R1');

    // The scorer reads scoring_rubric: the qualifier has to be in it, or it is a rule nobody is asked.
    const inRubric = config.scoring_rubric.baseline_checks.map((c) => c.rule_id);
    assert.deepEqual(inRubric, ['R1', 'Q-R1']);
    assert.match(config.scoring_rubric.baseline_checks[1].check, /hands-on backend/);
    assert.equal(config.scoring_rubric.baseline_checks[0].check, 'total_experience_years in the 7-10 band');

    // The weight is shared, so the pool a recruiter budgeted is unchanged.
    const scored = rules.filter((r) => r.type !== 'red_flag' && !r.hard_filter && r.status === 'active')
        .reduce((sum, r) => sum + Number(r.weight || 0), 0);
    assert.ok(Math.abs(scored - 100) <= 1, `weights sum to ${scored}`);
    assert.ok(Number(years.weight) > 0 && Number(qual.weight) > 0);

    // And the compiled result is clean: nothing blocks the freeze.
    const errors = validateRubric(config);
    assert.deepEqual(errors.filter((e) => e.startsWith('BLOCKING: ')), [], errors.join(' | '));
});

test('compile: a hard-filter compound years rule keeps its gate and the qualifier becomes a scored rule', () => {
    const config = compileRubric(compileInput([{
        rule_id: 'HF', check: '7+ years building backend services', resume_field: 'work_experience', reject_if_missing: true,
        predicate: { type: 'min_years', field: 'total_experience_years', value: 7 },
    }]));
    const hf = config.rubric_dsl.rules.find((r) => r.rule_id === 'HF');
    const qual = config.rubric_dsl.rules.find((r) => r.rule_id === 'Q-HF');
    assert.equal(hf.hard_filter, true);
    assert.equal(hf.evaluator, 'deterministic');
    assert.equal(qual.hard_filter, false, 'a model judgement of a qualifier must never be an automatic gate');
    assert.equal(qual.evaluator, 'llm');
});

test('compile: a corroborated rule with clause text is left exactly as compiled (the dispatcher grades it)', () => {
    const config = compileRubric(compileInput([{
        rule_id: 'R4', check: R4_TEXT, resume_field: 'work_experience', weight: 10,
        predicate: { type: 'corroborated', in: 'work_experience', any_of: ['Kafka', 'Pulsar'] },
    }]));
    const rule = config.rubric_dsl.rules.find((r) => r.rule_id === 'R4');
    assert.equal(rule.evaluator, 'deterministic');
    assert.equal(rule.description, R4_TEXT);
    assert.equal(rule.predicate_error, undefined);
    assert.equal(config.rubric_dsl.rules.find((r) => r.rule_id === 'Q-R4'), undefined);
});

test('compile: n_of_m carrying PARTIAL/FAILS text falls back to the model and blocks the freeze, never drops the text', () => {
    const config = compileRubric(compileInput([
        { rule_id: 'A', check: 'work_experience shows Postgres. PARTIAL if: x. FAILS if: y.', resume_field: 'work_experience', weight: 5 },
        { rule_id: 'B', check: 'work_experience shows MongoDB. PARTIAL if: x. FAILS if: y.', resume_field: 'work_experience', weight: 5 },
        {
            rule_id: 'DS', check: 'shows two datastores. PARTIAL if: used two but no selection decision. FAILS if: only one.',
            resume_field: 'work_experience', weight: 5, predicate: { type: 'n_of_m', n: 2, rule_ids: ['A', 'B'] },
        },
    ]));
    const rule = config.rubric_dsl.rules.find((r) => r.rule_id === 'DS');
    assert.equal(rule.evaluator, 'llm', 'the full text is model-graded instead');
    assert.match(rule.predicate_error, /n_of_m/);
    const errors = validateRubric(config);
    assert.ok(errors.some((e) => e.startsWith('BLOCKING: ') && /Rule DS/.test(e) && /n_of_m/.test(e)), errors.join(' | '));
});

test('applyRuleLint returns what it changed', () => {
    const rules = [{ ...yearsRule(), field_target: 'work_experience', field_targets: ['work_experience'], provenance: { created_from: 'baseline_check' }, source: 'model' }];
    const rubric = { baseline_checks: [{ rule_id: 'R1', check: R1_TEXT, resume_field: 'work_experience' }] };
    const out = applyRuleLint({ rules, rubric });
    assert.deepEqual(out.split, [{ rule_id: 'R1', qualifier_id: 'Q-R1' }]);
    assert.deepEqual(out.fellBack, []);
    assert.deepEqual(out.stripped, []);
    assert.equal(rules.length, 2);
});

test('applyRuleLint leaves a disabled rule alone: it is never evaluated, so nothing in it can go unapplied', () => {
    const rules = [{
        ...corroboratedRule({ rule_id: 'DS', status: 'disabled' }),
        predicate: { type: 'n_of_m', n: 2, rule_ids: [] },
    }];
    const out = applyRuleLint({ rules, rubric: { baseline_checks: [] } });
    assert.deepEqual(out, { split: [], fellBack: [], stripped: [] });
    assert.equal(rules[0].evaluator, 'deterministic');
    assert.equal(rules[0].predicate_error, undefined);
});

test('compile: recompiling an already split rubric changes nothing (consensus compiles a merged config)', () => {
    const once = compileRubric(compileInput([{
        rule_id: 'R1', check: R1_TEXT, resume_field: 'work_experience', weight: 10, reject_if_missing: false,
        label: 'Hands-on backend engineering career',
        predicate: { type: 'range', field: 'total_experience_years', min: 7, max: 10 },
    }]));
    const twice = compileRubric({ ...once, scoring_rubric: JSON.parse(JSON.stringify(once.scoring_rubric)) });
    assert.deepEqual(twice.rubric_dsl.rules.map((r) => r.rule_id), ['R1', 'Q-R1', 'P1']);
    assert.equal(twice.rubric_dsl.rules[0].description, once.rubric_dsl.rules[0].description);
    assert.equal(twice.rubric_dsl.rules[1].description, once.rubric_dsl.rules[1].description);
});

test('compile: a qualifier that names a section gets that section in its targets, so it never blocks the freeze', () => {
    const config = compileRubric(compileInput([{
        rule_id: 'R1', check: '7+ years building backend services shown in projects and work_experience',
        resume_field: 'work_experience', weight: 10, predicate: { type: 'min_years', field: 'total_experience_years', value: 7 },
    }]));
    const qual = config.rubric_dsl.rules.find((r) => r.rule_id === 'Q-R1');
    assert.ok(qual.field_targets.includes('projects'));
    assert.deepEqual(validateRubric(config).filter((e) => e.startsWith('BLOCKING: ')), []);
});


// ── Years are binary: no PARTIAL text on a years rule ────────────────────────

test('isYearsRule: a numeric predicate on total_experience_years, and nothing else', () => {
    assert.equal(isYearsRule(yearsRule()), true);
    assert.equal(isYearsRule({ predicate: { type: 'min_years', value: 7 } }), true);
    assert.equal(isYearsRule({ predicate: { type: 'min_years', field: 'education_to_career_gap_months', value: 7 } }), false);
    assert.equal(isYearsRule(corroboratedRule()), false);
    assert.equal(isYearsRule(null), false);
});

test('compile: a years rule that advertises PARTIAL credit loses that text, in the DSL and in what the scorer reads', () => {
    const config = compileRubric(compileInput([{
        rule_id: 'R1',
        check: 'total_experience_years is at least 5. PARTIAL if: total_experience_years is 4-5. FAILS if: total_experience_years is under 4.',
        resume_field: 'total_experience_years', weight: 10, reject_if_missing: false,
        predicate: { type: 'min_years', field: 'total_experience_years', value: 5 },
    }]));
    const years = config.rubric_dsl.rules.find((r) => r.rule_id === 'R1');
    assert.equal(years.evaluator, 'deterministic', 'stripping the text is a fix; the rule stays in code');
    assert.doesNotMatch(years.description, /PARTIAL|FAILS/);
    assert.match(years.description, /at least 5/);
    assert.equal(years.predicate_error, undefined);
    const check = config.scoring_rubric.baseline_checks.find((c) => c.rule_id === 'R1');
    assert.doesNotMatch(check.check, /PARTIAL|FAILS/);
    assert.deepEqual(validateRubric(config).filter((e) => e.startsWith('BLOCKING: ')), []);
});

test('compile: a hard-filter years rule with PARTIAL text is stripped too, and stays a hard filter', () => {
    const config = compileRubric(compileInput([{
        rule_id: 'HF', check: 'At least 7 years of experience. PARTIAL if: 6-7 years.',
        resume_field: 'total_experience_years', reject_if_missing: true,
        predicate: { type: 'min_years', field: 'total_experience_years', value: 7 },
    }]));
    const hf = config.rubric_dsl.rules.find((r) => r.rule_id === 'HF');
    assert.equal(hf.hard_filter, true);
    assert.doesNotMatch(hf.description, /PARTIAL/);
});

test('compile: the split years rule has no PARTIAL text and its qualifier no years items', () => {
    const config = compileRubric(compileInput([{
        rule_id: 'R1', check: R1_TEXT, resume_field: 'work_experience', weight: 10, reject_if_missing: false,
        predicate: { type: 'range', field: 'total_experience_years', min: 7, max: 10 },
    }]));
    const years = config.rubric_dsl.rules.find((r) => r.rule_id === 'R1');
    const qual = config.rubric_dsl.rules.find((r) => r.rule_id === 'Q-R1');
    assert.doesNotMatch(JSON.stringify(years), /PARTIAL|FAILS|5-7|10-13/);
    assert.doesNotMatch(qual.description, /5-7|10-13|under 4|total_experience_years/);
});

test('yearsRuleText says what the check does: a floor, counted from role dates, Met at or above it, a shortfall cuts part of its marks', () => {
    const floor = yearsRuleText({ predicate: { type: 'min_years', field: 'total_experience_years', value: 7 } });
    assert.match(floor, /^At least 7 years of experience, counted from role dates/);
    assert.match(floor, /Met at or above the requirement; a shortfall is flagged, with a cut to part of this rule's marks by its size/);
    // The wording is the rule's claim text, so a bare "and" would make the compiler refuse the rule as compound ("HF-MIN-YEARS").
    assert.doesNotMatch(floor, /\band\b/i);
    assert.doesNotMatch(floor, /near miss counts as not met/, 'a near miss is graded, not flat Not met');
    assert.doesNotMatch(floor, /PARTIAL/i);
    const band = yearsRuleText(yearsRule());
    assert.match(band, /^At least 7 years/);
    assert.match(band, /above 10 is still met/);
    assert.match(yearsRuleText({ predicate: { type: 'range', max: 3 } }), /^At most 3 years/);
    assert.equal(yearsRuleText(corroboratedRule()), null);
});

test('displayDescriptionOf and displayLabelOf replace a frozen years rule\'s PARTIAL wording, and touch nothing else', () => {
    // An older frozen rubric can still carry the PARTIAL text; what is shown must be what is applied.
    const shown = displayDescriptionOf(yearsRule());
    assert.doesNotMatch(shown, /PARTIAL|FAILS|hands-on backend/i);
    assert.match(shown, /^At least 7 years/);
    assert.equal(displayLabelOf(yearsRule()), '7+ years of experience (band 7-10)');
    assert.equal(displayLabelOf({ predicate: { type: 'min_years', value: 7 } }), '7+ years of experience');
    assert.equal(yearsRuleLabel({ predicate: { type: 'range', max: 3 } }), 'At most 3 years of experience');
    const other = corroboratedRule({ label: 'Streaming' });
    assert.equal(displayDescriptionOf(other), R4_TEXT);
    assert.equal(displayLabelOf(other), 'Streaming');
    assert.equal(displayDescriptionOf({ description: 'plain' }), 'plain');
    assert.equal(displayDescriptionOf(null), '');
});
