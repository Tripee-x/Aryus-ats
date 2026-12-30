const test = require('node:test');
const assert = require('node:assert/strict');
const { headlineScore } = require('./headlineScore');

// Every screen that shows a candidate's headline score reads the raw P0 score,
// its band and the rubric's threshold from ONE place, so no two surfaces can
// disagree about what "band" or "threshold" means.
test('a score row gives its raw P0 score, its band and the rubric threshold', () => {
    const h = headlineScore({
        p0Score: 68, overallScore: 61, classification: 'Baseline',
        scoreMetricsJson: { thresholds: { p0_threshold: 75, min_coverage: 0.6 } },
    });
    assert.deepEqual(h, { p0Score: 68, band: 'Baseline', bandLabel: 'Partial match', p0Threshold: 75 });
});

test('the banded overallScore is never used as the P0 score', () => {
    const h = headlineScore({ p0Score: null, overallScore: 61, classification: 'Baseline' });
    assert.equal(h.p0Score, null);
});

test('missing fields read as null, not a crash or a guess', () => {
    assert.deepEqual(headlineScore({}), { p0Score: null, band: null, bandLabel: null, p0Threshold: null });
    assert.deepEqual(headlineScore(null), { p0Score: null, band: null, bandLabel: null, p0Threshold: null });
    assert.deepEqual(
        headlineScore({ p0Score: 80, classification: 'P0', scoreMetricsJson: { thresholds: {} } }),
        { p0Score: 80, band: 'P0', bandLabel: 'Strong match', p0Threshold: null },
    );
    // Number(null) is 0: a null threshold must not read as "needs 0".
    assert.equal(headlineScore({ p0Score: 80, scoreMetricsJson: { thresholds: { p0_threshold: null } } }).p0Threshold, null);
});

// The ATS recommends and a person decides. `band` stays the stored enum for
// filters and old rows; what a screen prints is `bandLabel`, and no label says
// Reject.
test('a legacy stored Reject row is labelled Low match, never Reject', () => {
    const h = headlineScore({ p0Score: 2, overallScore: 2, classification: 'Reject' });
    assert.equal(h.band, 'Reject', 'the stored code is unchanged');
    assert.equal(h.bandLabel, 'Low match');
    assert.equal(h.p0Score, 2);
});

test('no band label says Reject, and P0 is never an outcome label', () => {
    const { BAND_LABELS, bandLabelOf } = require('./headlineScore');
    for (const label of Object.values(BAND_LABELS)) {
        assert.doesNotMatch(label, /reject/i);
        assert.doesNotMatch(label, /\bP0\b/);
    }
    assert.equal(bandLabelOf('P0'), 'Strong match');
    assert.equal(bandLabelOf('Baseline'), 'Partial match');
    assert.equal(bandLabelOf('Reject'), 'Low match');
    assert.equal(bandLabelOf('something else'), null);
});
