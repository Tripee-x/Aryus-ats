const test = require('node:test');
const assert = require('node:assert/strict');
const { searchPool, buildVocabulary, expandSkill, MAX_RESULTS } = require('./poolSearch');
const { normaliseSpec } = require('./poolQueryParser');

const row = (id, fields = {}) => ({ id, origin: 'resume', name: `Candidate ${id}`, designation: 'Java Developer',
    location: 'Pune', employer: 'Infosys', experience: '6', skills: ['Java', 'Apache Kafka'], technologies: [], ...fields });
const spec = fields => normaliseSpec({ role: 'developer', skills: ['Java', 'Kafka'], min_years: 5, locations: ['Pune'], ...fields });

test('a skill is found under the spelling the pool actually uses', () => {
    const result = searchPool(spec(), [row('a')]);
    assert.equal(result.total, 1);
    assert.deepEqual(result.candidates[0].searchMatch, { matched: ['Java', 'Kafka'], missing: [] });
    const kafka = result.interpretation.skills.find(skill => skill.label === 'Kafka');
    assert.deepEqual(kafka, { label: 'Kafka', inPool: true, variants: ['Apache Kafka'] });
});

test('stronger evidence ranks first, and results carry no score', () => {
    const rows = [
        row('partial', { skills: ['Java'] }),
        row('elsewhere', { location: 'Chennai' }),
        row('junior', { experience: '2' }),
        row('best'),
    ];
    const result = searchPool(spec(), rows);
    assert.equal(result.candidates[0].id, 'best');
    assert.equal(result.candidates.at(-1).id, 'partial');
    assert.equal('score' in result.candidates[0], false);
});

test('a candidate with none of the named skills is not returned on city or years alone', () => {
    const result = searchPool(spec(), [row('match'), row('noskills', { skills: ['Python'], designation: 'Data Analyst' })]);
    assert.deepEqual(result.candidates.map(c => c.id), ['match']);
    assert.equal(result.poolTotal, 2);
});

test('a skill nobody lists is reported, not silently dropped', () => {
    const result = searchPool(spec({ skills: ['Java', 'Scala'] }), [row('a')]);
    assert.equal(result.interpretation.skills.find(skill => skill.label === 'Scala').inPool, false);
    assert.deepEqual(result.candidates[0].searchMatch.missing, ['Scala']);
});

test('dimensions the search did not ask about are labelled as such', () => {
    const { checks } = searchPool(normaliseSpec({ skills: ['Java'] }), [row('a')]).candidates[0];
    assert.equal(checks.role.label, 'Any role');
    assert.equal(checks.city.label, 'Any location');
    assert.equal(checks.experience.label, 'Any experience');
    assert.equal(checks.employer.label, 'Any employer');
});

test('employer, role-only and location-only searches each need their own evidence', () => {
    const rows = [row('infy'), row('tcs', { employer: 'TCS', designation: 'Sales Manager', location: 'Mumbai' })];
    assert.deepEqual(searchPool(normaliseSpec({ employers: ['TCS'] }), rows).candidates.map(c => c.id), ['tcs']);
    assert.deepEqual(searchPool(normaliseSpec({ role: 'developer' }), rows).candidates.map(c => c.id), ['infy']);
    assert.deepEqual(searchPool(normaliseSpec({ locations: ['Mumbai'] }), rows).candidates.map(c => c.id), ['tcs']);
});

test('Excel rows without a parsed resume read years from workExp', () => {
    const excel = row('x', { origin: 'excel', experience: null, workExp: '7 Years 2 Months', skills: [], designation: 'Java Developer' });
    const { checks } = searchPool(normaliseSpec({ role: 'developer', min_years: 5 }), [excel]).candidates[0];
    assert.equal(checks.experience.status, 'match');
});

test('two skills that expand to the same stored names keep their own labels', () => {
    const result = searchPool(spec({ skills: ['Kafka', 'Apache Kafka', 'Java'] }), [row('a', { skills: ['Apache Kafka', 'Java'] })]);
    assert.deepEqual(result.candidates[0].searchMatch.matched, ['Kafka', 'Java']);
});

test('vocabulary skips junk, places and role words; expansion matches whole words only', () => {
    const vocabulary = buildVocabulary([row('a', { skills: ['N/A', 'Pune', 'Developer', 'JavaScript', 'Core Java'] })]);
    assert.deepEqual(vocabulary.skillEntries.map(entry => entry.value).sort(), ['Core Java', 'JavaScript']);
    assert.deepEqual(expandSkill('Java', vocabulary).variants, ['Core Java']);
});

test('the rules vocabulary keeps only names two or more people share', () => {
    const vocabulary = buildVocabulary([row('a', { skills: ['Java', 'Obscure Tool'] }), row('b', { skills: ['Java'] })]);
    assert.deepEqual(vocabulary.skills, ['Java']);
});

test('the same skill spelled with spaces or hyphens is one skill', () => {
    const rows = [row('a', { skills: ['3D Experience'] }), row('b', { skills: ['ENOVIA 3D-Experience'] }), row('c', { skills: ['CATIA'] })];
    const result = searchPool(normaliseSpec({ skills: ['3DEXPERIENCE'] }), rows);
    assert.deepEqual(result.candidates.map(c => c.id).sort(), ['a', 'b']);
});

test('every stored spelling counts, not only the ones shown', () => {
    const spellings = Array.from({ length: 12 }, (_, i) => `ENOVIA Module ${i}`);
    const rows = spellings.map((skill, i) => row(`r${i}`, { skills: [skill] }));
    const result = searchPool(normaliseSpec({ skills: ['ENOVIA'] }), rows);
    assert.equal(result.total, 12);
    assert.equal(result.interpretation.skills[0].variants.length, 8);
});

test('a search for Bangalore finds people stored under Bengaluru, and the reverse', () => {
    const rows = [row('blr', { location: 'Bengaluru' }), row('old', { location: 'Bangalore' }), row('bom', { location: 'Bombay' })];
    assert.deepEqual(searchPool(normaliseSpec({ locations: ['Bangalore'] }), rows).candidates.map(c => c.id).sort(), ['blr', 'old']);
    assert.deepEqual(searchPool(normaliseSpec({ locations: ['Mumbai'] }), rows).candidates.map(c => c.id), ['bom']);
});

test('the named city outranks a matching job-function word', () => {
    const rows = [
        row('chennai-engineer', { designation: 'Senior Implementation Engineer', location: 'Chennai' }),
        row('pune-lead', { designation: 'Technical Lead', location: 'Pune' }),
    ];
    assert.equal(searchPool(spec(), rows).candidates[0].id, 'pune-lead');
});

test('a preferred city ranks above a different one', () => {
    // 'elsewhere' sorts first by name, so only the preference can put 'prefers' ahead.
    const rows = [row('elsewhere', { location: 'Chennai' }), row('prefers', { location: 'Chennai', preferredLocation: 'Hyderabad, Pune' })];
    const result = searchPool(spec(), rows);
    assert.deepEqual(result.candidates.map(c => c.id), ['prefers', 'elsewhere']);
    assert.equal(result.candidates[0].checks.city.label, 'Preferred city matches');
});

test('results are capped but the total says how many matched', () => {
    const rows = Array.from({ length: MAX_RESULTS + 5 }, (_, i) => row(`r${i}`));
    const result = searchPool(spec(), rows);
    assert.equal(result.candidates.length, MAX_RESULTS);
    assert.equal(result.total, MAX_RESULTS + 5);
});
