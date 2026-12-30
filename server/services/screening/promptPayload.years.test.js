// The scorer's "years" layer says "computed" only for a total measured from role dates. A total the resume states about
// itself (source 'stated') or one the parsing model estimated (source 'model') is a claim, and rule 6 of the scorer
// prompt tells the model to use "computed" as fact in every note, so a claim must not carry that label.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { yearsBriefOf, yearsLinesForLens } = require('./promptPayload');

test('a total from role dates is the computed figure, with the resume claim kept beside it', () => {
    assert.deepEqual(
        yearsBriefOf({ total_experience_years: 9.24, total_experience_source: 'role_dates', stated_experience_years: 7 }),
        { computed: 9.2, from: 'role dates', resume_claims: 7 },
    );
});

test('a stated total is never "computed": it is sent as the resume claim alone', () => {
    const brief = yearsBriefOf({ total_experience_years: 10, total_experience_source: 'stated' });
    assert.equal(brief.computed, null);
    assert.equal(brief.from, null);
    assert.equal(brief.resume_claims, 10);
});

test('a stated total keeps its own stated figure as the claim when the facts carry one', () => {
    const brief = yearsBriefOf({ total_experience_years: 4, total_experience_source: 'stated', stated_experience_years: 4 });
    assert.deepEqual(brief, { computed: null, from: null, resume_claims: 4 });
});

test('a model-estimated total is not computed either', () => {
    const brief = yearsBriefOf({ total_experience_years: 6.5, total_experience_source: 'model', stated_experience_years: 8 });
    assert.deepEqual(brief, { computed: null, from: null, resume_claims: 8 });
});

test('a total with no provenance and no claim adds nothing', () => {
    assert.equal(yearsBriefOf({ total_experience_years: 3.4 }), null);
});

test('only a claim: still sent, as a claim', () => {
    assert.deepEqual(yearsBriefOf({ stated_experience_years: 6 }), { computed: null, from: null, resume_claims: 6 });
});

test('the lens lines are unchanged for a stated total: the claim line only', () => {
    const facts = { total_experience_years: 7, total_experience_source: 'stated' };
    assert.equal(yearsLinesForLens(yearsBriefOf(facts), facts), 'resume_states_years: 7 (a claim, not a measurement)');
});
