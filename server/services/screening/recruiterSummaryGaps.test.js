const test = require('node:test');
const assert = require('node:assert/strict');
const { buildRecruiterSummary } = require('./recruiterSummary');
const { enrichTimeline } = require('../ingestion/timeline');

// An "N-month gap" is printed only when a month the resume states backs both ends, and a gap between two
// education entries is never printed (year-only dates, such as a B.A. in 2019 and a bootcamp in 2020, would
// otherwise read as a "12-month gap").
const NOW = new Date(Date.UTC(2026, 8, 30));
const result = () => ({
    classification: 'Baseline',
    overall_score: 58,
    p0_score: 40,
    confidence: 'medium',
    field_matches: [],
    evidence_items: [],
    score_metrics: { coverage: 0.9, cap_reason: 'score_below_threshold', thresholds: { p0_threshold: 72 }, per_rule: [] },
    red_flags: [],
    strengths: [],
});
const line5Of = (facts) => buildRecruiterSummary(result(), { candidateName: 'Priya Menon', rubricConfig: {}, facts }).keyPoints[4];

test('year-only education dates before the first job (B.A. 2019, bootcamp 2020, first job Aug 2020) print no gap at all', () => {
    const facts = enrichTimeline({
        work_experience: [{ company: 'Acme', role: 'Engineer', start_date: '2020-08', end_date: 'present' }],
        education: [
            { degree: 'B.A.', institution: 'State University', end_year: 2019 },
            { degree: 'University of Texas Coding Bootcamp', institution: 'UT', end_year: 2020 },
        ],
    }, { now: NOW });
    assert.equal(facts.education_gap_months[0].gap_months, 12, 'the JSON keeps the number');
    assert.doesNotMatch(line5Of(facts), /gap/i);
});

test('an education gap is never printed, even one stored before the precision flag existed', () => {
    const facts = { education_gap_months: [{ after: 'B.Sc', before: 'M.Sc', gap_months: 36 }] };
    assert.doesNotMatch(line5Of(facts), /-month gap/);
});

test('two roles dated Aug 2019 and Jun 2020 print "10-month gap"', () => {
    const facts = enrichTimeline({
        work_experience: [
            { company: 'A', role: 'Dev', start_date: '2017-03', end_date: '2019-08' },
            { company: 'B', role: 'Dev', start_date: '2020-06', end_date: 'present' },
        ],
    }, { now: NOW });
    assert.match(line5Of(facts), /10-month gap between Dev @ A and Dev @ B\./);
});

test('a career gap with a year-only end prints nothing, though the timeline JSON keeps it', () => {
    const facts = enrichTimeline({
        work_experience: [
            { company: 'A', role: 'Dev', start_date: '2018-01', end_date: '2020-01' },
            { company: 'B', role: 'Dev', start_date: '2021-01', end_date: '2023-01' },
        ],
    }, { now: NOW });
    assert.equal(facts.career_gaps_months.length, 1);
    assert.doesNotMatch(line5Of(facts), /-month gap/);
});
