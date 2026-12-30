const test = require('node:test');
const assert = require('node:assert/strict');
const { selectTopMatches } = require('./topPoolMatches');
const job = { title: 'ENOVIA Developer', requiredSkills: ['Java'], minExperience: 3, location: 'Bangalore' };
const strong = id => ({ id, location: 'Bangalore', metadata: { originalJobTitle: 'ENOVIA Developer', primarySkills: ['Java'], yearsOfExperience: 5 } });
const related = id => ({ id, metadata: { originalJobTitle: 'ENOVIA Administrator', primarySkills: [] } });
test('caps results at fifty verified matches', () => {
    const source = [...Array.from({ length: 60 }, (_, i) => strong(`s${i}`)), related('r')];
    const result = selectTopMatches(job, source);
    assert.equal(result.candidates.length, 50); assert.equal(result.poolTotal, 61);
});
test('does not broaden to profiles with no required-skill evidence', () => {
    const source = [...Array.from({ length: 10 }, (_, i) => strong(`s${i}`)), ...Array.from({ length: 45 }, (_, i) => related(`r${i}`))];
    const result = selectTopMatches(job, source);
    assert.equal(result.candidates.length, 10);
    assert.equal(result.candidates[0].checks.role.status, 'match');
});
test('does not fill fifty places using clearly unrelated profiles', () => {
    const unrelated = Array.from({ length: 80 }, (_, i) => ({ ...strong(`other${i}`), metadata: { originalJobTitle: 'Sales Manager', primarySkills: ['Java'], yearsOfExperience: 5 } }));
    const result = selectTopMatches(job, [strong('s'), related('r'), ...unrelated]);
    assert.equal(result.candidates.length, 1);
});
test('returns counts and evidence without exposing percentages or cutoffs', () => {
    const result = selectTopMatches(job, [strong('a')]);
    assert.equal('score' in result.candidates[0], false); assert.equal('cutoff' in result, false);
    assert.equal(result.candidates[0].checks.role.label, 'Title matches');
});
test('empty pool and no role evidence yield no invented matches', () => {
    assert.deepEqual(selectTopMatches(job, []), { candidates: [], poolTotal: 0 });
    assert.equal(selectTopMatches(job, [{ id: 'empty' }]).candidates.length, 0);
});
test('a required skill used on projects outranks the same skill only listed', () => {
    const listed = strong('a-listed');
    const handsOn = { ...strong('z-handson'), handsOn: [{ key: 'java', skill: 'Java', projects: 3, months: 30 }] };
    const result = selectTopMatches(job, [listed, handsOn]);
    assert.deepEqual(result.candidates.map(c => c.candidateId), ['z-handson', 'a-listed']);
    const evidence = result.candidates[0].checks.skills.evidence[0];
    assert.equal(evidence.source, 'projects'); assert.equal(evidence.months, 30);
    assert.match(result.candidates[0].checks.skills.detail, /Used on projects: java \(3 projects, 30 mo\)/);
});
