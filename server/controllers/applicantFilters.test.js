'use strict';
/**
 * Every filter and sort of the applicants lists, for each option the two pages offer.
 *
 * Always: the query names only columns and relations the schema has, which a fake
 * database cannot tell. With TEST_DATABASE_URL (a local PostgreSQL the test may create
 * a schema in) the same requests also run against real tables.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Prisma, PrismaClient } = require('@prisma/client');

const DATABASE = process.env.TEST_DATABASE_URL;
const SCHEMA = 'applicant_filters_test';
const url = DATABASE && `${DATABASE.split('?')[0]}?schema=${SCHEMA}&connection_limit=3`;
const real = url && new PrismaClient({ datasources: { db: { url } } });

let asked = [];
const rowsOf = (model) => new Proxy({}, {
    get: (_t, op) => async (args) => {
        if (model === 'application') asked.push(args);
        return op === 'findMany' ? [] : op === 'findUnique' && model === 'job' ? { companyId: 'co-1', groupId: 'g-1' } : null;
    },
});
const fake = new Proxy({}, { get: (_t, model) => rowsOf(model) });
let db = fake;
const file = require.resolve('../utils/prismaClient');
require.cache[file] = { id: file, filename: file, loaded: true, exports: new Proxy({}, { get: (_t, key) => db[key] }) };
const { getAllApplicants, getApplicantsByJob } = require('./applicationController');

const pages = ['admin/ApplicantsPage.jsx', 'company/CompanyApplicantsPage.jsx'].map((p) => fs.readFileSync(path.join(__dirname, '../../client/src/pages', p), 'utf8'));
const offered = new Set(pages.flatMap((source) => [...source.matchAll(/<option value="([a-z_]*)"/g)].map((m) => m[1])));
const STATUSES = [...new Set([...offered, 'selected', 'ai_in_progress', 'constructor'])];
const RANGES = ['', ...new Set(pages.flatMap((source) => [...source.matchAll(/id: '([\d-]+|below_40)'/g)].map((m) => m[1])))];
const SORTS = ['date', 'atsScore', 'experience'].flatMap((sortBy) => ['asc', 'desc'].map((sortOrder) => ({ sortBy, sortOrder })));
const REQUESTS = [
    ...STATUSES.flatMap((status) => [{ status }, { status, includeRejected: 'true' }]),
    ...RANGES.map((atsRange) => ({ atsRange })), ...SORTS, { search: 'ASHA' }, { jobId: 'job-1' },
];
const USERS = {
    admin: { userId: 'u-1', role: 'super_admin', roles: ['super_admin'] },
    manager: { userId: 'u-2', role: 'recruitment_manager', roles: ['recruitment_manager'], companyIds: ['co-1'] },
    contact: { userId: 'u-3', role: 'spoc', roles: ['spoc'], companyId: 'co-1', groupId: 'g-1' },
};

async function list(handler, query, user = USERS.admin) {
    const out = { status: 200 };
    const res = { status(s) { out.status = s; return this; }, json(b) { out.body = b; return this; } };
    await handler({ query, params: { jobId: 'job-1' }, user }, res);
    assert.equal(out.status, 200, `${handler.name} ${JSON.stringify(query)}: ${JSON.stringify(out.body)}`);
    return out.body;
}
async function everyRequest() {
    for (const handler of [getAllApplicants, getApplicantsByJob]) {
        for (const user of Object.values(USERS)) for (const query of REQUESTS) await list(handler, query, user);
    }
}

const fieldsOf = Object.fromEntries(Prisma.dmmf.datamodel.models.map((m) => [m.name, Object.fromEntries(m.fields.map((f) => [f.name, f]))]));
function checkWhere(model, where) {
    for (const [key, value] of Object.entries(where || {})) {
        if (['AND', 'OR', 'NOT'].includes(key)) { for (const part of [].concat(value)) checkWhere(model, part); continue; }
        const field = fieldsOf[model][key];
        assert.ok(field, `${model} has no "${key}"`);
        if (field.kind === 'object' && value && !('is' in value) && !('isNot' in value)) checkWhere(field.type, value);
    }
}

test('every filter and sort asks only for what the schema has', async () => {
    assert.ok(offered.size >= 18 && RANGES.length === 5, 'the options were read from the pages');
    asked = [];
    await everyRequest();
    assert.equal(asked.length, REQUESTS.length * 6);
    for (const { where } of asked) checkWhere('Application', where);
});

test('every filter and sort against a real database', { skip: !real && 'needs TEST_DATABASE_URL' }, async (t) => {
    const drop = () => real.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await drop();
    t.after(async () => { db = fake; await drop(); await real.$disconnect(); });
    execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'db', 'push', '--skip-generate'], { cwd: path.join(__dirname, '..'), env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe' });
    db = real;

    await real.staff.create({ data: { id: 'u-1', name: 'Staff', email: 'staff@example.com', password: 'x', role: 'super_admin' } });
    await real.company.create({ data: { id: 'co-1', name: 'Sample Co' } });
    await real.companyGroup.create({ data: { id: 'g-1', groupId: 'GRP-1', groupName: 'Group', counter: 1, companyId: 'co-1' } });
    await real.job.create({ data: { id: 'job-1', title: 'Engineer', description: 'Build.', createdById: 'u-1', companyId: 'co-1', groupId: 'g-1' } });
    const add = async (id, data = {}, interview = null) => {
        await real.candidate.create({ data: { id: `c-${id}`, name: id, email: `${id}@example.com`, password: 'x' } });
        if (interview) await real.interviewAssignment.create({ data: { id: `as-${id}`, recruiterId: 'u-1', candidateEmail: `${id}@example.com`, jobRole: 'Engineer', accessKey: id, status: interview, applicationId: id } });
        await real.application.create({ data: { id, jobId: 'job-1', candidateId: `c-${id}`, status: 'applied', pipelineStage: 'applied', ...(interview && { interviewAssignmentId: `as-${id}` }), ...data } });
    };
    await add('asha', { atsScore: 85, totalExperience: 2, createdAt: new Date(1e12) });
    await add('invited', { status: 'interview_assigned', pipelineStage: 'ai_round', atsScore: 50, totalExperience: 9, createdAt: new Date(2e12) }, 'PENDING');
    await add('moved-on', { status: 'under_review', pipelineStage: 'client_submission', companyRounds: '[{"status":"scheduled"}]' }, 'COMPLETED');
    await add('in-review', { status: 'interview_completed', pipelineStage: 'ai_review' });
    await add('declined', { status: 'rejected' }, 'COMPLETED');

    await everyRequest();
    const names = async (query) => (await list(getAllApplicants, query)).map((a) => a.id);
    assert.deepEqual((await names({ status: 'ai_completed' })).sort(), ['in-review', 'moved-on']);
    assert.deepEqual((await names({ status: 'ai_completed', includeRejected: 'true' })).sort(), ['declined', 'in-review', 'moved-on']);
    assert.deepEqual(await names({ status: 'ai_round' }), ['invited']);
    assert.deepEqual(await names({ status: 'interview_scheduled' }), ['moved-on']);
    assert.deepEqual(await names({ status: 'sent_to_client' }), ['moved-on']);
    assert.deepEqual(await names({ status: 'closed' }), ['declined']);
    assert.deepEqual(await names({ atsRange: '80-100' }), ['asha']);
    assert.deepEqual(await names({ search: 'ASHA' }), ['asha']);
    assert.deepEqual((await names({ sortBy: 'experience', sortOrder: 'desc' })).slice(0, 2), ['invited', 'asha']);
    assert.deepEqual((await names({ sortBy: 'atsScore', sortOrder: 'desc' })).slice(0, 2), ['asha', 'invited']);
    assert.equal((await names({ sortBy: 'date', sortOrder: 'asc' }))[0], 'asha');
    assert.deepEqual((await list(getApplicantsByJob, {}, USERS.contact)).map((a) => a.id), ['moved-on'], 'a client contact sees only who was sent to them');
});
