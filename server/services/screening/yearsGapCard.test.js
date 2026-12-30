/**
 * What a recruiter reads for a years shortfall: the card and the report.
 *
 * The state reads Partly met up to 2 years short and Not met beyond; the requirement sentence names the gap in years and is the SAME
 * sentence on the card, in the review note and in the report; the derived red flag shows with its role-date evidence; and no line says
 * Reject. No model call: the scorer is stubbed and the replay uses recorded fixtures.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { compileRubric, normaliseWeights } = require('./rubricCompiler');
const { applyStructuredKnockouts, ensureOneYearsRule } = require('./knockouts');
const { scoreCandidate } = require('./screeningPipeline');
const { buildRecruiterSummary } = require('./recruiterSummary');
const { loadAuditFixtures, rescore, reportModelFor } = require('../../evals/replayAudit');

const rubric = ({ hardFilter = true } = {}) => {
    const config = compileRubric({
        scoring_calibration: { top: 't', mid: 'm', weak: 'w' },
        scoring_rubric: {
            baseline_checks: [{ rule_id: 'R2', label: 'Owns a service', check: 'Owns a service end to end. PARTIAL if: contributes. FAILS if: none.', resume_field: 'work_experience', reject_if_missing: false, weight: 20 }],
            p0_weights: [{ rule_id: 'P1', signal: 'Owned a reconciliation system', weight: 100, resume_field: 'work_experience' }],
            red_flag_checks: [],
        },
    }, { promoteYears: true });
    applyStructuredKnockouts(config, { minExperience: 4 });
    ensureOneYearsRule(config, { minExperience: 4 });
    normaliseWeights(config.rubric_dsl.rules);
    if (!hardFilter) {
        // A years check that is only weighed (a recruiter who un-ticked "mandatory"): no gate, the cut still applies.
        const years = config.rubric_dsl.rules.find((r) => r.predicate && r.predicate.type === 'min_years');
        years.hard_filter = false;
        // The scorer's copy is what the gate reads (hardFilterRules): a check that is not reject_if_missing is not a gate.
        config.scoring_rubric.baseline_checks.find((c) => c.rule_id === years.rule_id).reject_if_missing = false;
    }
    return config;
};

const FACTS = {
    name: 'Priya Menon', total_experience_years: 3.2, total_experience_source: 'role_dates', skills: ['Go'], projects: [],
    work_experience: [{ company: 'Harbour Payments', role: 'Backend Engineer', start_date: '2021-02', end_date: 'present', duration_months: 38, description: 'Rewrote the matching engine in Go.' }],
};
// Padded past resumeQuality's 30-word floor: a thin resume would raise its own edge-case flag and queue the candidate for a reason that
// has nothing to do with the years shortfall these tests are about.
const RESUME = 'Priya Menon. Backend engineer at Harbour Payments. Own the settlement reconciliation service end to end, including its design, its deployment, its monitoring and the pager for it. '
    + 'Rewrote the matching engine in Go to handle partial settlement files. Partnered with the finance team on the monthly close and wrote automated tests for the whole service.';

const score = (config, facts = FACTS) => scoreCandidate({
    rubricConfig: config,
    jdAnalysis: { role: 'Backend', role_context: {}, one_liner: '', baseline_signals: [], p0_signals: [] },
    escalation: { enabled: false },
    candidate: { fileName: 'r.pdf', name: 'Priya Menon', resumeText: RESUME, structured: facts },
    runCall: async ({ callType }) => (callType === 'RESUME_LENS'
        ? { data: [{ summary: 'ok' }], model: 'f', provider: 'f', latencyMs: 1 }
        : {
            data: [{ candidate_name: 'Priya Menon', classification: 'Baseline', field_matches: [
                { rule_id: 'R2', match: 'pass', value_from_resume: 'Own the settlement reconciliation service end to end' },
                { rule_id: 'P1', match: 'pass', value_from_resume: 'Own the settlement reconciliation service end to end' },
            ] }],
            model: 'f', provider: 'f', latencyMs: 1,
        }),
});

const SENTENCE = 'Requirement not met: 4+ years of experience (3.2 years computed, 4 required: 0.8 years short). Only its marks were withheld; the recruiter decides.';
const lineOf = (card, prefix) => (card.keyPoints || []).find((l) => l.startsWith(prefix)) || '';

test('card: a hard years requirement 0.8 years short reads Partly met, names the gap once, and lists the derived red flag with its evidence', async () => {
    const config = rubric();
    const result = await score(config);
    const card = buildRecruiterSummary(result, { candidateName: 'Priya Menon', rubricConfig: config, facts: FACTS });

    assert.deepEqual(card.requirementNotes, [SENTENCE], 'the same sentence the pipeline wrote as the review note');
    // A 0.8-year gap on a 4-year floor is narrow (20%), so the review note goes on to say why a person is asked to look.
    assert.ok(result.baseline_review_notes.some((n) => n.startsWith(SENTENCE) && /narrow/.test(n)), JSON.stringify(result.baseline_review_notes));
    assert.equal(card.mustHaves[0].status, 'Partly met');
    assert.equal(card.mustHaves[0].yearsGap.shortfall, 0.8);
    assert.match(lineOf(card, 'Experience:'), /^Experience: Requirement not met: 4\+ years of experience \(3\.2 years computed, 4 required: 0\.8 years short\)/);

    const flag = card.redFlags.find((f) => /short of the requirement/.test(f.note));
    assert.ok(flag, JSON.stringify(card.redFlags));
    assert.match(flag.quote, /Backend Engineer @ Harbour Payments 2021-02 to present/);
    assert.match(flag.quote, /3\.2 years computed, 4 required: 0\.8 years short/);
    assert.match(flag.verification, /calculat|comput|derived/i, `a code-derived flag is labelled as such, not as quoted: ${flag.verification}`);
    assert.doesNotMatch(JSON.stringify(card), /reject/i);
});

test('card: a years check that is only weighed says Partly met and that it costs its own points, without a requirement sentence', async () => {
    const config = rubric({ hardFilter: false });
    const result = await score(config);
    assert.equal(result.baseline_pass, true, 'no hard filter, so nothing is recorded as a failed gate');
    const card = buildRecruiterSummary(result, { candidateName: 'Priya Menon', rubricConfig: config, facts: FACTS });
    assert.match(lineOf(card, 'Experience:'), /^Experience: 3\.2 years from role dates against 4 required — partly met, short by 0\.8; this check costs its own points and nothing more\.$/);
    // The years marks are still cut (x0.9) and the red flag still fires: the flag is about the shortfall, not about the gate.
    const years = result.score_metrics.per_rule.find((r) => r.years_gap);
    assert.equal(years.verdict, 'partial');
    assert.ok(result.red_flags.some((f) => f.derived));
});

test('card: more than 2 years short reads Not met, with the gap in the sentence', async () => {
    const config = rubric();
    const facts = { ...FACTS, total_experience_years: 1.4, work_experience: [{ ...FACTS.work_experience[0], start_date: '2025-05', duration_months: 17 }] };
    const result = await score(config, facts);
    const card = buildRecruiterSummary(result, { candidateName: 'Priya Menon', rubricConfig: config, facts });
    assert.equal(card.mustHaves[0].status, 'Not met');
    assert.match(card.requirementNotes[0], /\(1\.4 years computed, 4 required: 2\.6 years short\)/);
});

// ── The report, from recorded rows (no model) ───────────────────────────────────────────────────────────────

test('report: Ananya (1.8 years short) reads Partly met, Karan (3.6 short) Not met; both say the gap once, and neither says reject', async () => {
    const fixtures = loadAuditFixtures();
    const ananya = reportModelFor('ananya', fixtures, { result: await rescore('ananya', { fixtures }) });
    assert.equal(ananya.hardRequirements[0].stateLabel, 'Partly met');
    assert.equal(ananya.requirement.notMet, true, 'still a missed requirement: recorded and named');
    assert.deepEqual(ananya.requirement.notes, ['Requirement not met: 7+ years of experience (5.2 years computed, 7 required: 1.8 years short). Only its marks were withheld; the recruiter decides.']);

    const karan = reportModelFor('karan', fixtures, { result: await rescore('karan', { fixtures }) });
    assert.equal(karan.hardRequirements[0].stateLabel, 'Not met');
    assert.deepEqual(karan.requirement.notes, ['Requirement not met: 7+ years of experience (3.4 years computed, 7 required: 3.6 years short). Only its marks were withheld; the recruiter decides.']);

    for (const model of [ananya, karan]) assert.doesNotMatch(JSON.stringify(model.requirement), /reject/i);
});

test('report: a stored row with no years_gap keeps its own wording, and no gap is invented', () => {
    const { requirementNotMetSentence } = require('./displayVocabulary');
    assert.equal(requirementNotMetSentence({ label: '7+ years of experience', observed: 5.2, required: 7, unit: 'years' }),
        'Requirement not met: 7+ years of experience (5.2 years vs 7 required). Only its marks were withheld; the recruiter decides.');
    assert.match(requirementNotMetSentence({ label: '7+ years of experience', observed: 5.2, required: 7, unit: 'years', yearsGap: { observed: 5.2, required: 7, shortfall: 1.8, credit: 0.8, verdict: 'partial' } }),
        /\(5\.2 years computed, 7 required: 1\.8 years short\)/);
});
