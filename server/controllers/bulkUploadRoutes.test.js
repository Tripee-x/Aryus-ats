/**
 * The bulk routes are job-addressed (or batch-addressed, which resolves to a job), so
 * they go through the same guardJob call as manualUpload before touching data. The
 * first tests exercise that: refusals with no fixture behind the id at all (guardJob's
 * own "job not found" 404), a refusal where the id resolves but the caller is outside
 * its scope, and a request that passes the guard and is then refused on its own terms
 * (bulkParse's empty-upload guard).
 *
 * Neither atsController nor jobAccess/staffCompanyHelper takes its prisma client by
 * injection, so the module is replaced in the require cache before atsController (and
 * everything it requires) loads. That is test-local: `node --test` gives every test
 * file its own process. Without it, `job-1` below would have to be a real row in
 * whatever Postgres prismaClient.js points at.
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

// Only 'job-1' resolves. Every other id used below ('someone-elses-job',
// 'batch-1', 'someone-elses-batch', ...) is deliberately absent, so guardJob's
// own 404 is the refusal every test not explicitly probing 'job-1' gets.
// 'batch-empty' is the exception: a batch whose only row is an already-applied
// duplicate, so createBatchApplications' toScore comes back empty.
const batchUpdates = [];
// batch-paused: one item's ScoringJob is paused on billing, the other's isn't, so
// bulkStatus must report only the paused one as 'paused_billing'.
const batchPausedItems = [
    { id: 'item-paused', batchId: 'batch-paused', fileName: 'a.pdf', candidateName: null, candidateEmail: null, phone: null, status: 'scoring', applicationId: 'app-1', atsScore: null, failureReason: null },
    { id: 'item-not-paused', batchId: 'batch-paused', fileName: 'b.pdf', candidateName: null, candidateEmail: null, phone: null, status: 'scoring', applicationId: 'app-2', atsScore: null, failureReason: null },
];
// batch-scored: one row scored by the advanced engine twice (only the newest score is
// its headline), one legacy row with an atsScore but no CandidateScore, one row that
// never became an application.
const batchScoredItems = [
    { id: 'item-p0', batchId: 'batch-scored', fileName: 'a.pdf', candidateName: null, candidateEmail: null, phone: null, status: 'scored', applicationId: 'app-scored', atsScore: 61, failureReason: null },
    { id: 'item-legacy', batchId: 'batch-scored', fileName: 'b.pdf', candidateName: null, candidateEmail: null, phone: null, status: 'scored', applicationId: 'app-legacy', atsScore: 72, failureReason: null },
    { id: 'item-none', batchId: 'batch-scored', fileName: 'c.pdf', candidateName: null, candidateEmail: null, phone: null, status: 'failed', applicationId: null, atsScore: null, failureReason: 'Not a resume' },
];
const candidateScoreRows = [
    { applicationId: 'app-scored', createdAt: new Date('2026-09-20T00:00:00Z'), p0Score: 40, classification: 'Reject', scoreMetricsJson: { thresholds: { p0_threshold: 75 } } },
    { applicationId: 'app-scored', createdAt: new Date('2026-09-21T00:00:00Z'), p0Score: 68, classification: 'Baseline', scoreMetricsJson: { thresholds: { p0_threshold: 75 }, realized_score: 70, cap_reason: 'score_below_threshold' } },
];
const candidateScoreReads = [];
// Bulk commit carries the stored file and the batch's screening mode onto every
// application, the same way a single upload does. batch-store is a deferred batch;
// batch-ai is an ai_call batch. What createApplicationFromResume writes lands in
// these arrays.
const HEADER_RESUME = 'Priya Sample\npriya.sample@example.com | +91 90000 00001 | Pune, Maharashtra\nlinkedin.com/in/priya-sample | github.com/priyasample\nSoftware Engineer';
const candidateCreates = [];
const candidateUpdates = [];
const applicationCreates = [];
const itemUpdates = [];
const otherBatchWideReads = [];
const enqueued = [];
const applicationSelections = [];
const storeBatches = {
    'batch-store': {
        id: 'batch-store', jobId: 'job-1', screeningMode: 'deferred',
        job: { id: 'job-1', companyId: null, groupId: null },
        items: [{ id: 'item-store', batchId: 'batch-store', fileName: 'stored.pdf', resumeText: 'stored resume text', resumeUrl: '/uploads/resumes/stored-file.pdf', resumeHash: 'hash-recorded-at-parse' }],
    },
    // The candidate already has this exact resume on file, so the application reuses the
    // older stored file and the one parse stored for this row is owned by nobody.
    'batch-reuse': {
        id: 'batch-reuse', jobId: 'job-1', screeningMode: 'deferred',
        job: { id: 'job-1', companyId: null, groupId: null },
        items: [{ id: 'item-reuse', batchId: 'batch-reuse', fileName: 'again.pdf', resumeText: 'same resume text', resumeUrl: '/api/files/resumes/bulk-new.pdf' }],
    },
    // A resume whose header names a place, a LinkedIn and a GitHub, and one that names none.
    'batch-contact': {
        id: 'batch-contact', jobId: 'job-1', screeningMode: 'deferred',
        job: { id: 'job-1', companyId: null, groupId: null },
        items: [
            { id: 'item-contact', batchId: 'batch-contact', fileName: 'c1.pdf', resumeText: HEADER_RESUME, resumeUrl: '/uploads/resumes/c1.pdf' },
            { id: 'item-contact-existing', batchId: 'batch-contact', fileName: 'c2.pdf', resumeText: HEADER_RESUME, resumeUrl: '/uploads/resumes/c2.pdf' },
            { id: 'item-contact-bare', batchId: 'batch-contact', fileName: 'c3.pdf', resumeText: 'Plain Person\nplain.person@example.com\nSoftware Engineer', resumeUrl: '/uploads/resumes/c3.pdf' },
        ],
    },
    'batch-ai': {
        id: 'batch-ai', jobId: 'job-1', screeningMode: 'ai_call',
        job: { id: 'job-1', companyId: null, groupId: null },
        items: [
            { id: 'item-ai-phone', batchId: 'batch-ai', fileName: 'a.pdf', resumeText: 'resume a', resumeUrl: '/uploads/resumes/a.pdf' },
            { id: 'item-ai-nophone', batchId: 'batch-ai', fileName: 'b.pdf', resumeText: 'resume b', resumeUrl: '/uploads/resumes/b.pdf' },
        ],
    },
    // A batch still open for more chunks (status 'reviewing').
    'batch-append': {
        id: 'batch-append', jobId: 'job-1', status: 'reviewing', screeningMode: 'ai_call', totalCount: 1,
        job: { id: 'job-1', companyId: null, groupId: null },
        items: [],
    },
    // Same shape, but already committing: a chunk arriving late must be refused.
    'batch-committing': {
        id: 'batch-committing', jobId: 'job-1', status: 'committing', screeningMode: 'deferred', totalCount: 1,
        job: { id: 'job-1', companyId: null, groupId: null },
        items: [],
    },
};
const fakePrisma = {
    job: {
        findUnique: async ({ where }) => {
            if (where.id === 'job-1') return { id: 'job-1', companyId: null, groupId: null };
            // A published job, so bulkParse gets as far as parsing.
            if (where.id === 'job-open') return { id: 'job-open', companyId: null, groupId: null, status: 'published' };
            // A real job at another company, behind 'batch-other' below.
            if (where.id === 'job-other') return { id: 'job-other', companyId: 'company-other', groupId: null, status: 'published' };
            return null;
        },
    },
    bulkUploadBatch: {
        create: async ({ data }) => ({ id: 'batch-new', ...data }),
        findUnique: async ({ where, select }) => {
            // A batch that exists but sits on another company's job.
            // Every wide (non-select) read of it is recorded: a refusal must be
            // decided on the narrow jobId lookup alone, before any row is read.
            if (where.id === 'batch-other') {
                if (select) return { jobId: 'job-other' };
                otherBatchWideReads.push(where.id);
                return { id: 'batch-other', jobId: 'job-other', status: 'reviewing', screeningMode: 'deferred', totalCount: 1, job: { id: 'job-other', companyId: 'company-other', groupId: null }, items: [{ id: 'item-other', batchId: 'batch-other', fileName: 'other.pdf', resumeText: 'other resume text' }] };
            }
            if (where.id === 'batch-paused') {
                if (select) return { jobId: 'job-1' };
                return { id: 'batch-paused', jobId: 'job-1', totalCount: 2, status: 'scoring', items: batchPausedItems };
            }
            if (where.id === 'batch-scored') {
                if (select) return { jobId: 'job-1' };
                return { id: 'batch-scored', jobId: 'job-1', totalCount: 3, status: 'done', items: batchScoredItems };
            }
            if (storeBatches[where.id]) return select ? { jobId: 'job-1' } : storeBatches[where.id];
            if (where.id !== 'batch-empty') return null;
            if (select) return { jobId: 'job-1' };
            return {
                id: 'batch-empty',
                jobId: 'job-1',
                job: { id: 'job-1', companyId: null, groupId: null },
                items: [{ id: 'item-empty', batchId: 'batch-empty', fileName: 'dup.pdf', resumeText: 'some resume text' }],
            };
        },
        update: async ({ where, data }) => { batchUpdates.push({ where, data }); return { id: where.id, ...data }; },
    },
    scoringJob: {
        // An already-pending job, so enqueueScore hands it back without
        // creating a row or starting the worker's tick against this fake.
        findFirst: async ({ where }) => { enqueued.push(where.applicationId); return { id: `job-for-${where.applicationId}` }; },
        findMany: async ({ where }) => (
            where.bulkItemId?.in?.includes('item-paused') && where.status === 'paused_billing'
                ? [{ bulkItemId: 'item-paused' }]
                : []
        ),
    },
    candidateScore: {
        findMany: async ({ where, orderBy }) => {
            candidateScoreReads.push(where);
            const ids = where.applicationId?.in || [];
            const rows = candidateScoreRows.filter((r) => ids.includes(r.applicationId));
            return orderBy?.createdAt === 'desc' ? [...rows].sort((a, b) => b.createdAt - a.createdAt) : rows;
        },
    },
    bulkUploadItem: {
        create: async ({ data }) => ({ id: `item-${data.fileName}`, ...data }),
        update: async ({ where, data }) => { itemUpdates.push({ where, data }); return { id: where.id, ...data }; },
    },
    // Already-applied candidate: candidate.findUnique + application.findFirst
    // together are what createApplicationFromResume reads to answer
    // { duplicate: true } — the ordinary "already applied to this job" path,
    // not an error.
    candidate: {
        findUnique: async ({ where }) => {
            if (where.email === 'dup@example.com') return { id: 'cand-1', email: 'dup@example.com', resumeText: null };
            // Already on file with a location and no links.
            if (where.email === 'known.location@example.com') {
                return { id: 'cand-known', email: 'known.location@example.com', name: 'Priya Sample', location: 'Typed City', linkedIn: null, github: null, resumeText: null };
            }
            if (where.email === 'priya.reuse@example.com') {
                return { id: 'cand-reuse', email: 'priya.reuse@example.com', name: 'Priya Sample', resumeText: 'same resume text', resumeUrl: '/api/files/resumes/older.pdf', resumeFileName: 'older.pdf' };
            }
            return null;
        },
        create: async ({ data }) => { candidateCreates.push(data); return { id: `cand-${data.email}`, ...data }; },
        update: async ({ where, data }) => { candidateUpdates.push(data); return { id: where.id, ...data }; },
        // What still points at a URL after commit: only the older file here.
        count: async ({ where }) => (where.resumeUrl === '/api/files/resumes/older.pdf' ? 1 : 0),
    },
    application: {
        findFirst: async ({ where }) => (where.candidateId === 'cand-1' && where.jobId === 'job-1' ? { id: 'app-existing' } : null),
        create: async ({ data }) => { applicationCreates.push(data); return { id: `app-${applicationCreates.length}`, ...data }; },
        count: async ({ where }) => applicationCreates.filter((a) => a.resumeUrl === where.resumeUrl).length,
        // batchScoreJob's selection is recorded, not answered: an empty list keeps the
        // call from reaching the scoring queue.
        findMany: async ({ where }) => { applicationSelections.push(where); return []; },
    },
    staff: {
        findUnique: async () => null,
    },
    // findDuplicate's phone comparison: nobody else on the job here.
    $queryRaw: async () => [],
};

stub('../utils/prismaClient', fakePrisma);
// storage.remove is reached from bulk commit releasing a file no row kept;
// storage.put and extractResumeText from the parse test, which records
// every file that reached extraction or storage.
const removedKeys = [];
const extractedFiles = [];
const storedFiles = [];
stub('../services/screeningBridge', {
    getServices: () => ({
        storage: {
            remove: async (key) => { removedKeys.push(key); },
            put: async (buffer, { fileName }) => { storedFiles.push(fileName); return { url: `/api/files/resumes/${fileName}` }; },
        },
    }),
    // bulkParse extracts styles alongside text in one pass (screeningBridge's
    // extractResumeWithStyles).
    extractResumeWithStyles: async (buffer, fileName) => {
        extractedFiles.push(fileName);
        return {
            text: 'Priya Sample\npriya.sample@example.com\n+91 90000 00005\nSoftware Engineer at Example Corp',
            styledRuns: [],
            backgroundColor: undefined,
        };
    },
});

const ctrl = require('./atsController');

const res = () => {
    const out = { statusCode: 200, body: null };
    return {
        _out: out,
        status(code) { out.statusCode = code; return this; },
        json(payload) { out.body = payload; return this; },
    };
};

test('bulkParse refuses a job outside the uploader\'s scope', async () => {
    const r = res();
    await ctrl.bulkParse(
        { params: {}, body: { jobId: 'someone-elses-job' }, files: [], user: { id: 'staff-1', role: 'recruiter' } },
        r
    );
    assert.ok([403, 404].includes(r._out.statusCode),
        `expected a refusal, got ${r._out.statusCode}`);
});

test('bulkParse refuses an empty upload rather than creating an empty batch', async () => {
    const r = res();
    await ctrl.bulkParse({ params: {}, body: { jobId: 'job-1' }, files: [], user: { id: 'staff-1', role: 'super_admin' } }, r);
    assert.equal(r._out.statusCode, 400);
    assert.match(r._out.body.error, /at least one resume/i);
});

// ─── Chunked upload into one batch ──────────────────────────────────────────
test('bulkParse with a batchId reports the SAME batch id and needs no jobId of its own', async () => {
    const r = res();
    await ctrl.bulkParse(
        {
            params: {},
            body: { batchId: 'batch-append' }, // no jobId: it comes from the named batch
            files: [{ originalname: 'chunk2.pdf', buffer: Buffer.from('x') }],
            user: { id: 'staff-1', role: 'super_admin' },
        },
        r
    );
    assert.equal(r._out.statusCode, 200, JSON.stringify(r._out.body));
    assert.equal(r._out.body.batchId, 'batch-append');
});

test('bulkParse refuses a batchId that is not still reviewing', async () => {
    const r = res();
    await ctrl.bulkParse(
        {
            params: {},
            body: { batchId: 'batch-committing' },
            files: [{ originalname: 'late.pdf', buffer: Buffer.from('x') }],
            user: { id: 'staff-1', role: 'super_admin' },
        },
        r
    );
    assert.equal(r._out.statusCode, 400);
    assert.match(r._out.body.error, /no longer accepting files/i);
});

test('bulkParse refuses an unknown batchId', async () => {
    const r = res();
    await ctrl.bulkParse(
        {
            params: {},
            body: { batchId: 'batch-does-not-exist' },
            files: [{ originalname: 'x.pdf', buffer: Buffer.from('x') }],
            user: { id: 'staff-1', role: 'super_admin' },
        },
        r
    );
    assert.equal(r._out.statusCode, 404);
});

test('bulkCommit refuses rows that do not belong to the named batch', async () => {
    const r = res();
    await ctrl.bulkCommit(
        { params: { batchId: 'batch-1' }, body: { rows: [{ itemId: 'item-from-another-batch' }] }, user: { id: 'staff-1', role: 'super_admin' } },
        r
    );
    assert.ok([400, 403, 404].includes(r._out.statusCode),
        `expected a refusal, got ${r._out.statusCode}`);
});

test('bulkStatus is scoped too — another company\'s batch is not readable', async () => {
    const r = res();
    await ctrl.bulkStatus(
        { params: { batchId: 'someone-elses-batch' }, user: { id: 'staff-1', role: 'recruiter' } },
        r
    );
    assert.ok([403, 404].includes(r._out.statusCode),
        `expected a refusal, got ${r._out.statusCode}`);
});

// ─── A batch with nothing to score must still finish ───
test('bulkCommit marks a batch done when every row is a duplicate and nothing is left to score', async () => {
    const r = res();
    await ctrl.bulkCommit(
        {
            params: { batchId: 'batch-empty' },
            body: { rows: [{ itemId: 'item-empty', candidateName: 'Dup Person', candidateEmail: 'dup@example.com', phone: '555' }] },
            user: { id: 'staff-1', role: 'super_admin' },
        },
        r,
    );
    assert.equal(r._out.statusCode, 200, JSON.stringify(r._out.body));
    assert.equal(r._out.body.scoring, 0);
    const doneUpdate = batchUpdates.find((u) => u.where.id === 'batch-empty' && u.data.status === 'done');
    assert.ok(doneUpdate, 'a batch whose toScore came back empty must still be marked done, not left at committing forever');
});

// ─── Paused-billing items are visible, not stuck at 'scoring' ───
test('bulkStatus reports paused_billing when an item\'s ScoringJob is paused on billing', async () => {
    const r = res();
    await ctrl.bulkStatus(
        { params: { batchId: 'batch-paused' }, user: { id: 'staff-1', role: 'super_admin' } },
        r,
    );
    assert.equal(r._out.statusCode, 200, JSON.stringify(r._out.body));
    const items = r._out.body.items;
    assert.equal(items.find((i) => i.id === 'item-paused').status, 'paused_billing');
    assert.equal(items.find((i) => i.id === 'item-not-paused').status, 'scoring');
});

// ─── Bulk rows show P0 + band, not the banded number ───
test('bulkStatus gives each row the latest score\'s raw P0, band and threshold, and nothing for a legacy row', async () => {
    candidateScoreReads.length = 0;
    const r = res();
    await ctrl.bulkStatus(
        { params: { batchId: 'batch-scored' }, user: { id: 'staff-1', role: 'super_admin' } },
        r,
    );
    assert.equal(r._out.statusCode, 200, JSON.stringify(r._out.body));
    const byId = Object.fromEntries(r._out.body.items.map((i) => [i.id, i]));
    assert.deepEqual(
        [byId['item-p0'].p0Score, byId['item-p0'].band, byId['item-p0'].p0Threshold],
        [68, 'Baseline', 75],
        'the newest CandidateScore is the headline, not an older one',
    );
    // The banded number stays on the row as the legacy fallback.
    assert.equal(byId['item-p0'].atsScore, 61);
    assert.deepEqual([byId['item-legacy'].p0Score, byId['item-legacy'].band, byId['item-legacy'].p0Threshold], [null, null, null]);
    assert.equal(byId['item-legacy'].atsScore, 72);
    assert.deepEqual([byId['item-none'].p0Score, byId['item-none'].band, byId['item-none'].p0Threshold], [null, null, null]);
    // One read for the whole batch, only for rows that became applications.
    assert.equal(candidateScoreReads.length, 1);
    assert.deepEqual(candidateScoreReads[0].applicationId.in.sort(), ['app-legacy', 'app-scored']);
});

// A low match in the bulk list says how far the rubric had got before the requirement
// lowered it, so its tooltip is as specific as the applicants table's. Both figures are on the
// score row the route already reads (scoreMetricsJson), so it costs no extra query.
test('bulkStatus rows carry the rubric score before a requirement lowered the headline, and the cap reason', async () => {
    const r = res();
    await ctrl.bulkStatus(
        { params: { batchId: 'batch-scored' }, user: { id: 'staff-1', role: 'super_admin' } },
        r,
    );
    const byId = Object.fromEntries(r._out.body.items.map((i) => [i.id, i]));
    assert.deepEqual([byId['item-p0'].realizedScore, byId['item-p0'].capReason], [70, 'score_below_threshold']);
    // A legacy row and a row that never became an application have nothing to say, and say null (not 0).
    assert.deepEqual([byId['item-legacy'].realizedScore, byId['item-legacy'].capReason], [null, null]);
    assert.deepEqual([byId['item-none'].realizedScore, byId['item-none'].capReason], [null, null]);
});

test('batchScoreJob does not open one model call per pending application', async () => {
    const source = require('fs').readFileSync(require('path').join(__dirname, 'atsController.js'), 'utf8');
    const batchBody = source.slice(source.indexOf('const batchScoreJob'), source.indexOf('const parseResume'));
    // batchScoreJob does not open a model call per application itself. Each becomes a
    // durable, leased ScoringJob row (services/jobs/scoringQueue.js), so a restart
    // mid-run does not lose track of who was queued.
    assert.ok(
        batchBody.includes('getScoringQueue') && batchBody.includes('enqueueScore'),
        'batchScoreJob must queue each application through the durable scoring worker'
    );
    assert.ok(
        !/Promise\.all\(\s*promises\s*\)/.test(batchBody),
        'the unbounded Promise.all over every application must be gone'
    );
    assert.ok(
        !batchBody.includes('mapWithConcurrency'),
        'batchScoreJob must not call processATSScore in-process any more — the worker paces this now'
    );
});

// ─── Rescore a re-frozen job's already-scored applications ───
// A re-freeze enqueues only applications still waiting; the ones scored on the
// old rubric keep their old score unless batch-score can select them too.
test('batchScoreJob selects only unscored applications by default', async () => {
    applicationSelections.length = 0;
    const r = res();
    await ctrl.batchScoreJob({ params: { jobId: 'job-1' }, query: {}, user: { id: 'staff-1', role: 'super_admin' } }, r);
    assert.equal(r._out.statusCode, 200, JSON.stringify(r._out.body));
    assert.deepEqual(applicationSelections, [{ jobId: 'job-1', atsScore: null }]);
});

test('batchScoreJob with ?all=true selects every application on the job, scored or not', async () => {
    applicationSelections.length = 0;
    const r = res();
    await ctrl.batchScoreJob({ params: { jobId: 'job-1' }, query: { all: 'true' }, user: { id: 'staff-1', role: 'super_admin' } }, r);
    assert.equal(r._out.statusCode, 200, JSON.stringify(r._out.body));
    assert.deepEqual(applicationSelections, [{ jobId: 'job-1' }]);
});

// ─── One upload path for single and bulk ───
test('bulkParse refuses a screening mode a batch cannot use', async () => {
    const r = res();
    await ctrl.bulkParse(
        {
            params: {},
            body: { jobId: 'job-1', screeningMode: 'manual' },
            files: [{ originalname: 'a.pdf', buffer: Buffer.from('%PDF') }],
            user: { userId: 'staff-1', role: 'super_admin' },
        },
        r,
    );
    assert.equal(r._out.statusCode, 400);
    assert.match(r._out.body.error, /score now|AI phone screening/i);
});

test('bulkCommit passes the stored file and the batch screening mode into the application', async () => {
    const before = applicationCreates.length;
    const r = res();
    await ctrl.bulkCommit(
        {
            params: { batchId: 'batch-store' },
            body: { rows: [{ itemId: 'item-store', candidateName: 'Priya Sample', candidateEmail: 'priya.sample@example.com', phone: '+91 90000 00001' }] },
            user: { userId: 'staff-1', role: 'super_admin' },
        },
        r,
    );
    assert.equal(r._out.statusCode, 200, JSON.stringify(r._out.body));
    const created = applicationCreates.slice(before);
    assert.equal(created.length, 1);
    assert.equal(created[0].resumeUrl, '/uploads/resumes/stored-file.pdf');
    assert.equal(created[0].screeningMode, 'deferred');
    // The file hash recorded at parse time reaches the application (there is no buffer at commit).
    assert.equal(created[0].resumeHash, 'hash-recorded-at-parse');
    assert.equal(created[0].duplicateOfId, null);
    assert.equal(r._out.body.scoring, 1);
    assert.ok(enqueued.includes('app-' + (before + 1)), 'a deferred row is scored straight away');
});

test('bulkCommit carries the location, LinkedIn and GitHub the resume names, and only those it names', async () => {
    const createsBefore = candidateCreates.length;
    const r = res();
    await ctrl.bulkCommit(
        {
            params: { batchId: 'batch-contact' },
            body: { rows: [
                { itemId: 'item-contact', candidateName: 'Priya Sample', candidateEmail: 'priya.sample@example.com', phone: '+91 90000 00001' },
                { itemId: 'item-contact-bare', candidateName: 'Plain Person', candidateEmail: 'plain.person@example.com', phone: '' },
            ] },
            user: { userId: 'staff-1', role: 'super_admin' },
        },
        r,
    );
    assert.equal(r._out.statusCode, 200, JSON.stringify(r._out.body));
    const created = candidateCreates.slice(createsBefore);
    const named = created.find((c) => c.email === 'priya.sample@example.com');
    assert.equal(named.location, 'Pune, Maharashtra');
    assert.equal(named.linkedIn, 'https://linkedin.com/in/priya-sample');
    assert.equal(named.github, 'https://github.com/priyasample');
    const bare = created.find((c) => c.email === 'plain.person@example.com');
    assert.equal(bare.location, null);
    assert.equal(bare.linkedIn, null);
    assert.equal(bare.github, null);
});

test('bulkCommit never replaces a value the candidate record already holds with one read off the resume', async () => {
    const before = candidateUpdates.length;
    const r = res();
    await ctrl.bulkCommit(
        {
            params: { batchId: 'batch-contact' },
            body: { rows: [{ itemId: 'item-contact-existing', candidateName: 'Priya Sample', candidateEmail: 'known.location@example.com', phone: '' }] },
            user: { userId: 'staff-1', role: 'super_admin' },
        },
        r,
    );
    assert.equal(r._out.statusCode, 200, JSON.stringify(r._out.body));
    const update = candidateUpdates.slice(before).at(-1);
    assert.equal(update.location, 'Typed City', 'the stored location stays');
    assert.equal(update.linkedIn, 'https://linkedin.com/in/priya-sample', 'a blank link is filled');
    assert.equal(update.github, 'https://github.com/priyasample');
});

test('bulkCommit on an AI phone screening batch needs a phone and waits for the call instead of scoring', async () => {
    const before = applicationCreates.length;
    const enqueuedBefore = enqueued.length;
    const r = res();
    await ctrl.bulkCommit(
        {
            params: { batchId: 'batch-ai' },
            body: { rows: [
                { itemId: 'item-ai-phone', candidateName: 'Rahul Example', candidateEmail: 'rahul.example@example.com', phone: '+91 90000 00002' },
                { itemId: 'item-ai-nophone', candidateName: 'Asha Placeholder', candidateEmail: 'asha.placeholder@example.com', phone: '' },
            ] },
            user: { userId: 'staff-1', role: 'super_admin' },
        },
        r,
    );
    assert.equal(r._out.statusCode, 200, JSON.stringify(r._out.body));
    const created = applicationCreates.slice(before);
    assert.equal(created.length, 1, 'the row without a phone must not become an application');
    assert.equal(created[0].screeningMode, 'ai_call');
    assert.equal(created[0].resumeUrl, '/uploads/resumes/a.pdf');
    const noPhone = itemUpdates.find((u) => u.where.id === 'item-ai-nophone' && u.data.status === 'failed');
    assert.ok(noPhone, 'the row without a phone is failed');
    assert.match(noPhone.data.failureReason, /phone number is required for AI phone screening/i);
    const waiting = itemUpdates.find((u) => u.where.id === 'item-ai-phone' && u.data.status === 'waiting_for_screening');
    assert.ok(waiting, 'the row with a phone waits for the AI call');
    assert.equal(enqueued.length, enqueuedBefore, 'nothing is scored before the call answers the questions');
    assert.equal(r._out.body.scoring, 0);
    assert.ok(batchUpdates.find((u) => u.where.id === 'batch-ai' && u.data.status === 'done'), 'a batch with nothing to score is done');
});

// A dedup hit makes the application reuse the candidate's older file, so the PDF parse
// stored for this row is referenced only by the BulkUploadItem. The commit releases it,
// so erasing the candidate cannot leave it behind.
test('bulkCommit deletes the stored file a dedup hit did not keep and clears the item column', async () => {
    const before = applicationCreates.length;
    removedKeys.length = 0;
    const r = res();
    await ctrl.bulkCommit(
        {
            params: { batchId: 'batch-reuse' },
            body: { rows: [{ itemId: 'item-reuse', candidateName: 'Priya Sample', candidateEmail: 'priya.reuse@example.com', phone: '+91 90000 00003' }] },
            user: { userId: 'staff-1', role: 'super_admin' },
        },
        r,
    );
    assert.equal(r._out.statusCode, 200, JSON.stringify(r._out.body));
    const created = applicationCreates.slice(before);
    assert.equal(created.length, 1);
    assert.equal(created[0].resumeUrl, '/api/files/resumes/older.pdf', 'the reused file wins, as before');
    assert.ok(itemUpdates.find((u) => u.where.id === 'item-reuse' && 'resumeUrl' in u.data && u.data.resumeUrl === null),
        'the item no longer points at a file nothing owns');
    assert.deepEqual(removedKeys, ['resumes/bulk-new.pdf']);
});

test('bulkCommit keeps the stored file when the application owns it', async () => {
    removedKeys.length = 0;
    const r = res();
    await ctrl.bulkCommit(
        {
            params: { batchId: 'batch-store' },
            body: { rows: [{ itemId: 'item-store', candidateName: 'Priya Sample', candidateEmail: 'priya.owner@example.com', phone: '+91 90000 00004' }] },
            user: { userId: 'staff-1', role: 'super_admin' },
        },
        r,
    );
    assert.equal(r._out.statusCode, 200, JSON.stringify(r._out.body));
    assert.equal(itemUpdates.filter((u) => u.where.id === 'item-store' && 'resumeUrl' in u.data).length, 0);
    assert.deepEqual(removedKeys, []);
});

// ─── DOCX accepted; one bad file never rejects a batch ───
const http = require('node:http');
const express = require('express');
const { bulkUploadIntake } = require('../routes/atsRoutes').uploadLimits;

const BOUNDARY = '----task30bulk';
const multipart = (fields, files) => Buffer.concat([
    ...Object.entries(fields).map(([k, v]) => Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`)),
    ...files.flatMap(({ name, bytes }) => [
        Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="resumes"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
        bytes,
        Buffer.from('\r\n'),
    ]),
    Buffer.from(`--${BOUNDARY}--\r\n`),
]);

// The bulk route's own intake (size guard, multer, limit explainer) in front of
// the real bulkParse, with the signed-in user the auth middleware would set.
const withBulkServer = async (fn) => {
    const app = express();
    app.post('/bulk', (req, res, next) => { req.user = { userId: 'staff-1', role: 'super_admin' }; next(); }, ...bulkUploadIntake, ctrl.bulkParse);
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    try { return await fn(server.address().port); } finally { server.close(); }
};

const send = (port, { body, contentLength = body.length, endEarly = false }) => new Promise((resolve, reject) => {
    const req = http.request({
        port, path: '/bulk', method: 'POST',
        headers: { 'Content-Type': `multipart/form-data; boundary=${BOUNDARY}`, 'Content-Length': contentLength },
    }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
            if (endEarly) req.destroy();
            resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
        });
    });
    req.on('error', (err) => { if (!endEarly) reject(err); });
    req.write(body);
    if (!endEarly) req.end();
});

test('a batch of a PDF, a DOCX, an 11 MB PDF and an .exe renamed .pdf parses the two readable files and fails the other two by name', async () => {
    const files = [
        { name: 'priya.pdf', bytes: Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\n%%EOF\n') },
        { name: 'rahul.docx', bytes: Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('\x14\x00\x00\x00word/document.xml')]) },
        { name: 'huge.pdf', bytes: Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(11 * 1024 * 1024)]) },
        { name: 'setup.pdf', bytes: Buffer.concat([Buffer.from('MZ'), Buffer.alloc(256)]) },
    ];
    extractedFiles.length = 0;
    storedFiles.length = 0;

    const out = await withBulkServer((port) => send(port, { body: multipart({ jobId: 'job-open', screeningMode: 'deferred' }, files) }));

    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.deepEqual(out.body.items.map((i) => [i.fileName, i.status, i.failureReason || null]), [
        ['priya.pdf', 'parsed', null],
        ['rahul.docx', 'parsed', null],
        ['huge.pdf', 'failed', 'This file is over the 10 MB limit per resume.'],
        ['setup.pdf', 'failed', 'Only PDF or Word (.docx) resumes can be read.'],
    ]);
    assert.deepEqual(extractedFiles.sort(), ['priya.pdf', 'rahul.docx'], 'refused files never reach extraction');
    assert.deepEqual(storedFiles.sort(), ['priya.pdf', 'rahul.docx'], 'refused files are never stored');
});

test('a batch declaring more than 150 MB is still refused whole, before a byte is parsed', async () => {
    extractedFiles.length = 0;
    const body = multipart({ jobId: 'job-open' }, [{ name: 'a.pdf', bytes: Buffer.from('%PDF-1.4\n') }]);
    const out = await withBulkServer((port) => send(port, { body, contentLength: 150 * 1024 * 1024 + 1, endEarly: true }));

    assert.equal(out.status, 413);
    assert.match(out.body.error, /limit for one upload/);
    assert.deepEqual(extractedFiles, []);
});

// ─── A real batch on another company's job is refused like a missing one ───
// The tests above only prove a batch id that resolves to nothing is refused.
// 'batch-other' exists; its job belongs to company-other. A company user at
// company-mine must get exactly the answer a missing batch gets (the same 404
// and body), so the response does not confirm the batch exists. Nothing is read
// beyond the narrow jobId lookup, and nothing is written.
const OUTSIDER = { id: 'hr-mine', userId: 'hr-mine', role: 'company_hr', companyId: 'company-mine' };

const writesSoFar = () => ({
    batchUpdates: batchUpdates.length,
    itemUpdates: itemUpdates.length,
    applicationCreates: applicationCreates.length,
    enqueued: enqueued.length,
    storedFiles: storedFiles.length,
    extractedFiles: extractedFiles.length,
});

const refusedLikeMissing = async (handler, buildReq) => {
    const missing = res();
    await handler(buildReq('batch-that-does-not-exist'), missing);
    const before = writesSoFar();
    const real = res();
    await handler(buildReq('batch-other'), real);
    assert.equal(real._out.statusCode, 404, JSON.stringify(real._out.body));
    assert.deepEqual(real._out, missing._out, 'a real cross-tenant batch must be indistinguishable from a missing one');
    assert.deepEqual(writesSoFar(), before, 'a refused request must write nothing');
    assert.deepEqual(otherBatchWideReads, [], 'the batch row itself must never be read for a refused caller');
};

test('bulkCommit on a real batch of another company\'s job returns the missing-batch 404 and writes nothing', async () => {
    await refusedLikeMissing(ctrl.bulkCommit, (batchId) => ({
        params: { batchId },
        body: { rows: [{ itemId: 'item-other', candidateName: 'Priya Sample', candidateEmail: 'priya.sample@example.com', phone: '9000000000' }] },
        user: OUTSIDER,
    }));
});

test('bulkStatus on a real batch of another company\'s job returns the missing-batch 404 and reads no items', async () => {
    await refusedLikeMissing(ctrl.bulkStatus, (batchId) => ({ params: { batchId }, user: OUTSIDER }));
});

test('bulkRetry on a real batch of another company\'s job returns the missing-batch 404 and re-queues nothing', async () => {
    await refusedLikeMissing(ctrl.bulkRetry, (batchId) => ({ params: { batchId }, user: OUTSIDER }));
});

test('a bulkParse chunk naming a real batch of another company\'s job returns the missing-batch 404 and parses nothing', async () => {
    await refusedLikeMissing(ctrl.bulkParse, (batchId) => ({
        params: {},
        body: { batchId },
        files: [{ originalname: 'chunk.pdf', buffer: Buffer.from('x') }],
        user: OUTSIDER,
    }));
});

// ─── A demo that will not score: the answer gives the real reason ───
const { DemoError } = require('../services/demo/config');
const SHARE_USED = new DemoError('DEMO_AI_BUDGET_REACHED', 'You have used your share of the demo\'s AI allowance for today. Please try again tomorrow.');
const AI_OFF = new DemoError('DEMO_AI_DISABLED');

/** Scores the first `allowed` applications and refuses the rest with `refusal`. */
async function whileScoringIs({ allowed = 0, refusal }, run) {
    const queue = require('../services/jobs').getScoringQueue();
    const saved = queue.enqueueScore;
    let taken = 0;
    queue.enqueueScore = async ({ onRefused }) => {
        if (taken < allowed) { taken += 1; return { id: 'job' }; }
        onRefused?.(refusal);
        return null;
    };
    try { return await run(); } finally { queue.enqueueScore = saved; }
}
const admin = { id: 'staff-1', userId: 'staff-1', role: 'super_admin' };
const commitTwo = async () => {
    const r = res();
    await ctrl.bulkCommit({
        params: { batchId: 'batch-contact' }, user: admin,
        body: { rows: ['item-contact', 'item-contact-bare'].map((itemId) => ({ itemId, candidateName: 'Plain Person', candidateEmail: `${itemId}@example.com`, phone: '' })) },
    }, r);
    assert.equal(r._out.statusCode, 200, JSON.stringify(r._out.body));
    return r._out.body;
};

test('bulkCommit says whether live AI is off or the visitor has used their share', async () => {
    const share = await whileScoringIs({ refusal: SHARE_USED }, commitTwo);
    assert.deepEqual([share.scoring, share.notScored, share.code], [0, 2, 'DEMO_AI_BUDGET_REACHED']);
    assert.match(share.message, /^2 application\(s\) created but not scored\. You have used your share/);
    const off = await whileScoringIs({ refusal: AI_OFF }, commitTwo);
    assert.equal(off.code, 'DEMO_AI_DISABLED');
    assert.match(off.message, /Live AI is turned off/);
});

test('bulkCommit reports the rows left out when the share runs out part of the way', async () => {
    const body = await whileScoringIs({ allowed: 1, refusal: SHARE_USED }, commitTwo);
    assert.deepEqual([body.scoring, body.notScored, body.code], [1, 1, 'DEMO_AI_BUDGET_REACHED']);
    assert.match(body.message, /1 application\(s\) created and now scoring.*1 .*not scored.*your share/);
});

test('manualUpload keeps the candidate and gives the real reason for the missing score', async () => {
    fakePrisma.activityLog = { create: async () => ({}) };
    for (const [refusal, expected] of [[SHARE_USED, /your share/], [AI_OFF, /Live AI is turned off/]]) {
        const r = res();
        await whileScoringIs({ refusal }, () => ctrl.manualUpload({ body: { jobId: 'job-open', candidateName: 'Plain Person', candidateEmail: 'single@example.com' }, user: admin }, r));
        assert.equal(r._out.statusCode, 201, JSON.stringify(r._out.body));
        assert.equal(r._out.body.atsStatus, 'NOT_SCORED');
        assert.equal(r._out.body.code, refusal.code);
        assert.match(r._out.body.message, expected);
    }
});

test('batchScoreJob and bulkRetry count only what was queued, and a refused retry does not reopen the batch', async () => {
    const savedMany = fakePrisma.application.findMany;
    fakePrisma.application.findMany = async () => [{ id: 'app-x', job: {} }, { id: 'app-y', job: {} }];
    fakePrisma.bulkUploadItem.findMany = async () => [{ id: 'item-x', applicationId: 'app-x' }];
    try {
        const scored = res();
        await whileScoringIs({ allowed: 1, refusal: SHARE_USED }, () => ctrl.batchScoreJob({ params: { jobId: 'job-1' }, query: {}, body: {}, user: admin }, scored));
        assert.equal(scored._out.body.count, 1, JSON.stringify(scored._out.body));
        assert.equal(scored._out.body.code, 'DEMO_AI_BUDGET_REACHED');
        assert.match(scored._out.body.message, /1 .*not scored.*your share/);

        const order = [];
        const savedUpdate = fakePrisma.bulkUploadBatch.update;
        fakePrisma.bulkUploadBatch.update = async ({ data }) => { order.push(data.status); return {}; };
        const retried = res();
        const queue = require('../services/jobs').getScoringQueue();
        const savedEnqueue = queue.enqueueScore;
        queue.enqueueScore = async ({ onRefused }) => { order.push('refused'); onRefused(SHARE_USED); return null; };
        try {
            await ctrl.bulkRetry({ params: { batchId: 'batch-store' }, user: admin }, retried);
        } finally { queue.enqueueScore = savedEnqueue; fakePrisma.bulkUploadBatch.update = savedUpdate; }
        assert.deepEqual([retried._out.body.retried, retried._out.body.code], [0, 'DEMO_AI_BUDGET_REACHED']);
        assert.deepEqual(order, ['committing', 'refused'], 'a refusal closes the batch again, so it must come after the reopening');
    } finally { fakePrisma.application.findMany = savedMany; delete fakePrisma.bulkUploadItem.findMany; }
});
