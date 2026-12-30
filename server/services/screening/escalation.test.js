const test = require('node:test');
const assert = require('node:assert/strict');

const { isBorderline, escalationReason, reconcileVerdict } = require('./escalation');
const { compileRubricForJob, scoreCandidate } = require('./screeningPipeline');
const { normalizeScoredWeights } = require('./rubricCompiler');
const { P0_THRESHOLD, THRESHOLD_MARGIN } = require('./scoreModel');

// These cases are chosen to discriminate. A fixture with pass 1 = partial and
// pass 2 = pass gives the same answer under "take the lower" and "the first pass
// stands", and a borderline fixture that also sets confidence: 'low' escalates
// whether or not a partial counts as unsettled.

// ─── Reconciliation must not ratchet a candidate downward ──────────────────

test('a verified pass shaded to partial by the second pass KEEPS the pass', () => {
    // Two resamples of one model are not two independent readings, so taking the
    // minimum just keeps the noisier sample and drags every candidate down with no
    // change to their resume.
    const both = reconcileVerdict('pass', 'partial', { aVerified: true, bVerified: true });
    assert.equal(both.verdict, 'pass');
    assert.equal(both.disagreed, false);
    assert.equal(both.softened, true, 'the shading is still recorded, it just does not move the verdict');

    // Neither quote traced: still no reason to prefer the lower sample.
    assert.equal(reconcileVerdict('pass', 'partial', {}).verdict, 'pass');

    // Ranked the other way round, the first pass stands for the same reason —
    // the rule is "first pass wins on a tie", not "pass beats partial".
    assert.equal(reconcileVerdict('partial', 'pass', { aVerified: true, bVerified: true }).verdict, 'partial');
    assert.equal(reconcileVerdict('partial', 'fail', { aVerified: true, bVerified: true }).verdict, 'partial');
});

test('the better-EVIDENCED reading wins the shading, in either direction', () => {
    // The second pass is a check, not a sample to minimise over: it only
    // overrides when its quote traced and the first pass's did not.
    assert.equal(reconcileVerdict('pass', 'partial', { aVerified: false, bVerified: true }).verdict, 'partial');
    assert.equal(reconcileVerdict('partial', 'pass', { aVerified: false, bVerified: true }).verdict, 'pass');
    assert.equal(reconcileVerdict('partial', 'pass', { aVerified: true, bVerified: false }).verdict, 'partial');
});

test('a two-step contradiction is still uncertainty, and an undecided pass still loses to a decided one', () => {
    // The other half of the ladder: softening adjacent verdicts must not soften
    // pass-vs-fail into a verdict.
    const contradiction = reconcileVerdict('pass', 'fail', { aVerified: true, bVerified: true });
    assert.equal(contradiction.verdict, 'needs_review');
    assert.equal(contradiction.disagreed, true);

    assert.equal(reconcileVerdict('needs_review', 'pass').verdict, 'pass');
    assert.equal(reconcileVerdict('fail', 'needs_review').verdict, 'fail');
    assert.equal(reconcileVerdict('needs_review', 'unknowable').verdict, 'needs_review');
});

// ─── A partial verdict alone is not an unsettled one ───────────────────────

const partialOnly = (extra = {}) => ({
    confidence: 'high',
    overall_score: 30,
    field_matches: [{ rule_id: 'r1', match: 'partial' }],
    ...extra,
});

test('a partial verdict alone does not make a candidate borderline', () => {
    // `partial` is a decided half-credit verdict and the scoring prompt makes it
    // the expected reading for near-miss evidence. Counting it as unsettled
    // escalated 10 of 10 candidates on one measured job, including an 89 and a
    // 35, which are nowhere near any boundary.
    assert.equal(isBorderline(partialOnly()), false);
    assert.equal(escalationReason(partialOnly()), null);

    // Every real signal still escalates.
    assert.equal(isBorderline(partialOnly({ field_matches: [{ rule_id: 'r1', match: 'needs_review' }] })), true);
    assert.equal(isBorderline(partialOnly({ confidence: 'low' })), true);
    assert.equal(isBorderline(partialOnly({ needs_human_review: true })), true);
    // And a partial candidate who is near the boundary escalates on the band,
    // which is the signal that should decide it.
    assert.equal(isBorderline(partialOnly({ overall_score: 70 })), true);
});

test('the recorded reason names the real signal, never the partial', () => {
    assert.match(
        escalationReason(partialOnly({ field_matches: [{ rule_id: 'r1', match: 'needs_review' }] })),
        /1 rule\(s\) were left unsettled/,
    );
    assert.match(escalationReason(partialOnly({ confidence: 'low' })), /low confidence/);
    assert.match(escalationReason(partialOnly({ overall_score: 70 })), /borderline band/);
});

// ─── The same two rules, through the pipeline ──────────────────────────────
//
// The fixture has the shape used in screeningPipeline.test.js, so these run
// against the real scoring path rather than the helper alone.

const RESUME = 'Jane Doe. Staff Engineer at Acme. Owned the payments service end to end for four years. '
    + 'Led the migration of the checkout platform to a service oriented architecture, improving '
    + 'reliability during peak holiday traffic. Mentored several engineers on distributed systems '
    + 'design and incident response. Partnered with product and design teams to scope roadmap '
    + 'priorities and drove adoption of automated testing. Comfortable working across the stack, '
    + 'from database schema design to frontend performance tuning.';

const JD_ANALYSIS = {
    role: 'Senior Backend Engineer',
    role_type: 'engineering',
    role_context: { seniority_level: 'senior' },
    one_liner: 'Backend engineer who has owned a service.',
    baseline_signals: ['3+ years backend'],
    p0_signals: ['Owned a service end to end'],
    red_flags: [],
    gap_questions: [],
    jd_quality_score: 8,
};

const RUBRIC = {
    final_evaluation_prompt: 'Evaluate against the rubric. SCORING CALIBRATION: 80–100 owned a service; 50–79 contributed; <50 no ownership.',
    scoring_calibration: { top: 'owned a service end to end', mid: 'contributed to one', weak: 'no ownership evidence' },
    required_resume_fields: ['name', 'work_experience'],
    scoring_rubric: {
        // The claim carries no number on purpose: a prose claim such as "At least 3 years backend experience" is promoted by the
        // compile to a min_years predicate, and this test is about scoring, not years. Its jd_quote points at the same line of the JD.
        baseline_checks: [{ check: 'Has hands-on backend engineering experience', reject_if_missing: true, jd_quote: 'at least 3 years of backend experience' }],
        p0_weights: [{ signal: 'Owned a service end to end', weight: 100, jd_quote: 'owned a service end to end' }],
        red_flag_checks: [],
    },
    screening_summary: 'Backend ownership screen.',
};

// Every rule traces to a line of this (knockouts.js disables a rule whose
// jd_quote is not in the description).
const JD_TEXT = 'Senior Backend Engineer. You have at least 3 years of backend experience '
    + 'and have owned a service end to end.';

// A rubric frozen before knockouts came from the job's fields (knockouts.js)
// still carries the model-judged knockout its compile voted for, and the scorer
// still has to handle it. These tests are about scoring, not about where a
// knockout comes from, so they score against one: the compile's demotion undone
// in both copies, and the pools put back the way they were.
const withModelKnockouts = (compiled) => {
    const { config } = compiled;
    for (const rule of config.rubric_dsl.rules) {
        if (!rule.demoted_from_hard_filter) continue;
        rule.hard_filter = true;
        rule.weight = null;
        delete rule.demoted_from_hard_filter;
        const check = config.scoring_rubric.baseline_checks.find((c) => c.rule_id === rule.rule_id);
        if (check) check.reject_if_missing = true;
    }
    normalizeScoredWeights(config.rubric_dsl.rules, config.scoring_config);
    return compiled;
};

const compiledRubric = async () => withModelKnockouts(await compileRubricForJob({
    jdText: JD_TEXT,
    runCall: async ({ callType }) => {
        const data = callType === 'JD_ANALYSIS' ? JD_ANALYSIS : RUBRIC;
        return { data, model: 'f', provider: 'f', latencyMs: 1, usage: {} };
    },
}));

const ids = (compiled) => ({
    ruleId: compiled.config.rubric_dsl.rules.find((r) => r.type === 'baseline').rule_id,
    p0RuleId: compiled.config.rubric_dsl.rules.find((r) => r.type === 'p0').rule_id,
});

// Both quotes are lifted verbatim from RESUME so both passes verify: neither
// reading is better evidenced, which is the case the tie rule decides.
const scoreResponse = ({ baselineVerdict, p0Verdict, ruleId, p0RuleId, extra = {} }) => ({
    results: [{
        candidate_name: 'Jane Doe',
        baseline_pass: true,
        p0_score: 80,
        overall_score: 80,
        classification: 'P0',
        confidence: 'high',
        field_matches: [
            {
                rule_id: ruleId, match: baselineVerdict, criteria_checked: '3 years backend',
                value_from_resume: 'Owned the payments service end to end for four years',
            },
            {
                rule_id: p0RuleId, match: p0Verdict, criteria_checked: 'Owned a service end to end',
                value_from_resume: 'Owned the payments service end to end for four years',
            },
        ],
        ...extra,
    }],
});

// The two-pass reconciliation (escalation.js reconcileVerdict) still runs when
// SCREENING_BORDERLINE_SAMPLES=2, when an extra pass fails, and for a rule only
// two of three passes answered. The tests that pin its semantics run with it.
//
// These tests reach the reconciliation through a low-confidence or flagged first pass. The default mode
// (`near_threshold`) does not escalate on those, so the mode that does is pinned here.
const withTwoSamples = async (fn) => {
    process.env.SCREENING_BORDERLINE_SAMPLES = '2';
    const savedMode = process.env.SCREENING_SECOND_OPINION_MODE;
    process.env.SCREENING_SECOND_OPINION_MODE = 'always';
    try {
        return await fn();
    } finally {
        delete process.env.SCREENING_BORDERLINE_SAMPLES;
        if (savedMode === undefined) delete process.env.SCREENING_SECOND_OPINION_MODE;
        else process.env.SCREENING_SECOND_OPINION_MODE = savedMode;
    }
};

const runPasses = async ({ verdictsByPass, extra = {} }) => {
    const compiled = await compiledRubric();
    const { ruleId, p0RuleId } = ids(compiled);
    let scoreCalls = 0;

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: async ({ callType }) => {
            if (callType === 'RESUME_LENS') {
                return { data: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }], model: 'f', provider: 'f', latencyMs: 1 };
            }
            scoreCalls += 1;
            return {
                data: scoreResponse({
                    baselineVerdict: 'pass',
                    p0Verdict: verdictsByPass[scoreCalls - 1],
                    ruleId, p0RuleId, extra,
                }),
                model: 'f', provider: 'f', latencyMs: 1,
            };
        },
    });

    return { result, scoreCalls, p0RuleId };
};

test('through the pipeline, a second pass that shades a verified pass down costs the candidate nothing', () => withTwoSamples(async () => {
    // pass 1 ranked above pass 2 with both quotes verified: the only case that
    // tells "take the lower" apart from "the first pass stands".
    const { result, scoreCalls, p0RuleId } = await runPasses({
        verdictsByPass: ['pass', 'partial'],
        extra: { confidence: 'low' },
    });

    assert.equal(scoreCalls, 2, 'low confidence is a real signal — the second opinion must run');
    assert.equal(result.second_opinion.rules_disagreed, 0);
    assert.equal(result.second_opinion.rules_softened, 1, 'the shading is recorded');

    const rule = result.evidence_items.find((e) => e.rule_id === p0RuleId);
    assert.equal(rule.verdict, 'pass', 'the better-evidenced pass stands; min-of-two would write partial here');
    assert.equal(result.score_metrics.coverage, 1);

    // The points show the difference: with the lower reading the P0 rule would carry
    // half credit instead of full and the candidate would fall below the threshold.
    const bothPass = await runPasses({ verdictsByPass: ['pass', 'pass'], extra: { confidence: 'low' } });
    assert.equal(result.p0_score, bothPass.result.p0_score);
    assert.ok(result.p0_score >= P0_THRESHOLD, `a rule both passes called pass must not drop the candidate (got ${result.p0_score})`);
}));

test('through the pipeline, a partial at good confidence outside the band is scored ONCE', async () => {
    const { result, scoreCalls } = await runPasses({ verdictsByPass: ['partial', 'partial'] });

    // The fixture is only meaningful if the computed score really is clear of
    // the band — otherwise one call would be wrong and two would be right.
    assert.ok(
        Math.abs(result.p0_score - P0_THRESHOLD) > THRESHOLD_MARGIN,
        `computed ${result.p0_score} must sit outside ${P0_THRESHOLD} +/- ${THRESHOLD_MARGIN} for this case to be about the partial`,
    );
    assert.equal(result.confidence, 'high');
    assert.notEqual(result.needs_human_review, true);
    assert.equal(scoreCalls, 1, 'a decided half-credit verdict is not a reason to pay for a second pass');
    assert.equal(result.second_opinion, null);
});
