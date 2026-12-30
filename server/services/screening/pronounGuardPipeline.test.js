'use strict';

// The pronoun guard inside the pipeline: the model's lens narrative
// and scoring notes are rewritten before the result is stored or summarised, and the
// rewrite is recorded as a non-forcing review reason. Stubbed model output only.

const test = require('node:test');
const assert = require('node:assert/strict');

const { normalizeScoredWeights } = require('./rubricCompiler');
const { compileRubricForJob, scoreCandidate } = require('./screeningPipeline');
const { REVIEW_REASON } = require('./reviewReasons');

const RESUME = 'Jane Doe. Staff Engineer at Acme. Owned the payments service end to end for four years. '
    + 'Led the migration of the checkout platform to a service oriented architecture, improving '
    + 'reliability during peak holiday traffic. Mentored several engineers on distributed systems '
    + 'design and incident response. Partnered with product and design teams to scope roadmap '
    + 'priorities and drove adoption of automated testing. Comfortable working across the stack, '
    + 'from database schema design to frontend performance tuning.';

const JD_ANALYSIS = {
    role: 'Senior Backend Engineer',
    role_type: 'engineering',
    role_context: { seniority_level: 'senior' },
    one_liner: 'Backend engineer who has owned a service.',
    baseline_signals: ['3+ years backend'],
    p0_signals: ['Owned a service end to end'],
    red_flags: [],
    gap_questions: [],
    jd_quality_score: 8,
};

const JD_TEXT = 'Senior Backend Engineer. You have at least 3 years of backend experience '
    + 'and have owned a service end to end. You have run on-call for it and mentored '
    + 'engineers on distributed systems.';

const RUBRIC = {
    final_evaluation_prompt: 'Evaluate against the rubric. SCORING CALIBRATION: 80–100 owned a service; 50–79 contributed; <50 no ownership.',
    scoring_calibration: { top: 'owned a service end to end', mid: 'contributed to one', weak: 'no ownership evidence' },
    required_resume_fields: ['name', 'work_experience'],
    scoring_rubric: {
        // The claim carries no number on purpose: a prose claim such as "At least 3 years backend experience" is promoted by the
        // compile to a min_years predicate, and this test is about scoring, not years. Its jd_quote points at the same line of the JD.
        baseline_checks: [{ check: 'Has hands-on backend engineering experience', reject_if_missing: true, jd_quote: 'at least 3 years of backend experience' }],
        p0_weights: [{ signal: 'Owned a service end to end', weight: 100, jd_quote: 'owned a service end to end' }],
        red_flag_checks: [],
    },
    screening_summary: 'Backend ownership screen.',
};

// `seen` (optional) collects every prompt the model was sent, keyed by call type.
const scriptedRunCall = (script, seen) => async ({ callType, prompt }) => {
    if (!(callType in script)) throw new Error(`unexpected call: ${callType}`);
    if (seen) (seen[callType] = seen[callType] || []).push(String(prompt));
    return { data: script[callType], model: 'fake-model', provider: 'fake', latencyMs: 1, usage: {} };
};

const compiled = async () => {
    const out = await compileRubricForJob({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });
    for (const rule of out.config.rubric_dsl.rules) {
        if (!rule.demoted_from_hard_filter) continue;
        rule.hard_filter = true;
        rule.weight = null;
        delete rule.demoted_from_hard_filter;
        const check = out.config.scoring_rubric.baseline_checks.find((c) => c.rule_id === rule.rule_id);
        if (check) check.reject_if_missing = true;
    }
    normalizeScoredWeights(out.config.rubric_dsl.rules, out.config.scoring_config);
    return out;
};

const score = async ({ lens, reasoning, note, seen }) => {
    const { config } = await compiled();
    const baselineId = config.rubric_dsl.rules.find((r) => r.type === 'baseline').rule_id;
    const p0Id = config.rubric_dsl.rules.find((r) => r.type === 'p0').rule_id;
    return scoreCandidate({
        rubricConfig: config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: scriptedRunCall({
            RESUME_LENS: [lens],
            CANDIDATE_SCORE: {
                results: [{
                    candidate_name: 'Jane Doe',
                    baseline_pass: true,
                    p0_score: 90,
                    overall_score: 90,
                    classification: 'P0',
                    confidence: 'high',
                    reasoning,
                    field_matches: [
                        { rule_id: baselineId, match: 'pass', note, value_from_resume: 'Owned the payments service end to end for four years' },
                        { rule_id: p0Id, match: 'pass', note, value_from_resume: 'Owned the payments service end to end for four years' },
                    ],
                }],
            },
        }, seen),
    });
};

test('a gendered lens narrative is rewritten before it is stored, and the rewrite is recorded', async () => {
    const result = await score({
        lens: {
            file_name: 'jane.pdf',
            ownership_arc: 'Nothing in the resume shows him owning a service.',
            domain_proximity: 'Fintech adjacent.',
            craft_signals: 'Built the checkout migration.',
        },
        reasoning: 'Clear ownership; his scope is one service.',
        note: 'She owned it.',
    });

    assert.equal(result.lens_json.ownership_arc, 'Nothing in the resume shows the candidate owning a service.');
    assert.equal(result.reasoning, 'Clear ownership; the candidate\'s scope is one service.');
    assert.equal(result.field_matches[0].note, 'The candidate owned it.');
    // The quote from the resume is verbatim, whatever the narrative says.
    assert.equal(result.field_matches[0].value_from_resume, 'Owned the payments service end to end for four years');

    const reasons = result.review_reasons.filter((r) => r.code === REVIEW_REASON.PRONOUN_REWRITTEN);
    assert.equal(reasons.length, 1);
    assert.equal(reasons[0].forces_review, false);
    // Informational only: it does not send anyone to the review queue.
    assert.equal(result.needs_human_review, undefined);
    // What a recruiter reads carries no gendered pronoun. (The prompt snapshot is the
    // engine's own prompt text, not generated narrative, so it is not searched.)
    const narrative = JSON.stringify([result.reasoning, result.field_matches, result.lens_json, result.recruiter_summary]);
    assert.equal(/\b(he|she|him|his|her|hers|himself|herself)\b/i.test(narrative), false, narrative.slice(0, 400));
});

test('neutral generated text records no pronoun reason', async () => {
    const result = await score({
        lens: { file_name: 'jane.pdf', ownership_arc: 'They owned the payments service.', domain_proximity: 'Fintech.', craft_signals: 'Migration.' },
        reasoning: 'Clear ownership.',
        note: 'Met.',
    });
    assert.equal(result.review_reasons.some((r) => r.code === REVIEW_REASON.PRONOUN_REWRITTEN), false);
    assert.equal(result.lens_json.ownership_arc, 'They owned the payments service.');
});

test('the scorer never reads a gendered lens: the lens is guarded as soon as it is built', async () => {
    // The lens is the scorer's reading of the resume. Guarding only the stored result would leave
    // "shows him owning a service" in the CANDIDATE_SCORE prompt, where the model could
    // copy it into its own notes. The rewrite still counts toward the review reason.
    const seen = {};
    const result = await score({
        lens: {
            file_name: 'jane.pdf',
            ownership_arc: 'Nothing in the resume shows him owning a service.',
            domain_proximity: 'Fintech adjacent.',
            craft_signals: 'Built the checkout migration.',
        },
        reasoning: 'Clear ownership.',
        note: 'Met.',
        seen,
    });

    assert.ok(seen.CANDIDATE_SCORE && seen.CANDIDATE_SCORE.length >= 1, 'the scorer was called');
    for (const prompt of seen.CANDIDATE_SCORE) {
        assert.ok(prompt.includes('shows the candidate owning a service'), 'the scorer reads the guarded lens');
        assert.equal(prompt.includes('shows him owning'), false, 'the scorer never reads the gendered lens');
    }
    assert.equal(result.lens_json.ownership_arc, 'Nothing in the resume shows the candidate owning a service.');
    const reasons = result.review_reasons.filter((r) => r.code === REVIEW_REASON.PRONOUN_REWRITTEN);
    assert.equal(reasons.length, 1, 'a lens-only rewrite is still recorded once');
    assert.match(reasons[0].detail, /^1 gendered pronoun/);
});
