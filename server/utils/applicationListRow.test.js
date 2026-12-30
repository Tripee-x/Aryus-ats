'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { listBreakdown } = require('./applicationListRow');
const { DEMO_SNAPSHOTS } = (() => { const s = require('../demo/snapshots'); return { DEMO_SNAPSHOTS: Object.values(s.SNAPSHOTS || s) }; })();

test('a missing or damaged breakdown stays without a score', () => {
    assert.equal(listBreakdown(null), null);
    assert.equal(listBreakdown('{broken'), null);
});

test('the numbers and the reason of a missed requirement survive, the rest does not', () => {
    const note = 'Requirement not met: Node.js (0 vs 3 years).';
    const slim = JSON.parse(listBreakdown(JSON.stringify({
        engine: 'advanced', p0Score: 31, p0Threshold: 70, band: 'Baseline', bandLabel: 'Partial match',
        technical: { score: 40, skills: ['x'] }, hr: { score: 50, notes: 'x' },
        recruiterSummary: { requirementNotes: [note], reviewNeeded: [note, 'Check the dates'], strengths: ['x'] },
    })));
    assert.deepEqual(slim, {
        engine: 'advanced', p0Score: 31, p0Threshold: 70, band: 'Baseline', bandLabel: 'Partial match',
        technical: { score: 40 }, hr: { score: 50 }, requirementNotes: [note],
    });
});

test('an old low-band row keeps the score before the requirement and the requirement it missed', () => {
    const slim = JSON.parse(listBreakdown(JSON.stringify({
        p0Score: 17, band: 'Reject', recruiterSummary: { scoreBasis: { realized: 64 }, mustHaves: [{ label: 'Degree', status: 'Not met', evidence: 'x' }] },
    })));
    assert.deepEqual(slim, { p0Score: 17, band: 'Reject', realizedScore: 64, mustHaves: [{ label: 'Degree', status: 'Not met' }] });
});

test('a real scored application fits in under a kilobyte', () => {
    const stored = DEMO_SNAPSHOTS.flatMap((s) => Object.values(s.applicants)).map((a) => a.application?.atsBreakdown).filter(Boolean);
    assert.ok(stored.length > 40);
    for (const text of stored) assert.ok(listBreakdown(text).length < 1024, String(listBreakdown(text).length));
});
