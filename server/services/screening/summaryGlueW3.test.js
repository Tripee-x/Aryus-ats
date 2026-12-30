'use strict';

/**
 * The recruiter card must agree with itself: one count, one reason, and wording that matches what the scorer and the
 * rubric compiler store. Built through the real computeScore, compileRubric and buildRecruiterSummary, as
 * summaryGlueScale.test.js does.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { computeScore } = require('./scoreModel');
const { compileRubric } = require('./rubricCompiler');
const { buildRecruiterSummary } = require('./recruiterSummary');
const { REVIEW_REASON, reviewReason } = require('./reviewReasons');
const { applyRubricPostprocess } = require('./rubricPostprocess');
const { ruleWeightNote } = require('./ruleWeightNote');
const { slimRubricForScorer } = require('./promptPayload');

const rubric = (extra = {}) => {
    const config = compileRubric({
        scoring_rubric: {
            baseline_checks: [
                { rule_id: 'M1', check: 'Kafka at scale', weight: 7 },
                { rule_id: 'M2', check: 'Microservices architecture', weight: 7 },
                { rule_id: 'M3', check: 'Data exchange modes', weight: 4.6 },
            ],
            p0_weights: [
                { rule_id: 'P1', signal: 'Owned a module', weight: 60, resume_field: 'work_experience' },
                { rule_id: 'P2', signal: 'Mentored engineers', weight: 40, resume_field: 'work_experience' },
            ],
        },
        ...extra,
    }, { level: 'mid' });
    for (const rule of config.rubric_dsl.rules) {
        if (rule.rule_id === 'M1') rule.required_by_description = { phrase: 'skills: Kafka at scale, event streaming.', matched: ['kafka'] };
    }
    return config;
};
const ruleOf = (config, id) => config.rubric_dsl.rules.find((r) => r.rule_id === id);

const resultFor = (config, verdictMap, evidenceExtra = {}, extra = {}) => {
    const items = Object.entries(verdictMap).map(([rule_id, verdict]) => ({
        rule_id, verdict, quote_verified: verdict === 'pass', verification_level: 'exact', evidence_quote: `Quote for ${rule_id}.`, evaluator: 'model', ...(evidenceExtra[rule_id] || {}),
    }));
    const computed = computeScore({ result: { baseline_pass: true }, rubricConfig: config, evidenceItems: items, redFlags: [] });
    return {
        computed,
        result: {
            classification: computed.classification, overall_score: computed.overallScore, p0_score: computed.p0Score, confidence: 'high',
            needs_human_review: Boolean(computed.statedMustHaveForcesReview),
            score_metrics: {
                per_rule: computed.perRule, coverage: 1, thresholds: computed.thresholds, red_flag_penalty: computed.redFlagPenalty,
                realized_score: computed.realizedScore, cap_reason: computed.capReason, failed_stated_must_haves: computed.failedStatedMustHaves,
                must_have_credit: computed.mustHaveCredit,
            },
            field_matches: Object.entries(verdictMap).map(([rule_id, match]) => ({ rule_id, match, value_from_resume: `Quote for ${rule_id}.` })),
            evidence_items: items, red_flags: [], red_flag_notes: [], strengths: [], baseline_failures: [], baseline_review_notes: [],
            ...extra,
        },
    };
};
const cardOf = (config, verdictMap, evidenceExtra, extra, options = {}) => {
    const { result } = resultFor(config, verdictMap, evidenceExtra, extra);
    return buildRecruiterSummary(result, { candidateName: 'Zoya', rubricConfig: config, ...options });
};

const allPass = { M1: 'pass', M2: 'pass', M3: 'pass', P1: 'pass', P2: 'pass' };

// ── (i): one card, one count ─────────────────────────────────────────────────────

test('(i) the reason counts the same set as the one-liner: requirements, in the same word', () => {
    const config = rubric();
    // 1 requirement met, 2 partly met; the core signals pass (the score clears the bar, so the sentence is the cleared-gates one).
    const card = cardOf(config, { M1: 'pass', M2: 'partial', M3: 'partial', P1: 'pass', P2: 'pass' });
    assert.match(card.oneLine, /meets 1 of 3 requirements, 2 partly/);
    assert.match(card.reason, /No hard requirement missed; 2 requirements partly met\./);
    assert.doesNotMatch(card.reason, /criteri/);
});

test('(i) all requirements met but a core signal short: the reason says every requirement was met, not every criterion', () => {
    const config = rubric();
    const card = cardOf(config, { M1: 'pass', M2: 'pass', M3: 'pass', P1: 'partial', P2: 'pass' });
    assert.match(card.reason, /Met every requirement for this role\./);
    assert.doesNotMatch(card.reason, /every criterion/);
});

test('(i) a stated miss reason counts requirements too, the miss included, as the one-liner does', () => {
    const config = rubric();
    const card = cardOf(config, { M1: 'fail', M2: 'pass', M3: 'partial', P1: 'pass', P2: 'pass' });
    assert.match(card.oneLine, /meets 1 of 3 requirements, 1 partly; missing Kafka at scale/);
    assert.match(card.reason, /marks were not given; 1 requirement partly met and 1 requirement not met\./);
});

// ── (ii): the miss is named once in the reason line ───────────────────────────────

const statedNote = 'The job description lists a requirement this resume does not show: "Kafka at scale, event streaming". Only that rule\'s marks were withheld; please check.';
const statedReview = { needs_human_review: true, baseline_review_notes: [statedNote], review_reasons: [reviewReason(REVIEW_REASON.STATED_MUST_HAVE_MISSING, { detail: statedNote, forcesReview: true })] };

test('(ii) a new-scale stated miss is named once in the reason line, and the review list still carries it whole', () => {
    const config = rubric();
    const card = cardOf(config, { ...allPass, M1: 'fail' }, {}, statedReview);
    const mentions = card.reason.match(/Kafka at scale/g) || [];
    assert.equal(mentions.length, 1, card.reason);
    assert.match(card.reason, /Needs your review:/);
    assert.match(card.reason, /Only that rule's marks|only the marks of the requirement named above/i);
    assert.equal(card.reviewNeeded.filter((s) => /Kafka at scale/.test(s)).length, 1);
});

test('(ii) another review reason still leads when there is one beside the stated miss, counted correctly', () => {
    const config = rubric();
    const drift = 'Run drift: the two scoring runs differ by 9 points.';
    const card = cardOf(config, { ...allPass, M1: 'fail' }, {}, statedReview, { runDriftNote: drift });
    assert.equal((card.reason.match(/Kafka at scale/g) || []).length, 1, card.reason);
    assert.match(card.reason, /Needs your review: Run drift/);
    assert.doesNotMatch(card.reason, /more reason/, 'one other reason is left, so nothing is "more"');
});

// ── (iii): a Needs verification lead is not cut ───────────────────────────────────

test('(iii) a reason whose review lead is a Needs verification sentence is not cut mid-sentence', () => {
    const config = rubric();
    const finding = {
        type: 'overlapping_full_time_roles', severity: 'medium',
        message: 'Acme Distributed Systems Private Limited and Globex Payments Infrastructure Technologies overlap by about 14 month(s), which two full commitments cannot do.',
        role_a: { company: 'Acme Distributed Systems Private Limited', title: 'Senior Backend Engineer', start_date: '2019-01', end_date: '2021-06' },
        role_b: { company: 'Globex Payments Infrastructure Technologies', title: 'Staff Platform Developer', start_date: '2020-04', end_date: '2022-01' },
        overlap_months: 14, needs_verification: true, review_reason: REVIEW_REASON.EXPERIENCE_NEEDS_VERIFICATION,
    };
    const card = cardOf(config, { M1: 'pass', M2: 'partial', M3: 'pass', P1: 'partial', P2: 'pass' }, {}, {
        review_reasons: [reviewReason(REVIEW_REASON.EXPERIENCE_NEEDS_VERIFICATION, { detail: finding.message, forcesReview: true })],
    }, { integrityFindings: [finding] });
    assert.match(card.reason, /Needs verification:/);
    assert.match(card.reason, /a person should confirm it\.$/, card.reason);
    assert.doesNotMatch(card.reason, /…/);
});

// ── (v) why a rule carries jd_line_shared / weight_capped_from ────────────────────

test('(v) ruleWeightNote: lowered, kept, unrecorded and capped read differently, and a kept weight is never described as reduced', () => {
    const label = (id) => `Rule ${id}`;
    const lowered = ruleWeightNote({ weight: 11, jd_line_shared: 'R2', weight_shared_from: 23 }, label);
    assert.match(lowered.text, /Weight lowered from 23 to 11/);
    assert.match(lowered.text, /“Rule R2”/);
    assert.equal(lowered.reducedText, lowered.text);

    const kept = ruleWeightNote({ weight: 18, jd_line_shared: 'R2', weight_shared_from: 18 }, label);
    assert.match(kept.text, /weight was not lowered/);
    assert.doesNotMatch(kept.text, /lowered from|reduced|capped/);
    assert.equal(kept.reducedText, '');

    const older = ruleWeightNote({ weight: 18, jd_line_shared: 'R2' }, label);
    assert.match(older.text, /same job description line as “Rule R2”/);
    assert.doesNotMatch(older.text, /lowered|reduced/);
    assert.equal(older.reducedText, '');

    const capped = ruleWeightNote({ weight: 20, weight_capped_from: 27 }, label);
    assert.match(capped.text, /Weight capped at 20 \(it was 27\)/);

    // A recruiter raised the weight back to or past the old figure: it is not reduced any more.
    assert.equal(ruleWeightNote({ weight: 27, weight_capped_from: 27 }, label).text, '');
    assert.equal(ruleWeightNote({ weight: 30, jd_line_shared: 'R2', weight_shared_from: 23 }, label).reducedText, '');
    assert.equal(ruleWeightNote({ weight: 12 }, label).text, '');
});

test('(v) the post-step records the weight a shared-line rule held, whether or not it fell; the scorer never sees the labels', () => {
    const JD = 'About the role. You will own the payments ledger service end to end and design event driven pipelines using Kafka at scale. Other things follow.';
    const config = {
        rubric_dsl: {
            rules: [
                { rule_id: 'R1', type: 'baseline', weight: 20, jd_quote: 'design event driven pipelines using Kafka at scale', status: 'active' },
                { rule_id: 'R2', type: 'baseline', weight: 10, jd_quote: 'own the payments ledger service end to end', status: 'active' },
                { rule_id: 'P1', type: 'p0', weight: 25, jd_quote: 'event driven pipelines using Kafka', status: 'active' },
                { rule_id: 'P2', type: 'p0', weight: 15, jd_quote: 'Other things follow', status: 'active' },
                { rule_id: 'P3', type: 'p0', weight: 15, jd_quote: 'About the role', status: 'active' },
                { rule_id: 'P4', type: 'p0', weight: 15, jd_quote: 'You will own', status: 'active' },
            ],
        },
    };
    const out = applyRubricPostprocess(config, { jdText: JD });
    const p1 = ruleOf(config.rubric_dsl ? { rubric_dsl: config.rubric_dsl } : config, 'P1');
    assert.equal(p1.jd_line_shared, 'R1');
    assert.equal(p1.weight_shared_from, 25);
    assert.ok(p1.weight < 25, 'the payer was lowered');
    assert.ok(out.sharedLines.some((s) => s.rule_id === 'P1'));
    const slim = JSON.stringify(slimRubricForScorer(config.rubric_dsl));
    assert.doesNotMatch(slim, /jd_line_shared|weight_shared_from|weight_capped_from/);
    // And the summary words it as a lowered weight, with the other rule named.
    const note = ruleWeightNote(p1, (id) => `Rule ${id}`);
    assert.match(note.reducedText, new RegExp(`Weight lowered from 25 to ${p1.weight}`));
});

test('(v) a lowered or capped weight is explained on that rule\'s marks line; a rule that kept its weight is not described as reduced', () => {
    const config = rubric();
    const m2 = ruleOf(config, 'M2');
    m2.jd_line_shared = 'M1'; m2.weight_shared_from = m2.weight + 6;
    const p1 = ruleOf(config, 'P1');
    p1.weight_capped_from = p1.weight + 9;
    const m3 = ruleOf(config, 'M3');
    m3.jd_line_shared = 'M1'; m3.weight_shared_from = m3.weight; // kept
    const card = cardOf(config, { M1: 'pass', M2: 'partial', M3: 'fail', P1: 'partial', P2: 'pass' });
    const lowerOf = (id) => card.scoreExplanation.lower.find((l) => l.ruleId === id);
    assert.match(lowerOf('M2').text, /Weight lowered from [\d.]+ to [\d.]+: the job description line it checks is also checked by “Kafka at scale”/);
    assert.match(lowerOf('P1').text, /Weight capped at [\d.]+ \(it was [\d.]+\) so that no single rule decides the score/);
    assert.doesNotMatch(lowerOf('M3').text, /lowered|capped|reduced/);
    // The contribution carries the full sentence, including for the rule that kept its weight.
    const contribution = (id) => card.contributions.find((c) => c.ruleId === id);
    assert.match(contribution('M3').weightNote, /not lowered/);
    assert.match(contribution('M2').weightNote, /Weight lowered/);
});

// ── an optional "or willingness to learn" rule ─────────────────────────────────────

test('a rule the description calls optional is not counted as a requirement, never a missed stated must-have, and says why', () => {
    const config = rubric();
    const m3 = ruleOf(config, 'M3');
    m3.description = 'Go, or willingness to learn Go';
    m3.required_by_description = { phrase: 'Strong Go or willingness to learn Go.', matched: ['go'] };
    m3.demoted_as_optional = { from: 4.6, because: 'Go or willingness to learn Go' };
    const { computed, result } = resultFor(config, { M1: 'pass', M2: 'pass', M3: 'fail', P1: 'pass', P2: 'pass' });
    assert.deepEqual(computed.failedStatedMustHaves, [], 'the score model never lists an optional rule as a stated miss');
    const card = buildRecruiterSummary(result, { candidateName: 'Zoya', rubricConfig: config });
    assert.match(card.oneLine, /meets 2 of 2 requirements/);
    assert.doesNotMatch(card.oneLine, /missing/);
    assert.match(card.reason, /Met every requirement for this role\./);
    assert.doesNotMatch(card.reason, /asks for this|does not show it|marks were not given/);
    const lost = card.scoreExplanation.lower.find((l) => l.ruleId === 'M3');
    assert.ok(lost, 'its marks are still lost');
    assert.match(lost.text, /The job description calls this optional \(“Go or willingness to learn Go”\), so it is not counted as a requirement\./);
    assert.equal(card.contributions.find((c) => c.ruleId === 'M3').optional, true);
});

// ── a three-way split resolved to partial ──────────────────────────────────────────

test('(split) a resolved three-way split reads as partly met with a note, never as a disagreement needing review', () => {
    const config = rubric();
    const card = cardOf(config, { ...allPass, M2: 'partial' }, { M2: { reason_code: 'passes_disagreed', review_reasons: [REVIEW_REASON.PASSES_DISAGREED] } });
    const lost = card.scoreExplanation.lower.find((l) => l.ruleId === 'M2');
    assert.match(lost.text, /^Partly met: Microservices architecture\./);
    assert.match(lost.text, /The scoring passes split on this rule \(one met, one partly met, one not met\), so the middle reading, partly met, was taken\./);
    assert.doesNotMatch(card.reason + card.reviewNeeded.join(' '), /contradicted|disagree/i);
    assert.ok(card.contributions.find((c) => c.ruleId === 'M2').splitNote);
    // An ordinary partial carries no such note, and neither does a rule with an unresolved split (not counted, not partial).
    const plain = cardOf(config, { ...allPass, M2: 'partial' });
    assert.doesNotMatch(plain.scoreExplanation.lower.find((l) => l.ruleId === 'M2').text, /split/);
});

// ── a concept rule the model grades ────────────────────────────────────────────────

test('(concept) a concept rule the model grades reads as an ordinary model verdict: no keyword or skills-list wording, marks reconcile', () => {
    const config = rubric();
    const m2 = ruleOf(config, 'M2');
    m2.evaluator = 'deterministic';
    m2.predicate = { type: 'corroborated', any_of: ['Microservices'], in: 'work_experience' };
    for (const verdict of ['fail', 'partial', 'pass']) {
        const { computed, result } = resultFor(config, { ...allPass, M2: verdict }, { M2: { evaluator: 'model', evidence_quote: verdict === 'fail' ? '' : 'Built a microservice in Go.' } });
        const card = buildRecruiterSummary(result, { candidateName: 'Zoya', rubricConfig: config });
        const contribution = card.contributions.find((c) => c.ruleId === 'M2');
        assert.equal(contribution.evaluator, 'model');
        assert.equal(contribution.computed, false);
        const text = [card.reason, card.oneLine, ...card.scoreExplanation.lower.map((l) => l.text)].join(' ');
        assert.doesNotMatch(text, /skills list|keyword|corroborat|computed|code decided/i);
        const ex = card.scoreExplanation;
        assert.ok(Math.abs(ex.earnedMarks + ex.lostMarks + ex.penaltyMarks - 100) < 0.3);
        assert.equal(ex.shown, Math.round(computed.p0Score));
    }
});

test('(v) a kept 1-dp weight that reads back as an integer row weight is not called lowered, one really lowered still is', () => {
    const { applyRuleRowsToDsl } = require('./rubricOverlay');
    const label = (id) => `Rule ${id}`;
    // Production path: the editor row holds Math.round(weight) and syncDslFromRows writes it back into the persisted DSL.
    const dsl = { rubric_dsl: { rules: [{ rule_id: 'P2', weight: 17.4, jd_line_shared: 'R1', weight_shared_from: 17.4 }] } };
    const synced = applyRuleRowsToDsl(dsl, [{ ruleId: 'P2', weight: Math.round(17.4) }]);
    const rule = synced.rubric_dsl.rules[0];
    assert.equal(rule.weight, 17);
    const kept = ruleWeightNote(rule, label);
    assert.doesNotMatch(kept.text, /lowered from/);
    assert.match(kept.text, /weight was not lowered/);
    assert.equal(kept.reducedText, '');

    const lowered = ruleWeightNote({ weight: 11, jd_line_shared: 'R1', weight_shared_from: 17.4 }, label);
    assert.match(lowered.text, /Weight lowered from 17\.4 to 11/);

    assert.equal(ruleWeightNote({ weight: 20, weight_capped_from: 20.3 }, label).text, '');
    assert.match(ruleWeightNote({ weight: 20, weight_capped_from: 27 }, label).text, /Weight capped at 20 \(it was 27\)/);
});
