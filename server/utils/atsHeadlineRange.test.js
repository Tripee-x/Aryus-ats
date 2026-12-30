'use strict';

// The applicants list's "ATS score range" filter and its score sort read the headline p0Score, the
// number every ring prints, not the banded overallScore (30-100, floor 30). On the banded number a
// candidate shown as 68 would be listed under "40 - 60%".

const test = require('node:test');
const assert = require('node:assert/strict');
const { bandedOverall } = require('../services/screening/scoreModel');
const {
    headlineOfApplication, atsRangeMatches, filterByAtsRange, sortByHeadline,
} = require('./atsHeadlineRange');

const app = (id, headline, banded, extra = {}) => ({
    id,
    atsScore: banded,
    atsBreakdown: headline === undefined ? null : JSON.stringify({ engine: 'advanced', p0Score: headline }),
    ...extra,
});

test('the headline of an application is the p0Score its ring shows, and only legacy rows fall back to atsScore', () => {
    assert.equal(headlineOfApplication(app('a', 68, 57)), 68);
    assert.equal(headlineOfApplication(app('b', 17, 30)), 17, 'a low match reads its lowered headline');
    assert.equal(headlineOfApplication(app('c', undefined, 44)), 44, 'no stored breakdown: the only number there is');
    assert.equal(headlineOfApplication({ atsScore: 44, atsBreakdown: '{not json' }), 44);
    assert.equal(headlineOfApplication({ atsScore: 44, atsBreakdown: JSON.stringify({ engine: 'advanced', p0Score: null }) }), 44);
    assert.equal(headlineOfApplication({ atsScore: null, atsBreakdown: null }), null);
    assert.equal(headlineOfApplication(null), null);
});

test('the range agrees with the ring: a candidate shown as 68 is in 60-80, not 40-60 (banded 57)', () => {
    // The real conversion the runner stores: a Baseline 68 is banded to 57.
    assert.equal(bandedOverall('Baseline', 68), 57);
    const a = app('a', 68, 57);
    assert.equal(atsRangeMatches(a, '60-80'), true);
    assert.equal(atsRangeMatches(a, '40-60'), false);
    // A low match at 17 is under 40 although its stored banded score is the 30 floor or above.
    const low = app('low', 17, 38);
    assert.equal(atsRangeMatches(low, '<40'), true);
    assert.equal(atsRangeMatches(low, 'below_40'), true);
    assert.equal(atsRangeMatches(low, '40-60'), false);
});

test('range edges are inclusive at the documented bounds, and an unscored row is in no range', () => {
    assert.equal(atsRangeMatches(app('a', 40, 40), '40-60'), true);
    assert.equal(atsRangeMatches(app('a', 40, 40), '<40'), false);
    assert.equal(atsRangeMatches(app('a', 60, 60), '40-60'), true);
    assert.equal(atsRangeMatches(app('a', 60, 60), '60-80'), true);
    assert.equal(atsRangeMatches(app('a', 100, 100), '80-100'), true);
    assert.equal(atsRangeMatches({ atsScore: null, atsBreakdown: null }, '<40'), false);
    assert.equal(atsRangeMatches(app('a', 50, 50), 'bogus'), true, 'an unknown range filters nothing, as before');
});

test('filterByAtsRange keeps everything when no range is asked for', () => {
    const rows = [app('a', 68, 57), app('b', 17, 30)];
    assert.equal(filterByAtsRange(rows, undefined), rows);
    assert.deepEqual(filterByAtsRange(rows, '60-80').map((r) => r.id), ['a']);
});

test('sort by score orders by the headline the ring shows, missing scores last when descending', () => {
    const rows = [app('mid', 60, 55), app('top', 91, 88), app('lowmatch', 17, 30), app('none', undefined, null)];
    assert.deepEqual(sortByHeadline([...rows], 'desc').map((r) => r.id), ['top', 'mid', 'lowmatch', 'none']);
    assert.deepEqual(sortByHeadline([...rows], 'asc').map((r) => r.id), ['none', 'lowmatch', 'mid', 'top']);
});

test('both applicants handlers filter and sort through these helpers, not on the banded atsScore column', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const source = fs.readFileSync(path.join(__dirname, '..', 'controllers', 'applicationController.js'), 'utf8');
    assert.equal((source.match(/filterByAtsRange\(applications, atsRange\)/g) || []).length, 2, 'getApplicantsByJob and getAllApplicants');
    assert.equal((source.match(/sortByHeadline\(applications, sortOrder\)/g) || []).length, 2);
    assert.ok(!/atsScore:\s*\{\s*(?:lt|gte):/.test(source), 'no database-side range on the banded column');
    assert.ok(!/\(a\.atsScore \|\| 0\)/.test(source), 'no sort on the banded column');
});
