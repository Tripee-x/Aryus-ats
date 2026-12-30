// A rubric risk check phrased as an ABSENCE ("no full-time professional engineering role", "no exposure to
// high-scale ...") must not fire at scoring time on absence alone, because the failed rules already charged the same
// fact. With rubric scores of 21 and 29, such flags (RF4 -15, RF5 -8) would take the headline to 0 and 6. Flags that
// rest on positive evidence keep firing, and the rubric score before any flag is stored so a clamp to 0 can never hide it.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { compileRubricForJob, scoreCandidate } = require('./screeningPipeline');

const JD_TEXT = 'Full Stack Engineer. You own features end to end across the stack. '
    + 'You have shipped production systems used at high scale.';

const RESUME = 'Jordan Rivera. Software Engineer at Acme. Built the checkout service. '
    + 'Coursework in distributed systems. Wrote a personal project in Node. '
    + 'Partnered with product and design teams to scope roadmap priorities.';

const JD_ANALYSIS = {
    role: 'Full Stack Engineer', role_type: 'engineering', role_context: { seniority_level: 'mid' },
    one_liner: 'Full stack engineer.', baseline_signals: [], p0_signals: ['Owns features end to end', 'Shipped at high scale'],
    red_flags: [], gap_questions: [], jd_quality_score: 8,
};

const RF4 = 'The entire engineering history is academic research, coursework or personal projects with no full-time professional engineering role.';
const RF5 = 'All experience is in low-traffic internal tools or prototypes with no exposure to high-scale web applications or production deployment.';
const RF1 = 'Coordination language in every role, no ownership of any outcome.';

const rubricWeights = (a, b) => ({
    final_evaluation_prompt: 'Evaluate against the rubric.',
    scoring_calibration: { top: 'owned', mid: 'contributed', weak: 'none' },
    required_resume_fields: ['name', 'work_experience'],
    scoring_rubric: {
        baseline_checks: [],
        p0_weights: [
            { signal: 'Owns features end to end', weight: a, jd_quote: 'own features end to end' },
            { signal: 'Shipped at high scale', weight: b, jd_quote: 'shipped production systems used at high scale' },
        ],
        red_flag_checks: [
            { check: RF1, score_penalty: 10 },
            { check: RF4, score_penalty: 15 },
            { check: RF5, score_penalty: 8 },
        ],
    },
    screening_summary: 'Full stack screen.',
});

const scripted = (script) => async ({ callType }) => {
    if (!(callType in script)) throw new Error(`unexpected call: ${callType}`);
    return { data: script[callType], model: 'fake', provider: 'fake', latencyMs: 1, usage: {} };
};

// Scores the resume with `firstVerdict` on the first p0 signal (weight a) and fail on the second, and the model
// declaring the flags in `fired` (rule text -> quote).
const score = async ({ a, b, fired }) => {
    const compiled = await compileRubricForJob({
        jdText: JD_TEXT,
        runCall: scripted({ JD_ANALYSIS, RUBRIC_BUILD: rubricWeights(a, b) }),
    });
    const rules = compiled.config.rubric_dsl.rules;
    const p0 = rules.filter((r) => r.type === 'p0');
    const flagIdOf = (text) => rules.find((r) => r.type === 'red_flag' && r.description === text).rule_id;
    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'j.pdf', name: 'Jordan Rivera', resumeText: RESUME, structured: {} },
        escalation: { enabled: false },
        runCall: async ({ callType }) => callType === 'RESUME_LENS'
            ? { data: [{ file_name: 'j.pdf', ownership_arc: 'x' }], model: 'f', provider: 'f', latencyMs: 1 }
            : {
                data: {
                    results: [{
                        candidate_name: 'Jordan Rivera', baseline_pass: true, p0_score: 50, overall_score: 50, classification: 'Baseline', confidence: 'high',
                        field_matches: [
                            { rule_id: p0[0].rule_id, match: 'pass', criteria_checked: 'x', value_from_resume: 'Built the checkout service' },
                            { rule_id: p0[1].rule_id, match: 'fail', criteria_checked: 'x', value_from_resume: 'Coursework in distributed systems' },
                        ],
                        red_flags_found: fired.map(([text, quote]) => ({ rule_id: flagIdOf(text), note: 'Seen.', value_from_resume: quote })),
                    }],
                },
                model: 'f', provider: 'f', latencyMs: 1,
            },
    });
    return { result, rules, flagIdOf };
};

const QUOTE = 'Wrote a personal project in Node';

test('a rubric score of 21 with two absence flags declared stays 21, not 0', async () => {
    const { result } = await score({ a: 21, b: 79, fired: [[RF4, QUOTE], [RF5, QUOTE]] });
    assert.equal(result.score_metrics.realized_score, 21, 'fixture sanity: the rubric score is 21');
    assert.equal(result.p0_score, 21);
    assert.equal(result.score_metrics.red_flag_penalty, 0);
    assert.deepEqual(result.red_flags, []);
});

test('a rubric score of 29 with two absence flags declared stays 29, not 6', async () => {
    const { result } = await score({ a: 29, b: 71, fired: [[RF4, QUOTE], [RF5, QUOTE]] });
    assert.equal(result.p0_score, 29);
    assert.equal(result.score_metrics.rubric_score_before_flags, 29);
});

test('a dropped absence flag is counted and its reason recorded', async () => {
    const { result, flagIdOf } = await score({ a: 29, b: 71, fired: [[RF4, QUOTE], [RF5, QUOTE]] });
    assert.equal(result.red_flags_dropped, 2, 'still a count, as every consumer reads it');
    assert.deepEqual(result.score_metrics.red_flags_dropped_reasons, { absence: 2 });
    assert.deepEqual(
        result.score_metrics.red_flags_dropped_detail,
        [{ rule_id: flagIdOf(RF4), reason: 'absence' }, { rule_id: flagIdOf(RF5), reason: 'absence' }],
    );
});

test('a check that needs positive evidence still fires and still costs its penalty', async () => {
    const { result, flagIdOf } = await score({ a: 29, b: 71, fired: [[RF1, 'Partnered with product and design teams to scope roadmap priorities'], [RF4, QUOTE]] });
    assert.equal(result.red_flags.length, 1);
    assert.equal(result.red_flags[0].rule_id, flagIdOf(RF1));
    assert.equal(result.score_metrics.red_flag_penalty, 10);
    assert.equal(result.p0_score, 19);
    assert.equal(result.score_metrics.rubric_score_before_flags, 29, 'the rubric result stays visible beside the penalty');
    assert.deepEqual(result.score_metrics.red_flags_dropped_reasons, { absence: 1 });
});

test('a clamp to 0 never hides the rubric result', async () => {
    const { result } = await score({ a: 9, b: 91, fired: [[RF1, 'Partnered with product and design teams to scope roadmap priorities']] });
    assert.equal(result.p0_score, 0);
    assert.equal(result.score_metrics.rubric_score_before_flags, 9);
    assert.equal(result.score_metrics.red_flag_penalty, 10);
});

test('an unevidenced flag and an absence flag are told apart in the reasons', async () => {
    const { result } = await score({ a: 29, b: 71, fired: [[RF1, ''], [RF5, QUOTE]] });
    assert.equal(result.red_flags_dropped, 2);
    assert.deepEqual(result.score_metrics.red_flags_dropped_reasons, { absence: 1, no_quote: 1 });
});

test('no flag declared: no reasons, rubric score before flags equals the score', async () => {
    const { result } = await score({ a: 29, b: 71, fired: [] });
    assert.equal(result.red_flags_dropped, 0);
    assert.deepEqual(result.score_metrics.red_flags_dropped_reasons, {});
    assert.deepEqual(result.score_metrics.red_flags_dropped_detail, []);
    assert.equal(result.score_metrics.rubric_score_before_flags, result.p0_score);
});
