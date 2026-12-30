const test = require('node:test');
const assert = require('node:assert/strict');
const { buildAdvancedAtsBreakdown } = require('./advancedAtsDisplay');

// Only a gap that a stated month backs at both ends is printed on the risk card, and an
// education-to-education gap never is: with only years given, "12 month gap" between a degree
// and a bootcamp would be invented.
const score = () => ({
    id: 'score-1', p0Score: 40,
    summaryJson: { reason: 'r', whyStrong: [], whyCautious: [], redFlags: [], mustHaves: [], keyPoints: [] },
    resumeQualityJson: { ambiguities: [] },
    lensJson: null,
});

test('a year-only education gap and a year-only career gap are not on the risk card', () => {
    const b = buildAdvancedAtsBreakdown(score(), [], {
        career_gaps_months: [{ after_role: 'A', before_role: 'B', gap_months: 12, month_precise: false }],
        education_gap_months: [{ after: 'B.A', before: 'UT Coding Bootcamp', gap_months: 12, month_precise: false }],
    });
    assert.deepEqual(b.hr.timeline.careerGaps, []);
    assert.deepEqual(b.hr.timeline.educationGaps, []);
    assert.doesNotMatch(JSON.stringify(b.hr), /12[- ]month gap/);
});

test('a month-precise career gap is still printed', () => {
    const b = buildAdvancedAtsBreakdown(score(), [], {
        career_gaps_months: [{ after_role: 'A', before_role: 'B', gap_months: 10, month_precise: true }],
    });
    assert.deepEqual(b.hr.timeline.careerGaps, ['10-month gap between A and B']);
});
