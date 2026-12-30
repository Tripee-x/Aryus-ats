const test = require('node:test');
const assert = require('node:assert/strict');
const { enrichTimeline } = require('./timeline');

const NOW = new Date(Date.UTC(2026, 8, 30));

// Two YEAR-ONLY education dates (a degree in 2019, a bootcamp in 2020) are both placed in June by
// convention, so the "12-month gap" between them is an invented number. The gap stays in the JSON
// (recruiters' tools and the rubric read it), but each entry says whether a month backs both ends, and
// a note records the ambiguity, so the summary can print only what the resume states.
test('an education gap between year-only dates is flagged year-granular and noted', () => {
    const out = enrichTimeline({
        work_experience: [{ company: 'Acme', role: 'Engineer', start_date: '2020-08', end_date: 'present' }],
        education: [
            { degree: 'B.A.', institution: 'State University', end_year: 2019 },
            { degree: 'University of Texas Coding Bootcamp', institution: 'UT', end_year: 2020 },
        ],
    }, { now: NOW });
    assert.equal(out.education_gap_months.length, 1);
    assert.equal(out.education_gap_months[0].gap_months, 12);
    assert.equal(out.education_gap_months[0].month_precise, false);
    assert.ok(out.timeline_ambiguities.some((a) => /education/i.test(a) && /year/i.test(a)), out.timeline_ambiguities.join(' | '));
});

test('a career gap between two roles dated to the month is marked month-precise', () => {
    const out = enrichTimeline({
        work_experience: [
            { company: 'A', role: 'Dev', start_date: '2017-03', end_date: '2019-08' },
            { company: 'B', role: 'Dev', start_date: '2020-06', end_date: 'present' },
        ],
    }, { now: NOW });
    assert.equal(out.career_gaps_months.length, 1);
    assert.equal(out.career_gaps_months[0].gap_months, 10);
    assert.equal(out.career_gaps_months[0].month_precise, true);
});

test('a career gap with a year-only end is marked imprecise: the parser fills a bare year as YYYY-01', () => {
    // "2018 - 2020" then "2021 - 2023" parse to 2018-01..2020-01 and 2021-01..2023-01: a 12-month "gap" no
    // resume states. A -01 token cannot be told from a bare year, so it is never treated as a stated month.
    const out = enrichTimeline({
        work_experience: [
            { company: 'A', role: 'Dev', start_date: '2018-01', end_date: '2020-01' },
            { company: 'B', role: 'Dev', start_date: '2021-01', end_date: '2023-01' },
        ],
    }, { now: NOW });
    assert.equal(out.career_gaps_months[0].gap_months, 12);
    assert.equal(out.career_gaps_months[0].month_precise, false);
    assert.ok(out.timeline_ambiguities.some((a) => /gap/i.test(a) && /year/i.test(a)), out.timeline_ambiguities.join(' | '));
});

test('enrichment stays idempotent with the new flag and note', () => {
    const input = {
        work_experience: [
            { company: 'A', role: 'Dev', start_date: '2018-01', end_date: '2020-01' },
            { company: 'B', role: 'Dev', start_date: '2021-01', end_date: '2023-01' },
        ],
        education: [{ degree: 'B.A.', end_year: 2015 }, { degree: 'Bootcamp', end_year: 2017 }],
    };
    const once = enrichTimeline(input, { now: NOW });
    const twice = enrichTimeline(once, { now: NOW });
    assert.deepEqual(twice, once);
});
