'use strict';
/**
 * What the real routes answer to each kind of visitor: no password hash, no photo
 * bytes in a list, and for a recruiter only the names they need. Only the database is fake.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const express = require('express');
const bcrypt = require('bcryptjs');

process.env.JWT_SECRET ||= 'ci';
const jwt = require('jsonwebtoken');
const HASH = bcrypt.hashSync('correct horse', 4);
const PNG = `data:image/png;base64,${Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')}`;
const spoc = { deactivatedAt: null, id: 'spoc1', name: 'Client Contact', email: 'c@example.com', password: HASH };
const calls = [];
let interviewFails = false;
let appliedWith = null;
let accessLevel = null;
const record = (name, answer) => async (args) => { calls.push({ name, args }); return typeof answer === 'function' ? answer(args) : answer; };
// Mirrors Prisma: a select returns only the chosen columns.
const project = (row, select) => (select ? Object.fromEntries(Object.keys(select).filter((k) => select[k]).map((k) => [k, row[k]])) : row);
const person = { resumeUrl: '/api/files/resumes/old.pdf', id: 'cand1', name: 'Asha', email: 'asha@example.com', phone: '1', password: HASH, photoUrl: null };
const applicationRow = { id: 'app1', jobId: 'job1', status: 'applied', photoUrl: PNG, companyRounds: '[]', job: { id: 'job1', title: 'QA', company: {} }, clientSubmission: null };
const prisma = new Proxy({
    company: { findUnique: record('company.findUnique', { id: 'co1', name: 'Co', companySpocs: [spoc], documents: [], groups: [], jobs: [] }), findMany: record('company.findMany', []) },
    companySpoc: { findMany: record('spocs', ({ where }) => (where?.deactivatedAt ? [] : [spoc])), findUnique: record('spoc', spoc), findFirst: record('spoc', spoc), update: record('spoc.update', spoc), count: record('spoc.count', 2) },
    job: { count: record('jobs.count', 1), findMany: record('jobs', [{ id: 'job1', companyId: 'co2', company: {} }]), findUnique: record('job', { id: 'job1', companyId: 'co1' }) },
    application: {
        findMany: record('applications', ({ select, include }) => [project({ ...applicationRow, reviewerAssignments: '[{"reviewerId":"super_admin-1"}]', nextFollowUpDate: new Date(), resumeUrl: appliedWith, candidate: project(person, (select || include)?.candidate?.select) }, select)]),
        count: record('applications.count', 1),
        groupBy: record('applications.groupBy', [{ status: 'on_hold', _count: { _all: 5 } }, { status: 'applied', _count: { _all: 2 } }]),
        findUnique: record('application', { ...applicationRow, interviewAssignmentId: 'as1', candidate: person }),
        update: record('application.update', {}),
        updateMany: record('applications.updateMany', {}),
    },
    role: { findUnique: async () => accessLevel && { permissions: [{ accessLevel }] } },
    staff: { findUnique: record('staff', null), findMany: record('staff.findMany', []) },
    candidate: { findUnique: record('candidate', person), update: record('candidate.update', ({ data }) => ({ ...person, ...data })) },
    interviewAssignment: {
        findMany: record('assignments', []),
        findFirst: record('assignment', { id: 'as1', applicationId: 'app1', status: 'COMPLETED', settings: '{"completeBy":"2020-01-01T00:00:00Z"}', mcqQuestions: '[]' }),
        findUnique: record('assignment', { id: 'as1', applicationId: 'app1', interviewId: 'int1', settings: '{"mcqQuestions":0}', status: 'COMPLETED' }),
        update: record('assignment.update', {}),
        create: record('assignment.create', { id: 'as2' }),
    },
    activityLog: { create: record('activity', {}), findMany: record('activities', []) },
    interview: { findUnique: record('interview', { id: 'int1', candidateId: 'cand1' }), update: record('interview.update', () => { if (interviewFails) throw new Error('no'); return {}; }) },
    $executeRaw: record('raw', 1),
    videoRoom: { findMany: record('videoRoom.findMany', []) },
    clientSubmission: { findMany: record('submissions', []), count: record('submissions.count', 0) },
}, { get: (t, k) => t[k] || new Proxy({}, { get: () => async () => null }) });
const stub = (request, exports) => {
    const filename = require.resolve(request);
    require.cache[filename] = Object.assign(new Module(filename), { filename, loaded: true, exports });
};
stub('../utils/prismaClient', prisma);
// Nothing here may leave the machine: no email, no model call.
stub('../services/emailService', new Proxy({}, { get: (_t, name) => (name === 'isEmailTestingMode' ? () => false : async () => ({})) }));
stub('../services/groq', { ...require('../services/groq'), generateMcqQuestions: async () => [], generateReport: async () => null });

const app = express();
app.use(express.json({ limit: '5mb' }));
app.use('/api', require('../routes/api'));
let base;
let server;
test.before(async () => {
    server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}/api`;
});
test.after(() => server.close());

const tokenFor = (role, extra = {}) => jwt.sign({ userId: `${role}-1`, role, roles: [role], portal: role === 'candidate' ? 'candidate' : 'staff', companyIds: ['co1'], ...extra }, process.env.JWT_SECRET);
const call = async (path, { as, method = 'GET', body } = {}) => {
    calls.length = 0;
    const res = await fetch(base + path, { method, headers: { ...(as && { authorization: `Bearer ${as}` }), ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body) });
    const buffer = Buffer.from(await res.arrayBuffer());
    let json = null;
    try { json = JSON.parse(buffer.toString()); } catch { /* a spreadsheet */ }
    return { status: res.status, buffer, text: buffer.toString(), json };
};
const argsOf = (name) => calls.find((c) => c.name === name)?.args;

test('no answer about a company or a volume candidate carries a password hash', async () => {
    const as = tokenFor('super_admin');
    for (const path of ['/companies/co1', '/companies/co1/spocs', '/volume-hiring/candidates']) {
        const res = await call(path, { as });
        assert.equal(res.status, 200, `${path}: ${res.text}`);
        assert.ok(!res.text.includes(HASH), `${path} carries a password hash`);
    }
    const off = await call('/companies/co1/spocs/spoc1/deactivate', { as, method: 'POST' });
    assert.equal(off.status, 200, off.text);
    assert.ok(!off.text.includes(HASH));
});

test('an export cannot be asked for a column the page does not offer', async () => {
    const { xlsxBufferToGrid } = require('../utils/xlsxGrid');
    const res = await call('/volume-hiring/export-excel', { as: tokenFor('super_admin'), method: 'POST', body: { columns: ['candidateName', 'photoUrl', 'candidate'] } });
    assert.equal(res.status, 200, res.text.slice(0, 200));
    assert.ok(argsOf('applications').include.candidate.select, 'the export reads chosen fields only');
    assert.ok(!argsOf('applications').include.candidate.select.password);
    const grid = JSON.stringify(await xlsxBufferToGrid(res.buffer));
    assert.ok(!grid.includes('data:image') && !grid.includes(HASH), grid);
});

test('an applicant list leaves the photo out', async () => {
    for (const path of ['/applications/all', '/applications/job/job1']) {
        const res = await call(path, { as: tokenFor('super_admin') });
        assert.equal(res.status, 200, res.text);
        assert.equal(res.json.length, 1);
        assert.ok(!res.text.includes('data:image'), `${path} carries the photo`);
    }
    for (const path of ['/admin/dashboard', '/applications/upcoming-follow-ups', '/applications/my-reviews']) {
        const res = await call(path, { as: tokenFor('super_admin') });
        assert.equal(res.status, 200, res.text);
        assert.ok(res.text.includes('app1') && !res.text.includes('data:image'), `${path}: ${res.text.slice(0, 300)}`);
    }
    assert.equal((await call('/admin/recent-activity', { as: tokenFor('super_admin') })).status, 200);
    assert.ok(argsOf('activities').include.application.select, 'the activity list reads chosen columns only');
});

test('an applicant list carries what a row shows and none of the application text', async () => {
    const as = tokenFor('super_admin');
    applicationRow.atsBreakdown = JSON.stringify({ engine: 'advanced', p0Score: 81, scoreExplanation: { line: 'long' } });
    applicationRow.resumeText = 'the whole resume';
    try {
        for (const path of ['/applications/all', '/applications/job/job1', '/admin/dashboard']) {
            const { json, text } = await call(path, { as });
            const [row] = json.recentApplications || json;
            assert.deepEqual([row.id, row.candidate.name, row.job.title], ['app1', 'Asha', 'QA'], path);
            assert.deepEqual(JSON.parse(row.atsBreakdown), { engine: 'advanced', p0Score: 81 }, path);
            assert.ok(!text.includes('the whole resume') && !text.includes('reviewerAssignments'), path);
        }
        for (const path of ['/applications/upcoming-follow-ups', '/applications/my-reviews']) {
            const { text } = await call(path, { as });
            assert.ok(!text.includes('the whole resume') && !text.includes('atsBreakdown'), path);
        }
    } finally { delete applicationRow.atsBreakdown; delete applicationRow.resumeText; }
});

test('the dashboard counts every status that occurs, for the job asked about', async () => {
    const res = await call('/admin/dashboard?jobId=job1', { as: tokenFor('super_admin') });
    assert.deepEqual(res.json.pipeline, { on_hold: 5, applied: 2 });
    assert.deepEqual(argsOf('applications.groupBy').where, { jobId: 'job1' });
});

test('the list behind a dashboard segment holds the people the segment counts', async () => {
    const as = tokenFor('super_admin');
    for (const path of ['/applications/all', '/applications/job/job1']) {
        for (const status of ['applied', 'ats_reviewed', 'under_review', 'interview_assigned', 'interview_in_progress', 'interview_completed', 'shortlisted', 'on_hold', 'hired']) {
            await call(`${path}?status=${status}`, { as });
            assert.deepEqual(argsOf('applications').where.AND[0], { status }, `${path} ${status}`);
        }
        // Finished client rounds are a different question, asked by their own name. The row here has none.
        assert.deepEqual((await call(`${path}?status=client_interview_completed`, { as })).json, []);
    }
});

test('a company user\'s selected count stays inside the applications sent to them', async () => {
    const as = tokenFor('company_admin', { companyId: 'co1', portal: 'client' });
    assert.equal((await call('/admin/dashboard', { as })).status, 200);
    const selected = calls.filter((c) => c.name === 'applications.count').map((c) => c.args.where).find((w) => w.AND);
    assert.deepEqual(selected.AND[0].OR, [{ clientSubmission: { isNot: null } }, { pipelineStage: 'client_submission' }]);
    assert.equal(selected.AND[1].OR.length, 2);
});

test('a recruiter reads the pipeline stages and staff names, never a company list or other users', async () => {
    const as = tokenFor('recruiter');
    assert.equal((await call('/jobs/pipeline-stages', { as })).status, 200);
    assert.equal((await call('/users?role=spoc', { as })).status, 200);
    const { where, select } = argsOf('staff.findMany');
    assert.ok(where.role.in.includes('employee') && !where.role.in.includes('spoc'));
    assert.deepEqual(Object.keys(select).filter((k) => select[k]).sort(), ['email', 'id', 'name', 'role']);
    assert.equal((await call('/users', { as: tokenFor('candidate') })).status, 403);
});

test('a candidate login carries the candidate role', async () => {
    const res = await call('/auth/login', { method: 'POST', body: { email: person.email, password: 'correct horse' } });
    assert.equal(res.status, 200, res.text);
    const token = jwt.verify(res.json.token, process.env.JWT_SECRET);
    assert.equal(token.role, 'candidate');
    assert.deepEqual(token.roles, ['candidate']);
    assert.equal(res.json.user.role, 'candidate');
});

test('the video room list is limited to the rooms of the caller', async () => {
    assert.equal((await call('/video-rooms', { as: tokenFor('recruitment_manager') })).status, 200);
    assert.equal(argsOf('videoRoom.findMany').where.createdById, 'recruitment_manager-1');
});

test('a list answers a senseless page and caps a huge one', async () => {
    const as = tokenFor('super_admin');
    for (const path of ['/volume-hiring/candidates', '/client-submissions']) {
        const name = path.includes('volume') ? 'applications' : 'submissions';
        assert.equal((await call(`${path}?page=-3&limit=abc`, { as })).status, 200, path);
        assert.equal(argsOf(name).skip, 0);
        await call(`${path}?page=2&limit=100000`, { as });
        assert.deepEqual([argsOf(name).take, argsOf(name).skip], [500, 500]);
    }
});

test('an import is limited in size and to the clients of the caller', async () => {
    const importOf = (n, as) => call('/volume-hiring/commit-import', { as, method: 'POST', body: { jobId: 'job1', records: Array.from({ length: n }, () => ({})) } });
    assert.equal((await importOf(5001, tokenFor('super_admin'))).status, 413);
    process.env.DEMO_MODE = 'true';
    try { assert.equal((await importOf(201, tokenFor('super_admin'))).status, 413); } finally { delete process.env.DEMO_MODE; }
    assert.equal((await importOf(1, tokenFor('hr_admin'))).status, 403, 'job1 belongs to co2, the caller has co1');
});

test('a profile photo has to be a picture', async () => {
    const as = tokenFor('candidate', { userId: 'cand1' });
    const photo = (body) => call('/user/photo', { as, method: 'POST', body });
    assert.equal((await photo({ photo: PNG })).status, 200);
    assert.equal(argsOf('candidate.update').data.photoUrl, PNG);
    assert.equal((await photo({ photo: 'https://tracker.example/x.gif' })).status, 415);
    assert.equal((await photo({ photo: `data:image/png;base64,${Buffer.from('<svg onload=x>').toString('base64')}` })).status, 415);
    assert.equal((await photo({ photo: `data:image/png;base64,${Buffer.concat([Buffer.from('89504e47', 'hex'), Buffer.alloc(1024 * 1024)]).toString('base64')}` })).status, 413);
    assert.equal((await call('/user/profile', { as, method: 'PUT', body: { name: 'Asha', photoUrl: 'https://tracker.example/x.gif' } })).status, 200);
    assert.equal(argsOf('candidate.update').data.photoUrl, undefined);
});

test('a candidate can change their password on the profile page', async () => {
    const as = tokenFor('candidate', { userId: 'cand1' });
    assert.equal((await call('/user/profile', { as, method: 'PUT', body: { name: 'Asha', password: 'a-new-password' } })).status, 200);
    assert.ok(!('mustChangePassword' in argsOf('candidate.update').data));
});

test('a company filter never reaches a client the caller is not allocated to', async () => {
    const as = tokenFor('hr_admin');
    await call('/volume-hiring/candidates?companyId=co2', { as });
    assert.deepEqual(argsOf('applications').where.job.companyId, { in: [] });
    await call('/volume-hiring/candidates?companyId=co1', { as });
    assert.deepEqual(argsOf('applications').where.job.companyId, { in: ['co1'] });
    await call('/volume-hiring/export-excel', { as, method: 'POST', body: { filters: { companyId: 'co2' } } });
    assert.deepEqual(argsOf('applications').where.job.companyId, { in: [] });
});

test('a proctoring picture is stored, and only for the interview of the caller', async () => {
    const snapshot = (userId, imageData = 'data:image/jpeg;base64,AAAA') => call('/proctoring/snapshot', { as: tokenFor('candidate', { userId }), method: 'POST', body: { interviewId: 'int1', round: 'chat', imageData } });
    assert.equal((await snapshot('cand1')).status, 200);
    assert.ok(argsOf('raw'));
    assert.equal((await snapshot('someone-else')).status, 404);
    assert.equal((await snapshot('cand1', `data:image/jpeg;base64,${'A'.repeat(100000)}`)).status, 413);
});

test('a second interview attempt frees the old assignment before the new one takes its ids', async () => {
    const again = () => call('/applications/app1/reassign-interview', { as: tokenFor('super_admin'), method: 'POST', body: { reason: 'Power cut', completeBy: new Date(Date.now() + 86400000), sendApplicantEmail: false } });
    const res = await again();
    assert.equal(res.status, 200, res.text);
    const order = calls.map((c) => c.name);
    assert.ok(order.indexOf('assignment.update') < order.indexOf('assignment.create'), order.join());
    const { applicationId, interviewId, status } = argsOf('assignment.update').data;
    assert.deepEqual([applicationId, interviewId, status], [null, null, 'REASSIGNED']);

    // Prisma refuses a column the model does not have, and a plain null in a Json column.
    const { Prisma } = require('@prisma/client');
    const columns = Prisma.dmmf.datamodel.models.find((m) => m.name === 'Interview').fields.map((f) => f.name);
    const reset = argsOf('interview.update').data;
    assert.deepEqual(Object.keys(reset).filter((k) => !columns.includes(k)), []);
    assert.equal(reset.proctoringSnapshots, Prisma.DbNull);

    interviewFails = true;
    try { assert.equal((await again()).status, 500); } finally { interviewFails = false; }
    assert.equal(argsOf('assignment.update'), undefined, 'a failed attempt leaves the old assignment alone');
});

test('looking at a finished interview after its deadline does not mark it expired', async () => {
    const res = await call('/interview/int1', { as: tokenFor('candidate', { userId: 'cand1' }) });
    assert.ok(argsOf('assignment'), res.text);
    assert.equal(argsOf('assignment.update'), undefined);
});

test('a replaced resume is deleted, unless an application was made with it', async () => {
    const { storage } = require('../services/screeningBridge').getServices();
    const removed = [];
    Object.assign(storage, { put: async () => ({ url: '/api/files/resumes/new.pdf' }), remove: async (key) => { removed.push(key); } });
    const pdf = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'demo', 'candidate-aditi-kulkarni.pdf'));
    const replace = async () => {
        const form = new FormData();
        form.append('resume', new Blob([pdf], { type: 'application/pdf' }), 'cv.pdf');
        const res = await fetch(`${base}/user/resume`, { method: 'POST', headers: { authorization: `Bearer ${tokenFor('candidate', { userId: 'cand1' })}` }, body: form });
        assert.equal(res.status, 200, await res.text());
    };
    appliedWith = person.resumeUrl;
    try { await replace(); assert.deepEqual(removed, []); } finally { appliedWith = null; }
    await replace();
    assert.deepEqual(removed, ['resumes/old.pdf']);
});

test('the internal staff accounts are closed to a client company, whatever its role may do', async (t) => {
    accessLevel = 'edit';
    t.after(() => { accessLevel = null; });
    for (const role of ['company_admin', 'company_hr', 'spoc']) {
        const as = tokenFor(role, { companyId: 'co1', portal: 'client' });
        for (const [method, path] of [['GET', ''], ['POST', ''], ['PUT', '/s1'], ['POST', '/s1/resend-welcome'], ['PATCH', '/s1/deactivate'], ['PATCH', '/s1/activate']]) {
            const res = await call(`/admin/staff${path}`, { as, method, body: method === 'GET' ? undefined : {} });
            assert.equal(res.status, 403, `${role} ${method} ${path}: ${res.text}`);
            assert.equal(argsOf('staff.findMany'), undefined);
        }
    }
    assert.equal((await call('/admin/staff', { as: tokenFor('recruitment_manager') })).status, 200, 'an internal role with the permission');
});
