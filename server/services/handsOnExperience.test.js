const test = require('node:test');
const assert = require('node:assert/strict');
const { summarizeHandsOn, projectMonths, loadHandsOnSkills } = require('./handsOnExperience');
const { normalize } = require('./poolEvidenceMatcher');

const now = new Date('2026-09-15T00:00:00Z');
const row = (project, skill, start, end, extra = {}) => ({ candidate_id: 'c1', project_id: project, skill_name: skill,
    start_month: start && new Date(`${start}-01T00:00:00Z`), end_month: end && new Date(`${end}-01T00:00:00Z`),
    is_current: false, stated_duration_months: null, ...extra });

test('project months match the view: end month excluded, at least one, ongoing up to last month', () => {
    assert.equal(projectMonths(row('p', 'x', '2020-01', '2020-07'), now).dated.length, 6);
    assert.equal(projectMonths(row('p', 'x', '2020-01', '2020-01'), now).dated.length, 1);
    assert.equal(projectMonths(row('p', 'x', '2026-01', null, { is_current: true }), now).dated.length, 8);
    assert.deepEqual(projectMonths(row('p', 'x', null, null, { stated_duration_months: 5 }), now), { dated: [], stated: 5 });
});

test('overlapping projects count each month once and spellings merge', () => {
    const skills = summarizeHandsOn([
        row('p1', 'SolidWorks', '2020-01', '2021-01'),
        row('p2', 'solidworks ', '2020-07', '2021-07'),
        row('p3', 'SolidWorks', null, null, { stated_duration_months: 4 }),
        row('p3', 'AutoCAD', null, null, { stated_duration_months: 4 }),
    ], normalize, now).get('c1');
    assert.deepEqual(skills.map(s => [s.key, s.projects, s.months]), [['solidworks', 3, 22], ['autocad', 1, 4]]);
});

test('a database without the hands-on tables yields no hands-on skills', async () => {
    const db = { $queryRawUnsafe: async () => { throw Object.assign(new Error('relation does not exist'), { meta: { code: '42P01' } }); } };
    assert.equal((await loadHandsOnSkills(db)).size, 0);
});
