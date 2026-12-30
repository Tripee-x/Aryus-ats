const test = require('node:test');
const assert = require('node:assert/strict');
const { createSkillMatcher } = require('./skillMatcher');

const skills = [['CATIA', 1], ['ENOVIA', 2], ['Teamcenter', 3], ['NX', 5], ['Nx', 4], ['3DEXPERIENCE', 6], ['Microsoft SQL Server', 7],
    ['C#', 8], ['REST API', 9], ['DELMIA', 10], ['Digital Mockup', 11], ['Python', 12], ['GD&T', 13], ['SQL', 14]]
    .map(([skill_name, skill_id]) => ({ skill_name, skill_id }));
const { match } = createSkillMatcher(skills);
const linked = name => match(name) && [match(name).skillName, match(name).method];

test('matches exact names regardless of case and punctuation', () => {
    assert.deepEqual(linked('catia'), ['CATIA', 'exact']);
    assert.deepEqual(linked('3D Experience'), ['3DEXPERIENCE', 'exact']);
    assert.deepEqual(linked('GD & T'), ['GD&T', 'exact']);
});

test('strips versions and generic words, not product names', () => {
    assert.deepEqual(linked('CATIA V5'), ['CATIA', 'normalized']);
    assert.deepEqual(linked('CATIA V5/V6'), ['CATIA', 'normalized']);
    assert.deepEqual(linked('CATIA V5-6R2016'), ['CATIA', 'normalized']);
    assert.deepEqual(linked('Teamcenter PLM'), ['Teamcenter', 'normalized']);
    assert.deepEqual(linked('PLM ENOVIA'), ['ENOVIA', 'normalized']);
    assert.deepEqual(linked('3DEXPERIENCE platform'), ['3DEXPERIENCE', 'normalized']);
    assert.deepEqual(linked('Python 3.8'), ['Python', 'normalized']);
    // Apriso is its own product in the DELMIA brand: linked as family, never as the same skill.
    assert.equal(match('DELMIA Apriso').method, 'family');
});

test('uses aliases and parenthesised abbreviations only when the target exists', () => {
    // "NX" and "Nx" squash alike; the lowest id is the stable choice.
    assert.deepEqual(linked('UG NX'), ['Nx', 'alias']);
    assert.equal(match('UG NX').skillId, 4);
    assert.deepEqual(linked('Teamcentre'), ['Teamcenter', 'alias']);
    assert.deepEqual(linked('MS SQL'), ['Microsoft SQL Server', 'alias']);
    assert.deepEqual(linked('C#.NET'), ['C#', 'alias']);
    assert.deepEqual(linked('REST APIs'), ['REST API', 'alias']);
    assert.deepEqual(linked('3DX'), ['3DEXPERIENCE', 'alias']);
    assert.deepEqual(linked('Digital Mockup (DMU)'), ['Digital Mockup', 'normalized']);
    assert.equal(match('HP ALM'), null);
});

test('links product-family names to the brand, but not generic leading words', () => {
    const { match: family } = createSkillMatcher([...skills, { skill_name: 'Program', skill_id: 20 }, { skill_name: 'ServiceNow', skill_id: 21 }]);
    assert.deepEqual([family('ENOVIA VPM 1.9').skillName, family('ENOVIA VPM 1.9').method], ['ENOVIA', 'family']);
    assert.equal(family('CATIA Composer').skillName, 'CATIA');
    assert.equal(family('3DEXPERIENCE Library Central').skillName, '3DEXPERIENCE');
    assert.equal(family('Service now ticketing tool').skillName, 'ServiceNow');
    assert.equal(family('Program Central'), null);
    assert.equal(family('Sahi Pro'), null);
});

test('returns null for unknown tools instead of guessing', () => {
    assert.equal(match('Flexlm'), null);
    assert.equal(match(''), null);
});
