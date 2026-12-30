// An interview link identifies an interview, not a person: opening it needs a signed-in candidate.
const test = require('node:test');
const assert = require('node:assert/strict');

const router = require('./api');

const candidateRoutes = router.stack.filter((l) => l.route && l.route.path.startsWith('/candidate/')).map((l) => l.route.path).sort();

test('an interview link checks access and does not sign anybody in', () => {
    assert.deepEqual(candidateRoutes, ['/candidate/me/data', '/candidate/verify-access']);
});
