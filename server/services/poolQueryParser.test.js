const test = require('node:test');
const assert = require('node:assert/strict');
const { createPoolQueryParser, parseWithRules, normaliseSpec, isEmptySpec, MAX_QUERY_LENGTH } = require('./poolQueryParser');

const quiet = { warn: () => {} };
const vocabulary = { skills: ['Java', 'Apache Kafka', 'Kafka', 'Core Java', 'Spring Boot', 'ENOVIA'], locations: ['Pune', 'Navi Mumbai', 'Mumbai'], employers: ['Infosys', 'TCS'] };

test('the model reading is normalised into the spec shape', async () => {
    let call;
    const parser = createPoolQueryParser({ logger: quiet, callModel: async args => { call = args; return { data: {
        role: 'developer', required_skills: ['Java', 'Kafka', 'java'], preferred_skills: ['Kafka', 'Docker'],
        min_years: '5', max_years: null, locations: ['Pune'], employers: [],
    } }; } });
    const { spec, parsedBy } = await parser.parse('Java devs in Pune with Kafka, 5+ yrs, ideally Docker', vocabulary);
    assert.equal(parsedBy, 'model');
    assert.deepEqual(spec, { role: 'developer', skills: ['Java', 'Kafka'], preferredSkills: ['Docker'],
        minExperience: 5, maxExperience: null, locations: ['Pune'], employers: [] });
    assert.equal(call.callType, 'POOL_SEARCH');
    assert.equal(call.meta.feature, 'pool_search');
});

test('contact details in the query never reach the model', async () => {
    let prompt;
    const parser = createPoolQueryParser({ logger: quiet, callModel: async args => { prompt = args.prompt; return { data: { role: 'developer' } }; } });
    await parser.parse('someone like priya.k@example.com or +91 98765 43210, java developer', vocabulary);
    assert.equal(prompt.includes('priya.k@example.com'), false);
    assert.equal(prompt.includes('98765'), false);
    assert.match(prompt, /\[EMAIL\]/);
});

test('a model failure falls back to the rules instead of failing the search', async () => {
    const parser = createPoolQueryParser({ logger: quiet, callModel: async () => { throw Object.assign(new Error('down'), { code: 'NETWORK_ERROR' }); } });
    const { spec, parsedBy } = await parser.parse('Java devs in Pune with Kafka, 5+ yrs', Promise.resolve(vocabulary));
    assert.equal(parsedBy, 'rules');
    assert.equal(spec.role, 'developer');
    assert.deepEqual(spec.skills.sort(), ['Java', 'Kafka']);
    assert.deepEqual(spec.locations, ['Pune']);
    assert.equal(spec.minExperience, 5);
});

test('an empty model answer also falls back to the rules', async () => {
    const parser = createPoolQueryParser({ logger: quiet, callModel: async () => ({ data: {} }) });
    const { parsedBy, spec } = await parser.parse('ENOVIA consultants', vocabulary);
    assert.equal(parsedBy, 'rules');
    assert.deepEqual(spec.skills, ['ENOVIA']);
    assert.equal(spec.role, 'consultant');
});

test('empty and oversized queries are refused before any model call', async () => {
    let called = false;
    const parser = createPoolQueryParser({ logger: quiet, callModel: async () => { called = true; return { data: {} }; } });
    await assert.rejects(parser.parse('   ', vocabulary), { status: 400 });
    await assert.rejects(parser.parse('x'.repeat(MAX_QUERY_LENGTH + 1), vocabulary), { status: 400 });
    assert.equal(called, false);
});

test('rules read year ranges, maximums and freshers', () => {
    assert.deepEqual([parseWithRules('3-6 years java').minExperience, parseWithRules('3-6 years java').maxExperience], [3, 6]);
    assert.equal(parseWithRules('under 2 years java').maxExperience, 2);
    assert.equal(parseWithRules('at least 4 yrs java').minExperience, 4);
    const fresher = parseWithRules('freshers with python');
    assert.deepEqual([fresher.minExperience, fresher.maxExperience], [0, 1]);
});

test('rules take the longest place and the phrase the recruiter wrote', () => {
    const spec = parseWithRules('core java developer in navi mumbai from infosys', vocabulary);
    assert.deepEqual(spec.locations, ['Navi Mumbai']);
    assert.deepEqual(spec.employers, ['Infosys']);
    assert.deepEqual(spec.skills, ['Core Java']);
});

test('rules read one skill spelled several ways as one requirement', () => {
    const spec = parseWithRules('senior 3DEXPERIENCE consultant with MQL', { skills: ['3DEXPERIENCE', '3D Experience', '3D-Experience', 'MQL'] });
    assert.deepEqual(spec.skills, ['3DEXPERIENCE', 'MQL']);
    assert.equal(spec.role, 'senior consultant');
});

test('a version number is not read as years of experience', () => {
    assert.equal(parseWithRules('java 8+ developer', vocabulary).minExperience, null);
});

test('normaliseSpec discards junk and repairs an inverted range', () => {
    const spec = normaliseSpec({ role: 'none', skills: ['', 'Java', 42], min_years: 9, max_years: 3, locations: 'Pune', employers: [' TCS '] });
    assert.deepEqual(spec, { role: null, skills: ['Java'], preferredSkills: [], minExperience: 3, maxExperience: 9, locations: [], employers: ['TCS'] });
    assert.equal(isEmptySpec(normaliseSpec({ min_years: -1, max_years: 'lots' })), true);
});
