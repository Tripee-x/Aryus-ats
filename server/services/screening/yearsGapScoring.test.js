/**
 * The years shortfall through the engine: predicate -> evidence -> gate -> score -> note -> red flag.
 *
 * A candidate short of the requirement still scores normally; the years rule's own marks scale with the gap (yearsGap.js is
 * the only place the ladder lives), the state reads Partly met up to 2 years short and Not met beyond, a red flag fires with
 * DERIVED evidence, and the recruiter is told with the gap in years. It is never a headline collapse, never below 0, never a
 * status change. No model call: the pipeline test below stubs the scorer and never reaches a provider.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { compileRubric, normaliseWeights } = require('./rubricCompiler');
const { applyStructuredKnockouts, ensureOneYearsRule } = require('./knockouts');
const { isScoredRule } = require('./ruleScope');
const { evaluateDeterministicRules } = require('./deterministicRules');
const { enforceHardFilters } = require('./hardFilterGate');
const { computeScore } = require('./scoreModel');
const { scoreCandidate, requirementNotMetNote } = require('./screeningPipeline');

// A rubric compiled the way production compiles: ONE weighted years rule (a hard requirement that holds marks),
// beside one core signal and one essential check.
const weightedYearsRubric = (minExperience = 4) => {
    const config = compileRubric({
        // Pinned to the share this ladder's arithmetic was written against: the default level shares would move the weights, whose
        // rounding the "100 - w x (1 - credit)" expectation below is sensitive to. The ladder itself does not depend on the share.
        scoring_config: { must_have_weight_share: 30 },
        scoring_calibration: { top: 't', mid: 'm', weak: 'w' },
        scoring_rubric: {
            baseline_checks: [
                { rule_id: 'R2', label: 'Owns a service', check: 'Owns a service end to end. PARTIAL if: contributes. FAILS if: none.', resume_field: 'work_experience', reject_if_missing: false, weight: 20 },
            ],
            p0_weights: [{ rule_id: 'P1', signal: 'Owned a reconciliation system', weight: 100, resume_field: 'work_experience' }],
            red_flag_checks: [],
        },
    }, { promoteYears: true });
    applyStructuredKnockouts(config, { minExperience });
    ensureOneYearsRule(config, { minExperience });
    normaliseWeights(config.rubric_dsl.rules);
    return config;
};
const yearsRuleOf = (config) => config.rubric_dsl.rules.find((r) => r.predicate && r.predicate.type === 'min_years' && r.status !== 'disabled');

const factsAt = (years, extra = {}) => ({
    name: 'Priya Menon',
    total_experience_years: years,
    total_experience_source: 'role_dates',
    skills: ['Go'],
    work_experience: [
        { company: 'Harbour Payments', role: 'Backend Engineer', start_date: '2021-02', end_date: 'present', duration_months: Math.round(years * 12), description: 'Rewrote the matching engine in Go.' },
    ],
    projects: [],
    ...extra,
});

// ── The rule reports the graded verdict, with the derived numbers ───────────────────────────────────────────

test('a candidate 0.8 years short: the years rule reads Partly met, carries its credit and says the gap in years', () => {
    const config = weightedYearsRubric(4);
    const rule = yearsRuleOf(config);
    const { items, matches, byRule } = evaluateDeterministicRules({ rubricConfig: config, facts: factsAt(3.2) });
    const item = items.find((i) => i.rule_id === rule.rule_id);
    assert.equal(item.verdict, 'partial', 'up to 2 years short is Partly met');
    assert.equal(item.years_gap.credit, 0.9);
    assert.equal(item.years_gap.shortfall, 0.8);
    assert.match(item.evidence_quote, /3\.2 years computed, 4 required: 0\.8 years short/);
    assert.match(item.evidence_quote, /from role dates/);
    assert.equal(item.verification_level, 'computed');
    assert.equal(item.observed, 3.2);
    const match = matches.find((m) => m.rule_id === rule.rule_id);
    assert.equal(match.match, 'partial');
    assert.equal(match.years_gap.credit, 0.9, 'the match carries the gap too: the hard-filter gate and the card read it');
    assert.equal(byRule.get(rule.rule_id), 'partial');
});

test('more than 2 years short reads Not met; at or over the requirement is Met with no gap', () => {
    const config = weightedYearsRubric(7);
    const rule = yearsRuleOf(config);
    const at = (years) => evaluateDeterministicRules({ rubricConfig: config, facts: factsAt(years) }).items.find((i) => i.rule_id === rule.rule_id);
    assert.equal(at(4.9).verdict, 'fail', '2.1 years short');
    assert.equal(at(4.9).years_gap.credit, 0.5);
    assert.equal(at(2).verdict, 'fail');
    assert.equal(at(2).years_gap.credit, 0, '5 years short earns nothing');
    assert.equal(at(7).verdict, 'pass');
    assert.equal(at(7).years_gap, undefined, 'Met carries no gap');
    assert.equal(at(12).verdict, 'pass');
});

// ── The hard-filter gate: still recorded, still the recruiter's call ────────────────────────────────────────

test('a years shortfall that reads Partly met still records the miss at the gate (baseline_pass false, the requirement named)', () => {
    const config = weightedYearsRubric(4);
    const rule = yearsRuleOf(config);
    const { matches } = evaluateDeterministicRules({ rubricConfig: config, facts: factsAt(3.2) });
    const [out] = enforceHardFilters([{
        candidate_name: 'Priya', baseline_pass: true, classification: 'P0', p0_score: 90, confidence: 'high',
        field_matches: matches,
    }], config);
    assert.equal(out.baseline_pass, false, 'the requirement was not met; the recruiter is told');
    assert.ok(out.baseline_failures.some((f) => /FAILED/.test(f)));
    assert.ok(out.review_reasons.some((r) => r.code === 'hard_filter_failed' && r.rule_id === rule.rule_id));
    assert.notEqual(out.classification, 'Reject', 'never a band of its own');
    assert.equal(out.gate_ceiling, undefined);
});

test('a plain "partial" with a quote on a hard filter still satisfies the gate: only a years shortfall is treated as a miss', () => {
    const config = weightedYearsRubric(4);
    const rule = yearsRuleOf(config);
    const [out] = enforceHardFilters([{
        candidate_name: 'Priya', baseline_pass: true, classification: 'P0', p0_score: 90,
        field_matches: [{ rule_id: rule.rule_id, match: 'partial', value_from_resume: 'a quote' }],
    }], config);
    assert.equal(out.baseline_pass, true);
});

// ── The score: a graded cut, never a collapse ───────────────────────────────────────────────────────────────

const scoreAt = (config, years, { hardFail = true } = {}) => {
    const rule = yearsRuleOf(config);
    const { items } = evaluateDeterministicRules({ rubricConfig: config, facts: factsAt(years) });
    const yearsItem = items.find((i) => i.rule_id === rule.rule_id);
    const others = config.rubric_dsl.rules.filter(isScoredRule).filter((r) => r.rule_id !== rule.rule_id)
        .map((r) => ({ rule_id: r.rule_id, verdict: 'pass', quote_verified: true }));
    return {
        rule,
        score: computeScore({
            result: { baseline_pass: !(hardFail && yearsItem.years_gap) },
            rubricConfig: config,
            evidenceItems: [...others, yearsItem],
        }),
    };
};

test('a candidate 1 year short headlines slightly BELOW the same candidate at the requirement, and is not collapsed', () => {
    const config = weightedYearsRubric(4);
    const { score: atFloor } = scoreAt(config, 4);
    const { score: oneShort, rule } = scoreAt(config, 3);
    assert.equal(atFloor.p0Score, 100);
    const cut = Number(rule.weight) * 0.1;
    assert.equal(oneShort.p0Score, Math.round(100 - cut), `x0.9 of a ${rule.weight}-mark rule is ${cut} marks`);
    assert.ok(oneShort.p0Score < atFloor.p0Score, 'slightly below');
    assert.ok(oneShort.p0Score >= 100 - Number(rule.weight) * 0.2, 'a light cut, not a collapse');
    assert.ok(oneShort.overallScore >= 60, 'no 0-29 band: overall follows the score');
    const row = oneShort.perRule.find((r) => r.rule_id === rule.rule_id);
    assert.equal(row.verdict, 'partial');
    assert.equal(row.earned, Number((rule.weight * 0.9).toFixed(2)));
    assert.equal(row.years_gap.credit, 0.9, 'stored on the per_rule row, so a report can say the gap without re-deriving it');
    assert.equal(oneShort.baselinePass, false, 'the miss is still recorded');
});

test('the marks follow the ladder at every step, and the headline only ever loses that rule\'s own marks', () => {
    const config = weightedYearsRubric(10);
    const rule = yearsRuleOf(config);
    const w = Number(rule.weight);
    for (const [shortBy, credit] of [[0.5, 0.9], [1, 0.9], [1.5, 0.8], [2, 0.8], [3, 0.5], [4, 0.25], [5, 0]]) {
        const { score } = scoreAt(config, 10 - shortBy);
        assert.equal(score.p0Score, Math.round(100 - w * (1 - credit)), `${shortBy} years short -> x${credit}`);
        assert.ok(score.p0Score >= Math.round(100 - w), 'never below what a flat 0 on the rule would give');
        assert.ok(score.p0Score >= 0);
    }
});

test('beyond 4 years short the years rule earns nothing, like a flat 0', () => {
    const config = weightedYearsRubric(10);
    const { score, rule } = scoreAt(config, 2);
    assert.equal(score.perRule.find((r) => r.rule_id === rule.rule_id).earned, 0);
    assert.equal(score.p0Score, Math.round(100 - Number(rule.weight)));
});

test('a stored rubric whose years gate has weight null is untouched: the gate is not in the pool', () => {
    const config = compileRubric({
        scoring_rubric: {
            baseline_checks: [{ rule_id: 'R1', check: 'At least 7 years', reject_if_missing: true, predicate: { type: 'min_years', field: 'total_experience_years', value: 7 } }],
            p0_weights: [{ rule_id: 'P1', signal: 'Owned a service', weight: 100 }],
        },
    });
    const { items } = evaluateDeterministicRules({ rubricConfig: config, facts: factsAt(6) });
    const out = computeScore({ result: { baseline_pass: false }, rubricConfig: config, evidenceItems: [{ rule_id: 'P1', verdict: 'pass' }, ...items] });
    assert.equal(out.p0Score, 100, 'no marks to withhold, so the miss shows as a note and moves nothing, as before');
});

test('a years_gap credit only applies to a shortfall item: a plain fail or partial keeps the ordinary credit', () => {
    const config = weightedYearsRubric(4);
    const rule = yearsRuleOf(config);
    const score = (item) => computeScore({
        result: { baseline_pass: true }, rubricConfig: config,
        evidenceItems: [{ rule_id: 'P1', verdict: 'pass' }, { rule_id: 'R2', verdict: 'pass' }, { rule_id: rule.rule_id, ...item }],
    });
    const w = Number(rule.weight);
    assert.equal(score({ verdict: 'fail' }).perRule.find((r) => r.rule_id === rule.rule_id).earned, 0);
    assert.equal(score({ verdict: 'partial' }).perRule.find((r) => r.rule_id === rule.rule_id).earned, Number((w * 0.5).toFixed(2)));
    // a nonsense credit is ignored, not trusted
    assert.equal(score({ verdict: 'fail', years_gap: { shortfall: 1, credit: 7 } }).perRule.find((r) => r.rule_id === rule.rule_id).earned, 0);
});

test('a years shortfall that is Not met by the ladder still counts as a failed stated must-have, only at credit 0 or by state', () => {
    const config = weightedYearsRubric(10);
    const rule = yearsRuleOf(config);
    rule.required_by_description = { phrase: '10+ years of experience' };
    const run = (years) => {
        const { items } = evaluateDeterministicRules({ rubricConfig: config, facts: factsAt(years) });
        return computeScore({
            result: { baseline_pass: false }, rubricConfig: config,
            evidenceItems: [{ rule_id: 'P1', verdict: 'pass' }, { rule_id: 'R2', verdict: 'pass' }, ...items],
        });
    };
    assert.equal(run(9).failedStatedMustHaves.length, 0, 'Partly met is not a failed must-have');
    assert.equal(run(6).failedStatedMustHaves.length, 1, 'Not met (4 years short) is');
});

// ── The words: the note names the gap ───────────────────────────────────────────────────────────────────────

test('the Requirement-not-met note names the gap in years for a graded shortfall', () => {
    const config = weightedYearsRubric(4);
    const rule = yearsRuleOf(config);
    const { items } = evaluateDeterministicRules({ rubricConfig: config, facts: factsAt(3.2) });
    const rulesById = new Map(config.rubric_dsl.rules.map((r) => [r.rule_id, r]));
    const note = requirementNotMetNote(rule.rule_id, { rulesById, rubricConfig: config, evidenceItems: items });
    assert.match(note, /^Requirement not met: 4\+ years of experience \(3\.2 years computed, 4 required: 0\.8 years short\)\. Only its marks were withheld; the recruiter decides\.$/);
});

test('the note for a Not met shortfall names the gap the same way', () => {
    const config = weightedYearsRubric(7);
    const rule = yearsRuleOf(config);
    const { items } = evaluateDeterministicRules({ rubricConfig: config, facts: factsAt(3.4) });
    const rulesById = new Map(config.rubric_dsl.rules.map((r) => [r.rule_id, r]));
    assert.match(requirementNotMetNote(rule.rule_id, { rulesById, rubricConfig: config, evidenceItems: items }),
        /\(3\.4 years computed, 7 required: 3\.6 years short\)/);
});

test('a model-judged failed requirement keeps the old wording (there is no computed figure to name)', () => {
    const config = weightedYearsRubric(4);
    const rulesById = new Map(config.rubric_dsl.rules.map((r) => [r.rule_id, r]));
    const note = requirementNotMetNote('R2', { rulesById, rubricConfig: config, evidenceItems: [{ rule_id: 'R2', verdict: 'fail' }] });
    assert.match(note, /^Requirement not met: Owns a service\. Only its marks were withheld/);
});

// ── End to end through the pipeline: scorer stubbed, no provider ────────────────────────────────────────────

const RESUME = 'Priya Menon. Backend engineer. Own the settlement reconciliation service end to end, including its design, its deployment and its monitoring. Rewrote the matching engine in Go.';

const runPipeline = (years, minExperience = 4) => {
    const config = weightedYearsRubric(minExperience);
    return scoreCandidate({
        rubricConfig: config,
        jdAnalysis: { role: 'Backend', role_context: {}, one_liner: '', baseline_signals: [], p0_signals: [] },
        escalation: { enabled: false },
        candidate: { fileName: 'r.pdf', name: 'Priya Menon', resumeText: RESUME, structured: factsAt(years) },
        runCall: async ({ callType }) => {
            if (callType === 'RESUME_LENS') return { data: [{ summary: 'ok' }], model: 'f', provider: 'f', latencyMs: 1 };
            return {
                data: [{
                    candidate_name: 'Priya Menon',
                    classification: 'Baseline',
                    field_matches: [
                        { rule_id: 'R2', match: 'pass', value_from_resume: 'Own the settlement reconciliation service end to end' },
                        { rule_id: 'P1', match: 'pass', value_from_resume: 'Own the settlement reconciliation service end to end' },
                    ],
                }],
                model: 'f', provider: 'f', latencyMs: 1,
            };
        },
    }).then((result) => ({ result, config }));
};

test('pipeline: 0.8 years short is scored normally with a graded cut, a derived red flag, and a note naming the gap', async () => {
    const { result, config } = await runPipeline(3.2);
    const rule = yearsRuleOf(config);
    assert.equal(result.baseline_pass, false, 'recorded');
    assert.notEqual(result.classification, 'Reject');
    const perRule = result.score_metrics.per_rule.find((r) => r.rule_id === rule.rule_id);
    assert.equal(perRule.verdict, 'partial');
    assert.equal(perRule.years_gap.credit, 0.9);
    assert.ok(result.p0_score >= 85, `a 0.8-year gap is a light cut, not a collapse: ${result.p0_score}`);
    assert.ok(result.p0_score < 100);

    // Derived red flag: fired, with the arithmetic on the role dates as its evidence, and no penalty on top of the cut.
    const flag = result.red_flags.find((f) => f.rule_id === rule.rule_id);
    assert.ok(flag, JSON.stringify(result.red_flags));
    assert.equal(flag.derived, true);
    assert.equal(flag.score_penalty, 0);
    assert.match(flag.evidence_quote, /Backend Engineer @ Harbour Payments 2021-02 to present/);
    assert.match(flag.evidence_quote, /3\.2 years computed, 4 required: 0\.8 years short/);
    assert.equal(result.score_metrics.red_flag_penalty, 0, 'the cut is the whole cost: no double charge');

    // The note names the gap.
    const notes = (result.baseline_review_notes || []).join(' ');
    assert.match(notes, /Requirement not met: 4\+ years of experience \(3\.2 years computed, 4 required: 0\.8 years short\)/);
    // Never a status change, never "reject".
    assert.doesNotMatch(JSON.stringify(result.baseline_review_notes), /reject/i);
});

test('pipeline: a candidate who meets the requirement has no gap, no derived flag and no note', async () => {
    const { result } = await runPipeline(4.5);
    assert.equal(result.baseline_pass, true);
    assert.equal(result.red_flags.filter((f) => f.derived).length, 0, 'a flag that did not fire is never shown');
    assert.ok(!/Requirement not met/.test((result.baseline_review_notes || []).join(' ')));
    assert.equal(result.p0_score, 100);
});

test('pipeline: an unknown years figure goes to a human, never to a cut', async () => {
    const config = weightedYearsRubric(4);
    const result = await scoreCandidate({
        rubricConfig: config,
        jdAnalysis: { role: 'Backend', role_context: {}, one_liner: '', baseline_signals: [], p0_signals: [] },
        escalation: { enabled: false },
        candidate: { fileName: 'r.pdf', name: 'Priya Menon', resumeText: RESUME, structured: { ...factsAt(null), total_experience_years: null } },
        runCall: async ({ callType }) => (callType === 'RESUME_LENS'
            ? { data: [{ summary: 'ok' }], model: 'f', provider: 'f', latencyMs: 1 }
            : { data: [{ candidate_name: 'Priya Menon', classification: 'Baseline', field_matches: [{ rule_id: 'P1', match: 'pass', value_from_resume: 'Own the settlement reconciliation service end to end' }] }], model: 'f', provider: 'f', latencyMs: 1 }),
    });
    assert.equal(result.red_flags.filter((f) => f.derived).length, 0);
    const item = result.evidence_items.find((e) => e.rule_id === yearsRuleOf(config).rule_id);
    assert.equal(item.verdict, 'needs_review');
    assert.equal(item.years_gap, undefined);
});
