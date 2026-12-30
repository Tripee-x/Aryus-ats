const test = require('node:test');
const assert = require('node:assert/strict');
const { groundHandsOn, createHandsOnExtractor, HANDS_ON_VERSION } = require('./handsOn');

const resume = `EXPERIENCE
Design Engineer, Merrowin Engineering (2019 - Present)
Project: Regional Jet Wing Rib Redesign | Client: Falkrin Aero
- Modelled 40+ sheet-metal brackets in CATIA V5 Generative Sheetmetal Design and prepared
  detailed drawings with GD&T for the wing rib assem-
bly.
- Ran static analysis in ANSYS to cut bracket weight by 12%.
Skills: 3D Experience, C++, R
CERTIFICATIONS
Dassault Systemes Certified CATIA V5 Associate (2021)
AWS Certified Cloud Practitioner`;

const project = (overrides = {}) => ({
    title: 'Regional Jet Wing Rib Redesign', context: 'client', organization: 'Falkrin Aero', period: '2019 - Present', role: 'Design Engineer',
    handsOnWork: ['Modelled 40+ sheet-metal brackets in CATIA V5'], tools: ['CATIA V5', 'ANSYS'], outcomes: ['Cut bracket weight by 12%'],
    evidence: 'Modelled 40+ sheet-metal brackets in CATIA V5 Generative Sheetmetal Design', ...overrides,
});

test('keeps a project whose evidence is quoted from the resume, across line wraps and punctuation', () => {
    const result = groundHandsOn({ projects: [project(),
        project({ title: 'Wrapped', evidence: 'prepared detailed drawings with GD&T for the wing rib assembly' })], certifications: [] }, resume);
    assert.equal(result.projects.length, 2);
    assert.deepEqual(result.projects[0].tools, ['CATIA V5', 'ANSYS']);
    assert.equal(result.dropped.projects, 0);
});

test('drops a project the resume does not contain', () => {
    const result = groundHandsOn({ projects: [project({ title: 'Invented', evidence: 'Led the migration of the payments platform to Kubernetes on GCP' })],
        certifications: [] }, resume);
    assert.deepEqual(result.projects, []);
    assert.equal(result.dropped.projects, 1);
});

test('drops a project with no concrete hands-on work', () => {
    assert.equal(groundHandsOn({ projects: [project({ handsOnWork: [] })], certifications: [] }, resume).projects.length, 0);
});

test('drops tools the resume never names, and matches spelling variants', () => {
    const result = groundHandsOn({ projects: [project({ tools: ['CATIA V5', '3DEXPERIENCE', 'c++', 'R', 'Go', 'Siemens NX'] })], certifications: [] }, resume);
    assert.deepEqual(result.projects[0].tools, ['CATIA V5', '3DEXPERIENCE', 'c++', 'R']);
    assert.equal(result.dropped.tools, 2);
});

test('keeps certifications named in the resume, drops invented and duplicate ones', () => {
    const result = groundHandsOn({ projects: [], certifications: [
        { name: 'Dassault Systemes Certified CATIA V5 Associate', issuer: 'Dassault Systemes', year: '2021' },
        { name: 'AWS Certified Cloud Practitioner', issuer: null, year: null },
        { name: 'aws certified cloud practitioner', issuer: null, year: null },
        { name: 'PMP Project Management Professional', issuer: 'PMI', year: null },
    ] }, resume);
    assert.deepEqual(result.certifications.map(c => c.name), ['Dassault Systemes Certified CATIA V5 Associate', 'AWS Certified Cloud Practitioner']);
    assert.equal(result.dropped.certifications, 1);
});

test('rolls up hands-on skills by number of projects', () => {
    const result = groundHandsOn({ projects: [project(), project({ title: 'Second', tools: ['catia v5'] })], certifications: [] }, resume);
    assert.deepEqual(result.handsOnSkills, [{ skill: 'CATIA V5', projects: 2 }, { skill: 'ANSYS', projects: 1 }]);
});

test('normalizes unknown context and rejects malformed output', () => {
    assert.equal(groundHandsOn({ projects: [project({ context: 'hobby' })], certifications: [] }, resume).projects[0].context, 'other');
    assert.throws(() => groundHandsOn({ projects: {} }, resume), { code: 'INVALID_LLM_JSON' });
    assert.throws(() => groundHandsOn(null, resume), { code: 'INVALID_LLM_JSON' });
});

function provider(name, respond) {
    const calls = [];
    return { calls, name, maxRetries: 0, getActiveModel: async () => `${name}-model`, logUsage: async () => {},
        client: { chat: { completions: { create: async request => { calls.push(request); return respond(request); } } } } };
}
const reply = data => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(data) } }] });

test('sends resume text as data, separate from the instructions', async () => {
    const groq = provider('GROQ', () => reply({ projects: [project()], certifications: [] }));
    const result = await createHandsOnExtractor({ groq, openai: provider('OPENAI', () => assert.fail()) })(resume);
    assert.equal(result.version, HANDS_ON_VERSION);
    assert.equal(result.model, 'GROQ-model');
    assert.equal(result.projects.length, 1);
    const [system, user] = groq.calls[0].messages;
    assert.ok(!system.content.includes('Falkrin Aero'));
    assert.equal(JSON.parse(user.content).resumeData, resume);
});

test('falls back to OpenAI when Groq fails or returns truncated output', async () => {
    const failing = provider('GROQ', () => { throw Object.assign(new Error('rate limited'), { status: 429 }); });
    const openai = provider('OPENAI', () => reply({ projects: [], certifications: [{ name: 'AWS Certified Cloud Practitioner' }] }));
    const events = [];
    const result = await createHandsOnExtractor({ groq: failing, openai, report: e => events.push(e) })(resume);
    assert.equal(result.model, 'OPENAI-model');
    assert.equal(events[0].errorCode, 'GROQ_REQUEST_FAILED');

    const truncated = provider('GROQ', () => ({ choices: [{ finish_reason: 'length', message: { content: '{"projects":[' } }] }));
    assert.equal((await createHandsOnExtractor({ groq: truncated, openai, report: () => {} })(resume)).model, 'OPENAI-model');
});
