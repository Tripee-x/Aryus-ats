const test = require('node:test');
const assert = require('node:assert/strict');

const { compileRubric } = require('./rubricCompiler');
const {
    deterministicRulesOf, planRuleDispatch, rubricForModel, briefingRubricFor, evaluateDeterministicRules,
} = require('./deterministicRules');
const { buildFinalEvaluationPrompt } = require('./finalEvaluationPrompt');
const { scoreCandidate } = require('./screeningPipeline');

// A corroborated keyword predicate whose rule carries PARTIAL/FAILS text is a gate: not
// corroborated is a fail and the model is never involved; corroborated, and the rule's
// clause is graded by the model inside the existing scorer call.

const R4 = 'R4-kafka';
const R4_TEXT = 'work_experience or projects describes building event-driven systems with Kafka or an equivalent streaming platform, tied to a specific system. PARTIAL if: used a message broker in production but only for simple queueing, or the description names the tool without describing the design. FAILS if: Kafka appears only in skills with no role connecting it to a system; only consumed messages without designing the event architecture.';

const SNEHA_ROLE = 'Built a Kafka consumer service to sync lab results from partner systems, replacing a nightly batch job.';
const RESUME = `Sneha Samplekar. Senior backend engineer. ${SNEHA_ROLE} Owned the billing microservices used by 220+ clinics.`;

const factsWith = (over = {}) => ({
    name: 'Sneha Samplekar',
    total_experience_years: 9.2,
    skills: ['Python', 'Django', 'Kafka', 'RabbitMQ'],
    work_experience: [{
        company: 'Medorvia', role: 'Senior Software Engineer', start_date: '2022-04', end_date: 'present',
        description: `${SNEHA_ROLE} Owned the billing microservices used by 220+ clinics.`,
    }],
    projects: [],
    ...over,
});

// Kafka is in the skills list and in no role: a claim, not evidence.
const KARAN_FACTS = factsWith({
    name: 'Karan Exampuri',
    skills: ['Python', 'Kafka', 'Docker'],
    work_experience: [{
        company: 'Webquill', role: 'Software Developer', start_date: '2023-10', end_date: 'present',
        description: 'Working on websites for clients using React and WordPress. Fixed UI bugs.',
    }],
});
const KARAN_RESUME = 'Karan Exampuri. Software developer. Working on websites for clients using React and WordPress. Fixed UI bugs. Skills: Python, Kafka, Docker.';

const config = () => compileRubric({
    final_evaluation_prompt: 'Evaluate. SCORING CALIBRATION: 80-100 owned a service; 50-79 contributed; <50 none.',
    scoring_calibration: { top: 'owned a service', mid: 'contributed', weak: 'nothing' },
    scoring_rubric: {
        baseline_checks: [
            {
                rule_id: R4, check: R4_TEXT, resume_field: 'work_experience', weight: 40, reject_if_missing: false,
                predicate: { type: 'corroborated', in: 'work_experience', any_of: ['Kafka', 'Pulsar', 'RabbitMQ'] },
            },
            {
                rule_id: 'R-PLAIN', check: 'work_experience shows a production Kafka consumer', resume_field: 'work_experience', weight: 10, reject_if_missing: false,
                predicate: { type: 'corroborated', in: 'work_experience', any_of: ['Kafka'] },
            },
        ],
        p0_weights: [
            { rule_id: 'P1', signal: 'Owned a service end to end. PARTIAL if: shared. FAILS if: none.', weight: 60, resume_field: 'work_experience' },
        ],
        red_flag_checks: [],
    },
});

// ── planRuleDispatch ─────────────────────────────────────────────────────────

test('a corroborated rule with clause text is graded by the model once its gate passes', () => {
    const plan = planRuleDispatch({ rubricConfig: config(), facts: factsWith() });
    assert.deepEqual(plan.gradedRules.map((r) => r.rule_id), [R4]);
    assert.ok(!plan.computedRules.some((r) => r.rule_id === R4));
});

test('a corroborated rule whose gate fails is decided in code as a fail, with no model involvement', () => {
    const plan = planRuleDispatch({ rubricConfig: config(), facts: KARAN_FACTS });
    assert.deepEqual(plan.gradedRules, []);
    assert.ok(plan.computedRules.some((r) => r.rule_id === R4));
    assert.equal(plan.gateOutcomes.get(R4).verdict, 'fail');
});

test('a gate that cannot be decided is needs_review from code, never sent to the model as if it had passed', () => {
    // A work section with nothing in it: the predicate has no field to look at.
    const plan = planRuleDispatch({ rubricConfig: config(), facts: factsWith({ work_experience: [], projects: [] }) });
    assert.deepEqual(plan.gradedRules, []);
    assert.equal(plan.gateOutcomes.get(R4).verdict, 'needs_review');
});

test('a corroborated rule with no clause text is a pure code rule, exactly as before', () => {
    const plan = planRuleDispatch({ rubricConfig: config(), facts: factsWith() });
    // R-PLAIN carries no clause; it never reaches the model and needs no gate outcome.
    assert.ok(plan.computedRules.some((r) => r.rule_id === 'R-PLAIN'));
    assert.equal(plan.gateOutcomes.has('R-PLAIN'), false);
});

// ── What the model is shown ──────────────────────────────────────────────────

test('the model payload keeps a graded rule with its full clause and drops rules decided in code', () => {
    const cfg = config();
    const plan = planRuleDispatch({ rubricConfig: cfg, facts: factsWith() });
    const forModel = rubricForModel(cfg, plan);
    const ids = forModel.baseline_checks.map((c) => c.rule_id);
    assert.ok(ids.includes(R4), 'the graded rule reaches the scorer');
    assert.ok(!ids.includes('R-PLAIN'));
    const r4 = forModel.baseline_checks.find((c) => c.rule_id === R4);
    assert.match(r4.check, /PARTIAL if: used a message broker in production but only for simple queueing/);
    assert.match(r4.check, /FAILS if: Kafka appears only in skills/);
});

test('a rule whose gate failed is not in the model payload', () => {
    const cfg = config();
    const plan = planRuleDispatch({ rubricConfig: cfg, facts: KARAN_FACTS });
    assert.ok(!rubricForModel(cfg, plan).baseline_checks.some((c) => c.rule_id === R4));
});

test('without a plan the old behaviour holds: every deterministic rule is stripped', () => {
    const cfg = config();
    assert.deepEqual(rubricForModel(cfg).baseline_checks, []);
    assert.deepEqual(deterministicRulesOf(cfg).map((r) => r.rule_id).sort(), ['R-PLAIN', R4].sort());
});

test('the scorer briefing describes a graded rule and omits a gated-out one', () => {
    const cfg = config();
    const graded = planRuleDispatch({ rubricConfig: cfg, facts: factsWith() });
    const gatedOut = planRuleDispatch({ rubricConfig: cfg, facts: KARAN_FACTS });
    const briefed = buildFinalEvaluationPrompt({ rubric: briefingRubricFor(cfg, graded) });
    const notBriefed = buildFinalEvaluationPrompt({ rubric: briefingRubricFor(cfg, gatedOut) });
    assert.match(briefed, new RegExp(R4));
    assert.doesNotMatch(notBriefed, new RegExp(R4));
    // A rubric with nothing to grade is briefed from the very object it was given.
    const plain = planRuleDispatch({ rubricConfig: cfg, facts: KARAN_FACTS });
    assert.equal(briefingRubricFor(cfg, plain), cfg);
});

// ── Evaluating what is left to code ──────────────────────────────────────────

test('evaluateDeterministicRules with a plan computes only what code decides for this candidate', () => {
    const cfg = config();
    const graded = planRuleDispatch({ rubricConfig: cfg, facts: factsWith() });
    const a = evaluateDeterministicRules({ rubricConfig: cfg, facts: factsWith(), plan: graded });
    assert.deepEqual(a.items.map((i) => i.rule_id), ['R-PLAIN']);

    const gatedOut = planRuleDispatch({ rubricConfig: cfg, facts: KARAN_FACTS });
    const b = evaluateDeterministicRules({ rubricConfig: cfg, facts: KARAN_FACTS, plan: gatedOut });
    const r4 = b.items.find((i) => i.rule_id === R4);
    assert.equal(r4.verdict, 'fail');
    assert.equal(r4.evaluator, 'deterministic');
    assert.equal(r4.quote_verified, null);
    assert.match(r4.evidence_quote, /appears only in the skills list/);
    assert.match(r4.evidence_quote, /wording was not graded/i, 'the recruiter is told why the PARTIAL/FAILS wording was not applied');
});

// ── End to end through the pipeline ──────────────────────────────────────────

const run = async ({ facts, resumeText, modelMatches }) => {
    const calls = [];
    const result = await scoreCandidate({
        rubricConfig: config(),
        jdAnalysis: { role: 'Backend', role_context: {}, one_liner: '', baseline_signals: [], p0_signals: [] },
        escalation: { enabled: false },
        candidate: { fileName: 'r.pdf', name: facts.name, resumeText, structured: facts },
        runCall: async ({ callType, prompt }) => {
            calls.push({ callType, prompt });
            if (callType === 'RESUME_LENS') return { data: [{ ownership_arc: 'ok' }], model: 'f', provider: 'f', latencyMs: 1 };
            return {
                data: [{ candidate_name: facts.name, classification: 'Baseline', field_matches: modelMatches }],
                model: 'f', provider: 'f', latencyMs: 1,
            };
        },
    });
    return { result, calls, scorerCalls: calls.filter((c) => c.callType === 'CANDIDATE_SCORE') };
};

test('pipeline: a corroborated rule rides in the ONE scorer call and the model verdict on its clause stands', async () => {
    const { result, calls, scorerCalls } = await run({
        facts: factsWith(),
        resumeText: RESUME,
        modelMatches: [
            { rule_id: R4, match: 'partial', value_from_resume: SNEHA_ROLE },
            { rule_id: 'P1', match: 'partial', value_from_resume: 'Owned the billing microservices used by 220+ clinics.' },
        ],
    });

    assert.equal(scorerCalls.length, 1, 'no new model round-trip: the rule rides in the existing scorer call');
    assert.equal(calls.length, 2, 'lens + scorer, nothing else');
    assert.match(scorerCalls[0].prompt, new RegExp(R4), 'the model was shown the rule');
    assert.match(scorerCalls[0].prompt, /PARTIAL if: used a message broker in production but only for simple queueing/, 'with its clause');

    const item = result.evidence_items.find((e) => e.rule_id === R4);
    assert.equal(item.verdict, 'partial', 'Kafka being named did not buy a pass: the clause was applied');
    assert.equal(item.evaluator, 'model');
    assert.equal(item.quote_verified, true);
    // The plain keyword rule is still computed and hidden.
    assert.equal(result.evidence_items.find((e) => e.rule_id === 'R-PLAIN').evaluator, 'deterministic');
});

test('pipeline: an uncorroborated rule fails in code, the model is not asked and cannot overrule it', async () => {
    const { result, scorerCalls } = await run({
        facts: KARAN_FACTS,
        resumeText: KARAN_RESUME,
        modelMatches: [
            // A model that answers a rule it was never shown: the answer must not survive.
            { rule_id: R4, match: 'pass', value_from_resume: 'Fixed UI bugs.' },
            { rule_id: 'P1', match: 'fail', value_from_resume: 'Fixed UI bugs.' },
        ],
    });

    assert.equal(scorerCalls.length, 1);
    assert.doesNotMatch(scorerCalls[0].prompt, new RegExp(R4), 'a gated-out rule is not in the prompt at all');
    const items = result.evidence_items.filter((e) => e.rule_id === R4);
    assert.equal(items.length, 1, 'one verdict per rule');
    assert.equal(items[0].verdict, 'fail');
    assert.equal(items[0].evaluator, 'deterministic');
    assert.match(items[0].evidence_quote, /skills list/);
});
