// The experience and overlap findings carry the evidence a recruiter needs in structured fields beside the
// message, set a review reason, and cost nothing: a finding is never a penalty, a rejection or a status change.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { scanExperienceConsistency, scanTimelineFindings, scanIntegrity } = require('./integrityScanner');
const { REVIEW_REASON, KNOWN_CODES, REVIEW_REASON_LABELS } = require('./reviewReasons');
const { computeScore } = require('./scoreModel');

const NOW_FREE = (years) => ({ start: '2018-01', end: `${2018 + years}-01` });

const overstated = () => ({
    stated_experience_years: 9,
    work_experience: [
        { company: 'Alpha Labs', role: 'Software Engineer', start_date: '2018-01', end_date: '2020-01' },
        { company: 'Beta Systems', role: 'Senior Engineer', start_date: '2020-02', end_date: '2022-02' },
    ],
});

const RESUME = 'Priya Nair\nSummary\nBackend engineer with 9+ years of experience building payment systems.\nExperience\nAlpha Labs, Software Engineer, 2018 - 2020';

test('an overstated claim carries the resume\'s own phrase, both figures, the gap and the dated roles', () => {
    const [f] = scanExperienceConsistency(overstated(), { resumeText: RESUME });
    assert.equal(f.type, 'experience_inconsistent');
    assert.equal(f.direction, 'overstated');
    assert.equal(f.claimed_years, 9);
    assert.equal(f.dated_years, 4);
    assert.equal(f.years_difference, 5);
    assert.match(f.stated_phrase, /9\+ years of experience/);
    assert.ok(RESUME.includes(f.stated_phrase), 'the phrase is verbatim from the resume');
    assert.deepEqual(f.dated_roles, [
        { company: 'Alpha Labs', title: 'Software Engineer', start_date: '2018-01', end_date: '2020-01' },
        { company: 'Beta Systems', title: 'Senior Engineer', start_date: '2020-02', end_date: '2022-02' },
    ]);
    assert.equal(f.needs_verification, true);
    assert.equal(f.review_reason, REVIEW_REASON.EXPERIENCE_NEEDS_VERIFICATION);
    assert.match(f.message, /9 years.*4\.0 years/, 'the message is unchanged');
});

test('no resume text means no phrase, never an invented one', () => {
    const [f] = scanExperienceConsistency(overstated());
    assert.equal(f.stated_phrase, null);
    assert.equal(f.claimed_years, 9);
});

test('the phrase never anchors on a longer number that merely ends in the figure', () => {
    const [f] = scanExperienceConsistency(overstated(), { resumeText: 'Led 19 years of change at a bank.' });
    assert.equal(f.stated_phrase, null, '19 years is not 9 years');
});

test('an understatement also carries the evidence, with its own (low) severity', () => {
    const [f] = scanExperienceConsistency({
        stated_experience_years: 2,
        work_experience: [{ company: 'A', role: 'Engineer', start_date: '2012-01', end_date: '2020-01' }],
    }, { resumeText: '2 years of experience' });
    assert.equal(f.direction, 'understated');
    assert.equal(f.severity, 'low');
    assert.equal(f.years_difference, -6);
    assert.equal(f.review_reason, REVIEW_REASON.EXPERIENCE_NEEDS_VERIFICATION);
});

test('overlapping full-time roles carry both roles with their dates and the overlap itself', () => {
    const findings = scanTimelineFindings({
        work_experience: [
            { company: 'Alpha Labs', role: 'Backend Engineer', start_date: '2019-01', end_date: '2022-01' },
            { company: 'Beta Systems', role: 'Backend Engineer', start_date: '2019-01', end_date: '2022-01' },
        ],
    });
    const f = findings.find((x) => x.type === 'overlapping_full_time_roles');
    assert.ok(f);
    assert.deepEqual(f.role_a, { company: 'Alpha Labs', title: 'Backend Engineer', start_date: '2019-01', end_date: '2022-01' });
    assert.deepEqual(f.role_b, { company: 'Beta Systems', title: 'Backend Engineer', start_date: '2019-01', end_date: '2022-01' });
    assert.equal(f.overlap_months, 36);
    assert.equal(f.overlap_from, '2019-01');
    assert.equal(f.overlap_to, '2022-01');
    assert.equal(f.needs_verification, true);
    assert.equal(f.review_reason, REVIEW_REASON.EXPERIENCE_NEEDS_VERIFICATION);
});

test('a partial overlap names exactly the shared months', () => {
    const f = scanTimelineFindings({
        work_experience: [
            { company: 'A', role: 'Engineer', start_date: '2019-01', end_date: '2020-10' },
            { company: 'B', role: 'Engineer', start_date: '2020-03', end_date: '2022-01' },
        ],
    }).find((x) => x.type === 'overlapping_full_time_roles');
    assert.equal(f.overlap_from, '2020-03');
    assert.equal(f.overlap_to, '2020-10');
    assert.equal(f.overlap_months, 7);
});

test('scanIntegrity returns one reason record per verification finding; it forces review only as the finding\'s severity does', () => {
    const out = scanIntegrity({ resumeText: RESUME, structured: overstated() });
    assert.equal(out.reviewReasons.length, 1);
    assert.equal(out.reviewReasons[0].code, 'experience_needs_verification');
    assert.equal(out.reviewReasons[0].forces_review, true, 'a medium finding already routes to a person');
    assert.equal(out.needsReview, true);

    const low = scanIntegrity({
        resumeText: '2 years of experience',
        structured: { stated_experience_years: 2, work_experience: [{ company: 'A', role: 'Engineer', start_date: '2012-01', end_date: '2020-01' }] },
    });
    assert.equal(low.reviewReasons[0].forces_review, false);
    assert.equal(low.needsReview, false, 'unchanged: a low finding never forced a review');

    assert.deepEqual(scanIntegrity({ resumeText: 'Plain resume.', structured: { work_experience: [] } }).reviewReasons, []);
});

test('the reason code is known and labelled', () => {
    assert.ok(KNOWN_CODES.has(REVIEW_REASON.EXPERIENCE_NEEDS_VERIFICATION));
    assert.ok(REVIEW_REASON_LABELS[REVIEW_REASON.EXPERIENCE_NEEDS_VERIFICATION]);
});

test('a finding costs nothing: no penalty field on it, and the score does not read the integrity findings', () => {
    const out = scanIntegrity({ resumeText: RESUME, structured: overstated() });
    for (const f of out.findings) {
        assert.equal(f.score_penalty, undefined);
        assert.equal(f.penalty, undefined);
        assert.equal(f.reject, undefined);
        assert.equal(f.status, undefined);
    }
    const rubricConfig = { rubric_dsl: { rules: [{ rule_id: 'P1', type: 'p0', weight: 100, description: 'Owned a service' }] } };
    const result = { field_matches: [{ rule_id: 'P1', match: 'pass' }] };
    const evidenceItems = [{ rule_id: 'P1', verdict: 'pass', quote_verified: true, verification_level: 'exact' }];
    const none = computeScore({ result, rubricConfig, evidenceItems, quality: { blocking: [] }, integrityFlags: 0, redFlags: [] });
    const flagged = computeScore({ result, rubricConfig, evidenceItems, quality: { blocking: [] }, integrityFlags: out.findings.length, redFlags: [] });
    assert.equal(flagged.overallScore, none.overallScore, 'integrity findings never move the number');
    assert.equal(flagged.redFlagPenalty, 0);
    assert.equal(flagged.classification, none.classification, 'and never change the classification');
});

test('the fixture helper is sane', () => { assert.deepEqual(NOW_FREE(2), { start: '2018-01', end: '2020-01' }); });
