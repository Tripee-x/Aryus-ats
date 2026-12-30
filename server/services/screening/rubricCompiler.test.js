const test = require('node:test');
const assert = require('node:assert/strict');

const {
    compileRubric,
    validateRubric,
    buildRuleLookup,
    hardFilterRules,
    normaliseWeights,
} = require('./rubricCompiler');

const sampleConfig = () => ({
    // Anchors are part of a valid rubric, not decoration. compileRubric always
    // assembles the scorer instruction, so the "no role-specific anchors" advisory
    // applies to its output, and a fixture standing in for a valid rubric has to
    // carry them.
    scoring_calibration: {
        top: 'owned a backend service end to end, in production',
        mid: 'contributed to one someone else owned',
        weak: 'no evidence of production ownership',
    },
    scoring_rubric: {
        baseline_checks: [
            { check: 'At least 3 years of backend engineering experience', resume_field: 'work_experience', reject_if_missing: true },
            { check: 'Holds a bachelor degree or higher. PARTIAL if: holds an associate degree or equivalent diploma.', resume_field: 'education', reject_if_missing: false },
        ],
        p0_weights: [
            { signal: 'Owned a service end to end. PARTIAL if: contributed heavily to a service someone else owned. FAILS if: only listed the tool on a resume.', weight: 60, resume_field: 'work_experience' },
            { signal: 'Worked at a product company. PARTIAL if: worked at a company that is part product, part services. FAILS if: worked only at a pure services firm.', weight: 40, resume_field: 'work_experience' },
        ],
        red_flag_checks: [
            { check: 'Three or more roles under 8 months', resume_field: 'work_experience', deprioritize_if_present: true },
        ],
    },
});

test('compileRubric assigns a stable rule_id to every rule', () => {
    const compiled = compileRubric(sampleConfig());
    const rules = compiled.rubric_dsl.rules;

    assert.equal(rules.length, 5);
    for (const rule of rules) {
        assert.ok(rule.rule_id, `every rule needs an id, got ${JSON.stringify(rule)}`);
    }
    assert.ok(rules[0].rule_id.startsWith('R1-'));
    assert.ok(rules.find(r => r.type === 'p0').rule_id.startsWith('P1-'));
    assert.ok(rules.find(r => r.type === 'red_flag').rule_id.startsWith('RF1-'));
});

test('compileRubric is deterministic — same input yields identical rule_ids', () => {
    const a = compileRubric(sampleConfig()).rubric_dsl.rules.map(r => r.rule_id);
    const b = compileRubric(sampleConfig()).rubric_dsl.rules.map(r => r.rule_id);
    assert.deepEqual(a, b);
});

test('compileRubric does not mutate the input config', () => {
    const input = sampleConfig();
    compileRubric(input);
    assert.equal(input.scoring_rubric.baseline_checks[0].rule_id, undefined);
    assert.equal(input.rubric_dsl, undefined);
});

test('compileRubric preserves an existing rule_id instead of regenerating it', () => {
    const input = sampleConfig();
    input.scoring_rubric.baseline_checks[0].rule_id = 'R-CUSTOM-ID';
    const compiled = compileRubric(input);
    assert.equal(compiled.rubric_dsl.rules[0].rule_id, 'R-CUSTOM-ID');
});

test('compileRubric marks reject_if_missing rules as hard filters', () => {
    const compiled = compileRubric(sampleConfig());
    const baselines = compiled.rubric_dsl.rules.filter(r => r.type === 'baseline');
    assert.equal(baselines[0].hard_filter, true);
    assert.equal(baselines[1].hard_filter, false);
});

test('compileRubric does NOT let a baseline check become a hard filter by omission', () => {
    // A hard filter is the claim that a human would not even look at this person.
    // It has to be made explicitly. Defaulting it on would turn every unstated check
    // into a reject gate and bury the review queue.
    const compiled = compileRubric({
        scoring_rubric: { baseline_checks: [{ check: 'Some requirement' }] },
    });
    assert.equal(compiled.rubric_dsl.rules[0].hard_filter, false);
});

test('hardFilterRules ignores a baseline check with no explicit reject_if_missing', () => {
    // compileRubric and hardFilterRules must agree, or the gate enforces a filter
    // the recruiter was never shown as one.
    const rules = hardFilterRules({
        scoring_rubric: {
            baseline_checks: [
                { rule_id: 'R1', check: 'Stated requirement', reject_if_missing: true },
                { rule_id: 'R2', check: 'Unstated requirement' },
            ],
        },
    });
    assert.deepEqual(rules.map((r) => r.ruleId), ['R1']);
});

test('validateRubric warns when any role carries more hard filters than the cap', () => {
    const input = sampleConfig();
    input.scoring_rubric.baseline_checks = Array.from({ length: 6 }, (_, i) => ({
        check: `Requirement ${i}`, resume_field: 'work_experience', reject_if_missing: true,
    }));
    const errors = validateRubric(compileRubric(input), { seniority_level: 'senior' });
    assert.ok(errors.some((e) => /cap is 5/.test(e)), errors.join(' | '));
});

test('compileRubric tolerates an empty or missing config', () => {
    assert.deepEqual(compileRubric(null).rubric_dsl.rules, []);
    assert.deepEqual(compileRubric({}).rubric_dsl.rules, []);
});

test('validateRubric warns when a check targets a field the parser never emits', () => {
    const input = sampleConfig();
    input.scoring_rubric.baseline_checks.push({ check: 'GPA above 8', resume_field: 'gpa', reject_if_missing: true });
    const errors = validateRubric(compileRubric(input));
    assert.ok(errors.some((e) => /unknown resume_field "gpa"/.test(e)), errors.join(' | '));
});

test('validateRubric accepts the deterministic timeline fields as valid targets', () => {
    const input = sampleConfig();
    input.scoring_rubric.baseline_checks.push({ check: 'No long unexplained gap', resume_field: 'career_gaps_months', reject_if_missing: false });
    input.scoring_rubric.p0_weights = [
        { signal: 'Owned a service end to end', weight: 60, resume_field: 'work_experience' },
        { signal: 'Entered the workforce promptly', weight: 40, resume_field: 'education_to_career_gap_months' },
    ];
    const errors = validateRubric(compileRubric(input));
    assert.equal(errors.some((e) => /unknown resume_field/.test(e)), false, errors.join(' | '));
});

test('validateRubric warns when a junior role carries more than four hard filters', () => {
    const input = sampleConfig();
    input.scoring_rubric.baseline_checks = Array.from({ length: 5 }, (_, i) => ({
        check: `Requirement ${i}`, resume_field: 'work_experience', reject_if_missing: true,
    }));
    const errors = validateRubric(compileRubric(input), { seniority_level: 'junior' });
    assert.ok(errors.some((e) => /hard filters on an early-career/.test(e)), errors.join(' | '));
});

test('validateRubric warns when the final prompt has no calibration section', () => {
    const config = compileRubric(sampleConfig());
    config.final_evaluation_prompt = 'Screen candidates. Reject if missing backend experience.';
    const errors = validateRubric(config);
    assert.ok(errors.some((e) => /CALIBRATION/i.test(e)), errors.join(' | '));
});

test('validateRubric accepts p0 weights summing to 100', () => {
    assert.deepEqual(validateRubric(compileRubric(sampleConfig())), []);
});

test('validateRubric reports scored weights that do not sum to 100', () => {
    // v2: the scored pool is P0 signals PLUS graded must-haves, and compileRubric
    // rescales both into one 100-point total. So an unbalanced input can only be
    // caught by breaking the rescale itself — which is what editing the compiled
    // rubric afterwards does, and is exactly the case this guard exists for (a
    // recruiter disabling or reweighting a rule post-compile).
    const compiled = compileRubric(sampleConfig());
    const p0 = compiled.rubric_dsl.rules.filter((r) => r.type === 'p0');
    p0[0].weight = Number(p0[0].weight) - 25;

    const errors = validateRubric(compiled);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /sum to 75, expected 100/);
});

test('the compiled rubric splits 100 points between must-haves and P0 signals', () => {
    const compiled = compileRubric(sampleConfig());
    const rules = compiled.rubric_dsl.rules;
    const sum = (list) => Number(list.reduce((a, r) => a + Number(r.weight || 0), 0).toFixed(2));

    const mustHaves = rules.filter((r) => r.type === 'baseline' && !r.hard_filter);
    const p0 = rules.filter((r) => r.type === 'p0');

    assert.equal(sum(mustHaves), compiled.scoring_config.must_have_weight_share);
    assert.equal(sum(p0), 100 - compiled.scoring_config.must_have_weight_share);
    assert.equal(sum([...mustHaves, ...p0]), 100);

    // A knockout is a gate, not a scored rule — it must never carry weight, or a
    // candidate could buy their way past it with points earned elsewhere.
    for (const rule of rules.filter((r) => r.hard_filter)) assert.equal(rule.weight, null);
});

test('scored weights are normalised to 100', () => {
    const rules = [
        { type: 'baseline', weight: 6, status: 'active' },
        { type: 'p0', weight: 21, status: 'active' },
        { type: 'p0', weight: 20.6, status: 'active' },
        { type: 'baseline', hard_filter: true, weight: null, status: 'active' },
    ];
    normaliseWeights(rules);
    assert.equal(Math.round(rules.filter((r) => r.weight).reduce((a, r) => a + r.weight, 0)), 100);
});

test('a scored rule without a PARTIAL-if descriptor is flagged', () => {
    const cfg = {
        rubric_dsl: {
            rules: [{
                rule_id: 'P1', type: 'p0', status: 'active', weight: 100, label: 'Owned a service',
                description: 'work_experience shows ownership. PASSES if: ... FAILS if: ...',
                field_target: 'work_experience', field_targets: ['work_experience'], evaluator: 'llm',
            }],
        },
    };
    assert.ok(validateRubric(cfg).some((e) => /PARTIAL/.test(e)));
});

test('a rubric with only knockouts leaves all 100 points with the P0 signals', () => {
    const compiled = compileRubric({
        scoring_calibration: { top: 'owned it end to end', mid: 'contributed', weak: 'no ownership evidence' },
        scoring_rubric: {
            baseline_checks: [{ check: 'Holds a licence the work legally requires', reject_if_missing: true }],
            p0_weights: [
                { signal: 'Owned a service. PARTIAL if: shared ownership with another engineer. FAILS if: never mentioned.', weight: 60 },
                { signal: 'Shipped a migration. PARTIAL if: assisted on a migration someone else led. FAILS if: never mentioned.', weight: 40 },
            ],
        },
    });
    const p0 = compiled.rubric_dsl.rules.filter((r) => r.type === 'p0');
    assert.equal(Number(p0.reduce((a, r) => a + Number(r.weight), 0).toFixed(2)), 100);
    assert.deepEqual(validateRubric(compiled), []);
});

test('validateRubric accepts a hard-filter-only rubric with no p0 weights', () => {
    const compiled = compileRubric({
        scoring_calibration: { top: 'owned it end to end', mid: 'contributed', weak: 'no ownership evidence' },
        scoring_rubric: { baseline_checks: [{ check: 'Must have a licence', reject_if_missing: true }] },
    });
    assert.deepEqual(validateRubric(compiled), []);
});

test('validateRubric reports a duplicate rule_id', () => {
    const input = sampleConfig();
    input.scoring_rubric.baseline_checks[0].rule_id = 'DUPE';
    input.scoring_rubric.baseline_checks[1].rule_id = 'DUPE';
    const errors = validateRubric(compileRubric(input));
    assert.ok(errors.some(e => /Duplicate/.test(e)));
});

test('validateRubric reports a non-numeric p0 weight', () => {
    const input = sampleConfig();
    input.scoring_rubric.p0_weights[0].weight = 'sixty';
    const errors = validateRubric(compileRubric(input));
    assert.ok(errors.some(e => /non-numeric weight/.test(e)));
});

test('buildRuleLookup excludes disabled rules', () => {
    const input = sampleConfig();
    input.scoring_rubric.baseline_checks[1].status = 'disabled';
    const lookup = buildRuleLookup(compileRubric(input));
    const ids = Object.keys(lookup);
    assert.equal(ids.length, 4);
});

test('hardFilterRules returns only active reject_if_missing baseline checks', () => {
    const rules = hardFilterRules(compileRubric(sampleConfig()));
    assert.equal(rules.length, 1);
    assert.match(rules[0].check, /3 years of backend/);
    assert.ok(rules[0].ruleId);
});

test('hardFilterRules skips a disabled hard filter', () => {
    const input = sampleConfig();
    input.scoring_rubric.baseline_checks[0].status = 'disabled';
    assert.deepEqual(hardFilterRules(compileRubric(input)), []);
});

test('validateRubric flags a compound rule that no single quote can evidence', () => {
    const input = sampleConfig();
    input.scoring_rubric.baseline_checks.push({
        rule_id: 'RX',
        check: 'work_experience shows shipping in a typed language AND production Postgres schema work. FAILS if: only listed as a skill.',
        resume_field: 'work_experience',
        reject_if_missing: true,
    });
    const errors = validateRubric(compileRubric(input));
    assert.ok(errors.some((e) => /asks for two things at once/.test(e)), errors.join(' | '));
});

test('validateRubric does not count the FAILS-if guidance against rule length', () => {
    const input = sampleConfig();
    input.scoring_rubric.baseline_checks.push({
        rule_id: 'RY',
        check: `work_experience contains a production backend role. FAILS if: ${'a long list of edge cases; '.repeat(20)}`,
        resume_field: 'work_experience',
        reject_if_missing: false,
    });
    const errors = validateRubric(compileRubric(input));
    assert.equal(errors.some((e) => /RY states a/.test(e)), false, errors.join(' | '));
});

test('a rule may target several resume fields at once', () => {
    const compiled = compileRubric({
        scoring_calibration: { top: 'owned it end to end', mid: 'contributed', weak: 'no ownership evidence' },
        scoring_rubric: {
            baseline_checks: [{
                rule_id: 'R1',
                check: 'work_experience or skills shows a typed language',
                resume_field: ['work_experience', 'skills'],
                reject_if_missing: true,
            }],
        },
    });
    const rule = compiled.rubric_dsl.rules[0];
    // Scalar kept for storage and existing consumers.
    assert.equal(rule.field_target, 'work_experience');
    assert.deepEqual(rule.field_targets, ['work_experience', 'skills']);
    assert.deepEqual(validateRubric(compiled), []);
});

test('required_resume_fields is derived from the rules, not trusted from the model', () => {
    // Mislabelled or missing entries here starve the scorer of the very sections it
    // is being asked to judge, and the honest verdict left to it is needs_review.
    const compiled = compileRubric({
        required_resume_fields: ['name'],   // model under-reported
        scoring_rubric: {
            baseline_checks: [{ rule_id: 'R1', check: 'Holds a degree', resume_field: 'education' }],
            p0_weights: [{ rule_id: 'P1', signal: 'Certified', weight: 100, resume_field: ['certifications', 'skills'] }],
        },
    });
    assert.deepEqual(
        [...compiled.required_resume_fields].sort(),
        ['certifications', 'education', 'name', 'skills']
    );
});

test('an unknown field in a multi-field target is still reported', () => {
    const compiled = compileRubric({
        scoring_rubric: {
            baseline_checks: [{ rule_id: 'R1', check: 'x', resume_field: ['work_experience', 'gpa'] }],
        },
    });
    assert.ok(validateRubric(compiled).some(e => /unknown resume_field "gpa"/.test(e)));
});

// ── A missing scorer instruction blocks the freeze ───────────────────────────
// The calibration checks are guarded on `if (finalPrompt && …)`, so they cannot
// report the state that matters most: no scorer instruction at all. The scorer
// would then receive '' for the block its own prompt labels "SCREENING CRITERIA
// (source of truth)".

test('a rubric with no scorer instruction cannot be frozen', () => {
    const config = compileRubric({
        scoring_calibration: { top: 'owned it', mid: 'contributed', weak: 'nothing' },
        scoring_rubric: {
            baseline_checks: [
                { check: 'work_experience shows production ownership', resume_field: 'work_experience', reject_if_missing: true },
            ],
            p0_weights: [
                { signal: 'work_experience shows end-to-end delivery', weight: 100, resume_field: 'work_experience' },
            ],
        },
    });
    delete config.final_evaluation_prompt;

    const errors = validateRubric(config);
    const blocking = errors.filter((e) => String(e).startsWith('BLOCKING: '));

    assert.ok(
        blocking.some((e) => /scorer instruction|final_evaluation_prompt/i.test(e)),
        `an absent scorer instruction must block the freeze; got: ${JSON.stringify(errors)}`
    );
});

test('an empty-string scorer instruction blocks the freeze too', () => {
    const config = compileRubric({
        scoring_calibration: { top: 'owned it', mid: 'contributed', weak: 'nothing' },
        scoring_rubric: {
            baseline_checks: [
                { check: 'work_experience shows production ownership', resume_field: 'work_experience', reject_if_missing: true },
            ],
            p0_weights: [
                { signal: 'work_experience shows end-to-end delivery', weight: 100, resume_field: 'work_experience' },
            ],
        },
    });
    config.final_evaluation_prompt = '   ';

    const blocking = validateRubric(config).filter((e) => String(e).startsWith('BLOCKING: '));
    assert.ok(blocking.some((e) => /scorer instruction|final_evaluation_prompt/i.test(e)));
});

test('a rule keeps the label the build wrote, trimmed; none when the build gave none', () => {
    const config = compileRubric({
        scoring_rubric: {
            baseline_checks: [
                { label: '  Hands-on Postgres schema ownership. ', check: 'work_experience shows owning a Postgres schema', reject_if_missing: false },
                { check: 'work_experience shows shipping a service', reject_if_missing: false },
            ],
            p0_weights: [{ label: 'Owned a payments service end to end', signal: 'work_experience shows ownership of a service', weight: 100 }],
            red_flag_checks: [{ label: 'Coordination language, no ownership', check: 'descriptions use coordination verbs', score_penalty: 10 }],
        },
    });
    const rules = config.rubric_dsl.rules;
    assert.equal(rules.find((r) => r.type === 'baseline' && /Postgres/.test(r.description)).label, 'Hands-on Postgres schema ownership');
    assert.equal(rules.find((r) => r.type === 'baseline' && /shipping/.test(r.description)).label, undefined);
    assert.equal(rules.find((r) => r.type === 'p0').label, 'Owned a payments service end to end');
    assert.equal(rules.find((r) => r.type === 'red_flag').label, 'Coordination language, no ownership');
});

test('a corroborated rule that names alternatives must list them in any_of', () => {
    const { validateRubric } = require('./rubricCompiler');
    const cfg = { rubric_dsl: { rules: [{ rule_id: 'R1', type: 'baseline', status: 'active', weight: 5, label: 'Go, Java or Node.js in production', description: 'work_experience shows Go, Java or Node.js', field_target: 'work_experience', field_targets: ['work_experience'], evaluator: 'deterministic', predicate: { type: 'corroborated', skill: 'Go', in: 'work_experience' } }] } };
    assert.ok(validateRubric(cfg).some((e) => /names alternatives/.test(e)));
});

// ── alternatives check: only real alternatives block freeze ──────────────────
//
// Field-target boilerplate ("work_experience or skills shows…"), feature lists
// ("CTEs, or complex joins") and slash compounds ("CI/CD") are not alternatives the
// JD accepts. Blocking on them stops a correct rubric being frozen, and no recruiter
// edit can clear it.

const corroboratedRule = (label, description, predicate) => ({
    rubric_dsl: {
        rules: [{
            rule_id: 'R1', type: 'baseline', status: 'active', weight: 5, label, description,
            field_target: 'work_experience', field_targets: ['work_experience', 'skills', 'projects'],
            evaluator: 'deterministic', predicate: { type: 'corroborated', in: 'work_experience', ...predicate },
        }],
    },
});
const alternativesErrors = (cfg) => validateRubric(cfg).filter((e) => /names alternatives|as one skill/.test(e));

test('the stored SQL must-have does not read as naming alternatives', () => {
    // Rule text as a compile wrote it.
    const cfg = corroboratedRule(
        'Writes advanced SQL against a warehouse',
        'work_experience or skills shows hands-on advanced SQL — window functions, CTEs, or complex joins — used to answer product questions directly against a warehouse, with at least one role describing the analyst writing the queries themselves. FAILS if: SQL appears only in the skills list with no role description of writing queries; descriptions mention only querying pre-built tables or a modelled layer someone else maintained; SQL is described as reviewing or validating others\' queries rather than authoring them.',
        { skill: 'SQL' }
    );
    assert.deepEqual(alternativesErrors(cfg), []);
});

test('the other stored SQL claims do not read as naming alternatives either', () => {
    for (const claim of [
        'work_experience or skills shows advanced SQL (window functions, CTEs, joins across large tables) used to answer a specific product question under deadline, with the question or decision named.',
        'work_experience or skills shows SQL used against a real warehouse to answer product questions without engineering support — window functions, CTEs or equivalent named in a role description, not only in a skills list or coursework.',
        'work_experience descriptions explicitly mention writing SQL with window functions, CTEs, or multi-table joins against a production warehouse to answer product questions.',
    ]) {
        assert.deepEqual(alternativesErrors(corroboratedRule('Advanced SQL against a real warehouse', claim, { skill: 'SQL' })), [], claim);
    }
});

test('a CI/CD pipelines rule does not count its own skill as alternatives', () => {
    const cfg = corroboratedRule('CI/CD pipelines', 'work_experience shows the candidate owning CI/CD pipelines for production services.', { skill: 'CI/CD' });
    assert.deepEqual(alternativesErrors(cfg), []);
});

test('slash compounds beside another skill are not alternatives', () => {
    const cfg = corroboratedRule('Event pipelines on GCP', 'work_experience shows running event pipelines on GCP Pub/Sub with TCP/IP-level debugging and CI/CD releases.', { skill: 'GCP' });
    assert.deepEqual(alternativesErrors(cfg), []);
    // The compound contains the check's own skill: "PL/SQL" must not become "PL/<SQL>".
    const plsql = corroboratedRule('Advanced SQL in production', 'work_experience shows advanced SQL, including PL/SQL stored procedures.', { skill: 'SQL' });
    assert.deepEqual(alternativesErrors(plsql), []);
});

test('a rule whose any_of already lists three alternatives does not flag', () => {
    const cfg = corroboratedRule('Go, Java or Node.js in production', 'work_experience shows Go, Java or Node.js', { any_of: ['Go', 'Java', 'Node.js'] });
    assert.deepEqual(alternativesErrors(cfg), []);
});

test('a rule that names real alternatives its check does not accept still flags', () => {
    for (const [label, claim, skill] of [
        ['Typed or enterprise backend language in production', 'work_experience contains at least one role where the candidate built and operated backend services in Go, Java, Kotlin, C#, or Node.js with TypeScript in a professional setting.', 'Go'],
        ['Postgres schema design and query tuning', 'work_experience describes designing relational schemas and tuning queries on PostgreSQL or MySQL as work performed.', 'PostgreSQL'],
        ['Python or R beyond SQL when needed', 'work_experience or projects shows Python or R used for cohort modelling.', 'Python'],
        ['Owned an open table format in production', 'work_experience shows hands-on production ownership of Iceberg, Delta Lake or Hudi.', 'Iceberg'],
        ['Shipped REST APIs and background workers', 'work_experience describes building REST APIs in Java/Spring Boot or Node.js/TypeScript.', 'Java'],
    ]) {
        const errors = alternativesErrors(corroboratedRule(label, claim, { skill }));
        assert.equal(errors.length, 1, `${label}: ${JSON.stringify(errors)}`);
        assert.match(errors[0], new RegExp(`^BLOCKING: Rule R1 names alternatives but its check accepts only "${skill}"`));
    }
});

test('a skill value that itself names alternatives is flagged', () => {
    for (const skill of ['Java/Kotlin', 'Go or Java']) {
        const errors = alternativesErrors(corroboratedRule('Backend services in production', 'work_experience shows backend services built and operated in production.', { skill }));
        assert.equal(errors.length, 1, `${skill}: ${JSON.stringify(errors)}`);
        assert.match(errors[0], /^BLOCKING: Rule R1 checks ".+" as one skill/);
    }
    const inAnyOf = alternativesErrors(corroboratedRule('Backend services', 'work_experience shows backend services.', { any_of: ['Go', 'Java/Kotlin'] }));
    assert.equal(inAnyOf.length, 1, JSON.stringify(inAnyOf));
});

const baseRule = (id, extra = {}) => ({ rule_id: id, type: 'baseline', status: 'active', weight: 5, label: id, description: 'work_experience shows x', field_target: 'work_experience', field_targets: ['work_experience'], evaluator: 'llm', ...extra });

test('a disabled rule with a broken n_of_m does not block', () => {
    const { validateRubric } = require('./rubricCompiler');
    // final_evaluation_prompt is set only so this test isolates the disabled-rule
    // behaviour: an empty prompt trips its own, unrelated BLOCKING check regardless
    // of any rule's status.
    const cfg = { final_evaluation_prompt: 'Screen candidates against the rubric.', rubric_dsl: { rules: [baseRule('R1'), baseRule('R6', { status: 'disabled', evaluator: 'deterministic', predicate: { type: 'n_of_m', n: 2, rule_ids: ['B6a', 'B6b'] } })] } };
    assert.equal(validateRubric(cfg).filter((e) => e.startsWith('BLOCKING')).length, 0);
});

test('repairMetaPredicates drops dangling ids and turns an unsatisfiable n_of_m into a plain rule, never a disabled one', () => {
    const { repairMetaPredicates } = require('./rubricCompiler');
    const cfg = { rubric_dsl: { rules: [baseRule('R1'), baseRule('R2'), baseRule('R6', { evaluator: 'deterministic', predicate: { type: 'n_of_m', n: 2, rule_ids: ['R1', 'B6b', 'B6c'] } })] } };
    const { repaired, converted } = repairMetaPredicates(cfg);
    const r6 = cfg.rubric_dsl.rules.find((r) => r.rule_id === 'R6');
    assert.deepEqual(repaired, ['R6']);
    assert.deepEqual(converted, ['R6']);
    // The rule must not be switched off, or its requirement goes with it. It stays on,
    // graded by the model on its own claim.
    assert.equal(r6.status, 'active');
    assert.equal(r6.evaluator, 'llm');
    assert.equal(r6.predicate, null);
    assert.equal(r6.converted_from, 'n_of_m');
    assert.match(r6.conversion_note, /B6b, B6c/);
});

test('repairMetaPredicates leaves a satisfiable n_of_m on, with its dangling ids removed', () => {
    const { repairMetaPredicates } = require('./rubricCompiler');
    const cfg = { rubric_dsl: { rules: [baseRule('R1'), baseRule('R2'), baseRule('R6', { evaluator: 'deterministic', predicate: { type: 'n_of_m', n: 2, rule_ids: ['R1', 'R2', 'B6c'] } })] } };
    const { repaired, converted } = repairMetaPredicates(cfg);
    const r6 = cfg.rubric_dsl.rules.find((r) => r.rule_id === 'R6');
    assert.deepEqual(repaired, ['R6']);
    assert.deepEqual(converted, []);
    assert.equal(r6.status, 'active');
    assert.equal(r6.evaluator, 'deterministic');
    assert.deepEqual(r6.predicate.rule_ids, ['R1', 'R2']);
});

test('repairMetaPredicates does not switch a rule the recruiter already turned off back on', () => {
    const { repairMetaPredicates } = require('./rubricCompiler');
    const cfg = { rubric_dsl: { rules: [baseRule('R6', { status: 'disabled', evaluator: 'deterministic', predicate: { type: 'n_of_m', n: 2, rule_ids: ['B6a', 'B6b'] } })] } };
    const { converted } = repairMetaPredicates(cfg);
    assert.deepEqual(converted, []);
    assert.equal(cfg.rubric_dsl.rules[0].status, 'disabled');
});

// ── JD coverage at the freeze gate ───────────────────────────────────────────

test('validateRubric names every required skill no rule checks, as a BLOCKING coverage error', () => {
    const { validateRubric, isCoverageError, isBlocking } = require('./rubricCompiler');
    const cfg = {
        final_evaluation_prompt: 'Screen candidates against the rubric. SCORING CALIBRATION.',
        rubric_dsl: { rules: [baseRule('R1', { description: 'work_experience shows production Kafka event pipelines. PARTIAL if: some. FAILS if: none.' })] },
    };
    const errors = validateRubric(cfg, { requiredSkills: ['Python', 'Kafka'] });
    const coverage = errors.filter(isCoverageError);
    assert.equal(coverage.length, 1, JSON.stringify(errors));
    assert.ok(isBlocking(coverage[0]));
    assert.match(coverage[0], /Python is required by the JD but no rule checks it\./);
    assert.ok(!errors.some((e) => /Kafka is required/.test(e)));
});

test('validateRubric checks coverage only when it is given the description or the skills list', () => {
    const { validateRubric, isCoverageError } = require('./rubricCompiler');
    const cfg = { final_evaluation_prompt: 'Screen. SCORING CALIBRATION.', rubric_dsl: { rules: [baseRule('R1')] } };
    assert.equal(validateRubric(cfg, {}).filter(isCoverageError).length, 0);
    assert.equal(validateRubric(cfg).filter(isCoverageError).length, 0);
    assert.equal(validateRubric(cfg, { requiredSkills: [] }).filter(isCoverageError).length, 0);
});

test('a required line under a Required heading that no rule checks blocks too', () => {
    const { validateRubric, isCoverageError } = require('./rubricCompiler');
    const cfg = { final_evaluation_prompt: 'Screen. SCORING CALIBRATION.', rubric_dsl: { rules: [baseRule('R1')] } };
    const errors = validateRubric(cfg, { jdText: 'Required\n- Strong PostgreSQL schema design experience.' });
    assert.equal(errors.filter(isCoverageError).length, 1, JSON.stringify(errors));
    assert.match(errors.find(isCoverageError), /^BLOCKING: JD coverage: The JD requires "Strong PostgreSQL schema design experience\." but no rule checks it\.$/);
});

test('a stored rubric that checks neither Python nor the datastores fails the freeze gate', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const { validateRubric, isCoverageError } = require('./rubricCompiler');
    const dir = path.join(__dirname, '..', '..', 'evals', 'fixtures', 'audit-2026-09-29');
    const job = JSON.parse(fs.readFileSync(path.join(dir, 'job.json'), 'utf8'));
    const rubric = JSON.parse(fs.readFileSync(path.join(dir, 'rubric.json'), 'utf8'));
    const jdText = fs.readFileSync(path.join(dir, 'jd.txt'), 'utf8');
    const errors = validateRubric(rubric.rubricDsl, { jdText, requiredSkills: job.requiredSkills }).filter(isCoverageError);
    for (const skill of ['Python', 'Postgresql', 'Mongodb', 'Cassandra']) {
        assert.ok(errors.some((e) => e.includes(`${skill} is required by the JD but no rule checks it.`)), `${skill}: ${JSON.stringify(errors)}`);
    }
});

// ── Scoring thresholds by job level ──────────────────────────────────────────

test('scoring defaults follow the job level', () => {
    const { buildScoringConfig, levelOf } = require('./rubricCompiler');
    assert.equal(levelOf({ minExperience: 0, maxExperience: 1 }), 'entry');
    assert.equal(levelOf({ minExperience: 3, maxExperience: 6 }), 'mid');
    assert.equal(levelOf({ minExperience: 8 }), 'senior');
    assert.deepEqual(buildScoringConfig({}, 'entry'), { p0_threshold: 65, min_coverage: 0.5, must_have_credit_floor: 0.6, must_have_weight_share: 30 });
    assert.equal(buildScoringConfig({}, 'senior').p0_threshold, 75);
    assert.equal(buildScoringConfig({ p0_threshold: 70 }, 'entry').p0_threshold, 70);
});

test('a job with no minimum experience is not read as an entry-level job', () => {
    // Number(null) is 0, so a job whose minimum was never filled in would otherwise
    // be graded on the entry-level bar. Unknown is mid.
    const { levelOf } = require('./rubricCompiler');
    assert.equal(levelOf({ minExperience: null, maxExperience: null }), 'mid');
    assert.equal(levelOf({ minExperience: '' }), 'mid');
    assert.equal(levelOf({}), 'mid');
    assert.equal(levelOf(), 'mid');
    assert.equal(levelOf({ minExperience: 1 }), 'entry');
    assert.equal(levelOf({ minExperience: 7 }), 'senior');
});

test('buildScoringConfig with no level keeps the previous senior constants', () => {
    const { buildScoringConfig, SCORING_CONFIG_DEFAULTS, LEVEL_DEFAULTS } = require('./rubricCompiler');
    assert.deepEqual(buildScoringConfig({}), { ...SCORING_CONFIG_DEFAULTS });
    assert.deepEqual(buildScoringConfig(undefined, 'no-such-level'), { ...LEVEL_DEFAULTS.senior });
    assert.deepEqual({ ...LEVEL_DEFAULTS.senior }, { ...SCORING_CONFIG_DEFAULTS });
});

test('compileRubric applies the level defaults; a supplied value still wins', () => {
    const entry = compileRubric(sampleConfig(), { level: 'entry' });
    assert.equal(entry.scoring_config.p0_threshold, 65);
    assert.equal(entry.scoring_config.min_coverage, 0.5);
    const senior = compileRubric(sampleConfig());
    assert.equal(senior.scoring_config.p0_threshold, 75);
    assert.equal(senior.scoring_config.min_coverage, 0.6);
    const supplied = compileRubric({ ...sampleConfig(), scoring_config: { p0_threshold: 80 } }, { level: 'entry' });
    assert.equal(supplied.scoring_config.p0_threshold, 80);
    assert.equal(supplied.scoring_config.min_coverage, 0.5);
});

// ── A rubric that lost its rules to untraceable quotes cannot pass silently ──
//
// A compile can come back with every baseline and P0 rule disabled for citing a
// quote that is not in the JD, which leaves a scored weight sum of 0.
const { disableUntraceable } = require('./knockouts');
const { applyRuleRowsToDsl } = require('./rubricOverlay');

const QUOTE = {
    R2: 'a bachelor degree or higher',
    P1: 'owned a service end to end',
    P2: 'worked at a product company',
};
const quotedCompile = () => {
    const input = sampleConfig();
    input.scoring_rubric.baseline_checks[1].jd_quote = QUOTE.R2;
    input.scoring_rubric.p0_weights[0].jd_quote = QUOTE.P1;
    input.scoring_rubric.p0_weights[1].jd_quote = QUOTE.P2;
    input.scoring_rubric.baseline_checks[0].jd_quote = 'at least 3 years of backend engineering experience';
    return compileRubric(input);
};
const jdWith = (...quotes) => `Senior Backend Engineer. You have at least 3 years of backend engineering experience. ${quotes.join('. ')}.`;
const lostToQuotes = (errors) => errors.filter((e) => /quotes could not be found in the job description/.test(e));

test('validateRubric blocks a rubric that lost every scored rule to untraceable quotes', () => {
    const config = quotedCompile();
    disableUntraceable(config, jdWith());
    normaliseWeights(config.rubric_dsl.rules);
    const errors = lostToQuotes(validateRubric(config));
    assert.equal(errors.length, 1, validateRubric(config).join(' | '));
    assert.match(errors[0], /^BLOCKING: /);
    assert.match(errors[0], /lost its rules/);
    assert.match(errors[0], /[Rr]ecompile/);
});

test('validateRubric blocks a rubric that kept less than half its scored weight', () => {
    // R2 (30) and P2 (28) cannot trace: 58 of the 100 points are gone.
    const config = quotedCompile();
    disableUntraceable(config, jdWith(QUOTE.P1));
    normaliseWeights(config.rubric_dsl.rules);
    const errors = lostToQuotes(validateRubric(config));
    assert.equal(errors.length, 1);
    assert.match(errors[0], /^BLOCKING: /);
});

test('validateRubric lets a rubric that kept at least half its scored weight through', () => {
    // Only P2 (28 of 100) is lost.
    const config = quotedCompile();
    disableUntraceable(config, jdWith(QUOTE.R2, QUOTE.P1));
    normaliseWeights(config.rubric_dsl.rules);
    assert.deepEqual(lostToQuotes(validateRubric(config)), []);
});

test('the block survives the recruiter-row overlay, and re-enabling the rules clears it', () => {
    // Freeze re-validates the DSL synced from the rule rows, so the mark has to
    // travel through applyRuleRowsToDsl, and a rule the recruiter turns back on no
    // longer counts as lost.
    const config = quotedCompile();
    disableUntraceable(config, jdWith(QUOTE.P1));
    const rows = config.rubric_dsl.rules.map((r) => ({ ruleId: r.rule_id, status: r.status, hardFilter: r.hard_filter, weight: r.weight, description: r.description }));
    assert.equal(lostToQuotes(validateRubric(applyRuleRowsToDsl(config, rows))).length, 1);
    const reenabled = rows.map((row) => ({ ...row, status: 'active' }));
    assert.deepEqual(lostToQuotes(validateRubric(applyRuleRowsToDsl(config, reenabled))), []);
});
