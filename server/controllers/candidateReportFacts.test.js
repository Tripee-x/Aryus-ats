/**
 * downloadCandidateReport hands the report model the two things the score row does not carry:
 * the parse-time experience figures, and the review reasons the scoring run logged. Both are
 * encrypted at rest, so both come through the screening services' db client.
 *
 * Same require-cache technique as candidateReportDownload.test.js. What is asserted is the wiring:
 * the years line and the stored reason (read in current wording) reach the PDF the recruiter downloads,
 * and a failing lookup costs those lines, never the download.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { PassThrough } = require('node:stream');

const APPLICATION = {
    id: 'app-1',
    jobId: 'job-1',
    candidate: { name: 'Ananya Test' },
    job: { title: 'Senior Software Engineer' },
};

const SCORE = {
    id: 'score-1',
    applicationId: 'app-1',
    rubricVersionId: 'rubric-1',
    classification: 'Reject',
    overallScore: 3,
    p0Score: 3,
    needsHumanReview: true,
    capReason: 'hard_requirement_failed',
    modelInfo: { model: 'test-model' },
    scoreMetricsJson: { realized_score: 11, per_rule: [] },
    gateJson: { ceiling: 'Reject', coverage: { total: 1, proven: 1, unproven: 0, ratio: 1 } },
    summaryJson: { contributions: [], redFlags: [], keyPoints: [], mustHaves: [{ label: '7+ years', status: 'Not met', quote: 'total time worked across every role = 5.2 from role dates, below the required 7.' }] },
    lensJson: null,
};

const RUBRIC = {
    id: 'rubric-1',
    version: 1,
    rubricDsl: {
        rubric_dsl: {
            rules: [{
                rule_id: 'HF-MIN-YEARS-7', type: 'baseline', hard_filter: true, weight: null, status: 'active',
                label: '7+ years of experience', description: 'total_experience_years >= 7',
                predicate: { type: 'min_years', field: 'total_experience_years', value: 7 },
            }],
        },
    },
};

const makeDb = ({ failFacts = false } = {}) => ({
    candidateScore: { findUnique: async () => ({ ...SCORE }) },
    rubricVersion: { findUnique: async () => ({ ...RUBRIC }) },
    application: {
        findUnique: async () => {
            if (failFacts) throw new Error('decrypt failed');
            return { parsedResumeJson: { total_experience_years: 5.2, stated_experience_years: 4, total_experience_source: 'role_dates' } };
        },
    },
    screeningDecisionLog: {
        findFirst: async () => ({
            detailJson: {
                reviewReasons: [{
                    code: 'machine_reject', scope: 'candidate', forces_review: true,
                    label: 'machine rejection awaiting human confirmation', detail: 'Automatic rejection: no human needed.',
                }],
            },
        }),
    },
});

const stub = (relative, exports) => {
    const filename = require.resolve(relative);
    const mod = new Module(filename, null);
    mod.filename = filename;
    mod.loaded = true;
    mod.exports = exports;
    require.cache[filename] = mod;
};

let currentDb = makeDb();
// The report route reads the job twice: the access guard's narrow lookup, and the description and
// required skills for the "not checked by this rubric" notice. The second is switchable here.
let jobText = { description: '', requiredSkills: '[]' };
let jobTextFails = false;
stub('../utils/prismaClient', {
    job: {
        findUnique: async (args) => {
            if (args && args.select && args.select.description) {
                if (jobTextFails) throw new Error('job read failed');
                return jobText;
            }
            return { id: 'job-1', companyId: null, groupId: null };
        },
    },
    application: { findUnique: async () => ({ ...APPLICATION }) },
    candidateScore: { findFirst: async () => ({ id: 'score-1' }) },
});
stub('../services/screeningBridge', { getServices: () => ({ db: currentDb }) });

const ctrl = require('./atsController');

async function download() {
    const chunks = [];
    const res = new PassThrough();
    res.on('data', (c) => chunks.push(c));
    res.setHeader = () => {};
    res.status = function status() { return this; };
    res.json = function json() { return this; };
    await ctrl.downloadCandidateReport({ params: { applicationId: 'app-1' }, user: { id: 'staff-1', role: 'super_admin' } }, res);
    return Buffer.concat(chunks);
}

async function pdfText(buf) {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
    const out = [];
    for (let n = 1; n <= doc.numPages; n += 1) {
        const content = await (await doc.getPage(n)).getTextContent();
        out.push(content.items.map((i) => i.str).join(' ').replace(/\s+/g, ' '));
    }
    await doc.destroy();
    return out.join('\n');
}

test('the downloaded report carries the years from role dates and the stored review reason in current wording', async () => {
    currentDb = makeDb();
    const text = await pdfText(await download());
    assert.ok(text.includes('Experience: 5.2 years, calculated from role dates.'), 'years reach the PDF');
    assert.ok(text.includes('The resume states 4 years of experience (a claim; role dates are what is scored).'));
    assert.ok(text.includes('Requirement not met: 7+ years of experience (5.2 years vs 7 required). Only its marks were withheld; the recruiter decides.'));
    assert.ok(text.includes('Rubric score before the requirement: 11'));
    assert.ok(text.includes('Low match'));
    assert.ok(text.includes('Sent for review'), 'a person is asked to look');
    // The stored machine_reject reason reads as requirement_not_met. The requirement box above already states the
    // miss with its numbers, so the generic line is not printed under it a second time, and the raw stored
    // wording never appears.
    assert.ok(!text.includes('A hard requirement was not met'), 'the box states the miss once; the generic reason line is not a second copy');
    assert.ok(!/Automatic|machine/i.test(text), 'the legacy reason wording never reaches the report');
    assert.ok(!/reject/i.test(text), `no reject wording in the report: ${text.match(/.{20}reject.{20}/i)}`);
});

test('a failing facts lookup costs the years line, never the download', async () => {
    currentDb = makeDb({ failFacts: true });
    const buf = await download();
    assert.equal(buf.subarray(0, 5).toString('latin1'), '%PDF-');
    const text = await pdfText(buf);
    assert.ok(!text.includes('Experience:'), 'no invented years');
    assert.ok(text.includes('Low match'), 'the rest of the report is intact');
});

test('a required skill the frozen rubric has no rule for is named on page 1 of the downloaded report', async () => {
    currentDb = makeDb();
    jobText = { description: '', requiredSkills: JSON.stringify(['Python', 'Django']) };
    try {
        const text = await pdfText(await download());
        assert.ok(text.includes('Not checked by this rubric'), text);
        assert.ok(text.includes('Python; Django'), 'the unchecked skills are named');
    } finally {
        jobText = { description: '', requiredSkills: '[]' };
    }
});

test('a job lookup that fails costs the notice, never the download', async () => {
    currentDb = makeDb();
    jobTextFails = true;
    try {
        const buf = await download();
        assert.equal(buf.subarray(0, 5).toString('latin1'), '%PDF-');
        assert.ok(!(await pdfText(buf)).includes('Not checked by this rubric'));
    } finally {
        jobTextFails = false;
    }
});
