'use strict';

// The PDF explains the score the way the screen does: one number, how it adds up, why a person
// was asked to look, and "Needs verification". It prints a rule's text once, and the rubric's grading wording never.

const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { buildCandidateReportModel } = require('./candidateReportModel');
const { renderCandidateReportPdf } = require('./candidateReportPdf');
const { buildRecruiterSummary } = require('../screening/recruiterSummary');

const dslRules = [
    { rule_id: 'R1', type: 'baseline', label: 'Backend work in production', weight: 40, status: 'active', description: 'A role shows backend services in production, owned by the candidate. PARTIAL if: side projects only. FAILS if: nothing.' },
    { rule_id: 'R2', type: 'baseline', label: 'Go services', weight: 30, status: 'active', evaluator: 'deterministic', description: 'A role shows Go services in production. PARTIAL if: Go in a small tool only. FAILS if: Go only in the skills list.', predicate: { type: 'corroborated', any_of: ['Go'], in: 'work_experience' } },
    { rule_id: 'P1', type: 'p0', label: 'Owned a service end to end', weight: 30, status: 'active', description: 'A role shows owning a service end to end, with its trade-offs. PARTIAL if: owned a component only. FAILS if: only assigned tickets.' },
];
const perRule = [
    { rule_id: 'R1', rule_type: 'baseline', weight: 40, verdict: 'pass', earned: 40, counted: true },
    { rule_id: 'R2', rule_type: 'baseline', weight: 30, verdict: 'fail', earned: 0, counted: true },
    { rule_id: 'P1', rule_type: 'p0', weight: 30, verdict: 'partial', earned: 15, counted: true },
];
const FINDINGS = [
    { type: 'overlapping_full_time_roles', severity: 'medium', message: 'Acme and Beta overlap by about 14 month(s), which two full commitments cannot do.', role_a: { company: 'Acme', title: 'Engineer' }, role_b: { company: 'Beta', title: 'Senior Engineer' }, overlap_months: 14 },
];

const rows = () => {
    const result = {
        classification: 'Baseline', overall_score: 40, p0_score: 55, confidence: 'high',
        score_metrics: { per_rule: perRule, coverage: 1, thresholds: { graded: true, p0_threshold: 72 }, cap_reason: 'score_below_threshold', red_flag_penalty: 0, realized_score: 55 },
        field_matches: [{ rule_id: 'R1', match: 'pass', value_from_resume: 'Ran the billing service.' }, { rule_id: 'P1', match: 'partial', value_from_resume: 'Owned a component.' }],
        evidence_items: [
            { rule_id: 'R1', verdict: 'pass', evidence_quote: 'Ran the billing service.', quote_verified: true, verification_level: 'exact', evaluator: 'model' },
            { rule_id: 'R2', verdict: 'fail', evidence_quote: 'Go appears only in the skills list; no work_experience entry describes doing it.', quote_verified: null, verification_level: 'computed', evaluator: 'deterministic' },
            { rule_id: 'P1', verdict: 'partial', evidence_quote: 'Owned a component.', quote_verified: true, verification_level: 'exact', evaluator: 'model' },
        ],
        red_flags: [], strengths: [], baseline_failures: [], baseline_review_notes: [],
    };
    const summaryJson = buildRecruiterSummary(result, { candidateName: 'Zoya Khan', rubricConfig: { rubric_dsl: { rules: dslRules } }, integrityFindings: FINDINGS });
    const score = {
        id: 'row', overallScore: 40, p0Score: 55, classification: 'Baseline', needsHumanReview: true, integrityJson: FINDINGS,
        scoreMetricsJson: result.score_metrics, summaryJson, resumeQualityJson: {}, lensJson: null,
        modelInfo: { model: 'x' }, mustHaveCredit: 0.5,
    };
    return { score, rubric: { version: 1, rubricDsl: { rubric_dsl: { rules: dslRules } } } };
};

const modelOf = () => {
    const { score, rubric } = rows();
    return buildCandidateReportModel({ application: { candidate: { name: 'Zoya Khan' }, job: { title: 'Backend Engineer' } }, score, rubric });
};

test('the model carries the score explanation, named by the report\'s own labels, with the rubric\'s grading wording left to the appendix', () => {
    const m = modelOf();
    assert.equal(m.verdict.score, 55);
    assert.equal(m.scoreExplanation.line, '55 of 100: 45 marks lost, listed below.');
    assert.deepEqual(m.scoreExplanation.higher.map((h) => h.split(' — ')[0]), ['Backend work in production', 'Owned a service end to end']);
    const lower = m.scoreExplanation.lower.join('\n');
    assert.match(lower, /Not met: Go services\. Go appears only in the skills list; no work experience entry describes doing it\. \(-30 marks\)/);
    assert.match(lower, /Partly met: Owned a service end to end\. The resume shows this only in part\. Closest evidence: “Owned a component\.” \(-15 marks\)/);
    assert.doesNotMatch(JSON.stringify(m.scoreExplanation), /PARTIAL if|FAILS if|owned a component only/i);
});

test('the model says why a person is asked to look, and puts "Needs verification" beside the unchanged number', () => {
    const m = modelOf();
    assert.equal(m.verdict.needsReview, true);
    assert.equal(m.reviewNeeded.length, 1);
    assert.match(m.reviewNeeded[0], /^Needs verification: Acme and Beta overlap by about 14 month\(s\)/);
    assert.deepEqual(m.needsVerification, m.reviewNeeded);
    assert.match(m.needsVerification[0], /Roles: Engineer at Acme; Senior Engineer at Beta; overlap about 14 months\./);
    assert.equal(m.verdict.score, 55);
});

async function pagesOf(m) {
    const chunks = [];
    const out = new PassThrough();
    out.on('data', (c) => chunks.push(c));
    await renderCandidateReportPdf(m, out);
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: new Uint8Array(Buffer.concat(chunks)), isEvalSupported: false }).promise;
    const pages = [];
    for (let n = 1; n <= doc.numPages; n += 1) {
        const content = await (await doc.getPage(n)).getTextContent();
        pages.push(content.items.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim());
    }
    await doc.destroy();
    return pages;
}

test('the PDF prints the reconciling line, what earned and lost marks, the review reasons and the verification note', async () => {
    const pages = await pagesOf(modelOf());
    assert.match(pages[0], /Sent for review: a person should look at this before relying on the score\./);
    assert.match(pages[0], /Needs verification: Acme and Beta overlap/, 'the reason a person was asked is on page 1');
    const details = pages.slice(1).join(' ');
    assert.match(details, /How the score adds up/);
    assert.match(details, /55 of 100: 45 marks lost, listed below\./);
    assert.match(details, /Why it is not lower: what earned marks/);
    assert.match(details, /Why it is not higher: what lost marks/);
    assert.match(details, /Not met: Go services\./);
    assert.match(details, /Needs verification/);
    assert.doesNotMatch(pages.join(' '), /\brejected?\b/i);
});

test('a report for a score with no per-rule marks has no accounting section, and nothing else changes', async () => {
    const m = { ...modelOf(), scoreExplanation: null, needsVerification: [], reviewNeeded: [] };
    const pages = await pagesOf(m);
    assert.doesNotMatch(pages.join(' '), /How the score adds up/);
});
