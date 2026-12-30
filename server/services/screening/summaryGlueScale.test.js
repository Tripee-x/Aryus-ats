'use strict';

/**
 * The recruiter summary has to explain what the current score scale stores: a stated must-have miss on a candidate whose
 * cap_reason reads cleared_every_gate (b), and marks that still reconcile to the shown number when penalties are removed
 * and there is no banding (c).
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { computeScore } = require('./scoreModel');
const { compileRubric } = require('./rubricCompiler');
const { buildRecruiterSummary } = require('./recruiterSummary');
const { reviewReasonSentences } = require('./scoreExplanation');
const { REVIEW_REASON, reviewReason } = require('./reviewReasons');

const verdicts = (map) => Object.entries(map).map(([rule_id, verdict]) => ({
    rule_id, verdict, quote_verified: true, verification_level: 'exact', evidence_quote: `Quote for ${rule_id}.`, evaluator: 'model',
}));

const rubric = () => {
    const config = compileRubric({
        scoring_rubric: {
            baseline_checks: [
                { rule_id: 'M1', check: 'Kafka at scale', weight: 7 },
                { rule_id: 'M2', check: 'Workflow management features', weight: 7 },
                { rule_id: 'M3', check: 'Data exchange modes', weight: 4.6 },
            ],
            p0_weights: [
                { rule_id: 'P1', signal: 'Owned a module', weight: 60, resume_field: 'work_experience' },
                { rule_id: 'P2', signal: 'Mentored engineers', weight: 40, resume_field: 'work_experience' },
            ],
        },
    }, { level: 'mid' });
    for (const rule of config.rubric_dsl.rules) {
        if (rule.rule_id === 'M1') rule.required_by_description = { phrase: 'skills: Kafka at scale, event streaming.', matched: ['kafka'] };
    }
    return config;
};

// What the pipeline stores for a computed score, in the shape the summary reads.
const resultFor = (config, verdictMap, extra = {}) => {
    const computed = computeScore({ result: { baseline_pass: true }, rubricConfig: config, evidenceItems: verdicts(verdictMap), redFlags: extra.red_flags || [] });
    return {
        computed,
        result: {
            classification: computed.classification,
            overall_score: computed.overallScore,
            p0_score: computed.p0Score,
            confidence: 'high',
            needs_human_review: Boolean(computed.statedMustHaveForcesReview),
            score_metrics: {
                per_rule: computed.perRule,
                coverage: 1,
                thresholds: computed.thresholds,
                red_flag_penalty: computed.redFlagPenalty,
                realized_score: computed.realizedScore,
                cap_reason: computed.capReason,
                failed_stated_must_haves: computed.failedStatedMustHaves,
                must_have_credit: computed.mustHaveCredit,
            },
            field_matches: Object.entries(verdictMap).map(([rule_id, match]) => ({ rule_id, match, value_from_resume: `Quote for ${rule_id}.` })),
            evidence_items: verdicts(verdictMap),
            red_flags: [], red_flag_notes: [], strengths: [], baseline_failures: [], baseline_review_notes: [],
            ...extra,
        },
    };
};

const allPass = { M1: 'pass', M2: 'pass', M3: 'pass', P1: 'pass', P2: 'pass' };

// ── (b) what the scale stores for a stated must-have miss ────────────────────────

test('(b) a P0-scoring candidate who missed a stated must-have: the reason is the miss, in the employer\'s words, and no cap is mentioned', () => {
    const config = rubric();
    const { computed, result } = resultFor(config, { ...allPass, M1: 'fail' });
    // The stored facts this relies on.
    assert.equal(computed.capReason, 'cleared_every_gate');
    assert.equal(computed.classification, 'P0');
    assert.equal(computed.failedStatedMustHaves.length, 1);

    const statedNote = 'The job description lists a requirement this resume does not show: "Kafka at scale, event streaming". Only that rule\'s marks were withheld; please check.';
    const summary = buildRecruiterSummary({
        ...result,
        needs_human_review: true,
        baseline_review_notes: [statedNote],
        review_reasons: [reviewReason(REVIEW_REASON.STATED_MUST_HAVE_MISSING, { detail: statedNote, forcesReview: true })],
    }, { candidateName: 'Zoya', rubricConfig: config });

    assert.match(summary.reason, /Kafka at scale, event streaming/);
    assert.match(summary.reason, /does not show it/);
    assert.match(summary.reason, /marks were not given/);
    assert.doesNotMatch(summary.reason, /No hard requirement missed|Met every criterion|\bcap|\bband|held back|ceiling/i);
    assert.doesNotMatch(summary.headline || '', /No hard requirement missed/);

    // The review list says it once, through the pipeline's own sentence (which quotes the phrase), not three times.
    const mentions = summary.reviewNeeded.filter((s) => /Kafka at scale/.test(s));
    assert.equal(mentions.length, 1, summary.reviewNeeded.join(' | '));
    // The miss is a concern with its marks, in the marks list.
    assert.ok(summary.whyCautious.some((c) => /Kafka at scale/.test(c)));
    assert.ok(summary.scoreExplanation.lower.some((l) => l.ruleId === 'M1'));
});

test('(b) with no stated miss the cleared-gates sentence is unchanged', () => {
    const config = rubric();
    const { result } = resultFor(config, allPass);
    const summary = buildRecruiterSummary(result, { candidateName: 'Zoya', rubricConfig: config });
    assert.match(summary.reason, /Met every criterion for this role\./);
});

test('(b) a row with the stated miss but only the bare phrase list (older card) still names it once in the review list', () => {
    const config = rubric();
    const { result } = resultFor(config, { ...allPass, M1: 'fail' });
    const out = reviewReasonSentences({ needsReview: true, failedStatedPhrases: ['Kafka at scale'], reviewReasons: [] });
    assert.equal(out.sentences.length, 1);
    assert.match(out.sentences[0], /“Kafka at scale”/);
    assert.ok(result);
});

// ── (c) reconciliation without penalties and banding ──────────────────────────

const reconciles = (config, verdictMap, penalty) => {
    const flags = penalty ? [{ rule_id: 'RF1', note: 'Same scope repeated across all roles.', evidence_quote: 'Built CRUD APIs.', score_penalty: penalty }] : [];
    const { computed, result } = resultFor(config, verdictMap, { red_flags: flags });
    const summary = buildRecruiterSummary(result, { candidateName: 'Zoya', rubricConfig: config });
    const ex = summary.scoreExplanation;
    const earned = ex.earnedMarks;
    const lost = ex.lowerMarksTotal !== undefined ? ex.lowerMarksTotal : ex.lostMarks;
    return { computed, summary, ex, earned, lost };
};

test('(c) earned + lost (+ any risk penalty) equals the shown number on the new scale, with no banding', () => {
    const config = rubric();
    for (const verdictMap of [
        allPass,
        { ...allPass, M1: 'fail' },
        { M1: 'partial', M2: 'pass', M3: 'fail', P1: 'partial', P2: 'fail' },
        { M1: 'pass', M2: 'pass', M3: 'pass', P1: 'fail', P2: 'fail' },
    ]) {
        const { computed, ex, earned, lost } = reconciles(config, verdictMap, 0);
        assert.equal(ex.shown, Math.round(computed.p0Score));
        assert.ok(Math.abs(earned + lost + ex.penaltyMarks - 100) < 0.3, `earned ${earned} + lost ${lost} + penalty ${ex.penaltyMarks}`);
        assert.ok(Math.abs(earned - computed.p0Score) <= 1, `earned ${earned} vs shown ${computed.p0Score}`);
        assert.equal(ex.line, ex.shown === 100 ? '100 of 100: no marks lost.' : `${ex.shown} of 100: ${100 - ex.shown} mark${100 - ex.shown === 1 ? '' : 's'} lost, listed below.`);
    }
});

test('(c) a risk penalty that still applies is one more line that adds up; a removed penalty leaves none', () => {
    const config = rubric();
    const withPenalty = reconciles(config, { ...allPass, P2: 'partial' }, 6);
    assert.equal(withPenalty.ex.penaltyMarks, 6);
    assert.equal(withPenalty.ex.penalties.length, 1);
    assert.ok(Math.abs(withPenalty.earned - withPenalty.ex.penaltyMarks - withPenalty.computed.p0Score) <= 1);
    assert.ok(Math.abs((withPenalty.ex.shown) - (100 - withPenalty.lost - withPenalty.ex.penaltyMarks)) <= 1, 'the lines explain the number');

    const none = reconciles(config, { ...allPass, P2: 'partial' }, 0);
    assert.equal(none.ex.penaltyMarks, 0);
    assert.equal(none.ex.penalties.length, 0);
    assert.ok(Math.abs((none.ex.shown) - (100 - none.lost)) <= 1);
});

test('(b) the gate\'s note arrives cut at the note length; the reason record carries it whole; the card lists the sentence once, whole', () => {
    const whole = 'The job description lists a requirement this resume does not show: "Experience designing and scaling event-driven architectures using Kafka or similar messaging systems". Only that rule\'s marks were withheld; please check.';
    const cut = `${whole.slice(0, 200)}…`;
    const out = reviewReasonSentences({
        needsReview: true,
        failedStatedPhrases: ['Experience designing and scaling event-driven architectures using Kafka or similar messaging systems'],
        reviewReasons: [reviewReason(REVIEW_REASON.STATED_MUST_HAVE_MISSING, { detail: whole, forcesReview: true })],
        existing: [cut],
    });
    assert.deepEqual(out.sentences, [whole]);
});

test('(b) a long employer phrase does not cut the review lead off the reason line', () => {
    const config = rubric();
    const long = 'Experience designing and scaling event-driven architectures using Kafka or similar messaging systems across several regions';
    for (const rule of config.rubric_dsl.rules) if (rule.rule_id === 'M1') rule.required_by_description = { phrase: `skills: ${long}.`, matched: ['kafka'] };
    const { result } = resultFor(config, { ...allPass, M1: 'fail' });
    const note = `The job description lists a requirement this resume does not show: "${long}". Only that rule's marks were withheld; please check.`;
    const summary = buildRecruiterSummary({
        ...result, needs_human_review: true, baseline_review_notes: [note],
        review_reasons: [reviewReason(REVIEW_REASON.STATED_MUST_HAVE_MISSING, { detail: note, forcesReview: true })],
    }, { candidateName: 'Zoya', rubricConfig: config });
    assert.match(summary.reason, /Needs your review:/);
    assert.match(summary.reason, /marks were not given; 1 requirement not met\./);
    assert.doesNotMatch(summary.reason, /…\./);
    assert.equal(summary.reviewNeeded.length, 1);
});
