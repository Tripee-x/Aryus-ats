const test = require('node:test');
const assert = require('node:assert/strict');
const { headlineScore, bandLabelOf, LOW_MATCH_FRACTION } = require('./headlineScore');

// A Baseline row whose headline is below 0.4 x the strong-match bar reads "Low match": 0 / 100
// beside a bar of 72 is not a "Partial match". Defined once, here; the client mirror in
// atsDisplay.js is pinned by bandLabels.test.js.
test('the low-match line is 0.4 of the strong-match bar', () => {
    assert.equal(LOW_MATCH_FRACTION, 0.4);
});

test('a Baseline row below 0.4 x the bar reads "Low match"; at or above it stays "Partial match"', () => {
    assert.equal(bandLabelOf('Baseline', 0, 72), 'Low match');
    assert.equal(bandLabelOf('Baseline', 28, 72), 'Low match', '28 < 28.8');
    assert.equal(bandLabelOf('Baseline', 29, 72), 'Partial match', '29 >= 28.8');
    assert.equal(bandLabelOf('Baseline', 40, 72), 'Partial match', '40 >= 28.8');
    assert.equal(bandLabelOf('Baseline', 30, 75), 'Partial match', '30 == 0.4 x 75 exactly: not below the line');
    assert.equal(bandLabelOf('Baseline', 29.9, 75), 'Low match');
});

test('P0 stays Strong match and a legacy Reject stays Low match, whatever the numbers', () => {
    assert.equal(bandLabelOf('P0', 0, 72), 'Strong match');
    assert.equal(bandLabelOf('P0', 80, 72), 'Strong match');
    assert.equal(bandLabelOf('Reject', 2, 75), 'Low match');
    assert.equal(bandLabelOf('Reject', 90, 75), 'Low match');
});

test('without a score or a bar the label is the classification\'s alone (no guess)', () => {
    assert.equal(bandLabelOf('Baseline'), 'Partial match');
    assert.equal(bandLabelOf('Baseline', null, 72), 'Partial match');
    assert.equal(bandLabelOf('Baseline', 0, null), 'Partial match');
    assert.equal(bandLabelOf('Baseline', 0, 0), 'Partial match', 'a bar of 0 is not a bar');
    assert.equal(bandLabelOf('Baseline', undefined, undefined), 'Partial match');
    assert.equal(bandLabelOf('nonsense', 0, 72), null);
    assert.equal(bandLabelOf(null, 0, 72), null);
});

test('headlineScore hands the score and the stored bar to the label', () => {
    const marcus = headlineScore({ p0Score: 0, classification: 'Baseline', scoreMetricsJson: { thresholds: { p0_threshold: 72 } } });
    assert.equal(marcus.bandLabel, 'Low match');
    assert.equal(marcus.band, 'Baseline', 'the stored code is unchanged');
    const priya = headlineScore({ p0Score: 40, classification: 'Baseline', scoreMetricsJson: { thresholds: { p0_threshold: 72 } } });
    assert.equal(priya.bandLabel, 'Partial match');
    const jordan = headlineScore({ p0Score: 95, classification: 'P0', scoreMetricsJson: { thresholds: { p0_threshold: 72 } } });
    assert.equal(jordan.bandLabel, 'Strong match');
    // No stored bar: nothing to take 0.4 of.
    assert.equal(headlineScore({ p0Score: 0, classification: 'Baseline' }).bandLabel, 'Partial match');
});
