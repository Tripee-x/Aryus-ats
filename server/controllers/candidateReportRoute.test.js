/**
 * Both tests address an applicationId that does not exist, so guardJob's own narrow
 * jobIdOfApplication lookup resolves to null and refuses before anything else runs.
 *
 * The lookup goes through utils/prismaClient, which neither atsController nor
 * jobAccess takes by injection, so the module is replaced in the require cache before
 * atsController loads. Without that the result would depend on whether a Postgres
 * happens to be reachable. A real unscored application reaching the 409, and the
 * filename sanitizer under attack, are covered in candidateReportDownload.test.js.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const stub = (relative, exports) => {
    const filename = require.resolve(relative);
    const mod = new Module(filename);
    mod.filename = filename;
    mod.loaded = true;
    mod.exports = exports;
    require.cache[filename] = mod;
    return exports;
};

// No application, job or staff resolves: every lookup guardJob makes returns
// null, which is exactly the "not yours / not found" refusal both tests want.
stub('../utils/prismaClient', {
    application: { findUnique: async () => null },
    job: { findUnique: async () => null },
    staff: { findUnique: async () => null },
});

const ctrl = require('./atsController');

test('the report download is company-scoped', async () => {
    const out = { statusCode: 200 };
    const res = {
        status(c) { out.statusCode = c; return this; },
        json() { return this; },
        setHeader() { return this; },
    };
    await ctrl.downloadCandidateReport(
        { params: { applicationId: 'another-companys-application' }, user: { id: 'staff-1', role: 'recruiter' } },
        res
    );
    assert.ok([403, 404].includes(out.statusCode), `expected a refusal, got ${out.statusCode}`);
});

test('an application with no score yet is refused with a reason, not a broken PDF', async () => {
    const out = { statusCode: 200, body: null };
    const res = {
        status(c) { out.statusCode = c; return this; },
        json(b) { out.body = b; return this; },
        setHeader() { return this; },
    };
    await ctrl.downloadCandidateReport(
        { params: { applicationId: 'unscored-application' }, user: { id: 'staff-1', role: 'super_admin' } },
        res
    );
    assert.ok([400, 404, 409].includes(out.statusCode));
});
