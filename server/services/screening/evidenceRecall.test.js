'use strict';

/**
 * Evidence recall. Three readings, each pinned both ways: on the current score scale, and on a rubric frozen before the
 * scale marker, which keeps its older reading.
 *
 *   1. CONCEPT GATES       a keyword gate that fails on a concept ("microservices") is the model's to judge, not a computed fail
 *   2. WILLING TO LEARN    "X or the willingness to learn X" is never a stated must-have
 *   3. PROJECTS            a non-entry role's skill done in a project is partial, a bare technology list still is not
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { compileRubric } = require('./rubricCompiler');
const { termsFor, isConceptTerm } = require('./skillFamilies');
const { evaluatePredicate } = require('./predicates');
const { planRuleDispatch, rubricForModel, evaluateDeterministicRules } = require('./deterministicRules');
const { optionalFragments, requiredFragments, isOptionalLine, isLearnAlternativeLine } = require('./optionalSignals');
const { markRequiredSignals } = require('./markRequiredSignals');
const { demoteOptionalSignals } = require('./demoteOptionalSignals');
const { requiredLines } = require('./jdCoverage');
const { computeScore } = require('./scoreModel');

const NOW = new Date('2026-06-01T00:00:00Z');
const corroborated = (any_of, over = {}) => ({ type: 'corroborated', in: 'work_experience', any_of, ...over });
const check = (predicate, facts, options = {}) => evaluatePredicate(predicate, facts, { now: NOW, ...options });
const role = (description) => ({ company: 'Acme', role: 'Backend Engineer', start_date: '2022-01', end_date: 'present', description });
const factsOf = (description, over = {}) => ({
    total_experience_years: 4, skills: ['Go', 'Kafka'], work_experience: [role(description)], projects: [], ...over,
});

// ── 1a. word forms ───────────────────────────────────────────────────────────

test('microservices is also written as one microservice, micro-services or a microservice architecture', () => {
    for (const prose of [
        'Built a microservice for payments reconciliation.',
        'Split the monolith into micro-services behind a gateway.',
        'Designed a microservice architecture for the order flow.',
        'Built microservices for payments.',
    ]) {
        assert.equal(check(corroborated(['Microservices']), factsOf(prose)).verdict, 'pass', prose);
    }
    // A rubric that wrote the singular is read as the same family.
    assert.ok(termsFor('Microservice').includes('microservices'));
});

test('a neighbour of microservices is not microservices', () => {
    for (const prose of [
        'Worked on distributed systems at scale.',
        'Built service-oriented back ends.',
        'Wrote event-driven services on Kafka.',
        'Ran independently deployable services.',
        'Set up a micro frontend shell.',
    ]) {
        assert.equal(check(corroborated(['Microservices']), factsOf(prose)).verdict, 'fail', prose);
    }
});

test('a tool family is still one-way: a rubric that names Postgres does not become PostgreSQL', () => {
    assert.deepEqual(termsFor('Postgres'), ['postgres']);
    assert.ok(termsFor('PostgreSQL').includes('postgres'));
});

// ── 1b. concept or tool ──────────────────────────────────────────────────────

test('a term is a concept only when the lexicon says so; a tool, a phrase holding a tool and an unknown name are tools', () => {
    for (const concept of ['Microservices', 'micro-services', 'Event-Driven Architecture', 'Code Review', 'TDD', 'CI/CD', 'Blue-Green Deployment', 'Design Patterns']) {
        assert.equal(isConceptTerm(concept), true, concept);
    }
    for (const tool of ['Kafka', 'Go', 'Golang', 'AWS', 'Postgres', 'EKS', 'Kubernetes', 'REST APIs', 'Java development', 'Kafka-based event design', 'Snowflake', 'Linux', 'AI']) {
        assert.equal(isConceptTerm(tool), false, tool);
    }
});

const kafkaFailing = factsOf('Maintained an internal admin portal.', { skills: ['Kafka', 'Go'] });
const microFailing = factsOf('Maintained a single monolithic billing service.', { skills: ['Microservices'] });

const CLAUSE = ' PARTIAL if: mentioned without the candidate own work on service boundaries. FAILS if: appears only in the skills list.';
const configFor = ({ scaled = true, anyOf = ['Microservices'], clause = true, ruleId = 'R10' } = {}) => {
    const config = compileRubric({
        scoring_rubric: {
            baseline_checks: [
                {
                    rule_id: ruleId,
                    check: `A role shows the work.${clause ? CLAUSE : ''}`,
                    weight: 10,
                    resume_field: 'work_experience',
                    predicate: corroborated(anyOf),
                },
                { rule_id: 'R-KAFKA', check: `A role shows Kafka.${clause ? CLAUSE : ''}`, weight: 10, resume_field: 'work_experience', predicate: corroborated(['Kafka']) },
            ],
            p0_weights: [{ rule_id: 'P1', signal: 'Owned a service. PARTIAL if: shared. FAILS if: none.', weight: 100, resume_field: 'work_experience' }],
        },
    }, { level: 'mid' });
    if (!scaled) delete config.scoring_config.scale_version;
    return config;
};

test('on the new scale a failed gate on a concept goes to the model; a failed gate on a tool is still a computed fail', () => {
    const plan = planRuleDispatch({ rubricConfig: configFor(), facts: { ...microFailing, skills: ['Microservices', 'Kafka'] } });
    assert.ok(plan.gradedRules.some((r) => r.rule_id === 'R10'), 'the concept rule is the model\'s');
    assert.equal(plan.conceptHandoffs.get('R10').verdict, 'fail');
    assert.ok(!plan.computedRules.some((r) => r.rule_id === 'R10'));
    // Kafka is not in the role either, and it IS decided in code, with its own words.
    assert.ok(plan.computedRules.some((r) => r.rule_id === 'R-KAFKA'));
    assert.equal(plan.gateOutcomes.get('R-KAFKA').verdict, 'fail');
    assert.match(plan.gateOutcomes.get('R-KAFKA').detail, /only in the skills list/);
    assert.equal(plan.conceptHandoffs.has('R-KAFKA'), false);
});

test('the rule handed to the model reaches the scorer payload with its full text, and no computed fail is written for it', () => {
    const config = configFor();
    const facts = { ...microFailing, skills: ['Microservices'] };
    const plan = planRuleDispatch({ rubricConfig: config, facts });
    const ids = rubricForModel(config, plan).baseline_checks.map((c) => c.rule_id);
    assert.ok(ids.includes('R10'));
    assert.ok(!ids.includes('R-KAFKA'));
    const computed = evaluateDeterministicRules({ rubricConfig: config, facts, plan });
    assert.deepEqual(computed.items.map((i) => i.rule_id), ['R-KAFKA']);
});

test('on a rubric frozen before the scale marker a failed concept gate is a computed fail', () => {
    const plan = planRuleDispatch({ rubricConfig: configFor({ scaled: false }), facts: microFailing });
    assert.equal(plan.conceptHandoffs.size, 0);
    assert.deepEqual(plan.gradedRules, []);
    assert.equal(plan.gateOutcomes.get('R10').verdict, 'fail');
});

test('a concept gate that passes is graded by the model, and one that cannot be decided stays needs_review in code', () => {
    const passing = planRuleDispatch({ rubricConfig: configFor(), facts: factsOf('Built microservices for payments.') });
    assert.ok(passing.gradedRules.some((r) => r.rule_id === 'R10'));
    assert.equal(passing.conceptHandoffs.size, 0);
    const blind = planRuleDispatch({ rubricConfig: configFor(), facts: { skills: ['Go'], work_experience: [], projects: [] } });
    assert.equal(blind.gateOutcomes.get('R10').verdict, 'needs_review');
    assert.equal(blind.conceptHandoffs.size, 0);
});

test('a rule with no PARTIAL/FAILS wording that names a concept is handed over too; with a tool it stays computed', () => {
    const concept = planRuleDispatch({ rubricConfig: configFor({ clause: false }), facts: microFailing });
    assert.ok(concept.gradedRules.some((r) => r.rule_id === 'R10'));
    assert.ok(concept.computedRules.some((r) => r.rule_id === 'R-KAFKA'));
    // Passing a code-only rule changes nothing: it is computed, like every such rule.
    const passes = planRuleDispatch({ rubricConfig: configFor({ clause: false }), facts: factsOf('Built microservices.') });
    assert.ok(passes.computedRules.some((r) => r.rule_id === 'R10'));
});

test('an "or" gate with one concept alternative is handed over; with only tools it is not', () => {
    const mixed = planRuleDispatch({ rubricConfig: configFor({ anyOf: ['AWS', 'CI/CD'] }), facts: kafkaFailing });
    assert.equal(mixed.conceptHandoffs.get('R10').verdict, 'fail');
    const tools = planRuleDispatch({ rubricConfig: configFor({ anyOf: ['AWS', 'Docker'] }), facts: kafkaFailing });
    assert.equal(tools.conceptHandoffs.size, 0);
    assert.equal(tools.gateOutcomes.get('R10').verdict, 'fail');
});

// ── 2. willingness to learn ──────────────────────────────────────────────────

const GO_LINE = 'Working knowledge of Go or the willingness to learn and build production services with it.';
const JD = `Senior Backend Engineer
Who You Are
- Strong backend engineering experience with Node.js and NestJS.
- ${GO_LINE}
- Experience with Kafka.
What You'll Do
- Build services.`;

test('"X or the willingness to learn X" is an optional line of its own, not a requirement', () => {
    assert.equal(isOptionalLine(GO_LINE), true);
    assert.equal(isLearnAlternativeLine(GO_LINE), true);
    for (const line of [
        'Experience with Go, or be willing to learn it',
        'Knowledge of Kafka or eagerness to learn it',
        'Comfortable with SQL or readiness to learn it quickly',
    ]) assert.equal(isOptionalLine(line), true, line);
    const required = requiredFragments(JD).map((f) => f.phrase);
    assert.ok(!required.includes(GO_LINE));
    assert.ok(required.some((p) => /Node\.js and NestJS/.test(p)));
    assert.ok(required.some((p) => /Kafka/.test(p)));
    assert.ok(optionalFragments(JD).some((f) => f.source === GO_LINE || f.phrase.startsWith('Working knowledge of Go')));
});

test('near misses stay requirements: a soft skill, a statement beside a plus, a learner, a second statement', () => {
    for (const line of [
        'Willingness to learn new technologies',
        'Must know Go; willingness to learn Rust is a plus',
        'Eager learner who picks things up quickly',
        '3+ years of Node.js, and a willingness to learn Go',
        'Java required. Kotlin or willingness to learn it.',
        'Experience with Go or willingness to learn it; Java is required',
        'Quick to learn or adapt',
    ]) {
        assert.equal(isOptionalLine(line), false, line);
        assert.equal(isLearnAlternativeLine(line), false, line);
    }
    // "Must know Go; ..." keeps Go as a stated requirement all the way through.
    const jd = 'Requirements\n- Must know Go; willingness to learn Rust is a plus\n- Strong Postgres';
    assert.ok(requiredFragments(jd).some((f) => /Must know Go/.test(f.phrase)));
});

test('in a list, the learning alternative frees the last item only', () => {
    assert.equal(isLearnAlternativeLine('Python, SQL, Go or willingness to learn Go'), false);
    const fragments = optionalFragments('Requirements\n- Python, SQL, Go or willingness to learn Go');
    assert.deepEqual(fragments.map((f) => f.phrase), ['Go']);
});

const goConfig = () => ({
    scoring_rubric: { baseline_checks: [{ rule_id: 'R5', check: 'Has built production services in Go.', weight: 5, jd_quote: GO_LINE }, { rule_id: 'R6', check: 'Strong backend engineering with Node.js and NestJS.', weight: 5 }] },
    rubric_dsl: {
        rules: [
            { rule_id: 'R5', type: 'baseline', description: 'Has built production services in Go.', weight: 5, jd_quote: GO_LINE },
            { rule_id: 'R6', type: 'baseline', description: 'Strong backend engineering with Node.js and NestJS.', weight: 5 },
        ],
    },
});

test('a new compile does not mark the learning line a stated must-have, and demotes its rule like a nice-to-have', () => {
    const marked = goConfig();
    const marks = markRequiredSignals(marked, JD);
    assert.ok(marks.every((m) => m.rule_id !== 'R5'), 'R5 is not a stated must-have');
    assert.equal(marked.rubric_dsl.rules.find((r) => r.rule_id === 'R5').required_by_description, undefined);
    assert.ok(marks.some((m) => m.rule_id === 'R6'), 'the real requirement beside it still is');

    const demoted = goConfig();
    const result = demoteOptionalSignals(demoted, JD);
    const flagged = demoted.rubric_dsl.rules.find((r) => r.rule_id === 'R5');
    assert.equal(Boolean(flagged.demoted_as_optional), true, JSON.stringify(result));
    assert.equal(Boolean(demoted.rubric_dsl.rules.find((r) => r.rule_id === 'R6').demoted_as_optional), false);
});

test('coverage still reads the line: it names no new required line and no blocking gap', () => {
    const phrases = requiredLines(JD).map((l) => l.text);
    assert.ok(!phrases.includes(GO_LINE));
    assert.ok(phrases.some((p) => /Kafka/.test(p)));
});

// A rule frozen without this reading carries the line as its stated requirement.
const storedGoRubric = ({ scaled }) => {
    const config = compileRubric({
        scoring_rubric: {
            baseline_checks: [
                { rule_id: 'R5', check: 'Has built production services in Go.', weight: 20 },
                { rule_id: 'R6', check: 'Strong backend engineering with Node.js.', weight: 20 },
            ],
            p0_weights: [{ rule_id: 'P1', signal: 'Owned a service', weight: 100, resume_field: 'work_experience' }],
        },
    }, { level: 'mid' });
    if (!scaled) delete config.scoring_config.scale_version;
    for (const rule of config.rubric_dsl.rules) {
        if (rule.rule_id === 'R5') rule.required_by_description = { phrase: GO_LINE, matched: [] };
        if (rule.rule_id === 'R6') rule.required_by_description = { phrase: 'Strong backend engineering experience with Node.js and NestJS.', matched: [] };
    }
    return config;
};
const verdicts = (map) => Object.entries(map).map(([rule_id, verdict]) => ({ rule_id, verdict, quote_verified: true }));
const score = (config, map) => computeScore({ result: { baseline_pass: true }, rubricConfig: config, evidenceItems: verdicts(map) });

test('a stored learning line is not a missed stated must-have on the new scale; on the old scale it caps exactly as before', () => {
    const noGo = { R5: 'fail', R6: 'pass', P1: 'pass' };
    const v3 = score(storedGoRubric({ scaled: true }), noGo);
    assert.equal(v3.statedMustHaveMissed, false);
    assert.deepEqual(v3.failedStatedMustHaves, []);
    assert.equal(v3.statedMustHaveForcesReview, false);
    // The rule's own marks are still lost: that is the rule.
    assert.equal(v3.perRule.find((r) => r.rule_id === 'R5').earned, 0);

    const v2 = score(storedGoRubric({ scaled: false }), noGo);
    assert.equal(v2.statedMustHaveMissed, true);
    assert.equal(v2.failedStatedMustHaves[0].rule_id, 'R5');
    assert.equal(v2.capReason, 'stated_must_have_missing');

    // A real requirement missed is still a miss on the current scale.
    const missedNode = score(storedGoRubric({ scaled: true }), { R5: 'pass', R6: 'fail', P1: 'pass' });
    assert.equal(missedNode.statedMustHaveMissed, true);
    assert.equal(missedNode.failedStatedMustHaves[0].rule_id, 'R6');
});

// ── 3. projects ──────────────────────────────────────────────────────────────

const inProject = (description, over = {}) => factsOf('Maintained an internal admin portal.', {
    skills: ['Python'],
    projects: [{ name: 'Order tracker', description }],
    ...over,
});

test('a skill done in a project but in no role is partial for a non-entry role, and fail without the reading', () => {
    const facts = inProject('Built an order-tracking service in Go that consumed webhooks and stored events in Postgres.');
    const wanted = corroborated(['Go']);
    const partial = check(wanted, facts, { projectsPartial: true });
    assert.equal(partial.verdict, 'partial');
    assert.match(partial.detail, /described in a project, but in no work_experience role/);
    assert.equal(check(wanted, facts).verdict, 'fail');
    // A role that does show it is still a pass.
    assert.equal(check(wanted, { ...facts, work_experience: [role('Built Go services for payments.')] }, { projectsPartial: true }).verdict, 'pass');
});

test('a bare list inside a project, or in the skills section, is not use', () => {
    const wanted = corroborated(['Kafka']);
    for (const description of ['Tech: Kafka, Redis, Postgres', 'Built with Kafka, Redis and Go', 'Kafka, Redis, Postgres, Docker']) {
        const out = check(wanted, inProject(description, { skills: ['Kafka'] }), { projectsPartial: true });
        assert.equal(out.verdict, 'fail', description);
        assert.match(out.detail, /only in the skills list/);
    }
    assert.equal(check(wanted, inProject('Nothing relevant here.', { skills: ['Kafka'] }), { projectsPartial: true }).verdict, 'fail');
});

test('a project line that merely mentions a technology among other words is use, not a list', () => {
    for (const [wanted, description] of [
        ['Kafka', 'Built REST APIs, integrated Kafka, deployed on AWS'],
        ['Kafka', 'Implemented Kafka consumers, retries, dead-letter queues'],
        ['Kafka', 'Built using Kafka to stream orders between services'],
        ['Go', 'Developed with Go a rate limiter handling 10k rps'],
    ]) {
        const out = check(corroborated([wanted]), inProject(description, { skills: [wanted] }), { projectsPartial: true });
        assert.equal(out.verdict, 'partial', description);
    }
});

test('Agile methodologies and approaches fold to their heads', () => {
    for (const term of ['Agile methodologies', 'Testing approaches', 'Design patterns', 'Coding practices']) {
        assert.equal(isConceptTerm(term), true, term);
    }
});

test('the dispatch reads projects as partial only for a non-entry level on the new scale', () => {
    const config = configFor({ anyOf: ['Go'], clause: false });
    const facts = inProject('Built an order-tracking service in Go that consumed webhooks.', { skills: ['Python'] });
    const verdictOf = (level, rubricConfig = config) => {
        const plan = planRuleDispatch({ rubricConfig, facts, level });
        return evaluateDeterministicRules({ rubricConfig, facts, plan }).items.find((i) => i.rule_id === 'R10').verdict;
    };
    assert.equal(verdictOf('mid'), 'partial');
    assert.equal(verdictOf('senior'), 'partial');
    assert.equal(verdictOf('staff'), 'partial');
    assert.equal(verdictOf('entry'), 'fail', 'entry keeps today\'s reading');
    assert.equal(verdictOf(null), 'fail', 'an unknown level keeps today\'s reading');
    assert.equal(verdictOf('mid', configFor({ anyOf: ['Go'], clause: false, scaled: false })), 'fail', 'a frozen rubric keeps its maths');
});
