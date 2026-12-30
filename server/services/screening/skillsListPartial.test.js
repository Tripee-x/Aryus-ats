const test = require('node:test');
const assert = require('node:assert/strict');

const { compileRubric, validateRubric } = require('./rubricCompiler');
const {
    parseClause, evaluationModeOf, applyRuleLint, repairSkillsListPartial, repairRubricConfig, displayDescriptionOf, MODE,
} = require('./rubricRuleLint');
const { planRuleDispatch, evaluateDeterministicRules } = require('./deterministicRules');
const { scoreCandidate } = require('./screeningPipeline');

// A keyword-gated skill rule can have a PARTIAL clause and a FAILS clause that describe the same case, "the skill is only
// in the skills list". The keyword gate decides that case as a fail: a skill named only in the skills list is Not met. The
// report must not then say the PARTIAL/FAILS wording "was not graded", as if a gate had overridden the rubric's own
// PARTIAL outcome. The rule texts below reproduce that shape.

const R7 = 'A role or project shows PostgreSQL used for real data storage or query work. PARTIAL if: PostgreSQL appears in the skills list or in a peripheral capacity, with no role showing substantive use. FAILS if: PostgreSQL appears only as a listed skill that no role or project uses.';
const R9 = 'A role or project shows React used to build front-end interfaces the candidate shipped. PARTIAL if: React appears in the skills list or in a small component contribution, with no shipped interface of their own. FAILS if: React appears only as a listed skill that no role or project uses.';
const R5 = 'A role or project description shows Python or Django being used to build server application logic, not only listed in skills.';
const R5_2 = 'A role shows the candidate designing and building APIs — endpoint or contract design, not only consuming an existing API. PARTIAL if: Built or extended endpoints against an API someone else designed, with no design decisions of their own. FAILS if: API work is limited to calling third-party APIs from a client; the API design described belongs to another engineer.';

const SKILLS_LIST = /skills? list|listed skill|skills section/i;

// ── The repair itself ────────────────────────────────────────────────────────

test('R7: the repaired PARTIAL clause does not name the skills list, and says the use is inside a role or project', () => {
    const out = repairSkillsListPartial(R7);
    assert.equal(out.changed, true);
    const { claim, partial, fails } = parseClause(out.description);
    assert.equal(claim, 'A role or project shows PostgreSQL used for real data storage or query work.');
    assert.doesNotMatch(partial, SKILLS_LIST);
    assert.match(partial, /peripheral capacity/);
    assert.match(partial, /inside a role or project/);
    assert.match(partial, /no role showing substantive use/);
    assert.equal(fails, 'PostgreSQL appears only as a listed skill that no role or project uses.', 'FAILS is the decision and stays as written');
});

test('R9: the same repair on the React rule keeps its component-contribution wording', () => {
    const out = repairSkillsListPartial(R9);
    assert.equal(out.changed, true);
    const { partial, fails } = parseClause(out.description);
    assert.doesNotMatch(partial, SKILLS_LIST);
    assert.match(partial, /small component contribution/);
    assert.match(partial, /inside a role or project/);
    assert.match(partial, /no shipped interface of their own/);
    assert.equal(fails, 'React appears only as a listed skill that no role or project uses.');
});

test('the repair is idempotent: a repaired rule is left exactly as it is', () => {
    const once = repairSkillsListPartial(R7).description;
    const twice = repairSkillsListPartial(once);
    assert.equal(twice.changed, false);
    assert.equal(twice.description, once);
});

test('a rule with no PARTIAL clause (R5, Python) and a rule whose clauses do not overlap (R5-2) are untouched', () => {
    for (const text of [R5, R5_2]) {
        const out = repairSkillsListPartial(text);
        assert.equal(out.changed, false);
        assert.equal(out.description, text);
    }
});

test('a PARTIAL that names the skills list is left alone when FAILS is about something else', () => {
    const text = 'Kafka is used in a role. PARTIAL if: Kafka appears in the skills list and one project mentions it. FAILS if: the only Kafka work is consuming messages someone else produced.';
    assert.equal(repairSkillsListPartial(text).changed, false);
});

test('a PARTIAL that is only the skills list is rewritten whole, not left as a fragment', () => {
    const text = 'Go is used in a role. PARTIAL if: Go appears in the skills list. FAILS if: Go appears only in the skills list.';
    const out = repairSkillsListPartial(text);
    assert.equal(out.changed, true);
    const { partial } = parseClause(out.description);
    assert.doesNotMatch(partial, SKILLS_LIST);
    assert.match(partial, /inside a role or project/);
    assert.match(partial, /^[A-Z]/, 'a whole sentence');
});

test('a trailing "or the skills list" alternative is dropped the same way', () => {
    const text = 'Redis is used in a role. PARTIAL if: Redis is used in a peripheral capacity, or in the skills list. FAILS if: Redis is listed as a skill and no role uses it.';
    const out = repairSkillsListPartial(text);
    assert.equal(out.changed, true);
    const { partial } = parseClause(out.description);
    assert.doesNotMatch(partial, SKILLS_LIST);
    assert.match(partial, /peripheral capacity/);
});

// ── Compile: lint warning and the scorer's copy ──────────────────────────────

const compileInput = (baselineChecks) => ({
    final_evaluation_prompt: 'Evaluate. SCORING CALIBRATION: 80-100 top; 50-79 mid; <50 weak.',
    scoring_calibration: { top: 'top', mid: 'mid', weak: 'weak' },
    scoring_rubric: {
        baseline_checks: baselineChecks,
        p0_weights: [{ rule_id: 'P1', signal: 'Owned a service end to end. PARTIAL if: shared. FAILS if: none.', weight: 40, resume_field: 'work_experience' }],
        red_flag_checks: [],
    },
});
const gated = (id, text, term, weight = 20) => ({
    rule_id: id, check: text, resume_field: 'work_experience', weight, reject_if_missing: false,
    predicate: { type: 'corroborated', in: 'work_experience', any_of: [term] },
});

test('applyRuleLint repairs R7 and R9 in the rules and in the scorer copy, and reports each as a warning', () => {
    const rules = [
        { rule_id: 'R7', type: 'baseline', description: R7, evaluator: 'deterministic', predicate: { type: 'corroborated', in: 'work_experience', any_of: ['PostgreSQL'] }, field_targets: ['work_experience'] },
        { rule_id: 'R9', type: 'baseline', description: R9, evaluator: 'deterministic', predicate: { type: 'corroborated', in: 'work_experience', any_of: ['React'] }, field_targets: ['work_experience'] },
    ];
    const rubric = { baseline_checks: [{ rule_id: 'R7', check: R7 }, { rule_id: 'R9', check: R9 }] };
    const out = applyRuleLint({ rules, rubric });
    assert.deepEqual(out.skillsListRepaired.map((r) => r.rule_id), ['R7', 'R9']);
    assert.match(out.skillsListRepaired[0].warning, /^Rule R7 /);
    assert.match(out.skillsListRepaired[0].warning, /skills list/);
    for (const rule of rules) assert.doesNotMatch(parseClause(rule.description).partial, SKILLS_LIST);
    assert.equal(rubric.baseline_checks[0].check, rules[0].description, 'the scorer reads the repaired text too');
    // Still a gate with a clause: the model grades the peripheral-use wording once the gate passes.
    assert.equal(evaluationModeOf(rules[0]), MODE.HYBRID);
});

test('compile: the clauses of R7 and R9 do not contradict, and the freeze screen gets an advisory warning for each', () => {
    const config = compileRubric(compileInput([gated('R7', R7, 'PostgreSQL'), gated('R9', R9, 'React'), gated('R5', R5, 'Python')]));
    const byId = Object.fromEntries(config.rubric_dsl.rules.map((r) => [r.rule_id, r]));
    for (const id of ['R7', 'R9']) {
        assert.doesNotMatch(parseClause(byId[id].description).partial, SKILLS_LIST);
        const inScorerCopy = config.scoring_rubric.baseline_checks.find((c) => c.rule_id === id);
        assert.equal(inScorerCopy.check, byId[id].description);
    }
    assert.equal(byId.R5.description, R5, 'a rule with nothing to repair is byte-identical');

    const warnings = validateRubric(config);
    const skills = warnings.filter((w) => /skills list/i.test(w));
    assert.equal(skills.length, 2, JSON.stringify(warnings));
    assert.ok(skills.every((w) => !w.startsWith('BLOCKING')), 'advisory, never a freeze blocker');
});

// ── Frozen rubrics: repaired in memory, no recompile ─────────────────────────

// What a rubric frozen before the repair existed looks like: the unrepaired rule text in both homes.
const frozen = () => {
    const config = compileRubric(compileInput([gated('R7', 'x', 'PostgreSQL'), gated('R9', 'x', 'React'), gated('R5', R5, 'Python')]));
    const stored = { R7, R9, R5 };
    for (const rule of config.rubric_dsl.rules) if (stored[rule.rule_id]) rule.description = stored[rule.rule_id];
    for (const check of config.scoring_rubric.baseline_checks) if (stored[check.rule_id]) check.check = stored[check.rule_id];
    return config;
};

test('repairRubricConfig fixes a frozen rubric in a copy: the stored object is never written to', () => {
    const cfg = frozen();
    const before = JSON.stringify(cfg);
    const repaired = repairRubricConfig(cfg);
    assert.equal(JSON.stringify(cfg), before, 'input not mutated (no DB write is possible from a copy)');
    assert.notEqual(repaired, cfg);
    const r7 = repaired.rubric_dsl.rules.find((r) => r.rule_id === 'R7');
    assert.doesNotMatch(parseClause(r7.description).partial, SKILLS_LIST);
    const scorerCopy = repaired.scoring_rubric.baseline_checks.find((c) => c.rule_id === 'R9');
    assert.doesNotMatch(parseClause(scorerCopy.check).partial, SKILLS_LIST);
    assert.equal(repaired.rubric_dsl.rules.find((r) => r.rule_id === 'R5').description, R5);
});

test('repairRubricConfig hands back the very same object when nothing needs repair', () => {
    const cfg = repairRubricConfig(frozen());
    assert.equal(repairRubricConfig(cfg), cfg);
    const plain = compileRubric(compileInput([gated('R5', R5, 'Python')]));
    assert.equal(repairRubricConfig(plain), plain);
    assert.equal(repairRubricConfig(null), null);
});

test('the report shows a frozen rule with its repaired wording', () => {
    const rule = { rule_id: 'R7', description: R7, evaluator: 'deterministic', predicate: { type: 'corroborated', in: 'work_experience', any_of: ['PostgreSQL'] } };
    assert.doesNotMatch(parseClause(displayDescriptionOf(rule)).partial, SKILLS_LIST);
});

// ── The "not graded" note ────────────────────────────────────────────────────

const PRIYA_FACTS = {
    name: 'Priya Nair',
    total_experience_years: 5,
    skills: ['JavaScript', 'PostgreSQL', 'React', 'Python'],
    work_experience: [{
        company: 'Harbor Retail', role: 'Support Analyst', start_date: '2021-01', end_date: 'present',
        description: 'Answered customer tickets and wrote weekly reports for the operations team.',
    }],
    projects: [],
};
const HAS_NOTE = /wording was not graded/i;

test('Priya-shaped: PostgreSQL only in skills is a fail from the gate with NO "not graded" note, even on the stored (unrepaired) text', () => {
    for (const cfg of [frozen(), repairRubricConfig(frozen())]) {
        const plan = planRuleDispatch({ rubricConfig: cfg, facts: PRIYA_FACTS });
        assert.ok(plan.computedRules.some((r) => r.rule_id === 'R7'));
        const { items } = evaluateDeterministicRules({ rubricConfig: cfg, facts: PRIYA_FACTS, plan });
        for (const id of ['R7', 'R9']) {
            const item = items.find((i) => i.rule_id === id);
            assert.equal(item.verdict, 'fail', `${id} is Not met`);
            assert.doesNotMatch(item.evidence_quote, HAS_NOTE, `${id} carries no note`);
            assert.match(item.evidence_quote, /skills list/i, 'the arithmetic still says why');
        }
    }
});

test('Python-style rule with no PARTIAL clause never prints the note', () => {
    const cfg = frozen();
    const facts = { ...PRIYA_FACTS, skills: ['Python'] };
    const plan = planRuleDispatch({ rubricConfig: cfg, facts });
    const { items } = evaluateDeterministicRules({ rubricConfig: cfg, facts, plan });
    const r5 = items.find((i) => i.rule_id === 'R5');
    assert.equal(r5.verdict, 'fail');
    assert.doesNotMatch(r5.evidence_quote, HAS_NOTE);
});

test('a hybrid rule with only a FAILS clause prints no note: the gate IS its fail', () => {
    const text = 'Kafka is described in a role. FAILS if: Kafka appears only in skills.';
    const cfg = compileRubric(compileInput([gated('R4', text, 'Kafka')]));
    const plan = planRuleDispatch({ rubricConfig: cfg, facts: PRIYA_FACTS });
    const { items } = evaluateDeterministicRules({ rubricConfig: cfg, facts: PRIYA_FACTS, plan });
    assert.doesNotMatch(items.find((i) => i.rule_id === 'R4').evidence_quote, HAS_NOTE);
});

test('a real PARTIAL wording the gate skipped is still disclosed (the broker rule)', () => {
    const text = 'Kafka is described in a role. PARTIAL if: used a message broker in production but only for simple queueing. FAILS if: Kafka appears only in skills.';
    const cfg = compileRubric(compileInput([gated('R4', text, 'Kafka')]));
    const plan = planRuleDispatch({ rubricConfig: cfg, facts: PRIYA_FACTS });
    const { items } = evaluateDeterministicRules({ rubricConfig: cfg, facts: PRIYA_FACTS, plan });
    assert.match(items.find((i) => i.rule_id === 'R4').evidence_quote, HAS_NOTE);
});

// ── Through the pipeline: a candidate whose gate PASSES sees the repaired wording ──

test('pipeline: scoring a frozen rubric sends the model the repaired PARTIAL wording and never touches the stored rubric', async () => {
    const cfg = frozen();
    const before = JSON.stringify(cfg);
    const facts = {
        ...PRIYA_FACTS,
        work_experience: [{
            company: 'Harbor Retail', role: 'Software Engineer', start_date: '2021-01', end_date: 'present',
            description: 'Built internal dashboards with React and queried PostgreSQL for reports.',
        }],
    };
    const calls = [];
    await scoreCandidate({
        rubricConfig: cfg,
        jdAnalysis: { role: 'Full Stack', role_context: {}, one_liner: '', baseline_signals: [], p0_signals: [] },
        escalation: { enabled: false },
        candidate: { fileName: 'r.pdf', name: facts.name, resumeText: 'Priya Nair. Built internal dashboards with React and queried PostgreSQL for reports. Skills: JavaScript, PostgreSQL, React, Python.', structured: facts },
        runCall: async ({ callType, prompt }) => {
            calls.push({ callType, prompt });
            if (callType === 'RESUME_LENS') return { data: [{ ownership_arc: 'ok' }], model: 'f', provider: 'f', latencyMs: 1 };
            return { data: [{ candidate_name: facts.name, classification: 'Baseline', field_matches: [] }], model: 'f', provider: 'f', latencyMs: 1 };
        },
    });
    const scorer = calls.find((c) => c.callType === 'CANDIDATE_SCORE');
    assert.ok(scorer, 'a scorer call happened');
    assert.match(scorer.prompt, /peripheral capacity inside a role or project/, 'the model reads the repaired R7 wording');
    assert.doesNotMatch(scorer.prompt, /PostgreSQL appears in the skills list or in a peripheral capacity/);
    assert.equal(JSON.stringify(cfg), before, 'the frozen rubric object is untouched');
});

// ── The build prompt ─────────────────────────────────────────────────────────

test('build prompt: PARTIAL is a peripheral use inside a role or project, FAILS is "only in the skills list", in the static head', () => {
    const rubricBuild = require('./prompts/rubricBuild');
    const head = rubricBuild.staticHead();
    assert.match(head, /A skill named only in the skills list is a fail in code/);
    assert.match(head, /peripheral use INSIDE a role or project and never the skills list/);
    assert.match(head, /"fails" says "only in the skills list"/);
});
