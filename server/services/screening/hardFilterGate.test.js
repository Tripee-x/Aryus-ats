const test = require('node:test');
const assert = require('node:assert/strict');

const { enforceHardFilters } = require('./hardFilterGate');
const { compileRubric } = require('./rubricCompiler');

const rubric = () => compileRubric({
    scoring_rubric: {
        baseline_checks: [
            { rule_id: 'R1', check: 'At least 3 years backend experience', reject_if_missing: true },
            { rule_id: 'R2', check: 'Bachelor degree or higher', reject_if_missing: false },
        ],
        p0_weights: [{ rule_id: 'P1', signal: 'Owned a service', weight: 100 }],
    },
});

const baseResult = (overrides = {}) => ({
    candidate_name: 'Jane Doe',
    baseline_pass: true,
    p0_score: 85,
    overall_score: 88,
    classification: 'P0',
    confidence: 'high',
    reasoning: 'Strong ownership signals.',
    field_matches: [],
    ...overrides,
});

test('an explicit fail on a hard filter records the miss and leaves the score, the band and the ceiling to the arithmetic', () => {
    const [out] = enforceHardFilters([baseResult({
        field_matches: [{ rule_id: 'R1', match: 'fail', value_from_resume: 'Only 1 year of experience' }],
    })], rubric());

    // A missed requirement is not a band. The gate says THAT it was missed
    // (baseline_pass false, the FAILED line, a hard_filter_failed reason) and nothing else: no
    // 'Reject' classification, no 'Reject' ceiling, no number.
    assert.equal(out.baseline_pass, false);
    assert.notEqual(out.classification, 'Reject');
    assert.equal(out.gate_ceiling, undefined, 'no ceiling: the candidate is banded by score like anyone else');
    // The gate never writes a flat 0 (it cannot know the rubric's weights); computeScore
    // sets both numbers from the verdicts and nothing else moves them.
    assert.equal(out.p0_score, null);
    assert.equal(out.overall_score, null);
    assert.equal(out.confidence, 'low');
    assert.match(out.reasoning, /Server hard-filter gate/);
    assert.match(out.reasoning, /marks/, 'the reasoning says only the requirement\'s marks are affected');
    assert.doesNotMatch(out.reasoning, /score was lowered/i);
    assert.ok(out.baseline_failures.some(f => /FAILED/.test(f)));
    assert.ok(out.review_reasons.some((r) => r.code === 'hard_filter_failed' && r.rule_id === 'R1'));
});

test('an unevaluated hard filter goes to human review, NOT reject', () => {
    const [out] = enforceHardFilters([baseResult({ field_matches: [] })], rubric());

    assert.notEqual(out.classification, 'Reject');
    assert.equal(out.needs_human_review, true);
    assert.equal(out.confidence, 'low');
    assert.ok(out.baseline_review_notes.some(n => /NOT EVALUATED/.test(n)));
});

test('an unevaluated hard filter caps a P0 candidate at Baseline', () => {
    const [out] = enforceHardFilters([baseResult({ classification: 'P0', overall_score: 95 })], rubric());

    assert.equal(out.classification, 'Baseline');
    assert.equal(out.overall_score, 69);
});

test('a pass with no evidence quote goes to human review', () => {
    const [out] = enforceHardFilters([baseResult({
        field_matches: [{ rule_id: 'R1', match: 'pass', value_from_resume: '' }],
    })], rubric());

    assert.equal(out.needs_human_review, true);
    assert.notEqual(out.classification, 'Reject');
    assert.ok(out.baseline_review_notes.some(n => /without an evidence quote/.test(n)));
});

test('an ambiguous needs_review verdict goes to human review', () => {
    const [out] = enforceHardFilters([baseResult({
        field_matches: [{ rule_id: 'R1', match: 'needs_review', value_from_resume: 'unclear dates' }],
    })], rubric());

    assert.equal(out.needs_human_review, true);
    assert.notEqual(out.classification, 'Reject');
    assert.ok(out.baseline_review_notes.some(n => /ambiguous/.test(n)));
});

// A resume the parser cannot read must not pass the experience gate. A
// deterministic rule (e.g. min_years) that comes back needs_review because the
// PARSER never established the field is a data-absence gap, not a proof gap.
// Treated as an ordinary "model didn't quote it" uncertainty it would be absorbed
// by the 2/3 proven-ratio allowance: three hard rules, one structurally missing,
// sits exactly on that 0.667 boundary.
test('a hard filter resting on a field the parser never established forces review even when the proven ratio clears the bar', () => {
    const threeHardRules = compileRubric({
        scoring_rubric: {
            baseline_checks: [
                { rule_id: 'R1', check: 'At least 2 years experience', reject_if_missing: true },
                { rule_id: 'R2', check: 'Bachelor degree', reject_if_missing: true },
                { rule_id: 'R3', check: 'Based in India', reject_if_missing: true },
            ],
        },
    });
    const [out] = enforceHardFilters([baseResult({
        classification: 'P0',
        overall_score: 90,
        field_matches: [
            // What deterministicRules.js actually emits when predicates.js's
            // minYears hits NEEDS_FIELD: needs_review, tagged as the engine's own
            // output (evaluator: 'deterministic'), never a model quote.
            {
                rule_id: 'R1',
                match: 'needs_review',
                evaluator: 'deterministic',
                value_from_resume: 'total_experience_years could not be established from this resume, '
                    + 'so this rule was left for a human rather than failed.',
            },
            { rule_id: 'R2', match: 'pass', value_from_resume: 'B.Tech, 2019' },
            { rule_id: 'R3', match: 'pass', value_from_resume: 'Based in Bengaluru' },
        ],
    })], threeHardRules);

    assert.equal(out.needs_human_review, true);
    assert.notEqual(out.classification, 'P0');
    assert.ok(out.review_reasons.some((r) => r.code === 'hard_filter_field_unestablished'));
});

test('an ordinary unquoted hard filter still clears on the proven ratio, unchanged', () => {
    // Same 2-of-3 shape as above, but the uncertain one is an ordinary "model
    // didn't quote it" gap, not a parser-side data absence. Guards against the
    // structural check over-firing and flooding the review queue the ratio exists to
    // protect.
    const threeHardRules = compileRubric({
        scoring_rubric: {
            baseline_checks: [
                { rule_id: 'R1', check: 'At least 2 years experience', reject_if_missing: true },
                { rule_id: 'R2', check: 'Bachelor degree', reject_if_missing: true },
                { rule_id: 'R3', check: 'Based in India', reject_if_missing: true },
            ],
        },
    });
    const [out] = enforceHardFilters([baseResult({
        classification: 'P0',
        overall_score: 90,
        field_matches: [
            { rule_id: 'R1', match: 'needs_review', value_from_resume: 'unclear' },
            { rule_id: 'R2', match: 'pass', value_from_resume: 'B.Tech, 2019' },
            { rule_id: 'R3', match: 'pass', value_from_resume: 'Based in Bengaluru' },
        ],
    })], threeHardRules);

    assert.equal(out.classification, 'P0');
    assert.equal(out.needs_human_review, undefined);
});

test('a clean evidenced pass is left untouched', () => {
    const input = baseResult({
        field_matches: [{ rule_id: 'R1', match: 'pass', value_from_resume: 'Backend engineer 2018-2024, six years' }],
    });
    const [out] = enforceHardFilters([input], rubric());

    assert.equal(out.classification, 'P0');
    assert.equal(out.overall_score, 88);
    assert.equal(out.confidence, 'high');
    assert.equal(out.needs_human_review, undefined);
});

test('a partial verdict with a quote satisfies a hard filter', () => {
    const [out] = enforceHardFilters([baseResult({
        field_matches: [{ rule_id: 'R1', match: 'partial', value_from_resume: 'Roughly 2.5 years backend' }],
    })], rubric());

    assert.equal(out.classification, 'P0');
    assert.equal(out.needs_human_review, undefined);
});

test('a soft baseline check (reject_if_missing false) never gates', () => {
    // R2 is soft. It is absent from field_matches entirely, but only R1 is a hard rule,
    // and R1 passes with evidence, so nothing should be flagged.
    const [out] = enforceHardFilters([baseResult({
        field_matches: [{ rule_id: 'R1', match: 'pass', value_from_resume: 'Backend engineer 2018-2024' }],
    })], rubric());

    assert.equal(out.needs_human_review, undefined);
    assert.equal(out.classification, 'P0');
});

test('an explicit fail wins over a concurrent uncertainty', () => {
    const twoHardRules = compileRubric({
        scoring_rubric: {
            baseline_checks: [
                { rule_id: 'R1', check: 'Three years backend', reject_if_missing: true },
                { rule_id: 'R2', check: 'Based in India', reject_if_missing: true },
            ],
        },
    });
    const [out] = enforceHardFilters([baseResult({
        field_matches: [{ rule_id: 'R1', match: 'fail', value_from_resume: 'One year total' }],
    })], twoHardRules);

    assert.equal(out.baseline_pass, false);
    assert.notEqual(out.classification, 'Reject');
    // Both the failure and the unevaluated R2 are recorded for the audit trail.
    assert.equal(out.baseline_failures.length, 2);
});

test('a rubric with no hard filters returns results unchanged', () => {
    const noHard = compileRubric({
        scoring_rubric: { baseline_checks: [{ rule_id: 'R2', check: 'Nice to have', reject_if_missing: false }] },
    });
    const input = [baseResult()];
    const out = enforceHardFilters(input, noHard);
    assert.deepEqual(out, input);
});

test('enforceHardFilters does not mutate the input results', () => {
    const input = baseResult({ field_matches: [{ rule_id: 'R1', match: 'fail', value_from_resume: 'no experience' }] });
    enforceHardFilters([input], rubric());
    assert.equal(input.classification, 'P0');
    assert.equal(input.baseline_pass, true);
});

test('a duplicate rule_id cannot erase an explicit hard failure', () => {
    // The model contradicts itself on R1. The failure must win — a self-contradicting
    // model must not have its most favourable answer taken as truth.
    const [out] = enforceHardFilters([baseResult({
        field_matches: [
            { rule_id: 'R1', match: 'fail', value_from_resume: 'Only 1 year of experience' },
            { rule_id: 'R1', match: 'pass', value_from_resume: 'Backend engineer 2018-2024' },
        ],
    })], rubric());

    assert.equal(out.baseline_pass, false);
    assert.notEqual(out.classification, 'Reject');
    assert.equal(out.baseline_pass, false);
    assert.ok(out.baseline_failures.some(f => /FAILED/.test(f)), 'the failure must be recorded');
});

test('an explicit failure wins regardless of duplicate ordering', () => {
    const [out] = enforceHardFilters([baseResult({
        field_matches: [
            { rule_id: 'R1', match: 'pass', value_from_resume: 'Backend engineer 2018-2024' },
            { rule_id: 'R1', match: 'fail', value_from_resume: 'Only 1 year of experience' },
        ],
    })], rubric());

    assert.equal(out.baseline_pass, false);
    assert.notEqual(out.classification, 'Reject');
});

test('a duplicate rule_id where one entry is ambiguous still honours the failure', () => {
    const [out] = enforceHardFilters([baseResult({
        field_matches: [
            { rule_id: 'R1', match: 'fail', value_from_resume: 'No relevant experience' },
            { rule_id: 'R1', match: 'needs_review', value_from_resume: 'unclear dates' },
        ],
    })], rubric());

    assert.equal(out.baseline_pass, false);
    assert.notEqual(out.classification, 'Reject');
    assert.ok(out.baseline_failures.some(f => /FAILED/.test(f)));
});

test('duplicate entries that both satisfy the rule leave the candidate untouched', () => {
    const [out] = enforceHardFilters([baseResult({
        field_matches: [
            { rule_id: 'R1', match: 'pass', value_from_resume: 'Backend engineer 2018-2024' },
            { rule_id: 'R1', match: 'partial', value_from_resume: 'roughly six years backend' },
        ],
    })], rubric());

    assert.equal(out.classification, 'P0');
    assert.equal(out.needs_human_review, undefined);
});

test('a satisfying entry with a quote wins over a quote-less duplicate', () => {
    // One entry passes with real evidence; the other passes with none. Evidence exists,
    // so the rule is satisfied and the candidate is not flagged.
    const [out] = enforceHardFilters([baseResult({
        field_matches: [
            { rule_id: 'R1', match: 'pass', value_from_resume: '' },
            { rule_id: 'R1', match: 'pass', value_from_resume: 'Backend engineer 2018-2024' },
        ],
    })], rubric());

    assert.equal(out.needs_human_review, undefined);
    assert.equal(out.classification, 'P0');
});

test('a case-variant rule_id cannot hide an explicit hard failure', () => {
    const [out] = enforceHardFilters([baseResult({
        field_matches: [
            { rule_id: 'r1', match: 'fail', value_from_resume: 'Only 1 year of experience total' },
            { rule_id: 'R1', match: 'pass', value_from_resume: 'Backend engineer 2018-2024, six years' },
        ],
    })], rubric());

    assert.equal(out.baseline_pass, false);
    assert.notEqual(out.classification, 'Reject');
    assert.equal(out.baseline_pass, false);
    assert.ok(out.baseline_failures.some(f => /FAILED/.test(f)));
});

test('a lower-cased rule_id still satisfies a hard filter when evidenced', () => {
    const [out] = enforceHardFilters([baseResult({
        field_matches: [{ rule_id: 'r1', match: 'pass', value_from_resume: 'Backend engineer 2018-2024, six years' }],
    })], rubric());

    assert.equal(out.classification, 'P0');
    assert.equal(out.needs_human_review, undefined);
});

test('an object masquerading as an evidence quote does not satisfy a hard filter', () => {
    const [out] = enforceHardFilters([baseResult({
        field_matches: [{ rule_id: 'R1', match: 'pass', value_from_resume: { nonsense: true } }],
    })], rubric());

    assert.equal(out.needs_human_review, true);
    assert.notEqual(out.classification, 'Reject');
    assert.ok(out.baseline_review_notes.some(n => /without an evidence quote/.test(n)));
});

test('a lowercase p0 classification is still demoted and score-capped when unproven', () => {
    const [out] = enforceHardFilters([baseResult({ classification: 'p0', overall_score: 95, field_matches: [] })], rubric());

    assert.equal(out.classification, 'Baseline');
    assert.equal(out.overall_score, 69);
    assert.equal(out.needs_human_review, true);
});

// --- A model Reject must be substantiated by a gate-computed hard failure. ---

test('enforceHardFilters demotes an unsubstantiated model Reject to Baseline + review when every hard rule is evidenced as pass', () => {
    const [out] = enforceHardFilters([baseResult({
        classification: 'Reject',
        baseline_pass: false,
        baseline_failures: ['Vibes were off'],
        overall_score: 90,
        p0_score: 85,
        field_matches: [{ rule_id: 'R1', match: 'pass', value_from_resume: 'Backend engineer 2018-2024, six years' }],
    })], rubric());

    assert.equal(out.classification, 'Baseline');
    assert.equal(out.baseline_pass, true);
    assert.equal(out.needs_human_review, true);
    assert.equal(out.confidence, 'low');
    assert.equal(out.overall_score, 69);
    // p0_score is left as the model reported it — only overall_score is capped.
    assert.equal(out.p0_score, 85);
    // The model's claim is overruled and noted, in words a recruiter can read: no
    // requirement failed, so nobody is called rejected.
    assert.ok(out.baseline_review_notes.some(n => /no hard requirement failed/i.test(n)),
        JSON.stringify(out.baseline_review_notes));
    for (const note of out.baseline_review_notes) assert.doesNotMatch(note, /reject/i);
});

test('enforceHardFilters demotes an unsubstantiated model Reject on a rubric with no hard filters — without summoning a human', () => {
    // Nothing on this rubric can reject anyone, so the claim is a prompt slip
    // rather than a dispute about a requirement. Demoted and noted; not queued.
    const noHard = compileRubric({
        scoring_rubric: { baseline_checks: [{ rule_id: 'R2', check: 'Nice to have', reject_if_missing: false }] },
    });
    const [out] = enforceHardFilters([baseResult({
        classification: 'Reject',
        baseline_pass: false,
        baseline_failures: ['Vibes were off'],
        overall_score: 90,
        field_matches: [],
    })], noHard);

    assert.equal(out.classification, 'Baseline');
    assert.equal(out.baseline_pass, true);
    assert.notEqual(out.needs_human_review, true);
    assert.notEqual(out.confidence, 'low', 'not unsure — the model misused a field');
    assert.equal(out.overall_score, 69);
    const reason = (out.review_reasons || []).find((r) => r.code === 'unsubstantiated_reject');
    assert.ok(reason, 'still recorded');
    assert.equal(reason.forces_review, false);
});

test('enforceHardFilters demotes a lower-case "reject" classification claim the same way', () => {
    const [out] = enforceHardFilters([baseResult({
        classification: 'reject',
        baseline_pass: false,
        overall_score: 95,
        field_matches: [{ rule_id: 'R1', match: 'pass', value_from_resume: 'Backend engineer 2018-2024, six years' }],
    })], rubric());

    assert.equal(out.classification, 'Baseline');
    assert.equal(out.needs_human_review, true);
});

test('enforceHardFilters demotes on baseline_pass === false alone, even if classification is not literally "Reject"', () => {
    const [out] = enforceHardFilters([baseResult({
        classification: 'Baseline',
        baseline_pass: false,
        overall_score: 95,
        field_matches: [{ rule_id: 'R1', match: 'pass', value_from_resume: 'Backend engineer 2018-2024, six years' }],
    })], rubric());

    assert.equal(out.needs_human_review, true);
    assert.equal(out.baseline_pass, true);
    assert.equal(out.overall_score, 69);
});

test('enforceHardFilters still records a substantiated hard failure, unaffected by the unsubstantiated-reject guard', () => {
    const [out] = enforceHardFilters([baseResult({
        classification: 'Reject',
        baseline_pass: false,
        field_matches: [{ rule_id: 'R1', match: 'fail', value_from_resume: 'Only 1 year of experience' }],
    })], rubric());

    assert.notEqual(out.classification, 'Reject', 'a model Reject claim is not something the gate stands behind any more');
    assert.equal(out.baseline_pass, false);
    assert.equal(out.overall_score, null, 'computeScore, not the gate, sets the score');
    assert.equal(out.p0_score, null);
    assert.ok(out.baseline_failures.some(f => /FAILED/.test(f)));
});

test('enforceHardFilters does not mutate the input when demoting an unsubstantiated Reject', () => {
    const input = baseResult({
        classification: 'Reject',
        baseline_pass: false,
        overall_score: 95,
        field_matches: [{ rule_id: 'R1', match: 'pass', value_from_resume: 'Backend engineer 2018-2024, six years' }],
    });
    enforceHardFilters([input], rubric());
    assert.equal(input.classification, 'Reject');
    assert.equal(input.baseline_pass, false);
});

// ─── Proportional review ───────────────────────────────────────────────────
//
// One unproven filter out of many is a gap to record. Most of them unproven is a
// result too thin to stand. Treating both as "send to a human" would make the
// review queue meaningless.

const fiveHardFilters = () => compileRubric({
    scoring_rubric: {
        baseline_checks: [
            { rule_id: 'R1', check: 'Three years backend', reject_if_missing: true },
            { rule_id: 'R2', check: 'Shipped to production', reject_if_missing: true },
            { rule_id: 'R3', check: 'Owned a service', reject_if_missing: true },
            { rule_id: 'R4', check: 'Worked in fintech', reject_if_missing: true },
            { rule_id: 'R5', check: 'Team leadership', reject_if_missing: true },
        ],
        p0_weights: [{ rule_id: 'P1', signal: 'Ownership', weight: 100 }],
    },
});

const evidenced = (ruleId) => ({
    rule_id: ruleId, match: 'pass', value_from_resume: 'Owned the payments service end to end',
});

test('one unproven filter out of five does NOT force review or demote a P0', () => {
    const [out] = enforceHardFilters([baseResult({
        classification: 'P0',
        overall_score: 92,
        field_matches: ['R1', 'R2', 'R3', 'R4'].map(evidenced),
    })], fiveHardFilters());

    assert.equal(out.classification, 'P0');
    assert.equal(out.overall_score, 92);
    assert.notEqual(out.needs_human_review, true);
    // The gap is still recorded — softened, not hidden.
    assert.ok(out.baseline_review_notes.some(n => /NOT EVALUATED/.test(n)));
    assert.equal(out.hard_filter_coverage.proven, 4);
    assert.equal(out.hard_filter_coverage.unproven, 1);
    assert.equal(out.hard_filter_coverage.forced_review, false);
});

test('one unproven filter still costs the candidate high confidence', () => {
    const [out] = enforceHardFilters([baseResult({
        confidence: 'high',
        field_matches: ['R1', 'R2', 'R3', 'R4'].map(evidenced),
    })], fiveHardFilters());

    assert.equal(out.confidence, 'medium');
});

test('most filters unproven DOES force review and demote', () => {
    const [out] = enforceHardFilters([baseResult({
        classification: 'P0',
        overall_score: 92,
        field_matches: [evidenced('R1'), evidenced('R2')],
    })], fiveHardFilters());

    assert.equal(out.needs_human_review, true);
    assert.equal(out.classification, 'Baseline');
    assert.equal(out.overall_score, 69);
    assert.equal(out.confidence, 'low');
    assert.equal(out.hard_filter_coverage.forced_review, true);
});

test('an explicit failure still rejects regardless of how much else was proven', () => {
    const [out] = enforceHardFilters([baseResult({
        field_matches: [
            evidenced('R1'), evidenced('R2'), evidenced('R3'), evidenced('R4'),
            { rule_id: 'R5', match: 'fail', value_from_resume: 'No leadership experience listed' },
        ],
    })], fiveHardFilters());

    assert.equal(out.baseline_pass, false);
    assert.notEqual(out.classification, 'Reject');
    assert.equal(out.baseline_pass, false);
});

test('an array-valued quote satisfies a hard filter', () => {
    // value_from_resume may be an array, and compactQuote returns '' for one. Read
    // that way, a rule evidenced by two verified quotes would be reported as "passed
    // without an evidence quote" and the candidate sent to human review.
    const [out] = enforceHardFilters([baseResult({
        field_matches: [{
            rule_id: 'R1',
            match: 'pass',
            value_from_resume: [
                'Rewrote the matching logic in Java to handle partial settlement files',
                'Redesigned the schema in PostgreSQL for the exception queue',
            ],
        }],
    })], rubric());

    assert.notEqual(out.needs_human_review, true);
    assert.equal(
        (out.baseline_review_notes || []).some(n => /without an evidence quote/.test(n)),
        false,
        JSON.stringify(out.baseline_review_notes)
    );
});

test('an array of empty strings does NOT count as evidence', () => {
    const [out] = enforceHardFilters([baseResult({
        field_matches: [{ rule_id: 'R1', match: 'pass', value_from_resume: ['', '   '] }],
    })], rubric());

    assert.equal(out.needs_human_review, true);
    assert.ok(out.baseline_review_notes.some(n => /without an evidence quote/.test(n)));
});

// ── The interlock's own input must be re-checkable ───────────────────────────
// structurally_unprovable, inside hard_filter_coverage, is one of the two flags
// that veto auto-rejection. It has to be on every row, failed ones included, so a
// stored outcome can be re-checked against the rule that permitted it.

test('a rejected candidate still records what the hard filters covered', () => {
    const [out] = enforceHardFilters([baseResult({
        field_matches: [{ rule_id: 'R1', match: 'fail', value_from_resume: 'Only 1 year of experience' }],
    })], rubric());

    assert.equal(out.baseline_pass, false);
    assert.notEqual(out.classification, 'Reject');
    assert.ok(out.hard_filter_coverage,
        'a rejected candidate must still carry the coverage figures the auto-reject interlock reads');
    assert.equal(out.hard_filter_coverage.total, 1);
    assert.equal(out.hard_filter_coverage.structurally_unprovable, false);
});

test('a clean pass records coverage too, so every row is comparable', () => {
    const quote = 'Backend engineer for four years, owned the settlement service end to end.';
    const [out] = enforceHardFilters(
        [baseResult({ field_matches: [{ rule_id: 'R1', match: 'pass', value_from_resume: quote }] })],
        rubric(),
        { resumeText: quote }
    );

    assert.ok(out.hard_filter_coverage, 'every scored row must carry the same coverage shape');
    assert.equal(out.hard_filter_coverage.total, 1);
    assert.equal(out.hard_filter_coverage.forced_review, false);
});

// Nothing the gate writes for a recruiter to read says reject: a miss lowers the
// score, a person decides (docs/ATS_SCORING_STRATEGY.md).
test('no text the gate writes calls a candidate rejected', () => {
    const outs = [
        ...enforceHardFilters([baseResult({
            field_matches: [{ rule_id: 'R1', match: 'fail', value_from_resume: 'Only 1 year of experience' }],
        })], rubric()),
        ...enforceHardFilters([baseResult({
            classification: 'Reject', baseline_pass: false,
            field_matches: [{ rule_id: 'R1', match: 'pass', value_from_resume: 'Backend engineer 2018-2024, six years' }],
        })], rubric()),
    ];
    for (const out of outs) {
        const shown = [
            out.reasoning,
            ...(out.baseline_failures || []),
            ...(out.baseline_review_notes || []),
            ...(out.review_reasons || []).flatMap((r) => [r.detail, r.label]),
        ].join(' | ');
        assert.doesNotMatch(shown.replace(/Strong ownership signals\./g, ''), /reject/i, shown);
    }
});
