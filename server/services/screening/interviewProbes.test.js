// Interview probes at compile time.
//
// The compile is asked for probes in the same build calls it already makes (a brief in the
// prompt, a field on the response). They are unioned across the compiles and land in
// rubric_dsl.rules as rules that carry no weight and can never enter the 100-point pool.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    INTERVIEW_PROBE_BRIEF, MAX_PROBES, probeQuestionsFrom, collectProbeQuestions, probeRulesFor, attachInterviewProbes,
} = require('./interviewProbes');
const { applyLens, lensFor } = require('./compileLenses');
const { normaliseWeights, validateRubric } = require('./rubricCompiler');
const { ruleIsConsidered, isInterviewProbe } = require('./ruleScope');
const rubricBuild = require('./prompts/rubricBuild');

// The brief is the static INTERVIEW PROBES block of the build prompt (rubricBuild interpolates it); the key it fills is
// in the one output schema, so the text does not say where to return it. It carries the rules a recruiter-readable probe
// needs: tied to the JD, "you", 25 words.
test('the brief tells the compile what a probe is, what it may not ask, and how long it is', () => {
    assert.match(INTERVIEW_PROBE_BRIEF, /^INTERVIEW PROBES \(not scored\)\./);
    assert.match(INTERVIEW_PROBE_BRIEF, /things a resume cannot show/);
    assert.match(INTERVIEW_PROBE_BRIEF, /Up to 5 questions/);
    assert.match(INTERVIEW_PROBE_BRIEF, /at most 25 words/);
    assert.match(INTERVIEW_PROBE_BRIEF, /nothing on the FAIRNESS list, nothing about pay or notice period/);
    assert.match(INTERVIEW_PROBE_BRIEF, /An empty list when there is nothing to ask/);
});

test('applyLens does not carry the probe brief: it is in the build prompt\'s static head', () => {
    const base = 'BASE';
    const out = applyLens(base, lensFor(0), { requiredSkills: ['Python'], interviewProbes: true });
    assert.equal(out, applyLens(base, lensFor(0)));
    assert.ok(!out.includes('INTERVIEW PROBES'));
    assert.ok(rubricBuild.build({ JD_TEXT: 'jd', CALL_1_JSON_OUTPUT: '{}', RECRUITER_GAP_ANSWERS: 'x', RECRUITER_EDITS: 'x' }).includes(INTERVIEW_PROBE_BRIEF));
});

test('a probe about pay, notice period or a protected attribute is dropped at the door', () => {
    assert.deepEqual(probeQuestionsFrom({ interview_probes: [
        'What is your current CTC and notice period?',
        'Are you planning a family in the next two years?',
        'Which caste community do you belong to?',
        'What did you try and drop on the payments service?',
    ] }), ['What did you try and drop on the payments service?']);
});

test('probe questions are read from a compile output, trimmed, and junk is ignored', () => {
    assert.deepEqual(probeQuestionsFrom({ interview_probes: ['  What did you drop?  ', '', 3, null, { q: 1 }, 'Why Kafka?'] }),
        ['What did you drop?', 'Why Kafka?']);
    assert.deepEqual(probeQuestionsFrom({ interview_probes: { question: 'not an array' } }), []);
    assert.deepEqual(probeQuestionsFrom(null), []);
    assert.deepEqual(probeQuestionsFrom({}), []);
    // An object form { question } is tolerated, since a model may wrap each one.
    assert.deepEqual(probeQuestionsFrom({ interview_probes: [{ question: 'How did you settle the disagreement?' }] }),
        ['How did you settle the disagreement?']);
});

test('the same question asked by two compiles is kept once, ranked by how many compiles asked it, capped', () => {
    const out = collectProbeQuestions([
        { interview_probes: ['What did you try and drop on the payments service?', 'Why did you pick Kafka over a queue?'] },
        { interview_probes: ['What was tried and dropped on the payments service?'] },
        { interview_probes: ['Tell us about a disagreement with a product owner.', 'A', 'B question here about ownership?', 'C question here about tradeoffs?', 'D question about scaling?'] },
    ]);
    assert.equal(out[0], 'What did you try and drop on the payments service?', 'asked twice, so first');
    assert.ok(out.length <= MAX_PROBES);
    assert.equal(out.filter((q) => /payments service/.test(q)).length, 1);
});

test('a probe is a rule with no weight, no gate and no field to read; its id is stable', () => {
    const rules = probeRulesFor(['Why Kafka?', 'What was dropped?']);
    assert.equal(rules.length, 2);
    for (const rule of rules) {
        assert.equal(rule.type, 'interview_probe');
        assert.equal(rule.weight, null);
        assert.equal(rule.hard_filter, false);
        assert.equal(rule.status, 'active');
        assert.equal(rule.evaluator, 'llm');
        assert.ok(isInterviewProbe(rule));
        assert.equal(ruleIsConsidered(rule), false, 'never counts, never briefed');
    }
    assert.match(rules[0].rule_id, /^IP1-/);
    assert.match(rules[1].rule_id, /^IP2-/);
    assert.deepEqual(probeRulesFor(['Why Kafka?', 'What was dropped?']), rules);
});

test('attachInterviewProbes appends probes to rubric_dsl.rules, never to scoring_rubric, and is idempotent', () => {
    const config = {
        scoring_rubric: { baseline_checks: [{ rule_id: 'R1' }], p0_weights: [], red_flag_checks: [] },
        rubric_dsl: { version: 1, rules: [{ rule_id: 'R1', type: 'baseline', status: 'active', weight: 100 }] },
    };
    const added = attachInterviewProbes(config, ['Why Kafka?']);
    assert.equal(added.length, 1);
    assert.equal(config.rubric_dsl.rules.length, 2);
    assert.deepEqual(config.scoring_rubric.baseline_checks, [{ rule_id: 'R1' }], 'the scorer\'s rubric is untouched');
    attachInterviewProbes(config, ['Why Kafka?']);
    assert.equal(config.rubric_dsl.rules.length, 2, 'attaching the same probe again adds nothing');
    assert.deepEqual(attachInterviewProbes(config, []), []);
});

test('a probe can never enter the 100-point pool, whatever weight its row carries', () => {
    const rules = [
        { rule_id: 'R1', type: 'baseline', status: 'active', weight: 50 },
        { rule_id: 'R2', type: 'p0', status: 'active', weight: 50 },
        { rule_id: 'IP1-x', type: 'interview_probe', status: 'active', weight: 40 },
    ];
    normaliseWeights(rules);
    assert.equal(rules[0].weight + rules[1].weight, 100);
    assert.equal(rules[2].weight, 40, 'left exactly as written: it is not part of the pool');
});

test('validateRubric does not hold a probe to the rules a scored check must meet', () => {
    const scored = { rule_id: 'R1', type: 'p0', status: 'active', weight: 100, evaluator: 'llm', field_targets: ['work_experience'],
        description: 'work_experience shows a shipped service. PARTIAL if: only side work. FAILS if: none.' };
    // Would trip "asks for two things at once", the long-claim check and the partial-anchor check as a scored rule.
    const probe = { rule_id: 'IP1-x', type: 'interview_probe', status: 'active', weight: null, hard_filter: false, evaluator: 'llm',
        description: 'What did you try and drop, and how did you decide, and who disagreed with you about it? '.repeat(6) };
    const without = validateRubric({ final_evaluation_prompt: 'x', rubric_dsl: { rules: [scored] } }, {});
    const withProbe = validateRubric({ final_evaluation_prompt: 'x', rubric_dsl: { rules: [scored, probe] } }, {});
    assert.deepEqual(withProbe, without, 'the probe adds no warning of its own');
    const asScored = validateRubric({ final_evaluation_prompt: 'x', rubric_dsl: { rules: [scored, { ...probe, type: 'baseline' }] } }, {});
    assert.ok(asScored.length > without.length, 'the same text as a scored rule WOULD have been flagged');
});
