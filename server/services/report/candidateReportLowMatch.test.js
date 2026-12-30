const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { buildCandidateReportModel } = require('./candidateReportModel');
const { renderCandidateReportPdf } = require('./candidateReportPdf');
const { buildRecruiterSummary } = require('../screening/recruiterSummary');
const { enrichTimeline } = require('../ingestion/timeline');

// Rendered offline (no model call) for two low scores, then read as text:
//   Marcus (Baseline, headline 0, bar 72): "Low match", no "maybe", no "into the low band", no second percentage;
//   Priya (Baseline, 40): "Partial match", no invented gap; the appendix prints distinct ids for R5 and R5-2.
async function pdfText(m) {
    const chunks = [];
    const out = new PassThrough();
    out.on('data', (c) => chunks.push(c));
    await renderCandidateReportPdf(m, out);
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: new Uint8Array(Buffer.concat(chunks)), isEvalSupported: false }).promise;
    let text = '';
    for (let n = 1; n <= doc.numPages; n += 1) {
        const content = await (await doc.getPage(n)).getTextContent();
        text += `${content.items.map((i) => i.str).join(' ')}\n`;
    }
    await doc.destroy();
    return text.replace(/\s+/g, ' ');
}

const RULES = [
    { rule_id: 'P1', type: 'p0', criteria: 'Owned a service end to end', weight: 40, status: 'active' },
    { rule_id: 'R5', type: 'baseline', criteria: 'Python in production', weight: 10, status: 'active' },
    { rule_id: 'R5-2', type: 'baseline', criteria: 'PostgreSQL in production', weight: 10, status: 'active' },
    { rule_id: 'R9', type: 'baseline', criteria: 'React in production', weight: 10, status: 'active' },
    { rule_id: 'R9-2', type: 'baseline', criteria: 'TypeScript in production', weight: 10, status: 'active' },
];

const perRuleFor = (verdict) => RULES.map((r) => ({
    rule_id: r.rule_id, rule_type: r.type, weight: r.weight, verdict, earned: verdict === 'pass' ? r.weight : 0, counted: true,
}));

function reportFor({ p0Score, mustHaveCredit, capReason, facts }) {
    const resultRow = {
        classification: 'Baseline', overall_score: 30, p0_score: p0Score, confidence: 'medium',
        field_matches: [], evidence_items: [], red_flags: [], strengths: [],
        score_metrics: {
            coverage: 0.9, must_have_credit: mustHaveCredit, realized_score: p0Score, cap_reason: capReason,
            thresholds: { p0_threshold: 72 }, per_rule: perRuleFor('fail'),
        },
    };
    const summary = buildRecruiterSummary(resultRow, { candidateName: 'Test Candidate', rubricConfig: { rubric_dsl: { rules: RULES } }, facts });
    const model = buildCandidateReportModel({
        application: { id: 'a', candidate: { name: 'Test Candidate' }, job: { title: 'Full Stack Engineer' }, parsedResumeJson: facts },
        score: {
            id: 's', classification: 'Baseline', p0Score, overallScore: 30, summaryJson: summary,
            scoreMetricsJson: resultRow.score_metrics,
        },
        rubric: { version: 1, rubricDsl: { rules: RULES } },
    });
    return { model, summary };
}

test('Marcus-shaped (Baseline, headline 0, bar 72): "Low match", no maybe, no low band, no second percentage', async () => {
    const { model, summary } = reportFor({ p0Score: 0, mustHaveCredit: 0.14, capReason: 'must_have_credit_below_floor' });
    assert.equal(model.verdict.label, 'Low match');
    assert.equal(model.verdict.tone, 'low', 'the colour follows the words');
    const text = await pdfText(model);
    assert.match(text, /Low match/);
    assert.doesNotMatch(text, /Partial match/);
    assert.doesNotMatch(text, /maybe/i);
    assert.doesNotMatch(text, /into the low band/);
    assert.doesNotMatch(JSON.stringify(summary), /maybe|of what the role requires|must-have weight met/);
    assert.doesNotMatch(text, /Rubric score before the requirement/);
    assert.doesNotMatch(text, /reject/i);
});

test('Priya-shaped (Baseline, 40, bar 72): "Partial match", and no invented gap', async () => {
    const facts = enrichTimeline({
        work_experience: [{ company: 'Acme', role: 'Engineer', start_date: '2020-08', end_date: 'present' }],
        education: [
            { degree: 'B.A.', institution: 'State University', end_year: 2019 },
            { degree: 'University of Texas Coding Bootcamp', institution: 'UT', end_year: 2020 },
        ],
    }, { now: new Date(Date.UTC(2026, 8, 30)) });
    const { model, summary } = reportFor({ p0Score: 40, mustHaveCredit: 0.61, capReason: 'must_have_credit_below_floor', facts });
    assert.equal(model.verdict.label, 'Partial match');
    assert.equal(model.verdict.tone, 'partial');
    const text = await pdfText(model);
    assert.match(text, /Partial match/);
    assert.doesNotMatch(text, /-month gap/);
    assert.doesNotMatch(JSON.stringify(summary), /-month gap/);
    assert.match(JSON.stringify(summary), /61% of the role's must-have weight met/);
    assert.doesNotMatch(text, /into the low band/);
});

test('the appendix prints R5 and R5-2, R9 and R9-2 as four distinct ids', async () => {
    const { model } = reportFor({ p0Score: 40, mustHaveCredit: 0.61, capReason: 'score_below_threshold' });
    const ids = model.appendix.rules.map((r) => r.shortId);
    assert.deepEqual(ids.filter((id) => /^R[59]/.test(id)).sort(), ['R5', 'R5-2', 'R9', 'R9-2']);
    const text = await pdfText(model);
    for (const id of ['R5-2', 'R9-2']) assert.ok(text.includes(id), `${id} printed`);
});

test('a slugged compiler id still shortens to its letter-number pair', () => {
    const rules = [{ rule_id: 'R4-work-experience-or-projects-223652', type: 'baseline', criteria: 'x', weight: 5, status: 'active' }];
    const model = buildCandidateReportModel({ rubric: { rubricDsl: { rules } }, score: { classification: 'Baseline' } });
    assert.equal(model.appendix.rules[0].shortId, 'R4');
});

test('a legacy Reject row keeps its labelled pre-requirement score; a Baseline row does not print one', () => {
    const scoreBase = { p0Score: 4, scoreMetricsJson: { realized_score: 11, cap_reason: 'hard_requirement_failed' } };
    const legacy = buildCandidateReportModel({ score: { ...scoreBase, classification: 'Reject' }, rubric: { rubricDsl: { rules: RULES } } });
    assert.equal(legacy.requirement.rubricScoreBefore, 11);
    const current = buildCandidateReportModel({ score: { ...scoreBase, classification: 'Baseline' }, rubric: { rubricDsl: { rules: RULES } } });
    assert.equal(current.requirement.notMet, true, 'the miss is still stated');
    assert.equal(current.requirement.rubricScoreBefore, null);
});
