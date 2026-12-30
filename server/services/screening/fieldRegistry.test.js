const test = require('node:test');
const assert = require('node:assert/strict');

const {
    TIER, RESULT_FIELDS, SUMMARY_FIELDS, tierOf, fieldsInTier, unregistered, stale,
} = require('./fieldRegistry');
const { scoreCandidate } = require('./screeningPipeline');
const { compileRubric } = require('./rubricCompiler');

const RESUME = [
    'Priya Menon',
    'Senior Backend Engineer, Acme Payments, 2019 to 2024.',
    'Rewrote the matching engine in Go to handle partial settlement files.',
    'Owned the reconciliation service end to end, from schema design to on-call.',
].join('\n');

const FACTS = {
    name: 'Priya Menon',
    total_experience_years: 5.4,
    work_experience: [{ title: 'Senior Backend Engineer', company: 'Acme Payments', duration_months: 60 }],
    skills: ['Go', 'Postgres'],
};

const rubricConfig = () => compileRubric({
    scoring_calibration: { top: 'owned it end to end', mid: 'contributed', weak: 'no ownership evidence' },
    scoring_rubric: {
        baseline_checks: [
            { rule_id: 'R2', check: 'work_experience shows a shipped production service', resume_field: 'work_experience', reject_if_missing: true },
        ],
        p0_weights: [
            { rule_id: 'P1', signal: 'work_experience shows end-to-end ownership', weight: 100, resume_field: 'work_experience' },
        ],
        red_flag_checks: [
            { rule_id: 'RF1', check: 'work_experience shows three roles under 8 months', resume_field: 'work_experience', deprioritize_if_present: true },
        ],
    },
});

const runOnce = async () => scoreCandidate({
    rubricConfig: rubricConfig(),
    jdAnalysis: { role: 'Backend', role_context: {}, one_liner: '', baseline_signals: [], p0_signals: [] },
    escalation: { enabled: false },
    candidate: { fileName: 'r.pdf', name: 'Priya Menon', resumeText: RESUME, structured: FACTS },
    runCall: async ({ callType }) => {
        if (callType === 'RESUME_LENS') return { data: [{ summary: 'ok' }], model: 'f', provider: 'f', latencyMs: 1 };
        return {
            data: [{
                candidate_name: 'Priya Menon',
                classification: 'Baseline',
                overall_score: 72,
                p0_score: 70,
                confidence: 'high',
                reasoning: 'Owned the reconciliation service.',
                baseline_pass: true,
                baseline_failures: [],
                red_flags_found: [],
                strengths: [{ rule_id: 'P1', claim: 'Owned a service end to end', value_from_resume: 'Owned the reconciliation service end to end, from schema design to on-call.' }],
                field_matches: [
                    { rule_id: 'R2', match: 'pass', value_from_resume: 'Rewrote the matching engine in Go to handle partial settlement files.' },
                    { rule_id: 'P1', match: 'pass', value_from_resume: 'Owned the reconciliation service end to end, from schema design to on-call.' },
                ],
            }],
            model: 'f', provider: 'f', latencyMs: 1,
        };
    },
});

// ── The mechanism that makes "no data loss" a test rather than a promise ─────

test('every field the engine produces has exactly one declared tier', async () => {
    const result = await runOnce();
    const missing = unregistered(Object.keys(result));

    assert.deepEqual(missing, [],
        `these fields are produced on every candidate and reach no screen because nothing placed them:\n`
        + missing.map((f) => `  · ${f}`).join('\n')
        + `\n\nAdd each to RESULT_FIELDS in fieldRegistry.js with the tier a person should see it in.`);
});

test('the registry does not describe fields the engine stopped producing', async () => {
    const result = await runOnce();
    const gone = stale(Object.keys(result));

    assert.deepEqual(gone, [],
        `these are declared but were not produced — a registry listing fields that vanished reads as `
        + `coverage while describing nothing:\n${gone.map((f) => `  · ${f}`).join('\n')}`);
});

test('every field the recruiter summary produces has exactly one declared tier', async () => {
    const result = await runOnce();
    const summary = result.recruiter_summary || {};

    assert.deepEqual(unregistered(Object.keys(summary), SUMMARY_FIELDS), []);
    assert.deepEqual(stale(Object.keys(summary), SUMMARY_FIELDS), []);
});

// ── The tiers themselves ─────────────────────────────────────────────────────

test('a field is in one tier and no other', () => {
    for (const table of [RESULT_FIELDS, SUMMARY_FIELDS]) {
        for (const [field, meta] of Object.entries(table)) {
            assert.ok(Object.values(TIER).includes(meta.tier), `${field} has tier "${meta.tier}"`);
        }
    }
    const card = new Set(fieldsInTier(TIER.CARD));
    const full = new Set(fieldsInTier(TIER.FULL));
    const audit = new Set(fieldsInTier(TIER.AUDIT));
    for (const f of card) assert.ok(!full.has(f) && !audit.has(f), `${f} is in more than one tier`);
    for (const f of full) assert.ok(!audit.has(f), `${f} is in more than one tier`);
});

test('the card stays small enough to be read without opening anything', () => {
    // A card that grows is a card nobody reads, and the cost lands on the NEXT
    // candidate's card rather than on this one.
    const card = fieldsInTier(TIER.CARD, SUMMARY_FIELDS);
    assert.ok(card.length <= 10, `the card carries ${card.length} fields: ${card.join(', ')}`);
});

test('every declared field says why it sits where it does', () => {
    for (const table of [RESULT_FIELDS, SUMMARY_FIELDS]) {
        for (const [field, meta] of Object.entries(table)) {
            assert.ok(meta.why && meta.why.length > 10, `${field} has no rationale — placement is a judgement call and must be arguable`);
        }
    }
});

test('nothing a recruiter needs to decide is buried in the audit tier', () => {
    // The audit tier is for explaining a verdict later, never for reaching one.
    for (const field of ['verdictLabel', 'reason', 'keyPoints', 'confidenceLabel']) {
        assert.equal(tierOf(field), TIER.CARD, `${field} decides things and must be on the card`);
    }
    for (const field of ['mustHaves', 'contributions', 'redFlags']) {
        assert.equal(tierOf(field), TIER.FULL);
    }
});

test('the unevidenced and the ungated are audit-only, never recruiter-facing', () => {
    // An unevidenced claim about a named person must never read as a finding.
    for (const field of ['red_flags_found', 'strengths_dropped', 'red_flags_dropped', 'evidence_cards_dropped']) {
        assert.equal(tierOf(field), TIER.AUDIT, `${field} is ungated or discarded and must not reach a recruiter`);
    }
});
