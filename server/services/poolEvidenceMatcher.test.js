const test = require('node:test');
const assert = require('node:assert/strict');
const { matchPool } = require('./poolEvidenceMatcher');
const { isClientPoolJob, preservePool } = require('../utils/clientPoolJob');
const job = { title: 'ENOVIA Developer', requiredSkills: ['Java'], minExperience: 3, maxExperience: 7, location: 'Bangalore' };
const candidate = (id, title = 'ENOVIA Developer', extra = {}) => ({ id, candidateName: id, location: 'Bengaluru',
    metadata: { originalJobTitle: title, primarySkills: ['Java'], yearsOfExperience: 4, ...extra } });
test('title matches come before unrelated roles even when required skills are missing', () => {
    const results = matchPool(job, [candidate('other', 'Java Developer'), candidate('role', 'ENOVIA Developer', { primarySkills: [] })]);
    assert.equal(results[0].candidateId, 'role');
    assert.equal(results[1].category, 'different_role');
    assert.equal(results[0].checks.skills.status, 'gap');
    assert.equal('score' in results[0], false);
});
test('matching original title and all checks produce an aligned profile', () => {
    const [result] = matchPool(job, [candidate('a')]);
    assert.equal(result.category, 'ready_to_review');
    assert.equal(result.checks.city.status, 'match');
});
test('related specialization is not an exact role match', () => {
    const [result] = matchPool(job, [candidate('a', 'ENOVIA Administrator')]);
    assert.equal(result.checks.role.status, 'review');
    assert.equal(result.category, 'verify_details');
});
test('generic engineer title cannot establish a specialized role', () => {
    const [result] = matchPool(job, [candidate('a', 'Software Engineer')]);
    assert.equal(result.category, 'different_role');
});
test('classified role alone needs verification', () => {
    const [result] = matchPool(job, [candidate('a', null, { normalizedRole: 'ENOVIA Engineer' })]);
    assert.equal(result.checks.role.status, 'review');
});
test('keyword stuffing in skills or summary never establishes title alignment', () => {
    const person = candidate('a', 'Sales Manager', { primarySkills: ['Java', 'ENOVIA', 'Developer'] });
    person.workSummary = 'ENOVIA Developer ENOVIA Developer';
    assert.equal(matchPool(job, [person])[0].category, 'different_role');
});
test('JavaScript cannot satisfy Java; alternatives preserve OR semantics', () => {
    assert.equal(matchPool(job, [candidate('a', undefined, { primarySkills: ['JavaScript'] })])[0].checks.skills.status, 'gap');
    const [result] = matchPool({ ...job, requiredSkills: [{ anyOf: ['Java', 'Python'] }] }, [candidate('a', undefined, { primarySkills: ['Python'] })]);
    assert.equal(result.checks.skills.status, 'match');
});
test('zero/fractional experience is preserved; missing experience stays unknown', () => {
    assert.equal(matchPool({ ...job, minExperience: 0 }, [candidate('a', undefined, { yearsOfExperience: 0 })])[0].checks.experience.status, 'match');
    assert.equal(matchPool(job, [candidate('a', undefined, { yearsOfExperience: 2.9 })])[0].checks.experience.status, 'gap');
    assert.equal(matchPool(job, [candidate('a', undefined, { yearsOfExperience: null })])[0].checks.experience.status, 'unknown');
});
test('above range and relocation require confirmation', () => {
    const person = candidate('a', undefined, { yearsOfExperience: 8 }); person.location = 'Pune';
    const [result] = matchPool(job, [person]);
    assert.equal(result.checks.city.status, 'review'); assert.equal(result.checks.experience.status, 'review');
    assert.equal(matchPool({ ...job, workMode: 'remote' }, [person])[0].checks.city.status, 'not_required');
});
test('required seniority is not silently removed', () => {
    assert.equal(matchPool({ ...job, title: 'Senior ENOVIA Developer' }, [candidate('a')])[0].checks.role.status, 'review');
});
test('malformed metadata does not crash or fabricate matches; invalid JD fails', () => {
    assert.equal(matchPool(job, [{ id: 'a', metadata: '{bad' }])[0].checks.role.status, 'unknown');
    assert.throws(() => matchPool({ ...job, requiredSkills: '{bad' }, []));
    assert.throws(() => matchPool({ ...job, minExperience: 8 }, []));
});
test('stable results, no duplicate IDs and no input mutation', () => {
    const people = [candidate('b'), candidate('a'), candidate('a')]; const before = JSON.stringify(people);
    assert.deepEqual(matchPool(job, people).map(item => item.candidateId), ['a', 'b']); assert.equal(JSON.stringify(people), before);
});
test('client pool job marker works without a Company record and survives pipeline updates', () => {
    const saved = { company: null, pipelineConfig: '{"recommendationPool":"client_pool"}' };
    assert.equal(isClientPoolJob(saved), true);
    assert.equal(preservePool(saved, { stages: ['shortlist'] }).recommendationPool, 'client_pool');
    assert.equal(isClientPoolJob({ company: null }), false);
});
test('a job title alone never evidences a skill', () => {
    const [result] = matchPool(job, [candidate('t', 'Java Developer', { primarySkills: [] })]);
    assert.notEqual(result.checks.skills.status, 'match');
    assert.ok(result.checks.skills.evidence.every((e) => !String(e.matched || '').includes('(role)')));
});
