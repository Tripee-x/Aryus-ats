/**
 * createApplicationFromResume is the one place manualUpload and bulkCommit both go
 * through to persist an Application row (see its header comment in atsController.js),
 * so these properties are proved once, here:
 *   - a hidden-text finding computed upstream (while the file's styledRuns
 *     still existed) is carried onto the Application row, never dropped;
 *   - checkIngestionIntegrity's one refusal (LANGUAGE_UNSUPPORTED) stops the row
 *     from being created, as on every other upload path.
 *
 * atsController.js takes prisma from utils/prismaClient directly, not by injection, so
 * it is replaced through the require cache.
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

const applicationCreates = [];
// Applications already on the job, as the dedup lookups see them (resumeHash, candidate phone/email).
const existingApplications = [];
let duplicateCheckBroken = false;
const fakePrisma = {
    candidate: {
        findUnique: async () => null,
        create: async ({ data }) => ({ id: `cand-${data.email}`, ...data }),
    },
    application: {
        findFirst: async ({ where }) => {
            if (duplicateCheckBroken) throw new Error('db hiccup');
            if (where.resumeHash) {
                const hit = existingApplications.find((a) => a.jobId === where.jobId && a.resumeHash === where.resumeHash && a.candidateId !== where.candidateId.not);
                return hit ? { id: hit.id, candidateId: hit.candidateId } : null;
            }
            if (where.candidate && where.candidate.email) {
                const wanted = where.candidate.email.equals;
                const hit = existingApplications.find((a) => a.jobId === where.jobId && a.email === wanted && a.candidateId !== where.candidateId.not);
                return hit ? { id: hit.id, candidateId: hit.candidateId } : null;
            }
            return null;
        },
        create: async ({ data }) => { applicationCreates.push(data); return { id: `app-${applicationCreates.length}`, ...data }; },
    },
    // findDuplicate's phone comparison: tagged template (strings, ...values) = (jobId, candidateId, phoneKey).
    $queryRaw: async (_strings, jobId, candidateId, phoneKey) => {
        const hit = existingApplications.find((a) => a.jobId === jobId && a.candidateId !== candidateId && a.phone && a.phone.replace(/\D/g, '').slice(-10) === phoneKey);
        return hit ? [{ id: hit.id, candidateId: hit.candidateId }] : [];
    },
};

stub('../utils/prismaClient', fakePrisma);
stub('../services/screeningBridge', { getServices: () => ({ storage: { put: async () => ({ url: null }) } }) });

const { createApplicationFromResume } = require('./atsController');

const ENGLISH_RESUME = 'Experienced software engineer working at a mid-size company in Zurich, '
    + 'building scalable backend systems with Node.js and PostgreSQL for five years, leading a small '
    + 'team and shipping production services end to end.';

const HINDI_RESUME = 'मैंने पांच वर्षों तक सॉफ्टवेयर इंजीनियर के रूप में काम किया है और मैंने बैकएंड '
    + 'सिस्टम विकसित किए हैं जो स्केलेबल और विश्वसनीय हैं। मैंने एक छोटी टीम का नेतृत्व किया।';

test('a recorded hidden-text finding survives onto the created Application row', async () => {
    applicationCreates.length = 0;
    const hiddenTextFindings = [{ type: 'hidden_text_color', severity: 'high', message: 'white-on-white keyword block' }];

    const result = await createApplicationFromResume({
        jobId: 'job-1',
        candidateName: 'Priya Sample',
        candidateEmail: 'priya.sample@example.com',
        phone: '+91 90000 00001',
        resumeText: ENGLISH_RESUME,
        dataBuffer: null,
        resumeFileName: 'resume.pdf',
        ingestionIntegrityJson: { hiddenTextFindings },
    });

    assert.equal(result.duplicate, false);
    assert.deepEqual(applicationCreates.at(-1).ingestionIntegrityJson, { hiddenTextFindings });
});

test('an empty precomputed hidden-text result ("checked, found nothing") is stored as-is, not dropped', async () => {
    applicationCreates.length = 0;
    await createApplicationFromResume({
        jobId: 'job-1',
        candidateName: 'Priya Sample',
        candidateEmail: 'priya.clean@example.com',
        phone: '+91 90000 00002',
        resumeText: ENGLISH_RESUME,
        dataBuffer: null,
        resumeFileName: 'resume.pdf',
        ingestionIntegrityJson: { hiddenTextFindings: [] },
    });

    assert.deepEqual(applicationCreates.at(-1).ingestionIntegrityJson, { hiddenTextFindings: [] });
});

test('a resume in an unsupported language is refused before the Application row is ever created', async () => {
    applicationCreates.length = 0;

    await assert.rejects(
        () => createApplicationFromResume({
            jobId: 'job-1',
            candidateName: 'Some Candidate',
            candidateEmail: 'hindi.candidate@example.com',
            phone: '+91 90000 00003',
            resumeText: HINDI_RESUME,
            dataBuffer: null,
            resumeFileName: 'resume.pdf',
        }),
        (err) => {
            assert.equal(err.code, 'LANGUAGE_UNSUPPORTED');
            return true;
        }
    );

    assert.equal(applicationCreates.length, 0, 'no Application row for a refused ingestion');
});

// ── Staff uploads run the same advisory duplicate check as the candidate path ───
const crypto = require('node:crypto');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const upload = (over) => createApplicationFromResume({
    jobId: 'job-dup',
    candidateName: 'Sample Person',
    candidateEmail: 'sample.person@example.com',
    phone: '+91 90000 11111',
    resumeText: ENGLISH_RESUME,
    dataBuffer: null,
    resumeFileName: 'resume.pdf',
    ...over,
});
const reset = () => { applicationCreates.length = 0; existingApplications.length = 0; duplicateCheckBroken = false; };
const quiet = async (fn) => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };

test('a single upload stores the file hash, the same sha256 the candidate path stores', async () => {
    reset();
    const bytes = Buffer.from('%PDF-1.4 pretend resume bytes');
    await upload({ dataBuffer: bytes, candidateEmail: 'hash.single@example.com', phone: null });
    assert.equal(applicationCreates.at(-1).resumeHash, sha256(bytes));
    assert.equal(applicationCreates.at(-1).duplicateOfId, null, 'nothing to match: not flagged');
});

test('the same file under a different account is flagged, and the application is still created', async () => {
    reset();
    const bytes = Buffer.from('%PDF-1.4 the very same file');
    existingApplications.push({ id: 'app-earlier', jobId: 'job-dup', candidateId: 'cand-earlier', resumeHash: sha256(bytes), email: 'earlier@example.com', phone: null });
    const result = await upload({ dataBuffer: bytes, candidateEmail: 'second.account@example.com', phone: null });
    assert.equal(result.duplicate, false, 'advisory: never skipped');
    assert.ok(result.applicationId, 'never blocked');
    assert.equal(applicationCreates.at(-1).duplicateOfId, 'app-earlier');
});

test('bulk commit has no buffer, so the hash recorded at parse time is used', async () => {
    reset();
    const hash = sha256(Buffer.from('bytes seen at parse time'));
    existingApplications.push({ id: 'app-first', jobId: 'job-dup', candidateId: 'cand-first', resumeHash: hash, email: 'first@example.com', phone: null });
    await upload({ dataBuffer: null, resumeHash: hash, candidateEmail: 'bulk.row@example.com', phone: null });
    assert.equal(applicationCreates.at(-1).resumeHash, hash);
    assert.equal(applicationCreates.at(-1).duplicateOfId, 'app-first');
});

test('the same phone number (any formatting) or email on another account is flagged too', async () => {
    reset();
    existingApplications.push({ id: 'app-phone', jobId: 'job-dup', candidateId: 'cand-p', resumeHash: 'x', email: 'p@example.com', phone: '09000011111' });
    await upload({ candidateEmail: 'phone.twin@example.com', phone: '+91 90000 11111' });
    assert.equal(applicationCreates.at(-1).duplicateOfId, 'app-phone');

    reset();
    existingApplications.push({ id: 'app-mail', jobId: 'job-dup', candidateId: 'cand-m', resumeHash: 'y', email: 'shared@example.com', phone: null });
    await upload({ candidateEmail: 'Shared@Example.com', phone: null });
    // the lookup compares case-insensitively; candidate.findUnique returns null here so it is a different candidate
    assert.equal(applicationCreates.at(-1).duplicateOfId, 'app-mail');
});

test('a different job or no match leaves the row unflagged', async () => {
    reset();
    const bytes = Buffer.from('another file');
    existingApplications.push({ id: 'app-other-job', jobId: 'job-elsewhere', candidateId: 'cand-o', resumeHash: sha256(bytes), email: 'o@example.com', phone: '+919000011111' });
    await upload({ dataBuffer: bytes, candidateEmail: 'unrelated@example.com', phone: '+91 90000 11111' });
    assert.equal(applicationCreates.at(-1).duplicateOfId, null, 'the same person on two different jobs is normal');
});

test('a failing duplicate check is logged and the application is still created', async () => {
    reset();
    duplicateCheckBroken = true;
    const result = await quiet(() => upload({ dataBuffer: Buffer.from('b'), candidateEmail: 'broken.check@example.com' }));
    assert.ok(result.applicationId);
    assert.equal(applicationCreates.at(-1).duplicateOfId, null);
    assert.equal(applicationCreates.at(-1).resumeHash, sha256(Buffer.from('b')));
});

test('no file and no recorded hash stores a null hash, not an empty string', async () => {
    reset();
    await upload({ dataBuffer: null, candidateEmail: 'no.file@example.com', phone: null });
    assert.equal(applicationCreates.at(-1).resumeHash, null);
});
