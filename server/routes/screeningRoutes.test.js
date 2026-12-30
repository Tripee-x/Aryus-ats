/**
 * Who may do what on the screening routes.
 *
 * The recruiter works the candidates a rubric scores, so they may read the rubric that
 * judged them and clear the review queue. Shaping a rubric (compile, rules, freeze,
 * params, synthesize), the cohort and the adverse-impact analysis stay with the roles
 * trusted to write the job itself.
 *
 * This runs each route's own role guard (the one mounted on the router, not a
 * copy of its list) with a decoded user, so it pins the decision as shipped. The
 * table is also a completeness check: a new screening route that is not sorted
 * into one of the groups below fails here instead of inheriting whichever list
 * sat nearest in the file. Which company's job the user may touch is a separate
 * rule, pinned in controllers/screeningAccessScope.test.js.
 *
 * Only the database client is replaced, so loading the routes opens nothing.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const stub = (relative, exports) => {
    const filename = require.resolve(relative);
    const mod = new Module(filename, null);
    mod.filename = filename;
    mod.loaded = true;
    mod.exports = exports;
    require.cache[filename] = mod;
};
stub('../utils/prismaClient', {});

const router = require('./screeningRoutes');

// Read the rubric and work the review queue: recruiters too.
const READ_AND_REVIEW = [
    'GET /jobs/:jobId/rubric',
    'GET /review-queue',
    'GET /scores/:scoreId/audit',
    'POST /scores/:scoreId/review',
];
// Shape how candidates are judged: the rubric roles only.
const RUBRIC_WRITE = [
    'POST /jobs/:jobId/rubric/compile',
    'GET /compile-jobs/:id',
    'PATCH /jobs/:jobId/rubric/rules',
    'POST /jobs/:jobId/rubric/freeze',
    'POST /jobs/:jobId/rubric/params',
    'POST /jobs/:jobId/rubric/synthesize',
    'GET /jobs/:jobId/adverse-impact',
    'PATCH /applications/:applicationId/cohort',
];
// Narrower still.
const ADMIN_ONLY = ['DELETE /candidates/:candidateId/data'];

const RUBRIC_ROLES = ['hr_admin', 'super_admin', 'recruitment_manager', 'company_hr', 'company_admin', 'spoc'];

const routes = router.stack
    .filter((l) => l.route)
    .flatMap((l) => Object.keys(l.route.methods).map((m) => ({ key: `${m.toUpperCase()} ${l.route.path}`, route: l.route })));

const roleGuardOf = (key) => {
    const found = routes.find((r) => r.key === key);
    assert.ok(found, `${key} is not mounted on screeningRoutes`);
    const guards = found.route.stack.filter((s) => s.name === 'roleGuardMiddleware');
    assert.equal(guards.length, 1, `${key} must carry exactly one role guard`);
    return guards[0].handle;
};

// Runs the guard alone and reports whether it let the request on.
const admits = (key, user) => {
    let passed = false;
    const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
    };
    roleGuardOf(key)({ user }, res, () => { passed = true; });
    if (!passed) assert.equal(res.statusCode, 403, `${key} refused with ${res.statusCode}, expected 403`);
    return passed;
};

const RECRUITER = { userId: 'u-rec', role: 'recruiter' };

test('every screening route is sorted into read/review, rubric-write or admin-only', () => {
    const known = [...READ_AND_REVIEW, ...RUBRIC_WRITE, ...ADMIN_ONLY].sort();
    assert.deepEqual(routes.map((r) => r.key).sort(), known);
});

test('a recruiter can read the rubric and work the review queue', () => {
    for (const key of READ_AND_REVIEW) {
        assert.equal(admits(key, RECRUITER), true, `${key} refused a recruiter`);
    }
});

test('a recruiter cannot compile, edit, freeze, or run the cohort analysis', () => {
    for (const key of [...RUBRIC_WRITE, ...ADMIN_ONLY]) {
        assert.equal(admits(key, RECRUITER), false, `${key} let a recruiter through`);
    }
});

test('every rubric role keeps both the read and the write routes', () => {
    for (const role of RUBRIC_ROLES) {
        for (const key of [...READ_AND_REVIEW, ...RUBRIC_WRITE]) {
            assert.equal(admits(key, { userId: `u-${role}`, role }), true, `${key} refused ${role}`);
        }
    }
});

test('the read routes are not open to every signed-in user', () => {
    for (const role of ['candidate', 'employee', 'bdm']) {
        for (const key of READ_AND_REVIEW) {
            assert.equal(admits(key, { userId: `u-${role}`, role }), false, `${key} let ${role} through`);
        }
    }
});
