'use strict';
// demo:init and the reset against an in-memory database: what they refuse, and that
// a failure or an overlap leaves the old demo whole.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Prisma } = require('@prisma/client');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://ci:ci@localhost:5432/ci';
const { resetDemo, initDemo, removeOldFiles } = require('./reset');
const { createSupabaseStorage } = require('../storage/supabaseStorage');
const { WIPED, PARTLY_WIPED, modelName } = require('./seed');
const { buildDemoRows, INSERT_ORDER, applicationId } = require('./data');
const { DEMO_MARKER, DEMO_ACCOUNT_IDS, DEMO_JOB_IDS } = require('./config');
const { APPLICANTS } = require('../../demo/content');
const snapshots = require('../../demo/snapshots');

const ENV = { DEMO_MODE: 'true', ENCRYPTION_KEY: 'a'.repeat(64) };
const quiet = async (fn) => {
    const saved = [console.log, console.warn, console.error];
    console.log = console.warn = console.error = () => {};
    try { return await fn(); } finally { [console.log, console.warn, console.error] = saved; }
};

const matches = (row, where = {}) => Object.entries(where).every(([k, v]) => {
    if (v && typeof v === 'object' && 'not' in v) return row[k] !== v.not;
    if (v && typeof v === 'object' && 'lt' in v) return row[k] < v.lt;
    return row[k] === v;
});

/** Tables as arrays; a transaction works on a copy that is only kept if it succeeds. */
function fakePrisma({ tables = {}, locked = true, failOn = null } = {}) {
    const state = { tables, commits: 0, attempts: 0 };
    const clientOver = (get) => new Proxy({
        $queryRaw: async (strings) => (/advisory/.test(strings.join('')) ? [{ locked }] : [{ notes: null }]),
        $executeRawUnsafe: async () => 0,
    }, {
        get: (target, name) => target[name] || {
            count: async () => (get()[name] || []).length,
            findUnique: async ({ where }) => (get()[name] || []).find((r) => matches(r, where.type_normalizedLabel || where)) || null,
            create: async ({ data }) => { (get()[name] = get()[name] || []).push(data); return data; },
            createMany: async ({ data }) => {
                const err = failOn && failOn(name, state.attempts);
                if (err) throw err;
                get()[name] = [...(get()[name] || []), ...data];
            },
            deleteMany: async ({ where }) => { get()[name] = (get()[name] || []).filter((r) => !matches(r, where)); },
        },
    });
    const prisma = clientOver(() => state.tables);
    return new Proxy(prisma, {
        get: (target, name) => {
            if (name === 'state') return state;
            if (name !== '$transaction') return target[name];
            return async (fn) => {
                state.attempts += 1;
                const draft = Object.fromEntries(Object.entries(state.tables).map(([k, v]) => [k, [...v]]));
                const result = await fn(clientOver(() => draft));
                state.tables = draft; state.commits += 1;
                return result;
            };
        },
    });
}

function fakeStorage(existing = []) {
    const files = new Map(existing.map((f) => [f.key, f]));
    let n = 0;
    return {
        files,
        put: async (buffer, { fileName, prefix }) => { const key = `${prefix}/new-${n += 1}-${fileName}`; files.set(key, { key, createdAt: new Date() }); return { key, url: `/api/files/${key}` }; },
        list: async (prefix) => [...files.values()].filter((f) => f.key.startsWith(`${prefix}/`)),
        removeMany: async (keys) => keys.filter((k) => files.delete(k)).length,
    };
}
const marked = () => ({ jobOption: [{ ...DEMO_MARKER }, { type: 'city', normalizedLabel: 'typed by a visitor' }], staff: [{ id: 'old' }], candidate: [{ id: 'old' }] });
const rejectsWith = (promise, code) => assert.rejects(promise, (err) => err.code === code && err.status >= 400);

test('reset refuses without DEMO_MODE and without the marker, before touching anything', async () => {
    const storage = fakeStorage();
    const prisma = fakePrisma({ tables: { staff: [{ id: 'real' }], candidate: [{ id: 'real' }] } });
    await rejectsWith(resetDemo({ prisma, storage, snapshots, env: { ...ENV, DEMO_MODE: undefined } }), 'NOT_DEMO_MODE');
    await rejectsWith(resetDemo({ prisma, storage, snapshots, env: ENV }), 'NOT_A_DEMO_DATABASE');
    assert.equal(storage.files.size, 0);
    assert.equal(prisma.state.attempts, 0);
    assert.deepEqual(prisma.state.tables.staff, [{ id: 'real' }]);
});

test('demo:init refuses without DEMO_MODE and on any database that holds something', async () => {
    await rejectsWith(initDemo({ prisma: fakePrisma(), storage: fakeStorage(), snapshots, env: {} }), 'NOT_DEMO_MODE');
    for (const tables of [{ staff: [{ id: 'x' }] }, { candidate: [{ id: 'x' }] }, { company: [{ id: 'x' }], job: [{ id: 'x' }] }, { notification: [{ id: 'x' }] }]) {
        const prisma = fakePrisma({ tables });
        await rejectsWith(initDemo({ prisma, storage: fakeStorage(), snapshots, env: ENV }), 'DATABASE_NOT_EMPTY');
        assert.equal(prisma.state.attempts, 0);
    }
});

test('demo:init marks and seeds an empty database; reset then replaces visitors\' rows and files', async () => {
    // The reference data db:deploy writes does not count as something.
    const storage = fakeStorage(); const prisma = fakePrisma({ tables: { role: [{ id: 'r' }], rolePermission: [{ id: 'p' }], legalSetting: [{ id: 'l' }] } });
    await initDemo({ prisma, storage, snapshots, env: ENV });
    const { tables } = prisma.state;
    assert.equal(tables.jobOption.filter((o) => o.type === DEMO_MARKER.type).length, 1);
    assert.equal(tables.candidate.find((c) => c.id === DEMO_ACCOUNT_IDS.candidate).email, 'candidate@ats.demo');
    const seeded = Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length]));

    tables.candidate.push({ id: 'visitor', photoUrl: 'data:image/jpeg;base64,PICTURE' });
    tables.interview.push({ id: 'visitor-interview', proctoringSnapshots: [{ imageData: 'PICTURE' }] });
    tables.application.push({ id: 'visitor-application', interviewResults: '{"aiInterviewHistory":[{"archivedInterview":{"proctoringSnapshots":["PICTURE"]}}]}' });
    tables.aiUsageLog = [{ createdAt: new Date() }, { createdAt: new Date(Date.now() - 48 * 3600 * 1000) }];
    const longAgo = new Date(Date.now() - 3600 * 1000);
    for (const key of ['resumes/visitor.pdf', 'documents/visitor.pdf', 'elsewhere/keep.pdf']) storage.files.set(key, { key, createdAt: longAgo });
    storage.files.set('resumes/uploading-now.pdf', { key: 'resumes/uploading-now.pdf', createdAt: new Date() });

    const result = await quiet(() => resetDemo({ prisma, storage, snapshots, env: ENV }));
    assert.equal(result.ok, true);
    assert.equal(result.filesRemoved, 2);
    assert.ok(storage.files.has('elsewhere/keep.pdf') && storage.files.has('resumes/uploading-now.pdf'));
    assert.doesNotMatch(JSON.stringify(prisma.state.tables), /PICTURE/, 'no picture of a visitor outlives a reset');
    const after = Object.fromEntries(Object.entries(prisma.state.tables).map(([k, v]) => [k, v.length]));
    assert.equal(after.aiUsageLog, 1, 'today\'s usage still counts against the budget');
    for (const [table, count] of Object.entries(seeded)) if (table !== 'aiUsageLog') assert.equal(after[table], count, table);
    for (const row of prisma.state.tables.application) if (row.resumeUrl) assert.ok(storage.files.has(row.resumeUrl.replace('/api/files/', '')));
});

test('a storage demo:init did not mark loses no file, and one with files cannot be marked', async () => {
    const real = () => fakeStorage([{ key: 'resumes/real.pdf', createdAt: new Date(0) }]);
    const storage = real();
    const result = await quiet(() => resetDemo({ prisma: fakePrisma({ tables: marked() }), storage, snapshots, env: ENV }));
    assert.deepEqual([result.ok, result.filesRemoved], [true, 0]);
    assert.ok(storage.files.has('resumes/real.pdf'));

    const other = real();
    const prisma = fakePrisma();
    await rejectsWith(initDemo({ prisma, storage: other, snapshots, env: ENV }), 'STORAGE_NOT_EMPTY');
    assert.deepEqual([...other.files.keys()], ['resumes/real.pdf']);
    assert.equal(prisma.state.attempts, 0);
});

test('a demo:init that fails leaves nothing in the storage, and a new database can use a demo storage again', async () => {
    const storage = fakeStorage();
    await assert.rejects(quiet(() => initDemo({ prisma: fakePrisma({ failOn: (t) => t === 'job' && new Error('lost') }), storage, snapshots, env: ENV })), /lost/);
    assert.equal(storage.files.size, 0);
    await initDemo({ prisma: fakePrisma(), storage, snapshots, env: ENV });
    await initDemo({ prisma: fakePrisma(), storage, snapshots, env: ENV });
    assert.equal([...storage.files.keys()].filter((k) => k.startsWith('demo-marker/')).length, 1);
});

test('a failure midway keeps the old demo and removes the files it had uploaded', async () => {
    const prisma = fakePrisma({ tables: marked(), failOn: (table) => table === 'application' && new Error('connection lost') });
    const storage = fakeStorage([{ key: 'resumes/old.pdf', createdAt: new Date(0) }]);
    await assert.rejects(quiet(() => resetDemo({ prisma, storage, snapshots, env: ENV })), /connection lost/);
    assert.deepEqual(prisma.state.tables.staff, [{ id: 'old' }]);
    assert.deepEqual([...storage.files.keys()], ['resumes/old.pdf']);
    assert.equal(prisma.state.attempts, 1);
});

test('a lock conflict is tried again, and a second reset at the same time is refused', async () => {
    const conflict = Object.assign(new Error('deadlock'), { code: 'P2034' });
    const prisma = fakePrisma({ tables: marked(), failOn: (table, attempt) => attempt === 1 && table === 'candidate' && conflict });
    await quiet(() => resetDemo({ prisma, storage: fakeStorage(), snapshots, env: ENV }));
    assert.deepEqual([prisma.state.attempts, prisma.state.commits], [2, 1]);

    const busy = fakePrisma({ tables: marked(), locked: false });
    const storage = fakeStorage();
    await quiet(() => rejectsWith(resetDemo({ prisma: busy, storage, snapshots, env: ENV }), 'RESET_IN_PROGRESS'));
    assert.equal(storage.files.size, 0);
    assert.deepEqual(busy.state.tables.staff, [{ id: 'old' }]);
});

test('every model of the schema is cleared by a reset', () => {
    assert.deepEqual([...WIPED, ...PARTLY_WIPED].map(modelName).sort(), Prisma.dmmf.datamodel.models.map((m) => m.name).sort());
});

const build = (extra = {}) => Object.fromEntries(buildDemoRows({ now: new Date('2026-01-31T10:00:00Z'), snapshots, hashes: { demo: 'd', unusable: 'u' }, ...extra }));

test('seed rows: fictional people, fixed ids, valid columns, and only the demo logins have a usable password', () => {
    const rows = build();
    const fields = Object.fromEntries(Prisma.dmmf.datamodel.models.map((m) => [m.name, new Set(m.fields.map((f) => f.name))]));
    for (const [table, list] of Object.entries(rows)) {
        assert.ok(INSERT_ORDER.includes(table));
        for (const row of list) for (const key of Object.keys(row)) assert.ok(fields[modelName(table)].has(key), `${table}.${key}`);
    }
    for (const c of rows.candidate) assert.match(c.email, c.password === 'd' ? /^candidate@ats\.demo$/ : /@example\.(com|net|org)$/);
    assert.deepEqual(rows.staff.filter((s) => s.password === 'd').map((s) => s.role).sort(), ['recruiter', 'recruitment_manager']);
    assert.equal(rows.candidate.filter((c) => c.password === 'd').length, 1);
    assert.ok(rows.companySpoc.every((s) => s.password === 'u'));
    assert.equal(rows.application.filter((a) => a.candidateId === DEMO_ACCOUNT_IDS.candidate).length, 1);
    assert.equal(new Set(rows.candidate.map((c) => c.email)).size, rows.candidate.length);
    assert.equal(rows.job.filter((j) => j.status === 'published').length, 4);
    for (const [job, count] of [['backend', 15], ['node', 49]]) {
        assert.equal(APPLICANTS.filter((a) => a.job === job).length, count);
        assert.equal(rows.application.filter((a) => a.jobId === DEMO_JOB_IDS[job]).length, count, job);
    }
    const stagesOf = Object.fromEntries(rows.job.map((j) => [j.id, ['applied', ...JSON.parse(j.pipelineConfig).stages]]));
    for (const a of rows.application) assert.ok(stagesOf[a.jobId].includes(a.pipelineStage), `${a.pipelineStage} is not a stage of its job`);
    assert.equal(rows.application[0].id, build().application[0].id);
});

// The snapshots as they are before anything is screened, whatever the shipped ones hold.
const withoutScreening = () => {
    const copy = structuredClone(snapshots);
    for (const snapshot of Object.values(copy)) {
        Object.assign(snapshot, { rubric: null, rubricDecisions: [] });
        for (const a of Object.values(snapshot.applicants)) { delete a.score; a.application = { atsFailureReason: null }; }
    }
    return copy;
};

test('seed rows: a snapshot without screening results never claims a score', () => {
    const rows = build({ snapshots: withoutScreening() });
    assert.equal(rows.rubricVersion, undefined);
    assert.equal(rows.candidateScore, undefined);
    assert.ok(rows.application.every((a) => a.atsScore == null));
    assert.ok(rows.bulkUploadItem.every((i) => i.status !== 'scored'));
});

test('seed rows: the shipped snapshots seed every score they hold, each job under its own frozen rubric', () => {
    const rows = build();
    const scored = Object.entries(snapshots).flatMap(([job, { applicants }]) => Object.keys(applicants).filter((key) => applicants[key].score).map((key) => applicationId(key, job)));
    assert.equal(scored.length, 14 + 49);
    assert.deepEqual(rows.candidateScore.map((s) => s.applicationId).sort(), scored.sort());
    assert.deepEqual(rows.rubricVersion.map((r) => [r.jobId, r.status]), [[DEMO_JOB_IDS.backend, 'frozen'], [DEMO_JOB_IDS.node, 'frozen']]);
    for (const row of rows.application) assert.equal(row.atsScore != null, scored.includes(row.id), row.id);
    const rubricOf = Object.fromEntries(rows.rubricVersion.map((r) => [r.jobId, r.id]));
    const jobOf = Object.fromEntries(rows.application.map((a) => [a.id, a.jobId]));
    for (const s of rows.candidateScore) assert.equal(s.rubricVersionId, rubricOf[jobOf[s.applicationId]]);
});

test('seed rows: with screening results, each score hangs off its application and the frozen rubric', () => {
    const mine = withoutScreening();
    Object.assign(mine.backend, { rubric: { id: 'rubric-1', version: 1, jdHash: 'h', status: 'frozen', rules: [{ id: 'r1', ruleId: 'x', type: 'p0', description: 'd' }] } });
    Object.assign(mine.backend.applicants.A, { application: { atsScore: 80 }, score: { id: 's1', overallScore: 80, classification: 'P1', evidence: [{ id: 'e1', verdict: 'met' }], decisions: [{ action: 'candidate_scored' }] } });
    const rows = build({ snapshots: mine });
    assert.deepEqual(rows.candidateScore.map((s) => [s.id, s.applicationId, s.rubricVersionId]), [['s1', applicationId('A'), 'rubric-1']]);
    assert.equal(rows.evidenceItem[0].candidateScoreId, 's1');
    assert.equal(rows.rubricRule[0].rubricVersionId, 'rubric-1');
    assert.ok(rows.activityLog.some((l) => l.action === 'ats_scored' && l.applicationId === applicationId('A')));
});

test('the reset clears a visitor file whose name holds ".." with the others, and counts what went', async () => {
    const at = (name) => ({ id: name, name, created_at: '2026-01-02T03:04:05Z' });
    const bucket = { 'demo-marker': [at('demo.txt')], resumes: [at('1-my..cv.pdf'), at('2-plain.pdf'), at('3-seeded.pdf')], documents: [] };
    const deleted = [];
    const storage = createSupabaseStorage({
        url: 'https://storage.example.com', serviceKey: 'k',
        fetchImpl: async (url, init) => {
            const body = JSON.parse(init.body);
            if (init.method === 'DELETE') deleted.push(...body.prefixes);
            return { ok: true, json: async () => bucket[body.prefix] };
        },
    });
    const removed = await quiet(() => removeOldFiles(storage, { startedAt: new Date(), keys: ['resumes/3-seeded.pdf'] }));
    assert.deepEqual(deleted, ['resumes/1-my..cv.pdf', 'resumes/2-plain.pdf']);
    assert.equal(removed, 2);
});
