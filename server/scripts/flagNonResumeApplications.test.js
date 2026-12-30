'use strict';
// Older applications can hold a document that is not a resume, with a score. The cleanup
// is dry by default, reports ids and counts only (never resume text), and on --apply
// clears the score and stores the same one-line reason the scoring queue writes.
const test = require('node:test');
const assert = require('node:assert/strict');
const { flagNonResumeApplications } = require('./flagNonResumeApplications');

// Synthetic stand-ins only.
const RESUME = [
    'Priya Sample',
    'priya.sample@example.com | +91 90000 00000',
    'Experience',
    'Software Engineer, Example Corp — Jan 2020 - Mar 2023',
    'Education',
    'B.Tech, Example Institute of Technology, 2019',
    'Skills',
    'JavaScript, Node.js, PostgreSQL',
].join('\n');
const INVOICE = 'INVOICE #0001\nBill to: Example Traders\nItem: Office chairs x 4\nSubtotal 12,000\nGST 2,160\nTotal due 14,160';

function fakeDb(rows) {
    const updates = [];
    return {
        updates,
        application: {
            findMany: async () => rows.map((r) => ({ ...r })),
            update: async ({ where, data }) => { updates.push({ id: where.id, data }); return { id: where.id, ...data }; },
        },
    };
}

const rows = [
    { id: 'app-resume', resumeText: RESUME, atsScore: 71 },
    { id: 'app-invoice', resumeText: INVOICE, atsScore: 12 },
    { id: 'app-empty', resumeText: null, atsScore: null },
];

test('a dry run reports the non-resume ids and counts and writes nothing', async () => {
    const db = fakeDb(rows);
    const report = await flagNonResumeApplications({ db, apply: false });
    assert.deepEqual(report, { scanned: 3, notResume: 1, ids: ['app-invoice'], applied: false });
    assert.deepEqual(db.updates, []);
    assert.doesNotMatch(JSON.stringify(report), /INVOICE|Priya/, 'the report carries ids and counts only');
});

test('--apply clears the score and summary and stores the recruiter reason on each flagged row only', async () => {
    const db = fakeDb(rows);
    const report = await flagNonResumeApplications({ db, apply: true });
    assert.equal(report.applied, true);
    assert.deepEqual(db.updates, [{
        id: 'app-invoice',
        data: { atsScore: null, aiSummary: null, atsFailureReason: 'This file does not look like a resume. Upload the candidate\'s CV instead.' },
    }]);
});
