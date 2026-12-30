/**
 * The "Worth Probing in the Interview" tile shows an interview probe or nothing. A stored row may carry the
 * stock line "No obvious flag - strong fit across baseline dimensions", which is a verdict and could sit beside
 * a code-decided "Requirement not met", so it is not shown. No model calls.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildAdvancedAtsBreakdown } = require('./advancedAtsDisplay');

const score = (lensJson) => ({
    id: 's', p0Score: 60, mustHaveCredit: 0.5,
    summaryJson: { reason: 'r', whyStrong: [], whyCautious: [], redFlags: [], mustHaves: [], keyPoints: [] },
    resumeQualityJson: { ambiguities: [] },
    lensJson,
});
const read = (lensJson) => buildAdvancedAtsBreakdown(score(lensJson), [], {}).recruiterRead;

test('an old "No obvious flag - strong fit" hm_flag shows no probe', () => {
    for (const hm of ['No obvious flag — strong fit across baseline dimensions', 'None', 'N/A', 'Nothing specific stands out.']) {
        assert.equal(read({ ownership_arc: 'They owned it.', hm_flag: hm }).hmFlag, null, hm);
    }
});

test('a real probe is shown, and an absent or empty one is null', () => {
    assert.equal(read({ ownership_arc: 'x', hm_flag: 'Ask who carried the pager.' }).hmFlag, 'Ask who carried the pager.');
    assert.equal(read({ ownership_arc: 'x' }).hmFlag, null);
    assert.equal(read({ ownership_arc: 'x', hm_flag: '' }).hmFlag, null);
});

test('rows stored with the retired red_flag_notes key still read (nothing renders it, nothing throws)', () => {
    assert.equal(read({ ownership_arc: 'x', red_flag_notes: 'None' }).redFlagNotes, 'None');
    assert.equal(read(null), null);
});
