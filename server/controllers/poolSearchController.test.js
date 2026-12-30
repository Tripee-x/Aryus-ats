const test = require('node:test');
const assert = require('node:assert/strict');
const { createPoolSearchHandler, NOTHING_TO_SEARCH } = require('./poolSearchController');

const rows = [{ id: 'a', origin: 'resume', name: 'Asha', designation: 'Java Developer', location: 'Pune', experience: '6', skills: ['Java'], technologies: [] }];
const quiet = { error: () => {} };
function response() {
    return { statusCode: 200, headers: {}, body: null,
        setHeader(name, value) { this.headers[name] = value; },
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; } };
}
const parserReturning = (spec, parsedBy = 'model') => ({ parse: async () => ({ spec, parsedBy }) });
const fullSpec = { role: 'developer', skills: ['Java'], preferredSkills: [], minExperience: null, maxExperience: null, locations: [], employers: [] };

test('a query is parsed, ranked and returned uncached', async () => {
    const res = response();
    await createPoolSearchHandler({ loadRows: async () => rows, getParser: () => parserReturning(fullSpec), logger: quiet })(
        { body: { query: 'java developers' } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['Cache-Control'], 'private, no-store');
    assert.equal(res.body.parsedBy, 'model');
    assert.equal(res.body.total, 1);
    assert.equal(res.body.candidates[0].name, 'Asha');
});

test('an edited spec is searched without asking the parser', async () => {
    const res = response();
    await createPoolSearchHandler({ loadRows: async () => rows, getParser: () => { throw new Error('parser must not be used'); }, logger: quiet })(
        { body: { spec: { skills: ['Java'] } } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.parsedBy, 'edited');
    assert.equal(res.body.total, 1);
});

test('a missing query is a 400 and never touches the database', async () => {
    const res = response();
    let loaded = false;
    await createPoolSearchHandler({ loadRows: async () => { loaded = true; return rows; }, getParser: () => parserReturning(fullSpec), logger: quiet })(
        { body: {} }, res);
    assert.equal(res.statusCode, 400);
    assert.equal(loaded, false);
});

test('a search with nothing to match on says so', async () => {
    const empty = { role: null, skills: [], preferredSkills: [], minExperience: null, maxExperience: null, locations: [], employers: [] };
    const res = response();
    await createPoolSearchHandler({ loadRows: async () => rows, getParser: () => parserReturning(empty, 'rules'), logger: quiet })(
        { body: { query: 'good people please' } }, res);
    assert.equal(res.statusCode, 422);
    assert.equal(res.body.error, NOTHING_TO_SEARCH);
});

test('a database failure is a 500 without internals', async () => {
    const res = response();
    await createPoolSearchHandler({ loadRows: async () => { throw Object.assign(new Error('relation missing'), { code: 'P2010' }); },
        getParser: () => parserReturning(fullSpec), logger: quiet })({ body: { query: 'java' } }, res);
    assert.equal(res.statusCode, 500);
    assert.equal(res.body.error.includes('relation'), false);
});
