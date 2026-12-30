const test = require('node:test');
const assert = require('node:assert/strict');
const { createParseBatch, createBatchApplications, releaseStoredResume } = require('./bulkUpload');
const { mapWithConcurrency } = require('../../utils/concurrency');

// Every failed item logs its raw error (failureReason only carries the
// recruiter sentence). Collect those lines instead of printing them, so the
// failure-path tests below stay quiet and the logging test can read them.
const realConsoleError = console.error;
let loggedErrors = [];
test.beforeEach(() => {
    loggedErrors = [];
    console.error = (...args) => { loggedErrors.push(args); };
});
test.afterEach(() => { console.error = realConsoleError; });

const fakePrisma = () => {
    const batches = [];
    const items = [];
    return {
        _batches: batches,
        _items: items,
        bulkUploadBatch: {
            create: async ({ data }) => {
                const row = { id: `batch-${batches.length + 1}`, ...data };
                batches.push(row);
                return row;
            },
            update: async ({ where, data }) => {
                const row = batches.find((b) => b.id === where.id);
                // Minimal stand-in for Prisma's { field: { increment } } — the
                // only shape createParseBatch's append path actually sends.
                const resolved = {};
                for (const [key, value] of Object.entries(data)) {
                    resolved[key] = (value && typeof value === 'object' && 'increment' in value)
                        ? (row[key] || 0) + value.increment
                        : value;
                }
                Object.assign(row, resolved);
                return row;
            },
        },
        bulkUploadItem: {
            create: async ({ data }) => {
                const row = { id: `item-${items.length + 1}`, ...data };
                items.push(row);
                return row;
            },
        },
    };
};

const deps = (overrides = {}) => ({
    prisma: fakePrisma(),
    // Extraction returns styledRuns alongside text (screeningBridge.js's
    // extractResumeWithStyles), one real extraction rather than two — hidden text
    // is computed from THIS same result, never a second pass over the buffer.
    extractResumeWithStyles: async (buffer, name) => ({ text: `TEXT OF ${name}`, styledRuns: [], backgroundColor: undefined }),
    hiddenTextFindingsAt: () => [],
    checkIngestionIntegrity: () => null,
    // facts (from parseResume) carries no email/phone — that is resumeParser.js's
    // documented contract, matching resumeContact.js's assumption about it (see
    // both files' header comments). Contact fields are a SEPARATE dependency,
    // extractContact, mirroring the split screeningBridge.js's
    // parseApplicantResume already uses for the manual-upload intake form.
    parseResume: (text) => ({
        name: `Name from ${text}`,
    }),
    extractContact: (text) => ({
        email: `${text.replace(/\W+/g, '')}@example.com`,
        phone: '+91 90000 00001',
    }),
    concurrency: mapWithConcurrency,
    ...overrides,
});

test('every uploaded file becomes one item carrying its extracted identity', async () => {
    const d = deps();
    const result = await createParseBatch({
        jobId: 'job-1',
        uploadedById: 'staff-1',
        files: [
            { originalname: 'a.pdf', buffer: Buffer.from('a') },
            { originalname: 'b.pdf', buffer: Buffer.from('b') },
        ],
        deps: d,
    });

    assert.equal(result.items.length, 2);
    assert.equal(result.items[0].fileName, 'a.pdf');
    assert.equal(result.items[0].candidateName, 'Name from TEXT OF a.pdf');
    assert.equal(result.items[0].status, 'parsed');
    assert.equal(d.prisma._batches[0].totalCount, 2);
});

test('the parse phase creates NO candidate and NO application — only batch rows', async () => {
    const d = deps();
    // A prisma fake with no candidate/application models at all: touching them
    // would throw, which is exactly the assertion.
    await createParseBatch({
        jobId: 'job-1',
        uploadedById: 'staff-1',
        files: [{ originalname: 'a.pdf', buffer: Buffer.from('a') }],
        deps: d,
    });
    assert.equal(d.prisma._items.length, 1);
    assert.equal(d.prisma._items[0].applicationId, undefined);
});

test('one unreadable PDF is a failed ITEM, not a failed batch', async () => {
    const d = deps({
        extractResumeWithStyles: async (buffer, name) => {
            if (name === 'broken.pdf') throw new Error('Failed to parse resume file');
            return { text: `TEXT OF ${name}`, styledRuns: [], backgroundColor: undefined };
        },
    });

    const result = await createParseBatch({
        jobId: 'job-1',
        uploadedById: 'staff-1',
        files: [
            { originalname: 'good.pdf', buffer: Buffer.from('g') },
            { originalname: 'broken.pdf', buffer: Buffer.from('x') },
            { originalname: 'also-good.pdf', buffer: Buffer.from('h') },
        ],
        deps: d,
    });

    const byName = Object.fromEntries(result.items.map((i) => [i.fileName, i]));
    assert.equal(byName['good.pdf'].status, 'parsed');
    assert.equal(byName['also-good.pdf'].status, 'parsed');
    assert.equal(byName['broken.pdf'].status, 'failed');
    assert.match(byName['broken.pdf'].failureReason, /Failed to parse resume file/);
});

test('a resume with no findable email is parsed but flagged for HR to complete', async () => {
    const d = deps({
        parseResume: () => ({ name: 'Anita Desai' }),
        extractContact: () => ({ email: null, phone: null }),
    });

    const result = await createParseBatch({
        jobId: 'job-1',
        uploadedById: 'staff-1',
        files: [{ originalname: 'no-email.pdf', buffer: Buffer.from('n') }],
        deps: d,
    });

    assert.equal(result.items[0].status, 'parsed');
    assert.equal(result.items[0].candidateEmail, null);
    assert.equal(result.items[0].candidateName, 'Anita Desai');
});

// ─── One upload action for up to 1,000 files ───────────────────────────────
//
// A single HTTP request is capped at 100 files / 150 MB (routes/atsRoutes.js) to
// bound memory per request, so 1,000 files means several requests. appendToBatchId
// is how they become ONE batch instead of ten: the first chunk creates the batch,
// every later chunk names it and its items land in the same batch row, same job,
// same uploader, same 'reviewing' status — one review table, not ten.
test('a second call with appendToBatchId adds its items to the existing batch instead of creating a new one', async () => {
    const d = deps();
    const first = await createParseBatch({
        jobId: 'job-1',
        uploadedById: 'staff-1',
        files: [{ originalname: 'a.pdf', buffer: Buffer.from('a') }],
        deps: d,
    });
    assert.equal(d.prisma._batches.length, 1, 'one batch after the first chunk');

    const second = await createParseBatch({
        jobId: 'job-1',
        uploadedById: 'staff-1',
        files: [
            { originalname: 'b.pdf', buffer: Buffer.from('b') },
            { originalname: 'c.pdf', buffer: Buffer.from('c') },
        ],
        deps: d,
        appendToBatchId: first.batchId,
    });

    assert.equal(second.batchId, first.batchId, 'the second chunk reports the SAME batch id');
    assert.equal(d.prisma._batches.length, 1, 'still exactly one batch row — no second batch created');
    assert.equal(d.prisma._batches[0].totalCount, 3, 'totalCount grows by the appended chunk, not reset to it');
    assert.equal(d.prisma._items.length, 3, 'all three items (1 + 2) belong to the one batch');
    assert.ok(d.prisma._items.every((item) => item.batchId === first.batchId));
});

// ─── Real integration: resumeParser.js (facts) + resumeContact.js (contact) ───
//
// Every test above fakes both parseResume and extractContact, which proves
// createParseBatch wires its two dependencies together correctly but says nothing
// about whether either dependency's REAL behaviour matches. resumeParser.js's own
// PHONE regex cannot handle a grouped format like "+91 90000 00012" (a standard 5-5
// grouped Indian mobile number); resumeContact.js's findPhone recognises it by digit
// count and gets it right. Driving the REAL modules here checks that the contact
// details come from the one that can read them.
const { parseResume: realParseResume } = require('../ingestion/resumeParser');
const { parseContact: realParseContact } = require('../ingestion/resumeContact');

test('a grouped-format phone number is captured via resumeContact.js — a format resumeParser.js\'s own regex misses', async () => {
    const resumeText = [
        'Priya Sharma',
        '+91 90000 00012 | priya.sharma@example.com',
        '',
        'EXPERIENCE',
        'Acme Analytics — Software Engineer',
        'Jan 2020 - Present',
        'Built things.',
    ].join('\n');

    // Confirms the premise directly: resumeParser.js's own facts carry no
    // phone at all for this resume (its regex does not match this grouped
    // shape), which is why bulkUpload.js must not read facts.phone.
    const facts = realParseResume(resumeText);
    assert.equal('phone' in facts, false, 'resumeParser.js facts must never carry a phone (or email) field');
    assert.equal('email' in facts, false, 'resumeParser.js facts must never carry a phone (or email) field');

    // resumeContact.js recovers it correctly, by digit count rather than shape.
    const contact = realParseContact(resumeText);
    assert.equal(contact.phone, '+91 90000 00012');
    assert.equal(contact.email, 'priya.sharma@example.com');

    const d = deps({
        extractResumeWithStyles: async () => ({ text: resumeText, styledRuns: [], backgroundColor: undefined }),
        parseResume: realParseResume,
        extractContact: realParseContact,
    });

    const result = await createParseBatch({
        jobId: 'job-1',
        uploadedById: 'staff-1',
        files: [{ originalname: 'priya-sharma.pdf', buffer: Buffer.from('x') }],
        deps: d,
    });

    assert.equal(result.items[0].phone, '+91 90000 00012');
    assert.equal(result.items[0].candidateEmail, 'priya.sharma@example.com');
    assert.equal(result.items[0].candidateName, 'Priya Sharma');
});

test('the parsed name reaches resumeContact.js, so a lone email below the header is confirmed as the candidate\'s', async () => {
    // The whole-document email fallback needs a name token in the email's local
    // part. The email here sits alone on line 17, below the 12-line header window.
    const filler = Array.from({ length: 14 }, (_, i) => `Built service number ${i + 1} in Node.js`);
    const resumeText = ['Priya Sharma', 'EXPERIENCE', ...filler, 'priya.sharma@example.com'].join('\n');
    const d = deps({
        extractResumeWithStyles: async () => ({ text: resumeText, styledRuns: [], backgroundColor: undefined }),
        parseResume: realParseResume,
        extractContact: realParseContact,
    });
    const result = await createParseBatch({
        jobId: 'job-1',
        uploadedById: 'staff-1',
        files: [{ originalname: 'priya-sharma.pdf', buffer: Buffer.from('x') }],
        deps: d,
    });
    assert.equal(result.items[0].candidateName, 'Priya Sharma');
    assert.equal(result.items[0].candidateEmail, 'priya.sharma@example.com');
});

test('parsing runs concurrently, capped — 12 files do not open 12 extractions at once', async () => {
    let running = 0;
    let peak = 0;
    const d = deps({
        extractResumeWithStyles: async (buffer, name) => {
            running += 1;
            peak = Math.max(peak, running);
            await new Promise((r) => setImmediate(r));
            running -= 1;
            return { text: `TEXT OF ${name}`, styledRuns: [], backgroundColor: undefined };
        },
    });

    await createParseBatch({
        jobId: 'job-1',
        uploadedById: 'staff-1',
        files: Array.from({ length: 12 }, (_, i) => ({ originalname: `f${i}.pdf`, buffer: Buffer.from('x') })),
        deps: d,
        parseConcurrency: 4,
    });

    assert.ok(peak <= 4, `peak was ${peak}`);
    assert.ok(peak > 1, 'must actually overlap');
});

test('the extracted resume text is persisted on the item, for the commit phase to read later', async () => {
    const d = deps();
    const result = await createParseBatch({
        jobId: 'job-1',
        uploadedById: 'staff-1',
        files: [{ originalname: 'a.pdf', buffer: Buffer.from('a') }],
        deps: d,
    });
    assert.equal(result.items[0].resumeText, 'TEXT OF a.pdf');
    assert.equal(d.prisma._items[0].resumeText, 'TEXT OF a.pdf');
});

test('the sha256 of each file is persisted on its item at parse time (the buffer is gone by commit)', async () => {
    const crypto = require('node:crypto');
    const d = deps();
    const bytesA = Buffer.from('file a bytes');
    const bytesB = Buffer.from('file b bytes');
    const result = await createParseBatch({
        jobId: 'job-1',
        uploadedById: 'staff-1',
        files: [{ originalname: 'a.pdf', buffer: bytesA }, { originalname: 'b.pdf', buffer: bytesB }, { originalname: 'a-copy.pdf', buffer: Buffer.from(bytesA) }],
        deps: d,
    });
    const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
    assert.equal(d.prisma._items[0].resumeHash, sha(bytesA));
    assert.equal(d.prisma._items[1].resumeHash, sha(bytesB));
    assert.equal(d.prisma._items[2].resumeHash, d.prisma._items[0].resumeHash, 'byte-identical files share a hash whatever they are called');
    assert.equal(result.items.length, 3);
});

test('a file that failed extraction has no resume text to persist', async () => {
    const d = deps({
        extractResumeWithStyles: async (buffer, name) => {
            if (name === 'broken.pdf') throw new Error('bad pdf');
            return { text: `TEXT OF ${name}`, styledRuns: [], backgroundColor: undefined };
        },
    });
    const result = await createParseBatch({
        jobId: 'job-1',
        uploadedById: 'staff-1',
        files: [{ originalname: 'broken.pdf', buffer: Buffer.from('x') }],
        deps: d,
    });
    assert.equal(result.items[0].status, 'failed');
    assert.equal(result.items[0].resumeText, null);
});

test('a password-protected PDF is failed with a reason a recruiter can act on', async () => {
    const d = deps({
        extractResumeWithStyles: async () => { throw new Error('The PDF file could not be read: No password given'); },
    });
    const result = await createParseBatch({
        jobId: 'job-1',
        uploadedById: 'staff-1',
        files: [{ originalname: 'locked.pdf', buffer: Buffer.from('x') }],
        deps: d,
    });
    assert.equal(result.items[0].status, 'failed');
    assert.match(result.items[0].failureReason, /password-protected/);
});

test('a DB write failure for one item does not lose the batchId or abort the rest', async () => {
    let calls = 0;
    const d = deps();
    d.prisma.bulkUploadItem.create = async ({ data }) => {
        calls += 1;
        if (calls === 2) throw new Error('DB write failed');
        return { id: `item-${calls}`, ...data };
    };
    const result = await createParseBatch({
        jobId: 'job-1',
        uploadedById: 'staff-1',
        files: [
            { originalname: 'a.pdf', buffer: Buffer.from('a') },
            { originalname: 'b.pdf', buffer: Buffer.from('b') },
            { originalname: 'c.pdf', buffer: Buffer.from('c') },
        ],
        deps: d,
    });
    assert.ok(result.batchId, 'the batchId must still come back');
    assert.equal(result.items.length, 3);
    assert.equal(result.items[1].status, 'failed');
    assert.match(result.items[1].failureReason, /DB write failed/);
    assert.equal(result.items[0].fileName, 'a.pdf');
    assert.equal(result.items[2].fileName, 'c.pdf');
});

// ─── createBatchApplications: confirmed rows become applications ───
//
// processATSScore's resolved value is NOT the score. No path it can resolve through
// (the early `if (!application) return;`, `waiting_for_rubric`, `discarded`, full
// success) returns an `atsScore` key; on success it returns `overallScore`, and
// writeScoreToApplication writes the number onto the Application row
// (`atsScore: score.overallScore`) as a side effect. `processATSScore` is in this
// fixture only so that "createBatchApplications creates every application WITHOUT
// making a single model call" below can assert it is never invoked by this phase.
const commitDeps = (overrides = {}) => {
    const updates = [];
    const applications = {};
    return {
        _updates: updates,
        _applications: applications,
        prisma: {
            bulkUploadItem: {
                update: async ({ where, data }) => {
                    updates.push({ id: where.id, ...data });
                    return { id: where.id, ...data };
                },
            },
            bulkUploadBatch: { update: async ({ data }) => data },
            application: {
                findUnique: async ({ where }) => applications[where.id] || null,
            },
        },
        createApplicationFromResume: async ({ candidateEmail }) => ({
            applicationId: `app-for-${candidateEmail}`,
            duplicate: false,
        }),
        processATSScore: async (applicationId) => {
            applications[applicationId] = { atsScore: 82 };
            return { status: 'scored', scoreId: 'score-1', overallScore: 82, classification: 'Strong Match' };
        },
        concurrency: mapWithConcurrency,
        ...overrides,
    };
};

// ─── the two phases are genuinely separable ───
//
// This is what lets bulkCommit answer in milliseconds instead of minutes. If this
// phase ever touches processATSScore, the HTTP request holds open for one model call
// per row, and a 100-row batch outlasts every proxy timeout between the browser and
// the server.
test('createBatchApplications creates every application WITHOUT making a single model call', async () => {
    let scoreCalls = 0;
    const d = commitDeps({
        processATSScore: async () => {
            scoreCalls += 1;
            return { status: 'scored', scoreId: 's', overallScore: 82, classification: 'Strong Match' };
        },
    });

    const phase1 = await createBatchApplications({
        batchId: 'batch-1',
        rows: [
            { itemId: 'item-1', candidateName: 'A', candidateEmail: 'a@example.com', phone: '1' },
            { itemId: 'item-2', candidateName: 'B', candidateEmail: 'b@example.com', phone: '2' },
        ],
        deps: d,
    });

    assert.equal(scoreCalls, 0, 'phase 1 must not score — that is the whole point of the split');
    assert.equal(phase1.committed, 2);
    assert.deepEqual(phase1.toScore, [
        { itemId: 'item-1', applicationId: 'app-for-a@example.com' },
        { itemId: 'item-2', applicationId: 'app-for-b@example.com' },
    ]);
    // Rows are parked at 'scoring', so the progress screen shows work in flight
    // rather than a batch that looks finished before any score exists. Enqueueing
    // each of these through the durable scoring worker, and its onSettled hook
    // flipping the row to 'scored', is atsController.bulkCommit's and
    // services/jobs/index.js's job (tested in
    // controllers/screeningRubricController.test.js and
    // services/jobs/index.test.js), not this file's.
    assert.equal(d._updates.filter((u) => u.status === 'scoring').length, 2);
    assert.equal(d._updates.filter((u) => u.status === 'scored').length, 0);
});

test('a row that never produced an application is not handed to the scoring phase', async () => {
    const d = commitDeps({
        createApplicationFromResume: async ({ candidateEmail }) => {
            if (candidateEmail === 'dupe@example.com') return { applicationId: null, duplicate: true };
            return { applicationId: `app-for-${candidateEmail}`, duplicate: false };
        },
    });

    const phase1 = await createBatchApplications({
        batchId: 'batch-1',
        rows: [
            { itemId: 'item-1', candidateEmail: 'dupe@example.com' },   // duplicate
            { itemId: 'item-2', candidateEmail: '' },                    // no email
            { itemId: 'item-3', candidateEmail: 'ok@example.com' },      // real
        ],
        deps: d,
    });

    assert.equal(phase1.committed, 1);
    assert.equal(phase1.skipped, 1);
    assert.equal(phase1.failed, 1);
    assert.deepEqual(phase1.toScore, [{ itemId: 'item-3', applicationId: 'app-for-ok@example.com' }],
        'a duplicate and an email-less row cost no model call');
});

// The duplicate and no-email cases (skipped/failed with no model call) are pinned
// in "a row that never produced an application is not handed to the scoring phase"
// above. What happens after this phase (a scoring failure, waiting_for_rubric,
// discarded, the concurrency cap) is the durable scoring worker's job, tested in
// services/jobs/scoringQueue.test.js and services/jobs/index.test.js.

test('an application that could not be created records a plain reason, not the Prisma invocation', async () => {
    const raw = `Invalid \`prisma.candidate.create()\` invocation:\n\n${'x'.repeat(400)}`;
    // [error, the sentence a recruiter should read]. A validation error is our own bug (retrying will not
    // help); any other database failure keeps the retry wording.
    for (const [err, expected] of [
        [Object.assign(new Error(raw), { name: 'PrismaClientValidationError' }), /internal error[\s\S]*Retrying will not help/],
        [Object.assign(new Error(raw), { name: 'PrismaClientKnownRequestError', code: 'P2002' }), /database did not finish this step/],
    ]) {
        const d = commitDeps({
            createApplicationFromResume: async () => { throw err; },
        });

        await createBatchApplications({
            batchId: 'batch-1',
            rows: [{ itemId: 'item-1', candidateEmail: 'a@example.com' }],
            deps: d,
        });

        const last = d._updates.filter((u) => u.id === 'item-1').at(-1);
        assert.equal(last.status, 'failed');
        assert.match(last.failureReason, expected);
        assert.doesNotMatch(last.failureReason, /prisma|invocation/i);
    }
});

// failureReason holds the recruiter sentence, so the raw error (Prisma detail,
// extraction/save failure) has to survive somewhere. Each of this file's three catch
// sites (two in createParseBatch, one in createBatchApplications) logs it with the id
// that finds the row.
test('every failed bulk item logs its raw error with the batch or item id that finds it', async () => {
    const logged = () => loggedErrors.map((args) => ({ line: String(args[0]), err: args[1] }));

    // Parse phase: extraction threw, and then the item write threw.
    const parseDeps = deps({
        extractResumeWithStyles: async (buffer, name) => {
            if (name === 'locked.pdf') throw new Error('The PDF file could not be read: No password given');
            return { text: `TEXT OF ${name}`, styledRuns: [], backgroundColor: undefined };
        },
    });
    const writes = parseDeps.prisma.bulkUploadItem.create;
    parseDeps.prisma.bulkUploadItem.create = async (args) => {
        if (args.data.fileName === 'b.pdf') throw new Error('connection reset by peer');
        return writes(args);
    };
    const parse = await createParseBatch({
        jobId: 'job-1',
        uploadedById: 'staff-1',
        files: [
            { originalname: 'locked.pdf', buffer: Buffer.from('x') },
            { originalname: 'b.pdf', buffer: Buffer.from('b') },
        ],
        deps: parseDeps,
    });
    const parseLogs = logged();
    const parseFail = parseLogs.find((l) => l.err && /No password given/.test(l.err.message));
    assert.ok(parseFail, 'the raw extraction error is logged');
    assert.match(parseFail.line, new RegExp(`batch ${parse.batchId}`));
    // Upload names often carry the candidate's name and logs carry ids only, so the
    // line names the file by its index.
    assert.match(parseFail.line, /file 1 of 2\b/);
    assert.doesNotMatch(parseFail.line, /locked/);
    const saveFail = parseLogs.find((l) => l.err && /connection reset by peer/.test(l.err.message));
    assert.ok(saveFail, 'the raw item-write error is logged');
    assert.match(saveFail.line, new RegExp(`batch ${parse.batchId}`));
    assert.match(saveFail.line, /file 2 of 2\b/);
    assert.doesNotMatch(saveFail.line, /b\.pdf/);

    // Commit phase: an application-create failure is logged here. A scoring failure is
    // not this file's: the durable worker's `score` handler and its `lastError` column
    // carry that (services/jobs/scoringQueue.js, services/jobs/index.js).
    loggedErrors = [];
    const commit = commitDeps({
        createApplicationFromResume: async ({ candidateEmail }) => {
            if (candidateEmail === 'bad@example.com') throw new Error('Invalid `prisma.candidate.create()` invocation: detail');
            return { applicationId: `app-for-${candidateEmail}`, duplicate: false };
        },
    });
    await createBatchApplications({
        batchId: 'batch-1',
        rows: [{ itemId: 'item-1', candidateEmail: 'bad@example.com' }],
        deps: commit,
    });
    const commitLogs = logged();
    const createFail = commitLogs.find((l) => l.err && /prisma\.candidate\.create/.test(l.err.message));
    assert.ok(createFail, 'the raw application-create error is logged');
    assert.match(createFail.line, /item item-1/);
});

// Scoring outcomes are tested with the durable scoring worker, not here:
// services/jobs/scoringQueue.test.js covers how a waiting_for_rubric or discarded
// outcome of `processATSScore` becomes a job status, and the concurrency cap;
// services/jobs/index.test.js covers how `onSettled` turns that into the
// BulkUploadItem's status, including the rule that the row is re-read rather than the
// return value trusted.

// The file is stored at parse time, while its buffer still exists, and the batch
// keeps the screening mode commit will copy onto each row.
test('parse stores each file and records the batch screening mode', async () => {
    const stored = [];
    const d = deps({ storeFile: async (buffer, fileName) => { stored.push(fileName); return { url: `/uploads/resumes/${fileName}` }; } });
    const result = await createParseBatch({
        jobId: 'job-1',
        uploadedById: 'staff-1',
        files: [{ originalname: 'a.pdf', buffer: Buffer.from('a') }],
        deps: d,
        screeningMode: 'ai_call',
    });
    assert.deepEqual(stored, ['a.pdf']);
    assert.equal(result.items[0].resumeUrl, '/uploads/resumes/a.pdf');
    assert.equal(d.prisma._batches[0].screeningMode, 'ai_call');
});

test('parse without storeFile leaves resumeUrl null and defaults the batch to deferred', async () => {
    const d = deps();
    const result = await createParseBatch({
        jobId: 'job-1', uploadedById: 'staff-1', files: [{ originalname: 'a.pdf', buffer: Buffer.from('a') }], deps: d,
    });
    assert.equal(result.items[0].resumeUrl, null);
    assert.equal(d.prisma._batches[0].screeningMode, 'deferred');
});

// ─── A stored resume no row owns is not kept ───
//
// Parse stores every PDF. A row that does not end up owning its file (a
// duplicate, a failed row, a dedup hit that reused the candidate's older file)
// would otherwise leave a plaintext resume that erasing the candidate never
// reaches: erasure finds files through the candidate's applications.
test('createBatchApplications hands every row\'s outcome to releaseStoredResume: the kept URL for a real application, null otherwise', async () => {
    const released = [];
    const d = commitDeps({
        createApplicationFromResume: async ({ candidateEmail }) => {
            if (candidateEmail === 'dupe@example.com') return { applicationId: null, duplicate: true, resumeUrl: null };
            if (candidateEmail === 'boom@example.com') throw new Error('DB write failed');
            return { applicationId: `app-for-${candidateEmail}`, duplicate: false, resumeUrl: `/api/files/resumes/${candidateEmail}.pdf` };
        },
        releaseStoredResume: async (args) => { released.push(args); },
    });

    await createBatchApplications({
        batchId: 'batch-1',
        rows: [
            { itemId: 'item-1', candidateEmail: 'dupe@example.com' },
            { itemId: 'item-2', candidateEmail: '' },
            { itemId: 'item-3', candidateEmail: 'boom@example.com' },
            { itemId: 'item-4', candidateEmail: 'ok@example.com' },
        ],
        deps: d,
    });

    assert.deepEqual(released.sort((a, b) => a.itemId.localeCompare(b.itemId)), [
        { itemId: 'item-1', keptUrl: null },
        { itemId: 'item-2', keptUrl: null },
        { itemId: 'item-3', keptUrl: null },
        { itemId: 'item-4', keptUrl: '/api/files/resumes/ok@example.com.pdf' },
    ]);
});

test('a releaseStoredResume failure does not fail the row it follows', async () => {
    const d = commitDeps({
        releaseStoredResume: async () => { throw new Error('bucket unreachable'); },
    });
    const phase1 = await createBatchApplications({
        batchId: 'batch-1',
        rows: [{ itemId: 'item-1', candidateEmail: 'a@example.com' }],
        deps: d,
    });
    assert.equal(phase1.committed, 1);
    assert.equal(phase1.toScore.length, 1);
});

const releaseFakes = ({ appRefs = 0, candidateRefs = 0 } = {}) => {
    const itemUpdates = [];
    const removed = [];
    return {
        itemUpdates,
        removed,
        prisma: {
            bulkUploadItem: { update: async ({ where, data }) => { itemUpdates.push({ id: where.id, ...data }); return { id: where.id, ...data }; } },
            application: { count: async () => appRefs },
            candidate: { count: async () => candidateRefs },
        },
        removeFile: async (url) => { removed.push(url); },
    };
};

test('releaseStoredResume deletes an unowned, unreferenced stored file and clears the item column', async () => {
    const f = releaseFakes();
    const released = await releaseStoredResume({
        prisma: f.prisma, removeFile: f.removeFile,
        item: { id: 'item-1', resumeUrl: '/api/files/resumes/new.pdf' }, keptUrl: '/api/files/resumes/old.pdf',
    });
    assert.equal(released, true);
    assert.deepEqual(f.itemUpdates, [{ id: 'item-1', resumeUrl: null }]);
    assert.deepEqual(f.removed, ['/api/files/resumes/new.pdf']);
});

test('releaseStoredResume keeps a file another row still points at (a candidate written before the application failed)', async () => {
    const f = releaseFakes({ candidateRefs: 1 });
    await releaseStoredResume({
        prisma: f.prisma, removeFile: f.removeFile,
        item: { id: 'item-1', resumeUrl: '/api/files/resumes/new.pdf' }, keptUrl: null,
    });
    assert.deepEqual(f.itemUpdates, [{ id: 'item-1', resumeUrl: null }]);
    assert.deepEqual(f.removed, [], 'the candidate row owns it now, and erasing the candidate deletes it');
});

test('releaseStoredResume leaves an owned file alone', async () => {
    const f = releaseFakes();
    const released = await releaseStoredResume({
        prisma: f.prisma, removeFile: f.removeFile,
        item: { id: 'item-1', resumeUrl: '/api/files/resumes/a.pdf' }, keptUrl: '/api/files/resumes/a.pdf',
    });
    assert.equal(released, false);
    assert.deepEqual(f.itemUpdates, []);
    assert.deepEqual(f.removed, []);
});

test('a stored file whose item row could not be saved is removed, not orphaned', async () => {
    const removed = [];
    const d = deps({
        storeFile: async (buffer, name) => ({ url: `/api/files/resumes/${name}` }),
        removeStoredFile: async (url) => { removed.push(url); },
    });
    d.prisma.bulkUploadItem.create = async ({ data }) => {
        if (data.fileName === 'b.pdf') throw new Error('DB write failed');
        return { id: `item-${data.fileName}`, ...data };
    };
    const result = await createParseBatch({
        jobId: 'job-1',
        uploadedById: 'staff-1',
        files: [
            { originalname: 'a.pdf', buffer: Buffer.from('a') },
            { originalname: 'b.pdf', buffer: Buffer.from('b') },
        ],
        deps: d,
    });
    assert.equal(result.items[1].status, 'failed');
    assert.deepEqual(removed, ['/api/files/resumes/b.pdf']);
});

// ─── One bad file never rejects a batch ───
test('a file the per-file check refuses is a failed item with that reason, and is never extracted or stored', async () => {
    const extracted = [];
    const stored = [];
    const d = deps({
        extractResumeWithStyles: async (buffer, name) => { extracted.push(name); return { text: `TEXT OF ${name}`, styledRuns: [], backgroundColor: undefined }; },
        storeFile: async (buffer, name) => { stored.push(name); return { url: `/api/files/resumes/${name}` }; },
        validateFile: (buffer, name) => (name === 'bad.pdf'
            ? { ok: false, reason: 'Only PDF or Word (.docx) resumes can be read.' }
            : { ok: true, reason: null }),
    });

    const result = await createParseBatch({
        jobId: 'job-1',
        uploadedById: 'staff-1',
        files: [
            { originalname: 'good.pdf', buffer: Buffer.from('g') },
            { originalname: 'bad.pdf', buffer: Buffer.from('b') },
        ],
        deps: d,
    });

    const byName = Object.fromEntries(result.items.map((i) => [i.fileName, i]));
    assert.equal(byName['good.pdf'].status, 'parsed');
    assert.equal(byName['bad.pdf'].status, 'failed');
    assert.equal(byName['bad.pdf'].failureReason, 'Only PDF or Word (.docx) resumes can be read.');
    assert.equal(byName['bad.pdf'].resumeText, null);
    assert.equal(byName['bad.pdf'].resumeUrl, undefined);
    assert.deepEqual(extracted, ['good.pdf'], 'a refused file must not reach extraction');
    assert.deepEqual(stored, ['good.pdf'], 'a refused file must not be stored');
    // An expected refusal is not an error worth a stack in the log.
    assert.equal(loggedErrors.length, 0);
});

// ─── Hidden-text detection on the bulk parse/commit path ───
//
// The buffer (and its styledRuns) is gone by commit time — parse time is the
// only moment this batch path can ever see them, so the finding must be
// computed and persisted here, on the item, for commit to carry into the
// Application it creates (see atsController.js's bulkCommit).

test('a file with a hidden-text finding gets it recorded on the item, and is still parsed (not refused)', async () => {
    const hiddenTextFindings = [{ type: 'hidden_text_color', severity: 'high', message: 'white-on-white keyword block' }];
    const d = deps({
        extractResumeWithStyles: async (buffer, name) => ({
            text: `TEXT OF ${name}`,
            styledRuns: [{ text: 'stuffed', color: '#ffffff' }],
            backgroundColor: undefined,
        }),
        hiddenTextFindingsAt: ({ styledRuns }) => (styledRuns && styledRuns.length ? hiddenTextFindings : []),
    });

    const result = await createParseBatch({
        jobId: 'job-1',
        uploadedById: 'staff-1',
        files: [{ originalname: 'stuffed.pdf', buffer: Buffer.from('x') }],
        deps: d,
    });

    assert.equal(result.items[0].status, 'parsed', 'hidden text flags for review, it does not refuse the file');
    assert.deepEqual(result.items[0].ingestionIntegrityJson, { hiddenTextFindings });
    assert.deepEqual(d.prisma._items[0].ingestionIntegrityJson, { hiddenTextFindings }, 'persisted, for commit to read later');
});

test('a clean file records an empty hidden-text findings array, not a null/absent one', async () => {
    const d = deps();
    const result = await createParseBatch({
        jobId: 'job-1',
        uploadedById: 'staff-1',
        files: [{ originalname: 'clean.pdf', buffer: Buffer.from('x') }],
        deps: d,
    });
    assert.deepEqual(result.items[0].ingestionIntegrityJson, { hiddenTextFindings: [] });
});

test('a resume in an unsupported language is refused as a failed item, same mechanism as validateFile', async () => {
    const d = deps({
        checkIngestionIntegrity: ({ text }) => (text.includes('HINDI')
            ? { code: 'LANGUAGE_UNSUPPORTED', reason: 'This resume appears to be written mostly in a language other than English.' }
            : null),
    });

    const result = await createParseBatch({
        jobId: 'job-1',
        uploadedById: 'staff-1',
        files: [
            { originalname: 'english.pdf', buffer: Buffer.from('e') },
            { originalname: 'HINDI.pdf', buffer: Buffer.from('h') },
        ],
        deps: d,
    });

    const byName = Object.fromEntries(result.items.map((i) => [i.fileName, i]));
    assert.equal(byName['english.pdf'].status, 'parsed');
    assert.equal(byName['HINDI.pdf'].status, 'failed');
    assert.match(byName['HINDI.pdf'].failureReason, /language other than English/);
});

// Location / LinkedIn / GitHub travel from the resume to the candidate record.
const { profileFieldsFromResume } = require('./bulkUpload');

test('profileFieldsFromResume returns the location, LinkedIn and GitHub the header names', () => {
    const text = 'Asha Rao\nasha.rao@example.com | +91 90000 00003 | Hyderabad, Telangana\nlinkedin.com/in/asharao | github.com/asharao\nBackend Engineer';
    assert.deepEqual(profileFieldsFromResume(text, { name: 'Asha Rao' }), {
        location: 'Hyderabad, Telangana',
        linkedIn: 'https://linkedin.com/in/asharao',
        github: 'https://github.com/asharao',
    });
});

test('profileFieldsFromResume omits what the resume does not name, and never invents or throws', () => {
    assert.deepEqual(profileFieldsFromResume('Asha Rao\nasha.rao@example.com\nBackend Engineer', { name: 'Asha Rao' }), {});
    assert.deepEqual(profileFieldsFromResume('', {}), {});
    assert.deepEqual(profileFieldsFromResume(null), {});
    assert.deepEqual(profileFieldsFromResume('text', { extractContact: () => { throw new Error('boom'); } }), {});
    assert.deepEqual(profileFieldsFromResume('text', { extractContact: () => ({ location: '   ', linkedIn: 42 }) }), {});
});
