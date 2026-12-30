const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// ── Screening never changes an application's status ────────────────────────────────
//
// docs/ATS_SCORING_STRATEGY.md: the ATS recommends, a person decides. A missed hard
// requirement costs only its own rule's marks (scoreModel.computeScore); it
// never moves, closes or rejects the application. Only a person changes Application.status / pipelineStage
// / companySelectionStatus / offerStatus.
//
// This is a STATIC guard, on purpose. Every behavioural test in this suite drives
// one scoring path with one set of inputs; the way an automatic rejection would
// creep in is a new call in a new file ("if the band is Reject, mark the
// application rejected"), which no existing behavioural test would exercise. So the
// source itself is read: any non-test file in the scoring path that WRITES one of
// the four decision fields on an Application fails this test.
//
// The scoring path is everything under services/screening/, everything under
// services/jobs/ (the scoring queue and the bulk-upload worker that runs it) and
// services/screeningBridge.js (the runner glue that calls the pipeline and stores the
// CandidateScore). controllers/applicationController.js's writeScoreToApplication
// lives outside this path and is not covered here.

const SERVICES = path.join(__dirname, '..');
const SCAN_ROOTS = [path.join(SERVICES, 'screening'), path.join(SERVICES, 'jobs')];
const SCAN_FILES = [path.join(SERVICES, 'screeningBridge.js')];

const DECISION_FIELDS = ['status', 'pipelineStage', 'companySelectionStatus', 'offerStatus'];
// Words that exist only on Application, so a bare key of one of these anywhere in a
// data object is a write to it whichever client wrapper (prisma, tx, db) made the call.
const APPLICATION_ONLY_FIELDS = ['pipelineStage', 'companySelectionStatus', 'offerStatus'];

const APPLICATION_WRITE = /\bapplication\s*\.\s*(update|updateMany|upsert|create|createMany)\s*\(/g;

const stripComments = (src) => src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (m, lead) => lead + ' '.repeat(m.length - lead.length));

// The balanced-parenthesis argument text of the call whose "(" is at `open`.
const argumentText = (src, open) => {
    let depth = 0;
    for (let i = open; i < src.length; i += 1) {
        if (src[i] === '(') depth += 1;
        else if (src[i] === ')') { depth -= 1; if (depth === 0) return src.slice(open, i + 1); }
    }
    return src.slice(open);
};

/**
 * Every place `src` writes a decision field on an Application. Returns
 * [{ line, why }]. Comments are ignored: this file's own prose says "status" a lot.
 */
const statusWrites = (source) => {
    const src = stripComments(source);
    const lineOf = (index) => src.slice(0, index).split('\n').length;
    const found = [];

    // 1. prisma.application.update({ data: { status: … } }) and friends.
    for (const m of src.matchAll(APPLICATION_WRITE)) {
        const open = m.index + m[0].length - 1;
        const args = argumentText(src, open);
        for (const field of DECISION_FIELDS) {
            if (new RegExp(`\\b${field}\\s*:|\\b${field}\\b\\s*[,}]`).test(args)) {
                // `where: { status: … }` only READS; only the data payload writes.
                const data = /\bdata\s*:/.exec(args);
                if (!data) continue;
                const dataText = args.slice(data.index);
                if (new RegExp(`\\b${field}\\s*:|\\b${field}\\b\\s*[,}]`).test(dataText)) {
                    found.push({ line: lineOf(m.index), why: `application.${m[1]}() writes ${field}` });
                }
            }
        }
    }

    // 2. A key that only Application has, anywhere: pipelineStage: 'x', offerStatus: y …
    for (const field of APPLICATION_ONLY_FIELDS) {
        for (const m of src.matchAll(new RegExp(`\\b${field}\\s*:`, 'g'))) {
            found.push({ line: lineOf(m.index), why: `sets ${field}` });
        }
    }

    // 3. Raw SQL against the Application table.
    for (const m of src.matchAll(/UPDATE\s+"?Application"?\s+SET/gi)) {
        found.push({ line: lineOf(m.index), why: 'raw SQL UPDATE of Application' });
    }
    return found;
};

const listSources = () => {
    const out = [...SCAN_FILES];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(full); continue; }
            if (!entry.name.endsWith('.js') || /\.test\.js$/.test(entry.name)) continue;
            if (full.split(path.sep).includes('__fixtures__')) continue;
            out.push(full);
        }
    };
    SCAN_ROOTS.forEach(walk);
    return out.filter((f) => fs.existsSync(f));
};

test('the scan actually covers the scoring path (a guard over nothing guards nothing)', () => {
    const files = listSources().map((f) => path.relative(SERVICES, f).split(path.sep).join('/'));
    for (const must of [
        'screening/screeningPipeline.js', 'screening/screeningRunner.js', 'screening/hardFilterGate.js',
        'jobs/index.js', 'jobs/scoringQueue.js', 'screeningBridge.js',
    ]) {
        assert.ok(files.includes(must), `${must} must be scanned; scanned ${files.length} files`);
    }
    assert.ok(!files.some((f) => /\.test\.js$/.test(f)), 'tests are excluded');
});

test('the scanner catches each way of writing an application status', () => {
    const bad = {
        'a data payload': "await prisma.application.update({ where: { id }, data: { status: 'rejected' } });",
        'a shorthand key': 'await tx.application.updateMany({ where: { jobId }, data: { status } });',
        'a stage': "await db.application.update({ where: { id }, data: { pipelineStage: 'closing' } });",
        'a selection status': "const data = { companySelectionStatus: 'rejected' };",
        'an offer status': "x.offerStatus = 1; const d = { offerStatus: 'sent' };",
        'inside a transaction array': "await prisma.$transaction([prisma.application.update({ where, data: { status: 'hold' } })]);",
        'raw SQL': 'await prisma.$executeRaw`UPDATE "Application" SET "status" = \'rejected\' WHERE id = ${id}`;',
    };
    for (const [name, source] of Object.entries(bad)) {
        assert.ok(statusWrites(source).length > 0, `${name} must be caught: ${source}`);
    }
});

test('the scanner leaves alone what scoring legitimately writes and reads', () => {
    const fine = {
        'a failure reason': 'await prisma.application.update({ where: { id }, data: { atsFailureReason: msg } });',
        'a status read in where': "await prisma.application.findMany({ where: { status: 'applied' } });",
        'a status in a where of an update': "await prisma.application.update({ where: { id, status: 'applied' }, data: { atsScore: 3 } });",
        'a scoring job status': "await prisma.scoringJob.update({ where: { id }, data: { status: 'done' } });",
        'a rubric status': "await prisma.rubricVersion.update({ where, data: { status: 'frozen' } });",
        'a bulk item status': "await prisma.bulkUploadItem.update({ where, data: { status: 'scored' } });",
        'a comment': "// never set status: 'rejected' or pipelineStage: 'x' here\n/* offerStatus: 'sent' */",
    };
    for (const [name, source] of Object.entries(fine)) {
        assert.deepEqual(statusWrites(source), [], `${name} must pass: ${source}`);
    }
});

test('no file in the scoring path writes Application status, pipelineStage, companySelectionStatus or offerStatus', () => {
    const violations = [];
    for (const file of listSources()) {
        for (const v of statusWrites(fs.readFileSync(file, 'utf8'))) {
            violations.push(`${path.relative(SERVICES, file)}:${v.line} ${v.why}`);
        }
    }
    assert.deepEqual(
        violations, [],
        'Screening must never change an application\'s status (docs/ATS_SCORING_STRATEGY.md) — '
        + `the ATS recommends, a person decides:\n  ${violations.join('\n  ')}`,
    );
});
