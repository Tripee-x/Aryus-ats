/**
 * The borderline second opinion resends the SAME prompt at temperature 0 (two extra CANDIDATE_SCORE
 * calls by default). It is worth its price only when a repeat could change something. These tests pin
 * the triggers a repeat CANNOT change, so they stay free:
 *
 *   - a verdict the gate sent to a person because the scorer's matched clause contradicted it;
 *   - a rule decided in code (a predicate) that came back needs_review, and a hard filter unproven for
 *     want of data the parser never recovered;
 *   - a low match, far from the threshold, whose missed hard requirement was computed in code.
 *
 * and the triggers it CAN change, so they keep buying a second look: a quote that did not trace, a
 * model-judged rule left unsettled, the model's own low confidence, a hard filter it never answered,
 * a computed score near the threshold.
 *
 * Also here: the computed career length reaches the lens and scorer inputs.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { isBorderline, borderlineViewOf, hardMissDecidedByCode } = require('./escalation');
const { validateScoringEvidence } = require('./evidenceGate');
const { REVIEW_REASON } = require('./reviewReasons');
const { compileRubricForJob, scoreCandidate } = require('./screeningPipeline');

const item = (over) => ({ rule_id: 'R', verdict: 'pass', evaluator: 'model', review_reasons: [], ...over });
const passOf = ({ items = [], matches, confidence = 'high', gateReasons, preGate = {}, gated = {} } = {}) => ({
    evidenceItems: items,
    preGate: { confidence, ...preGate },
    gated: {
        confidence,
        field_matches: matches || items.map((i) => ({ rule_id: i.rule_id, match: i.verdict })),
        ...(gateReasons ? { review_reasons: gateReasons } : {}),
        ...gated,
    },
});
const BANDS = { lowerBand: 65, upperBand: 85 };
const borderline = (pass) => isBorderline(borderlineViewOf(pass, 30), BANDS);

// ── the view: what a repeat could change ────────────────────────────────────

test('a needs_review from a clause/verdict contradiction is not borderline: the repeat sends the same prompt', () => {
    const pass = passOf({ items: [item({ rule_id: 'P1', verdict: 'needs_review', review_reasons: [REVIEW_REASON.CLAUSE_CONTRADICTS_VERDICT] })] });
    assert.equal(borderline(pass), false);
});

test('a needs_review the model caused (a quote that did not trace) still buys a second look', () => {
    const pass = passOf({ items: [item({ rule_id: 'P1', verdict: 'needs_review', review_reasons: [REVIEW_REASON.QUOTE_NOT_FOUND] })] });
    assert.equal(borderline(pass), true);
});

test('a contradiction beside a quote failure is still borderline: the quote failure is fixable', () => {
    const pass = passOf({ items: [
        item({ rule_id: 'P1', verdict: 'needs_review', review_reasons: [REVIEW_REASON.CLAUSE_CONTRADICTS_VERDICT] }),
        item({ rule_id: 'P2', verdict: 'needs_review', review_reasons: [REVIEW_REASON.QUOTE_NOT_FOUND] }),
    ] });
    assert.equal(borderline(pass), true);
});

test('a rule decided in code that could not read its field is not borderline: no model call can supply the field', () => {
    const pass = passOf({
        items: [item({ rule_id: 'R1', verdict: 'needs_review', evaluator: 'deterministic' })],
        gateReasons: [{ code: REVIEW_REASON.HARD_FILTER_FIELD_UNESTABLISHED, rule_id: 'R1' }, { code: REVIEW_REASON.THIN_HARD_FILTER_PROOF }],
        // What hardFilterGate writes for a structural gap: low confidence and a person.
        gated: { confidence: 'low', needs_human_review: true },
    });
    assert.equal(borderline(pass), false);
});

test('a hard filter the model never answered is still borderline: an answer can arrive', () => {
    const pass = passOf({
        items: [],
        gateReasons: [{ code: REVIEW_REASON.HARD_FILTER_NOT_EVALUATED, rule_id: 'R2' }],
        gated: { confidence: 'low', needs_human_review: true },
    });
    assert.equal(borderline(pass), true);
});

test('the model\'s own low confidence, or a flag it raised, is still borderline', () => {
    assert.equal(borderline(passOf({ items: [item({})], confidence: 'low', gated: { confidence: 'low' } })), true);
    assert.equal(borderline(passOf({ items: [item({})], preGate: { needs_human_review: true } })), true);
});

test('a score inside the band is still borderline, whatever else is settled', () => {
    const pass = passOf({ items: [item({})] });
    assert.equal(isBorderline(borderlineViewOf(pass, 70), BANDS), true);
    assert.equal(isBorderline(borderlineViewOf(pass, 30), BANDS), false);
});

test('a hard requirement missed by arithmetic decides the band; a model-judged miss does not', () => {
    const computed = passOf({
        items: [item({ rule_id: 'R1', verdict: 'fail', evaluator: 'deterministic' })],
        gateReasons: [{ code: REVIEW_REASON.HARD_FILTER_FAILED, rule_id: 'R1' }],
    });
    assert.equal(hardMissDecidedByCode(computed), true);
    const judged = passOf({
        items: [item({ rule_id: 'R1', verdict: 'fail', evaluator: 'model' })],
        gateReasons: [{ code: REVIEW_REASON.HARD_FILTER_FAILED, rule_id: 'R1' }],
    });
    assert.equal(hardMissDecidedByCode(judged), false);
    assert.equal(hardMissDecidedByCode(passOf({ items: [item({})] })), false);
    assert.equal(hardMissDecidedByCode(null), false);
});

// ── the evidence gate: the contradiction still routes to a person, without lowering the result's confidence ──

const RESUME = 'Jane Doe. Staff Engineer at Acme. Owned the payments service end to end for four years, cutting p99 latency from 800ms to 120ms.';
const QUOTE = 'Owned the payments service end to end for four years';

test('a clause contradiction sends the rule to a person and says so, but does not mark the whole answer low-confidence', () => {
    const { result, evidenceItems } = validateScoringEvidence({
        field_matches: [{ rule_id: 'P1', value_from_resume: QUOTE, match: 'pass', matched_clause: 'fails', clause_excerpt: 'never owned it' }],
    }, { validRuleIds: new Set(['P1']), resumeText: RESUME });
    assert.equal(evidenceItems[0].verdict, 'needs_review');
    assert.equal(evidenceItems[0].confidence, 'low', 'the rule itself is low confidence');
    assert.ok(evidenceItems[0].review_reasons.includes(REVIEW_REASON.CLAUSE_CONTRADICTS_VERDICT));
    assert.ok(result.evidence_warnings.some((w) => /matched clause/i.test(w)), 'the recruiter still reads why');
    assert.notEqual(result.confidence, 'low', 'a resample of the same prompt cannot lift it, so it must not buy one');
});

test('an unknown rule id still lowers the whole answer\'s confidence: a repeat can fix that', () => {
    const { result } = validateScoringEvidence({
        field_matches: [{ rule_id: 'NOPE', value_from_resume: QUOTE, match: 'pass' }],
    }, { validRuleIds: new Set(['P1']), resumeText: RESUME });
    assert.equal(result.confidence, 'low');
});

// ── through the pipeline: calls per candidate ───────────────────────────────

const JD_TEXT = 'Senior Backend Engineer. You have at least 3 years of backend experience and have owned a service end to end. '
    + 'You have run on-call for it and mentored engineers on distributed systems.';
const JD_ANALYSIS = {
    role: 'Senior Backend Engineer', role_type: 'engineering', role_context: { seniority_level: 'senior' },
    one_liner: 'Backend engineer who has owned a service.', baseline_signals: ['3+ years backend'],
    p0_signals: ['Owned a service end to end', 'Ran on-call for it'], red_flags: [], gap_questions: [], jd_quality_score: 8,
};
const RUBRIC = {
    final_evaluation_prompt: 'Evaluate. SCORING CALIBRATION: 80-100 owned a service.',
    scoring_calibration: { top: 'owned a service end to end', mid: 'contributed', weak: 'no ownership' },
    required_resume_fields: ['name', 'work_experience', 'total_experience_years'],
    scoring_rubric: {
        // The fixture's baseline claim carries no number of years: a compile promotes a prose years claim to the min_years
        // predicate, and this test is about scoring, not years. Its jd_quote still points at the same line of the JD.
        baseline_checks: [{ check: 'Has hands-on backend engineering experience. FAILS if: only internships.', reject_if_missing: false, weight: 10, jd_quote: 'at least 3 years of backend experience' }],
        p0_weights: [
            { signal: 'Owned a service end to end. PARTIAL if: shared ownership. FAILS if: tickets only.', weight: 50, jd_quote: 'owned a service end to end' },
            { signal: 'Ran on-call for it. PARTIAL if: escalation only. FAILS if: never on call.', weight: 50, jd_quote: 'run on-call for it' },
        ],
        red_flag_checks: [],
    },
    screening_summary: 'Backend ownership screen.',
};
const CANDIDATE_RESUME = 'Jane Doe. Staff Engineer at Acme. Owned the payments service end to end for four years. '
    + 'Mentored several engineers on distributed systems design and incident response. Partnered with product and design '
    + 'teams to scope roadmap priorities and drove adoption of automated testing, from database schema design to frontend tuning.';
const Q_OWN = 'Owned the payments service end to end for four years';
const Q_MENTOR = 'Mentored several engineers on distributed systems design and incident response';

const scripted = (script) => async ({ callType }) => {
    if (!(callType in script)) throw new Error(`unexpected call: ${callType}`);
    return { data: script[callType], model: 'fake', provider: 'fake', latencyMs: 1, usage: {} };
};

const compile = (jobFacts) => compileRubricForJob({
    jdText: JD_TEXT, ...(jobFacts ? { jobFacts } : {}), runCall: scripted({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
});

const answer = (matches, extra = {}) => ({
    results: [{
        candidate_name: 'Jane Doe', baseline_pass: true, p0_score: 60, overall_score: 60, classification: 'Baseline',
        confidence: 'high', reasoning: 'x', field_matches: matches, ...extra,
    }],
});

const scoreWith = async ({ compiled, structured = {}, matchesFor, runs = { scores: 0, prompts: [] } }) => {
    const rules = compiled.config.rubric_dsl.rules;
    const ids = { base: rules.find((r) => r.type === 'baseline').rule_id, p: rules.filter((r) => r.type === 'p0').map((r) => r.rule_id) };
    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: CANDIDATE_RESUME, structured: { name: 'Jane Doe', ...structured } },
        runCall: async ({ callType, prompt }) => {
            runs.prompts.push({ callType, prompt });
            if (callType === 'RESUME_LENS') return { data: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }], model: 'f', provider: 'f', latencyMs: 1 };
            runs.scores += 1;
            return { data: answer(matchesFor(ids, runs.scores)), model: 'f', provider: 'f', latencyMs: 1 };
        },
    });
    return { result, runs, ids };
};

test('a candidate whose only unsettled signal is a clause contradiction costs ONE scoring call, and still shows the contradiction', async () => {
    const compiled = await compile();
    const { result, runs } = await scoreWith({
        compiled,
        matchesFor: (ids) => [
            { rule_id: ids.base, match: 'fail', matched_clause: 'fails', criteria_checked: 'years', value_from_resume: '' },
            // pass beside the FAILS clause: the gate sends it to a person.
            { rule_id: ids.p[0], match: 'pass', matched_clause: 'fails', criteria_checked: 'owned', value_from_resume: Q_OWN },
            { rule_id: ids.p[1], match: 'fail', matched_clause: 'fails', criteria_checked: 'on-call', value_from_resume: '' },
        ],
    });
    assert.equal(runs.scores, 1, 'no second opinion: the repeat would send the same prompt');
    const own = result.evidence_items.find((e) => e.rule_id === ids0(compiled).p[0]);
    assert.equal(own.verdict, 'needs_review');
    assert.ok(own.review_reasons.includes(REVIEW_REASON.CLAUSE_CONTRADICTS_VERDICT));
    assert.ok(result.evidence_warnings.some((w) => /matched clause/i.test(w)));
});

// The second opinion is optional and the default mode is `near_threshold`, which buys the extra passes only for a
// computed score near the threshold. Tests that exercise the OTHER triggers (an unsettled rule, the record of a
// skipped repeat) pin the mode that still acts on them.
const withMode = async (mode, fn) => {
    const saved = process.env.SCREENING_SECOND_OPINION_MODE;
    process.env.SCREENING_SECOND_OPINION_MODE = mode;
    try {
        return await fn();
    } finally {
        if (saved === undefined) delete process.env.SCREENING_SECOND_OPINION_MODE;
        else process.env.SCREENING_SECOND_OPINION_MODE = saved;
    }
};

const ids0 = (compiled) => ({ p: compiled.config.rubric_dsl.rules.filter((r) => r.type === 'p0').map((r) => r.rule_id) });

test('an unsettled quote (not a contradiction) still buys the second opinion', () => withMode('always', async () => {
    const compiled = await compile();
    const { runs } = await scoreWith({
        compiled,
        matchesFor: (ids) => [
            { rule_id: ids.base, match: 'fail', criteria_checked: 'years', value_from_resume: '' },
            { rule_id: ids.p[0], match: 'pass', criteria_checked: 'owned', value_from_resume: 'Scaled the platform to forty million daily users' },
            { rule_id: ids.p[1], match: 'fail', criteria_checked: 'on-call', value_from_resume: '' },
        ],
    });
    assert.equal(runs.scores, 3, 'a fabricated quote is fixable by asking again');
}));

// A miss computed in code zeroes only its own rule, and the band follows the ordinary score. So skipping the second
// opinion is right only far from the threshold; near it, the model-graded rules a resample can still move keep theirs.
const missedYearsWith = async (verdicts) => {
    const compiled = await compile({ minExperience: 10 });
    return scoreWith({
        compiled,
        structured: {
            total_experience_years: 6, total_experience_source: 'role_dates',
            work_experience: [{ company: 'Acme', role: 'Engineer', start_date: '2018-01', end_date: '2024-01' }],
        },
        matchesFor: (ids) => [
            { rule_id: ids.base, match: 'pass', criteria_checked: 'years', value_from_resume: Q_OWN },
            { rule_id: ids.p[0], match: verdicts[0], criteria_checked: 'owned', value_from_resume: verdicts[0] === 'fail' ? '' : Q_OWN },
            { rule_id: ids.p[1], match: verdicts[1], criteria_checked: 'on-call', value_from_resume: verdicts[1] === 'fail' ? '' : Q_MENTOR },
        ],
    });
};

test('a miss computed in code, far below the threshold, costs ONE scoring call and records why the repeat was skipped', () => withMode('always', async () => {
    const { result, runs } = await missedYearsWith(['fail', 'fail']);
    assert.equal(runs.scores, 1, 'the miss is settled and the score is nowhere near the line: a resample cannot move the band');
    assert.equal(result.second_opinion.ran, false);
    assert.equal(result.second_opinion.skipped, true);
    assert.match(result.second_opinion.reason, /computed in code/);
}));

test('a miss computed in code does NOT skip the second opinion when the score sits near the threshold', async () => {
    const { result, runs } = await missedYearsWith(['pass', 'partial']);
    assert.equal(runs.scores, 3, 'the band follows the ordinary score now, and a resample can still move it');
    assert.notEqual(result.second_opinion && result.second_opinion.skipped, true);
});

test('near_threshold mode: a code-failed years rule with a computed score near the threshold still buys the second opinion', () => withMode('near_threshold', async () => {
    // In the default mode the near-threshold trigger is the ONLY one left, so a skip for misses computed in code must not
    // swallow it, or there would be no second opinion at all.
    const { result, runs } = await missedYearsWith(['pass', 'partial']);
    assert.equal(runs.scores, 3);
    assert.equal(result.second_opinion.ran, true);
    assert.notEqual(result.second_opinion.skipped, true);
    assert.match(result.second_opinion.reason, /within \d+ points of the \d+ threshold/);
}));

test('near_threshold mode: a code-failed years rule far below the threshold is scored once and nothing is bought', () => withMode('near_threshold', async () => {
    const { result, runs } = await missedYearsWith(['fail', 'fail']);
    assert.equal(runs.scores, 1);
    assert.equal(result.second_opinion, null);
}));

test('near_threshold mode: an unsettled quote far from the threshold costs one call (a repeat of the same prompt would quote the same words)', () => withMode('near_threshold', async () => {
    const compiled = await compile();
    const { runs } = await scoreWith({
        compiled,
        matchesFor: (ids) => [
            { rule_id: ids.base, match: 'fail', criteria_checked: 'years', value_from_resume: '' },
            { rule_id: ids.p[0], match: 'pass', criteria_checked: 'owned', value_from_resume: 'Scaled the platform to forty million daily users' },
            { rule_id: ids.p[1], match: 'fail', criteria_checked: 'on-call', value_from_resume: '' },
        ],
    });
    assert.equal(runs.scores, 1);
}));

// ── the computed career length reaches the lens and the scorer ──

test('the lens and the scorer are handed the computed years and the resume\'s own claim, labelled', async () => {
    const compiled = await compile();
    const { runs } = await scoreWith({
        compiled,
        structured: {
            total_experience_years: 9.2, total_experience_source: 'role_dates', stated_experience_years: 7,
            work_experience: [{ company: 'Acme', role: 'Engineer', start_date: '2015-01', end_date: '2024-03' }],
        },
        matchesFor: (ids) => [
            { rule_id: ids.base, match: 'pass', criteria_checked: 'years', value_from_resume: Q_OWN },
            { rule_id: ids.p[0], match: 'pass', criteria_checked: 'owned', value_from_resume: Q_OWN },
            { rule_id: ids.p[1], match: 'pass', criteria_checked: 'on-call', value_from_resume: Q_MENTOR },
        ],
    });
    const lens = runs.prompts.find((p) => p.callType === 'RESUME_LENS').prompt;
    assert.match(lens, /computed_experience_years: 9\.2 \(role dates\)/);
    assert.match(lens, /resume_states_years: 7 \(a claim, not a measurement\)/);
    assert.ok(lens.indexOf('computed_experience_years') > lens.indexOf('\nCANDIDATE\n'), 'inside the candidate block, after the shared part');
    assert.ok(lens.indexOf('computed_experience_years') < lens.indexOf('<resume>'), 'outside the resume fence: a system fact, not candidate text');

    const score = runs.prompts.find((p) => p.callType === 'CANDIDATE_SCORE').prompt;
    assert.ok(score.includes('"years":{"computed":9.2,"from":"role dates","resume_claims":7}'), 'the scorer payload carries both, labelled');
    assert.match(score, /never restate the claim as fact/);
});

test('a resume with no years figure adds nothing to either prompt', async () => {
    const compiled = await compile();
    const { runs } = await scoreWith({
        compiled,
        matchesFor: (ids) => [
            { rule_id: ids.base, match: 'pass', criteria_checked: 'years', value_from_resume: Q_OWN },
            { rule_id: ids.p[0], match: 'pass', criteria_checked: 'owned', value_from_resume: Q_OWN },
            { rule_id: ids.p[1], match: 'pass', criteria_checked: 'on-call', value_from_resume: Q_MENTOR },
        ],
    });
    const lens = runs.prompts.find((p) => p.callType === 'RESUME_LENS').prompt;
    assert.doesNotMatch(lens, /computed_experience_years|resume_states_years/);
    const cands = runs.prompts.find((p) => p.callType === 'CANDIDATE_SCORE').prompt.split('(context only, may be null):')[1].split('Answer for the candidate above')[0];
    assert.ok(!cands.includes('"years"'));
});
