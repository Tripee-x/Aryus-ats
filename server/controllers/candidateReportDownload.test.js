/**
 * What candidateReportRoute.test.js does not reach in downloadCandidateReport: an
 * application that is job-accessible but has never been scored, and the success path,
 * including the filename sanitizer.
 *
 * atsController takes no injected dependencies, so the two modules that touch a database
 * are replaced in the require cache before it loads. Every user below is super_admin on
 * a job with no companyId, so getAllocatedCompanyIds short-circuits to `null` without a
 * Staff lookup (see staffCompanyHelper.js): this file is about the handler's own
 * behaviour once guardJob has let the request through. The refusal for another
 * company's job is covered in screeningAccessScope.test.js.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { PassThrough } = require('node:stream');

const JOB = { id: 'job-1', companyId: null, groupId: null };

const APPLICATIONS = {
    'unscored-app-real': {
        id: 'unscored-app-real',
        jobId: 'job-1',
        candidate: { name: 'Nobody Scored Yet' },
        job: { title: 'Data Engineer' },
    },
    'scored-app-real': {
        id: 'scored-app-real',
        jobId: 'job-1',
        // Deliberately hostile: a quote and a CR/LF (header injection;
        // Node's own res.setHeader would otherwise throw ERR_INVALID_CHAR on
        // the raw CR/LF, turning this candidate's download into a 500) and a
        // `../` path-traversal sequence, all in the one field the filename is
        // built from.
        candidate: { name: 'Rob"ert\r\nX-Injected: yes\n../../etc/passwd Candidate' },
        job: { title: '"><script>alert(1)</script>/../../secret Role' },
    },
};

// Keyed by applicationId, for the handler's own "latest score" lookup
// (prisma.candidateScore.findFirst, ordered newest-first — same shape
// applicationController.js's syncApplicationWithLatestScore uses).
const SCORES_BY_APPLICATION = {
    'scored-app-real': { id: 'score-1' },
};

// The full row, as the screening services' db client would hand it back
// (already decrypted) — keyed by score id.
const SCORE_ROWS = {
    'score-1': {
        id: 'score-1',
        applicationId: 'scored-app-real',
        rubricVersionId: 'rubric-1',
        classification: 'Baseline',
        overallScore: 82,
        p0Score: 60,
        needsHumanReview: false,
        modelInfo: { model: 'test-model' },
        summaryJson: {
            contributions: [],
            redFlags: [],
            keyPoints: ['Solid backend depth across three roles.'],
            scoreBasis: { realized: 60, evaluated: 70 },
        },
        lensJson: null,
    },
};

const RUBRICS = {
    'rubric-1': { id: 'rubric-1', jobId: 'job-1', version: 2, rubricDsl: { rubric_dsl: { rules: [] } } },
};

const fakePrisma = {
    job: { findUnique: async ({ where }) => (where.id === JOB.id ? { ...JOB } : null) },
    application: {
        // Answers both jobAccess's narrow `select: { jobId: true }` lookup and
        // this handler's own wider candidate/job read — a fake has no reason
        // to enforce Prisma's own select/include narrowing.
        findUnique: async ({ where }) => (APPLICATIONS[where.id] ? { ...APPLICATIONS[where.id] } : null),
    },
    candidateScore: {
        findFirst: async ({ where }) => {
            const hit = SCORES_BY_APPLICATION[where.applicationId];
            return hit ? { ...hit } : null;
        },
    },
};

const fakeDb = {
    candidateScore: { findUnique: async ({ where }) => (SCORE_ROWS[where.id] ? { ...SCORE_ROWS[where.id] } : null) },
    rubricVersion: { findUnique: async ({ where }) => (RUBRICS[where.id] ? { ...RUBRICS[where.id] } : null) },
};

const stub = (relative, exports) => {
    const filename = require.resolve(relative);
    const mod = new Module(filename, null);
    mod.filename = filename;
    mod.loaded = true;
    mod.exports = exports;
    require.cache[filename] = mod;
};

stub('../utils/prismaClient', fakePrisma);
stub('../services/screeningBridge', { getServices: () => ({ db: fakeDb }) });

const ctrl = require('./atsController');

const SUPER_ADMIN = { id: 'staff-1', role: 'super_admin' };

const jsonRes = () => {
    const out = { statusCode: 200, body: null, headers: [] };
    const res = {
        status(c) { out.statusCode = c; return this; },
        json(b) { out.body = b; return this; },
        setHeader(name, value) { out.headers.push([name, value]); return this; },
    };
    return { res, out };
};

test('a job-accessible application that has never been scored is refused 409 with a reason, before any header is set', async () => {
    const { res, out } = jsonRes();
    await ctrl.downloadCandidateReport(
        { params: { applicationId: 'unscored-app-real' }, user: SUPER_ADMIN },
        res
    );
    assert.equal(out.statusCode, 409, `expected 409, got ${out.statusCode}: ${JSON.stringify(out.body)}`);
    assert.equal(typeof out.body?.error, 'string');
    assert.ok(out.body.error.length > 0, 'the refusal must say why');
    assert.deepEqual(out.headers, [], 'a refused download must never start setting PDF headers');
});

test('the filename sanitizer defeats header injection AND path traversal from an attacker-shaped candidate name and job title', async () => {
    const chunks = [];
    const streamRes = new PassThrough();
    streamRes.on('data', (c) => chunks.push(c));

    const headers = [];
    let jsonCalled = false;
    streamRes.setHeader = (name, value) => { headers.push([name, value]); };
    streamRes.status = function status() { jsonCalled = true; return this; };
    streamRes.json = function json() { jsonCalled = true; return this; };

    await ctrl.downloadCandidateReport(
        { params: { applicationId: 'scored-app-real' }, user: SUPER_ADMIN },
        streamRes
    );

    assert.equal(jsonCalled, false, 'a successful download must not fall into the JSON error path');

    const contentType = headers.find(([name]) => name.toLowerCase() === 'content-type');
    assert.ok(contentType, 'Content-Type must be set');
    assert.equal(contentType[1], 'application/pdf');

    const disposition = headers.find(([name]) => name.toLowerCase() === 'content-disposition');
    assert.ok(disposition, 'Content-Disposition must be set');
    const value = disposition[1];

    // The whole header value, not just the filename, must be built from
    // nothing but attachment;, filename=, quotes around the value, and the
    // allow-listed characters — proving no quote/CR/LF/slash from the
    // candidate name or job title survived into it.
    assert.match(value, /^attachment; filename="[A-Za-z0-9._-]+\.pdf"$/, `header was not fully sanitised: ${JSON.stringify(value)}`);
    assert.ok(!value.includes('"><'), 'a script-looking fragment survived');
    assert.ok(!value.includes('\r') && !value.includes('\n'), 'a raw CR/LF survived');
    assert.ok(!value.includes('../'), 'a path-traversal sequence survived');
    // "X-Injected" as bare, comma-free text inside the quoted filename is not
    // itself a vulnerability — there is no colon or CR/LF left for it to open
    // a new header with, which is what the strict regex above already proves
    // for the WHOLE value. What would matter is a colon surviving; it doesn't.
    assert.ok(!value.includes(':'), 'a colon survived — could still look like a header boundary to a naive parser');

    const buf = Buffer.concat(chunks);
    assert.equal(buf.subarray(0, 5).toString('latin1'), '%PDF-', 'the streamed body must be a real PDF');
    assert.ok(buf.length > 500, `suspiciously small PDF: ${buf.length} bytes`);
});
