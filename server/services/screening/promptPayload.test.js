const test = require('node:test');
const assert = require('node:assert/strict');

const {
    promptJson, slimRubricForScorer, yearsBriefOf, yearsLinesForLens, REMOVED_RULE_KEYS,
} = require('./promptPayload');

test('promptJson is compact JSON with the same value, and reads undefined as null', () => {
    const value = { a: [1, { b: 'x y' }], c: null };
    assert.equal(promptJson(value), '{"a":[1,{"b":"x y"}],"c":null}');
    assert.deepEqual(JSON.parse(promptJson(value)), value);
    assert.equal(promptJson(undefined), 'null');
    assert.ok(!promptJson({ k: { n: [1, 2] } }).includes('\n'));
});

const RULE = {
    label: 'Owned a service', rule_id: 'P1', signal: 'work_experience shows X. PARTIAL if: Y. FAILS if: Z.', weight: 40,
    resume_field: ['work_experience'], source: 'model', status: 'active', _agreement: 1, provenance: { created_from: 'p0_weight' },
    jd_quote: 'owned a service', evaluator: 'llm', predicate: null, hard_filter_votes: { of: 3, for: 0 },
};

test('the scorer\'s rubric keeps ids, text, fields, weights and flags, and drops the compiler\'s bookkeeping', () => {
    const slim = slimRubricForScorer({
        p0_weights: [RULE],
        baseline_checks: [{ ...RULE, check: 'c', reject_if_missing: true, rule_id: 'B1' }],
        red_flag_checks: [{ label: 'l', rule_id: 'F1', check: 'x', resume_field: 'work_experience', score_penalty: 5, deprioritize_if_present: true, provenance: {} }],
    });
    assert.deepEqual(slim.p0_weights[0], {
        label: 'Owned a service', rule_id: 'P1', signal: RULE.signal, weight: 40, resume_field: ['work_experience'],
    });
    assert.equal(slim.baseline_checks[0].reject_if_missing, true);
    assert.equal(slim.baseline_checks[0].check, 'c');
    assert.deepEqual(slim.red_flag_checks[0], {
        label: 'l', rule_id: 'F1', check: 'x', resume_field: 'work_experience', score_penalty: 5, deprioritize_if_present: true,
    });
    for (const key of REMOVED_RULE_KEYS) assert.ok(!(key in slim.p0_weights[0]), key);
});

test('an unknown key is kept, so a field a later change adds still reaches the model', () => {
    const slim = slimRubricForScorer({ p0_weights: [{ ...RULE, weight_justification: 'why' }], note: 'top-level stays' });
    assert.equal(slim.p0_weights[0].weight_justification, 'why');
    assert.equal(slim.note, 'top-level stays');
});

test('slimming does not mutate its input and never throws on junk', () => {
    const input = { p0_weights: [RULE] };
    const copy = JSON.parse(JSON.stringify(input));
    slimRubricForScorer(input);
    assert.deepEqual(input, copy);
    for (const junk of [null, undefined, 3, 'x', [], { p0_weights: 'no' }, { p0_weights: [null, 3] }]) {
        assert.doesNotThrow(() => slimRubricForScorer(junk));
    }
    assert.equal(slimRubricForScorer(null), null);
});

test('the years brief is the computed figure with its source, and the resume\'s claim labelled as a claim', () => {
    assert.deepEqual(
        yearsBriefOf({ total_experience_years: 9.24, total_experience_source: 'role_dates', stated_experience_years: 7 }),
        { computed: 9.2, from: 'role dates', resume_claims: 7 },
    );
    assert.deepEqual(
        yearsBriefOf({ total_experience_years: 4, total_experience_source: 'stated', stated_experience_years: 4 }),
        // A stated total is a claim, never "computed".
        { computed: null, from: null, resume_claims: 4 },
    );
    assert.equal(yearsBriefOf({ total_experience_years: 3.4 }), null);
    assert.deepEqual(yearsBriefOf({ stated_experience_years: 6 }), { computed: null, from: null, resume_claims: 6 });
});

test('no years figure means no brief, and junk never throws', () => {
    for (const facts of [{}, null, undefined, 'x', { total_experience_years: null }, { total_experience_years: '' }, { total_experience_years: 'lots' }]) {
        assert.equal(yearsBriefOf(facts), null);
    }
    assert.equal(yearsLinesForLens(null), '');
});

test('the lens lines name the computed figure and mark the claim as one', () => {
    assert.equal(
        yearsLinesForLens({ computed: 9.2, from: 'role dates', resume_claims: 7 }),
        'computed_experience_years: 9.2 (role dates)\nresume_states_years: 7 (a claim, not a measurement)',
    );
    // A figure with no provenance is not a measurement: it is not called computed.
    assert.equal(yearsLinesForLens({ computed: 5, from: null, resume_claims: null }), '');
});
