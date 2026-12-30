'use strict';

// Model-written prose must not state the resume's claimed years as fact beside the years
// computed from role dates. The guard is deterministic, pure and conservative: it rewrites a
// total-experience statement that is more than a year from the computed total, and leaves
// everything else (a role duration, a skill's years, the JD's own requirement, a figure already
// labelled as a claim) exactly as written.

const test = require('node:test');
const assert = require('node:assert/strict');

const { guardYearsClaims, guardYearsClaim, yearsFactsOf } = require('./yearsClaimGuard');

// [model text, computed total, stated claim, expected]
const dated = (total, stated) => ({ total, stated, source: 'role_dates' });

test('a narrative does not state the resume\'s claimed figure as fact', () => {
    // "Seven years" beside 9.2 computed, the resume claims 7.
    assert.equal(
        guardYearsClaim('Seven years in Python/Django backend, owning services end to end.', dated(9.2, 7)),
        'Resume states 7 years in Python/Django backend, owning services end to end.',
    );
    // "Four years total" beside 5.2, claim 4.
    assert.equal(
        guardYearsClaim('Four years total, all as an individual contributor.', dated(5.2, 4)),
        'Resume states 4 years total, all as an individual contributor.',
    );
    assert.equal(
        guardYearsClaim('Four years of backend roles with no on-call ownership.', dated(5.2, 4)),
        'Resume states 4 years of backend roles with no on-call ownership.',
    );
    // "Two years total" beside 3.4, claim 2.
    assert.equal(guardYearsClaim('Two years total, mostly internships.', dated(3.4, 2)), 'Resume states 2 years total, mostly internships.');
    // "Ten years" beside 12.2, claim 10.
    assert.equal(
        guardYearsClaim('Ten years of experience across three companies.', dated(12.2, 10)),
        'Resume states 10 years of experience across three companies.',
    );
});

test('a claim in the middle of a sentence becomes a parenthetical claim', () => {
    assert.equal(
        guardYearsClaim('A backend engineer with 10+ years of experience in payments.', dated(12.2, 10)),
        'A backend engineer with (resume states 10+ years) of experience in payments.',
    );
});

test('a figure within a year of the computed total is left alone', () => {
    const text = 'Five years of experience in backend services.';
    assert.equal(guardYearsClaim(text, dated(5.2, 5)), text);
    assert.equal(guardYearsClaim(text, dated(6, 5)), text);
    assert.equal(guardYearsClaim('Six years total in backend.', dated(5.2, 6)), 'Six years total in backend.');
});

test('a figure that is not the resume\'s own claim is replaced by the computed total', () => {
    // The model wrote a number the resume never stated (no claim recorded, or a different one).
    assert.equal(
        guardYearsClaim('Four years total, all as an individual contributor.', dated(5.2, null)),
        '5.2 years total, all as an individual contributor.',
    );
    assert.equal(
        guardYearsClaim('Four years total, all as an individual contributor.', dated(9.2, 7)),
        '9.2 years total, all as an individual contributor.',
    );
});

test('only a role-dates total is a yardstick: an unsourced or estimated figure changes nothing', () => {
    const text = 'Four years total, all as an individual contributor.';
    assert.equal(guardYearsClaim(text, { total: 5.2, stated: 4, source: null }), text);
    assert.equal(guardYearsClaim(text, { total: 5.2, stated: 4, source: 'model' }), text);
    assert.equal(guardYearsClaim(text, { total: 5.2, stated: 4, source: 'stated' }), text);
    assert.equal(guardYearsClaim(text, { total: null, stated: 4, source: 'role_dates' }), text);
    assert.equal(guardYearsClaim(text, null), text);
});

test('durations of one role, one skill or one place are not total-experience claims', () => {
    for (const text of [
        'Spent 3 years at Acme owning the ledger.',
        'Two years with Kafka in production.',
        'Led the team for 4 years before moving to platform.',
        'Over the last 2 years the scope grew each role.',
        'Built it in 6 years across two products at Acme.',
        'Tenure of 2 years at each of three companies.',
    ]) {
        assert.equal(guardYearsClaim(text, dated(9.2, 7)), text, text);
    }
});

test('a figure the text already labels as a claim, or the JD\'s own requirement, is left alone', () => {
    for (const text of [
        'The resume states 7 years but the dates show less.',
        'Stated 7 yrs vs ~0.8 dated.',
        'Claims 10 years of experience.',
        'Requirement not met: 7+ years of experience (4 years vs 7 required).',
        'Needs 7 years of experience for this role.',
        'Role asks for 5 years of experience.',
    ]) {
        assert.equal(guardYearsClaim(text, dated(5.2, 4)), text, text);
    }
});

test('running the guard twice changes nothing more', () => {
    const once = guardYearsClaim('Four years total, all as an individual contributor.', dated(5.2, 4));
    assert.equal(guardYearsClaim(once, dated(5.2, 4)), once);
    const mid = guardYearsClaim('An engineer with 10+ years of experience.', dated(12.2, 10));
    assert.equal(guardYearsClaim(mid, dated(12.2, 10)), mid);
});

test('ranges, ages and hyphenated adjectives are not read as claims', () => {
    for (const text of [
        'Worked 5-7 years in backend.',
        'Worked 5 to 7 years in backend.',
        'A 7-year veteran of backend work.',
        'She is 30 years old.',
    ]) {
        assert.equal(guardYearsClaim(text, dated(12.2, 10)), text, text);
    }
});

test('non-string and empty input pass through', () => {
    assert.equal(guardYearsClaim('', dated(5.2, 4)), '');
    assert.equal(guardYearsClaim(null, dated(5.2, 4)), null);
    assert.equal(guardYearsClaim(undefined, dated(5.2, 4)), undefined);
    assert.equal(guardYearsClaim(42, dated(5.2, 4)), 42);
});

test('guardYearsClaims reports what it changed', () => {
    const { text, rewrites } = guardYearsClaims('Four years total. Then ten years of experience elsewhere.', dated(5.2, 4));
    assert.match(text, /^Resume states 4 years total\./);
    assert.ok(rewrites.length >= 1);
    assert.equal(rewrites[0].claimed, 4);
    assert.equal(rewrites[0].computed, 5.2);
    assert.equal(guardYearsClaims('Nothing about years here.', dated(5.2, 4)).rewrites.length, 0);
});

test('yearsFactsOf reads the three experience figures from parsed facts, nothing else', () => {
    assert.deepEqual(
        yearsFactsOf({ total_experience_years: 5.2, stated_experience_years: 4, total_experience_source: 'role_dates', skills: ['x'] }),
        { total: 5.2, stated: 4, source: 'role_dates' },
    );
    assert.deepEqual(yearsFactsOf(null), { total: null, stated: null, source: null });
    assert.deepEqual(yearsFactsOf({ total_experience_source: 'weird' }), { total: null, stated: null, source: null });
});

// The card's "Worth knowing" line is built from the model's red-flag notes (recruiterSummary.riskNotes).
test('the recruiter card\'s Worth-knowing line states a claimed figure only as a claim beside the dated total', () => {
    const { buildRecruiterSummary } = require('./recruiterSummary');
    const s = buildRecruiterSummary({
        classification: 'Baseline', overall_score: 60, p0_score: 60, confidence: 'high', reasoning: 'r',
        field_matches: [],
        red_flags: [{ rule_id: 'RF1', note: 'Four years of backend roles with no on-call ownership.', evidence_quote: 'Backend Engineer 2021-2025', verification_level: 'exact' }],
    }, {
        candidateName: 'Jane Doe', rubricConfig: { rubric_dsl: { rules: [] } },
        facts: { total_experience_years: 5.2, stated_experience_years: 4, total_experience_source: 'role_dates' },
    });
    const worth = s.keyPoints.find((k) => /^Worth knowing/.test(k));
    assert.ok(worth, JSON.stringify(s.keyPoints));
    assert.match(worth, /Resume states 4 years of backend roles/);
    assert.ok(!/Four years/.test(worth));
});
