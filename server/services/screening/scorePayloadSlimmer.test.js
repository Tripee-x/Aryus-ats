const test = require('node:test');
const assert = require('node:assert/strict');
const { rehydrateFieldMatches } = require('./scorePayloadSlimmer');

const rubric = {
    rubric_dsl: {
        rules: [
            { rule_id: 'R1', type: 'baseline', hard_filter: true, description: 'Four years owning production backend services' },
            { rule_id: 'P1', type: 'p0', weight: 100, description: 'Personally reduced reconciliation breaks' },
        ],
    },
};

test('criteria_checked is filled in from the rubric, not the model', () => {
    const out = rehydrateFieldMatches({ field_matches: [{ rule_id: 'R1', match: 'pass' }] }, rubric);
    assert.equal(out.field_matches[0].criteria_checked, 'Four years owning production backend services');
});

test('a model-supplied criteria_checked is not overwritten', () => {
    // Backward compatibility: an older model response that still sends the field
    // must keep working unchanged.
    const out = rehydrateFieldMatches(
        { field_matches: [{ rule_id: 'R1', criteria_checked: 'model text', match: 'pass' }] },
        rubric
    );
    assert.equal(out.field_matches[0].criteria_checked, 'model text');
});

// The prompt's own JSON schema example shows `"criteria_checked": ""`, so an
// empty string is a plausible real model output, not an edge case. It — and
// null/undefined — are treated as ABSENT and filled from the rubric, because
// the field is display-only and rubric text is more useful than blank. This is
// a deliberate policy, not a truthiness accident: see the file header.
test('criteria_checked: "" (empty string) is treated as absent and filled from the rubric', () => {
    const out = rehydrateFieldMatches(
        { field_matches: [{ rule_id: 'R1', criteria_checked: '', match: 'pass' }] },
        rubric
    );
    assert.equal(out.field_matches[0].criteria_checked, 'Four years owning production backend services');
});

test('criteria_checked: null is treated as absent and filled from the rubric', () => {
    const out = rehydrateFieldMatches(
        { field_matches: [{ rule_id: 'R1', criteria_checked: null, match: 'pass' }] },
        rubric
    );
    assert.equal(out.field_matches[0].criteria_checked, 'Four years owning production backend services');
});

test('criteria_checked: undefined is treated as absent and filled from the rubric', () => {
    const out = rehydrateFieldMatches(
        { field_matches: [{ rule_id: 'R1', criteria_checked: undefined, match: 'pass' }] },
        rubric
    );
    assert.equal(out.field_matches[0].criteria_checked, 'Four years owning production backend services');
});

test('an unknown rule_id yields an empty string, never undefined', () => {
    const out = rehydrateFieldMatches({ field_matches: [{ rule_id: 'NOPE', match: 'pass' }] }, rubric);
    assert.equal(out.field_matches[0].criteria_checked, '');
});

test('the input object is never mutated', () => {
    const input = { field_matches: [{ rule_id: 'R1', match: 'pass' }] };
    rehydrateFieldMatches(input, rubric);
    assert.equal(input.field_matches[0].criteria_checked, undefined);
});

test('never throws on malformed input', () => {
    for (const bad of [null, undefined, {}, { field_matches: null }, { field_matches: [null, 42] }]) {
        assert.doesNotThrow(() => rehydrateFieldMatches(bad, rubric));
    }
    assert.doesNotThrow(() => rehydrateFieldMatches({ field_matches: [{ rule_id: 'R1' }] }, null));
});
