const test = require('node:test');
const assert = require('node:assert/strict');

const { REVIEW_REASON, KNOWN_CODES, histogram } = require('./reviewReasons');
const { validateScoringEvidence } = require('./evidenceGate');
const { enforceHardFilters } = require('./hardFilterGate');
const { scoreCandidate, compileRubricForJob } = require('./screeningPipeline');
const { normalizeScoredWeights } = require('./rubricCompiler');

/**
 * The reason codes are labels on paths. So every test here asserts two things at
 * once: that the right code fires, and that attaching it does not change the
 * verdict the path produces.
 */

const RESUME = 'Meera Raghavan. Backend engineer. Owned the settlement reconciliation service end to end '
    + 'for four years, including its Postgres schema and its on-call rotation. Rebuilt the matching engine '
    + 'in Go so partial settlement files reconcile against the ledger.';

const codesOf = (items) => items.flatMap((i) => i.review_reasons || []);

// ── Evidence gate ─────────────────────────────────────────────────────────────

test('an unknown rule_id is labelled and still downgrades', () => {
    const { evidenceItems, reasons } = validateScoringEvidence(
        { field_matches: [{ rule_id: 'GHOST', match: 'pass', value_from_resume: 'Owned the settlement reconciliation service end to end' }] },
        { validRuleIds: new Set(['P1']), resumeText: RESUME }
    );

    assert.equal(evidenceItems[0].verdict, 'needs_review');
    assert.ok(codesOf(evidenceItems).includes(REVIEW_REASON.UNKNOWN_RULE_ID));
    const record = reasons.find((r) => r.code === REVIEW_REASON.UNKNOWN_RULE_ID);
    assert.equal(record.scope, 'rule');
    assert.equal(record.rule_id, 'GHOST');
    assert.equal(record.downgraded, true, 'a decided verdict was taken away — that is a downgrade');
});

test('a decided verdict with no rule_id is labelled missing_rule_id', () => {
    const { evidenceItems } = validateScoringEvidence(
        { field_matches: [{ match: 'pass', value_from_resume: 'Owned the settlement reconciliation service end to end' }] },
        { validRuleIds: new Set(['P1']), resumeText: RESUME }
    );

    assert.equal(evidenceItems[0].verdict, 'needs_review');
    assert.ok(codesOf(evidenceItems).includes(REVIEW_REASON.MISSING_RULE_ID));
});

test('a decided verdict with no quote is labelled missing_quote', () => {
    const { evidenceItems } = validateScoringEvidence(
        { field_matches: [{ rule_id: 'P1', match: 'pass', value_from_resume: '' }] },
        { validRuleIds: new Set(['P1']), resumeText: RESUME }
    );

    assert.equal(evidenceItems[0].verdict, 'needs_review');
    assert.ok(codesOf(evidenceItems).includes(REVIEW_REASON.MISSING_QUOTE));
});

test('a fail on an uncheckable quote is labelled unchecked_fail and never rejects', () => {
    const { evidenceItems } = validateScoringEvidence(
        { field_matches: [{ rule_id: 'P1', match: 'fail', value_from_resume: 'N/A' }] },
        { validRuleIds: new Set(['P1']), resumeText: RESUME }
    );

    assert.equal(evidenceItems[0].verdict, 'needs_review');
    assert.ok(codesOf(evidenceItems).includes(REVIEW_REASON.UNCHECKED_FAIL));
});

test('a fabricated quote is labelled quote_not_found', () => {
    const { evidenceItems } = validateScoringEvidence(
        { field_matches: [{ rule_id: 'P1', match: 'pass', value_from_resume: 'Led a team of forty engineers at Stripe' }] },
        { validRuleIds: new Set(['P1']), resumeText: RESUME }
    );

    assert.equal(evidenceItems[0].verdict, 'needs_review');
    assert.equal(evidenceItems[0].quote_verified, false);
    assert.ok(codesOf(evidenceItems).includes(REVIEW_REASON.QUOTE_NOT_FOUND));
});

test('the three ways a rule can arrive undecided are labelled apart', () => {
    const { evidenceItems } = validateScoringEvidence(
        {
            field_matches: [
                { rule_id: 'P1', match: 'needs_review', value_from_resume: '' },
                { rule_id: 'P2', match: '', value_from_resume: '' },
                { rule_id: 'P3', match: 'probably-ish', value_from_resume: '' },
            ],
        },
        { validRuleIds: new Set(['P1', 'P2', 'P3']), resumeText: RESUME }
    );

    assert.deepEqual(evidenceItems.map((i) => i.verdict), ['needs_review', 'needs_review', 'needs_review']);
    assert.ok(evidenceItems[0].review_reasons.includes(REVIEW_REASON.MODEL_UNDECIDED));
    assert.ok(evidenceItems[1].review_reasons.includes(REVIEW_REASON.MISSING_VERDICT));
    assert.ok(evidenceItems[2].review_reasons.includes(REVIEW_REASON.UNRECOGNISED_VERDICT));
});

test('a clean, exactly-quoted pass raises no reason codes at all', () => {
    const { evidenceItems, reasons } = validateScoringEvidence(
        {
            field_matches: [{
                rule_id: 'P1',
                match: 'pass',
                value_from_resume: 'Owned the settlement reconciliation service end to end',
            }],
        },
        { validRuleIds: new Set(['P1']), resumeText: RESUME }
    );

    assert.equal(evidenceItems[0].verdict, 'pass');
    assert.deepEqual(evidenceItems[0].review_reasons, []);
    assert.deepEqual(reasons, []);
});

// ── Hard-filter gate ──────────────────────────────────────────────────────────

const rubricWith = (checks) => ({
    scoring_rubric: {
        baseline_checks: checks,
        p0_weights: [{ rule_id: 'P1', signal: 'ownership', weight: 100 }],
        red_flag_checks: [],
    },
});

test('each way a hard filter fails to clear gets its own code', () => {
    const rubric = rubricWith([
        { rule_id: 'R1', check: 'four years backend', reject_if_missing: true },
        { rule_id: 'R2', check: 'ledger ownership', reject_if_missing: true },
        { rule_id: 'R3', check: 'production Postgres', reject_if_missing: true },
    ]);

    const [out] = enforceHardFilters([{
        classification: 'Baseline',
        field_matches: [
            // R1 answered but with no quote to stand on.
            { rule_id: 'R1', match: 'pass', value_from_resume: '' },
            // R2 undecided.
            { rule_id: 'R2', match: 'needs_review', value_from_resume: '' },
            // R3 absent entirely.
        ],
    }], rubric);

    const codes = out.review_reasons.map((r) => r.code);
    assert.ok(codes.includes(REVIEW_REASON.HARD_FILTER_PASS_WITHOUT_QUOTE));
    assert.ok(codes.includes(REVIEW_REASON.HARD_FILTER_AMBIGUOUS_EVIDENCE));
    assert.ok(codes.includes(REVIEW_REASON.HARD_FILTER_NOT_EVALUATED));
    // 0 of 3 proven is below the two-thirds floor, so a review is forced.
    assert.equal(out.needs_human_review, true);
    assert.ok(codes.includes(REVIEW_REASON.THIN_HARD_FILTER_PROOF));
    assert.equal(
        out.review_reasons.find((r) => r.code === REVIEW_REASON.THIN_HARD_FILTER_PROOF).forces_review,
        true
    );
});

test('an explicit hard-filter failure is labelled and recorded', () => {
    const rubric = rubricWith([{ rule_id: 'R1', check: 'four years backend', reject_if_missing: true }]);

    const [out] = enforceHardFilters([{
        classification: 'P0',
        field_matches: [{ rule_id: 'R1', match: 'fail', value_from_resume: 'one year of backend work' }],
    }], rubric);

    assert.equal(out.baseline_pass, false);
    assert.notEqual(out.classification, 'Reject', 'a miss is recorded, not banded');
    assert.ok(out.review_reasons.map((r) => r.code).includes(REVIEW_REASON.HARD_FILTER_FAILED));
});

test('an unsubstantiated Reject is labelled and still demoted to Baseline', () => {
    const rubric = rubricWith([{ rule_id: 'R1', check: 'four years backend', reject_if_missing: true }]);

    const [out] = enforceHardFilters([{
        classification: 'Reject',
        baseline_pass: false,
        field_matches: [{ rule_id: 'R1', match: 'pass', value_from_resume: 'four years of backend work' }],
    }], rubric);

    assert.equal(out.classification, 'Baseline');
    assert.ok(out.review_reasons.map((r) => r.code).includes(REVIEW_REASON.UNSUBSTANTIATED_REJECT));
});

test('a hard filter the gate cleanly clears leaves the result untouched — no empty reason array', () => {
    const rubric = rubricWith([{ rule_id: 'R1', check: 'four years backend', reject_if_missing: true }]);

    const [out] = enforceHardFilters([{
        classification: 'P0',
        field_matches: [{ rule_id: 'R1', match: 'pass', value_from_resume: 'four years of backend work' }],
    }], rubric);

    assert.equal(out.review_reasons, undefined, '"ran and found nothing" must stay distinct from "never ran"');
    assert.equal(out.classification, 'P0');
});

// ── Whole-pipeline assembly ───────────────────────────────────────────────────

const JD_ANALYSIS = {
    role: 'Senior Backend Engineer',
    role_type: 'engineering',
    role_context: { seniority_level: 'senior' },
    one_liner: 'Backend engineer who has owned a service.',
    baseline_signals: ['4+ years backend'],
    p0_signals: ['Owned a service end to end'],
    red_flags: [],
    gap_questions: [],
    jd_quality_score: 8,
};

const RUBRIC = {
    final_evaluation_prompt: 'Evaluate. SCORING CALIBRATION: 80–100 owned a service; 50–79 contributed; <50 none.',
    scoring_calibration: { top: 'owned a service', mid: 'contributed', weak: 'nothing' },
    required_resume_fields: ['name', 'work_experience'],
    scoring_rubric: {
        baseline_checks: [{ check: 'At least four years backend experience', reject_if_missing: true, jd_quote: 'at least four years of backend experience' }],
        p0_weights: [{ signal: 'Owned a service end to end', weight: 100, jd_quote: 'owned a service end to end' }],
        red_flag_checks: [],
    },
    screening_summary: 'Backend ownership screen.',
};

// Every rule traces to a line of this (knockouts.js disables a rule whose
// jd_quote is not in the description).
const JD_TEXT = 'Senior Backend Engineer. You have at least four years of backend experience '
    + 'and have owned a service end to end.';

// A stored rubric can still carry a model-judged knockout, although a new
// compile takes knockouts from the job's fields (knockouts.js), and the scorer
// has to handle it. These tests are about scoring, not about where a knockout
// comes from, so they score against one: the compile's demotion undone in both
// copies, and the pools put back the way they were.
const withModelKnockouts = (compiled) => {
    const { config } = compiled;
    for (const rule of config.rubric_dsl.rules) {
        if (!rule.demoted_from_hard_filter) continue;
        rule.hard_filter = true;
        rule.weight = null;
        delete rule.demoted_from_hard_filter;
        const check = config.scoring_rubric.baseline_checks.find((c) => c.rule_id === rule.rule_id);
        if (check) check.reject_if_missing = true;
    }
    normalizeScoredWeights(config.rubric_dsl.rules, config.scoring_config);
    return compiled;
};

const compiled = async () => withModelKnockouts(await compileRubricForJob({
    jdText: JD_TEXT,
    compiles: 1,
    runCall: async ({ callType }) => ({
        data: callType === 'JD_ANALYSIS' ? JD_ANALYSIS : RUBRIC,
        model: 'f', provider: 'f', latencyMs: 1,
    }),
}));

const idsOf = (config) => {
    const rules = config.rubric_dsl.rules;
    return {
        baseline: rules.find((r) => r.type === 'baseline').rule_id,
        p0: rules.find((r) => r.type === 'p0').rule_id,
    };
};

test('the pipeline publishes one flat, machine-readable reason list', async () => {
    const { config, jdAnalysis } = await compiled();
    const { baseline, p0 } = idsOf(config);

    const result = await scoreCandidate({
        rubricConfig: config,
        jdAnalysis,
        escalation: { enabled: false },
        candidate: { fileName: 'r.pdf', name: 'Meera Raghavan', resumeText: RESUME, structured: { name: 'Meera Raghavan' } },
        runCall: async ({ callType }) => {
            if (callType === 'RESUME_LENS') return { data: [{ ownership_arc: 'ok' }], model: 'f', provider: 'f', latencyMs: 1 };
            return {
                data: [{
                    candidate_name: 'Meera Raghavan',
                    classification: 'P0',
                    field_matches: [
                        { rule_id: baseline, match: 'pass', value_from_resume: 'Owned the settlement reconciliation service end to end' },
                        // Fabricated: the resume says nothing about Stripe.
                        { rule_id: p0, match: 'pass', value_from_resume: 'Led a team of forty engineers at Stripe' },
                    ],
                }],
                model: 'f', provider: 'f', latencyMs: 1,
            };
        },
    });

    const codes = result.review_reasons.map((r) => r.code);
    assert.ok(codes.includes(REVIEW_REASON.QUOTE_NOT_FOUND), codes.join(','));
    // The lens ran, so lens_degraded must NOT be among them.
    assert.ok(!codes.includes(REVIEW_REASON.LENS_DEGRADED));
    // Every code the pipeline publishes is one this module declares.
    for (const code of codes) assert.ok(KNOWN_CODES.has(code), `undeclared code ${code}`);
    // Every record says which scope it belongs to and whether it forced a review.
    for (const record of result.review_reasons) {
        assert.ok(record.scope === 'rule' || record.scope === 'candidate');
        assert.equal(typeof record.forces_review, 'boolean');
    }
});

test('a missed hard requirement is named as requirement_not_met, never as a rejection', async () => {
    const { config, jdAnalysis } = await compiled();
    const { baseline, p0 } = idsOf(config);

    const result = await scoreCandidate({
        rubricConfig: config,
        jdAnalysis,
        escalation: { enabled: false },
        candidate: { fileName: 'r.pdf', name: 'Meera Raghavan', resumeText: RESUME, structured: { name: 'Meera Raghavan' } },
        runCall: async ({ callType }) => {
            if (callType === 'RESUME_LENS') return { data: [{ ownership_arc: 'ok' }], model: 'f', provider: 'f', latencyMs: 1 };
            return {
                data: [{
                    candidate_name: 'Meera Raghavan',
                    classification: 'Reject',
                    field_matches: [
                        { rule_id: baseline, match: 'fail', value_from_resume: 'Rebuilt the matching engine in Go' },
                        { rule_id: p0, match: 'fail', value_from_resume: 'Rebuilt the matching engine in Go' },
                    ],
                }],
                model: 'f', provider: 'f', latencyMs: 1,
            };
        },
    });

    assert.equal(result.baseline_pass, false, 'the miss is recorded');
    assert.notEqual(result.classification, 'Reject');
    const codes = result.review_reasons.map((r) => r.code);
    // The ATS never rejects anyone, so it does not emit a code that says it did. The
    // old code is still read from stored rows; see below.
    assert.ok(codes.includes(REVIEW_REASON.REQUIREMENT_NOT_MET), codes.join(','));
    assert.ok(!codes.includes(REVIEW_REASON.MACHINE_REJECT));
    assert.ok(codes.includes(REVIEW_REASON.HARD_FILTER_FAILED));
    const record = result.review_reasons.find((r) => r.code === REVIEW_REASON.REQUIREMENT_NOT_MET);
    assert.match(record.detail, /^Requirement not met: .*Only its marks were withheld; the recruiter decides\./);
    for (const r of result.review_reasons) {
        assert.doesNotMatch(`${r.label} ${r.detail}`, /reject/i, `${r.code}: ${r.label} / ${r.detail}`);
    }
});

test('the old machine_reject code on stored rows reads as requirement_not_met, in the new words', () => {
    const { REVIEW_REASON_LABELS, canonicalReasonCode } = require('./reviewReasons');
    assert.equal(REVIEW_REASON.MACHINE_REJECT, 'machine_reject', 'the stored string is unchanged');
    assert.equal(canonicalReasonCode('machine_reject'), REVIEW_REASON.REQUIREMENT_NOT_MET);
    assert.equal(canonicalReasonCode(REVIEW_REASON.QUOTE_NOT_FOUND), REVIEW_REASON.QUOTE_NOT_FOUND);
    assert.equal(REVIEW_REASON_LABELS.machine_reject, REVIEW_REASON_LABELS[REVIEW_REASON.REQUIREMENT_NOT_MET]);
    // Counted together: a run that spans the rename is one histogram, not two.
    const h = histogram([{ code: 'machine_reject' }, { code: REVIEW_REASON.REQUIREMENT_NOT_MET }]);
    assert.deepEqual(h.map((x) => [x.code, x.count]), [[REVIEW_REASON.REQUIREMENT_NOT_MET, 2]]);
});

test('a stored machine_reject record is read in the new words: no "rejection" survives', () => {
    const { readStoredReason } = require('./reviewReasons');
    const stored = {
        code: 'machine_reject', scope: 'candidate', rule_id: null, forces_review: false, downgraded: false,
        label: 'machine rejection awaiting human confirmation',
        detail: 'Automatic rejection: a computed requirement failed (for example years of experience), full coverage, no edge-case flags.',
    };
    const read = readStoredReason(stored);
    assert.equal(read.code, REVIEW_REASON.REQUIREMENT_NOT_MET);
    assert.match(read.label, /requirement was not met; only its marks were withheld, the recruiter decides/);
    assert.doesNotMatch(`${read.label} ${read.detail}`, /reject/i);
    assert.equal(stored.code, 'machine_reject', 'the stored record itself is not mutated');
    assert.equal(read.forces_review, false, 'the other fields are kept');
    // Everything else passes through as it came.
    const current = { code: REVIEW_REASON.QUOTE_NOT_FOUND, detail: 'x', label: 'y' };
    assert.equal(readStoredReason(current), current);
    assert.equal(readStoredReason(null), null);
});

test('no reason label a recruiter can read says reject', () => {
    const { REVIEW_REASON_LABELS } = require('./reviewReasons');
    for (const [code, label] of Object.entries(REVIEW_REASON_LABELS)) {
        assert.doesNotMatch(label, /reject/i, `${code}: ${label}`);
    }
});

test('two passes that both flag the same rule do not double-count it', async () => {
    const { config, jdAnalysis } = await compiled();
    const { baseline, p0 } = idsOf(config);

    let scoringCalls = 0;
    const result = await scoreCandidate({
        rubricConfig: config,
        jdAnalysis,
        // Force the second opinion: a needs_review verdict makes the result borderline.
        escalation: { enabled: true, bands: { lowerBand: 0, upperBand: 100 } },
        candidate: { fileName: 'r.pdf', name: 'Meera Raghavan', resumeText: RESUME, structured: { name: 'Meera Raghavan' } },
        runCall: async ({ callType }) => {
            if (callType === 'RESUME_LENS') return { data: [{ ownership_arc: 'ok' }], model: 'f', provider: 'f', latencyMs: 1 };
            scoringCalls += 1;
            return {
                data: [{
                    candidate_name: 'Meera Raghavan',
                    classification: 'Baseline',
                    field_matches: [
                        { rule_id: baseline, match: 'pass', value_from_resume: 'Owned the settlement reconciliation service end to end' },
                        { rule_id: p0, match: 'pass', value_from_resume: 'Led a team of forty engineers at Stripe' },
                    ],
                }],
                model: 'f', provider: 'f', latencyMs: 1,
            };
        },
    });

    // Three passes (majority of three), each flagging the same quote.
    assert.equal(scoringCalls, 3, 'this candidate must actually have been scored more than once');
    const notFound = result.review_reasons.filter((r) => r.code === REVIEW_REASON.QUOTE_NOT_FOUND);
    assert.equal(notFound.length, 1, 'one rule, one fabricated quote — one reason, not one per pass');
});

// ── Aggregation ───────────────────────────────────────────────────────────────

test('histogram counts codes and is stable under reordering', () => {
    const a = histogram([
        { code: REVIEW_REASON.QUOTE_NOT_FOUND },
        { code: REVIEW_REASON.REQUIREMENT_NOT_MET },
        { code: REVIEW_REASON.QUOTE_NOT_FOUND },
    ]);
    assert.deepEqual(a.map((x) => [x.code, x.count]), [
        [REVIEW_REASON.QUOTE_NOT_FOUND, 2],
        [REVIEW_REASON.REQUIREMENT_NOT_MET, 1],
    ]);
    assert.ok(a[0].label, 'every code carries a one-line label for a human reading a run');
});
