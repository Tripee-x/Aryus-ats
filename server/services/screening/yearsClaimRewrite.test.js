const test = require('node:test');
const assert = require('node:assert/strict');

const { guardYearsClaims, guardYearsInResult, claimContext } = require('./yearsClaimRewrite');

// Narratives that repeat the resume's own claim beside a different dated figure.
const AUDIT = {
    sneha: { claimed: 7, computed: 9.2, text: 'Seven years in Python/Django backend, with two years leading a payments team.' },
    ananya: { claimed: 4, computed: 5.2, text: 'Four years total, all as an individual contributor.' },
    karan: { claimed: 2, computed: 3.4, text: 'Two years total, and the current role at Webquill is client websites.' },
    vikram: { claimed: 10, computed: 12.2, text: 'Ten years in telecom and banking.' },
};

test('the claimed figure repeated as fact is replaced by the dated one', () => {
    assert.equal(guardYearsClaims(AUDIT.sneha.text, AUDIT.sneha).text, '9.2 years in Python/Django backend, with two years leading a payments team.');
    assert.equal(guardYearsClaims(AUDIT.ananya.text, AUDIT.ananya).text, '5.2 years total, all as an individual contributor.');
    assert.equal(guardYearsClaims(AUDIT.karan.text, AUDIT.karan).text, '3.4 years total, and the current role at Webquill is client websites.');
    assert.equal(guardYearsClaims(AUDIT.vikram.text, AUDIT.vikram).text, '12.2 years in telecom and banking.');
    assert.equal(guardYearsClaims(AUDIT.ananya.text, AUDIT.ananya).replaced, 1);
});

test('digits, a plus sign and "of experience" wording are handled', () => {
    const out = guardYearsClaims('The resume shows 8+ years of backend roles and 4 yrs experience.', { claimed: 8, computed: 5.1 });
    assert.equal(out.text, 'The resume shows 5.1 years of backend roles and 4 yrs experience.');
    assert.equal(out.replaced, 1, 'only the figure that equals the claim is touched');
});

test('a figure that is not the claim is left alone: a role\'s own tenure is a real number', () => {
    const t = 'Two years leading a payments team.';
    assert.deepEqual(guardYearsClaims(t, AUDIT.sneha), { text: t, replaced: 0 });
});

test('a duration attached to a role, an employer or an age is left alone even when it equals the claim', () => {
    for (const t of ['Four years at Acme Payments.', 'Four years with the same team.', 'Four years as a lead.', 'about four years ago', 'Four years old system']) {
        assert.equal(guardYearsClaims(t, AUDIT.ananya).replaced, 0, t);
    }
});

test('no rewrite when the claim and the dates agree within a year, or when either is unknown', () => {
    assert.equal(guardYearsClaims('Seven years of backend work.', { claimed: 7, computed: 7.8 }).replaced, 0);
    assert.equal(guardYearsClaims('Seven years of backend work.', { claimed: 7, computed: null }).replaced, 0);
    assert.equal(guardYearsClaims('Seven years of backend work.', { claimed: null, computed: 9.2 }).replaced, 0);
    assert.equal(guardYearsClaims('', AUDIT.sneha).replaced, 0);
    assert.equal(guardYearsClaims(undefined, AUDIT.sneha).replaced, 0);
});

test('claimContext reads the claim and the computed total off the facts, and only trusts dated totals', () => {
    assert.deepEqual(claimContext({ stated_experience_years: 4, total_experience_years: 5.2, total_experience_source: 'role_dates' }), { claimed: 4, computed: 5.2 });
    assert.equal(claimContext({ stated_experience_years: 4, total_experience_years: 4, total_experience_source: 'stated' }), null);
    assert.equal(claimContext({ total_experience_years: 5.2, total_experience_source: 'role_dates' }), null);
    assert.equal(claimContext(null), null);
});

test('guardYearsInResult rewrites the generated narrative in place and leaves resume quotes verbatim', () => {
    const result = {
        reasoning: 'Four years total, no ownership.',
        field_matches: [{ rule_id: 'R1', note: 'Only four years of backend roles.', value_from_resume: 'Four years of backend roles' }],
        red_flags: [{ rule_id: 'RF4', note: 'Four years of backend roles with no on-call.', evidence_quote: 'Four years of backend roles' }],
        strengths: [{ claim: 'Four years of steady delivery.', evidence_quote: 'Four years of steady delivery' }],
        lens_json: { ownership_arc: 'Four years total, all as an individual contributor.', file_name: 'four years.pdf' },
    };
    const facts = { stated_experience_years: 4, total_experience_years: 5.2, total_experience_source: 'role_dates' };
    const n = guardYearsInResult(result, facts);
    assert.equal(n, 5);
    assert.equal(result.reasoning, '5.2 years total, no ownership.');
    assert.equal(result.field_matches[0].note, 'Only 5.2 years of backend roles.');
    assert.equal(result.field_matches[0].value_from_resume, 'Four years of backend roles');
    assert.equal(result.red_flags[0].note, '5.2 years of backend roles with no on-call.');
    assert.equal(result.red_flags[0].evidence_quote, 'Four years of backend roles');
    assert.equal(result.strengths[0].claim, '5.2 years of steady delivery.');
    assert.equal(result.strengths[0].evidence_quote, 'Four years of steady delivery');
    assert.equal(result.lens_json.ownership_arc, '5.2 years total, all as an individual contributor.');
    assert.equal(result.lens_json.file_name, 'four years.pdf');
});

test('guardYearsInResult is a no-op without a discrepancy or a result', () => {
    const result = { reasoning: 'Four years total.' };
    assert.equal(guardYearsInResult(result, { stated_experience_years: 4, total_experience_years: 4.4, total_experience_source: 'role_dates' }), 0);
    assert.equal(result.reasoning, 'Four years total.');
    assert.equal(guardYearsInResult(null, {}), 0);
});
