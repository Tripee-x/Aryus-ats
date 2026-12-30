/**
 * Deterministic score computation.
 *
 * A score the model returns as a free-form integer is an opinion formatted as a
 * measurement, with three consequences:
 *
 *   1. It is not comparable. A 72 on one job and a 72 on another are not the same
 *      claim about two people, because nothing anchors either to a rubric.
 *   2. It is not reproducible. Measured on a provider that rejects any temperature
 *      but 1, the same candidate against the same frozen rubric came back
 *      80 / 76 / 69 / 68 / 55, with the classification flipping between runs.
 *   3. It is not explainable. "Why 72?" has no answer beyond "the model said so".
 *
 * So the model is asked only to judge: it decides, per rule, whether the resume
 * satisfies that rule and quotes the evidence. Those per-rule verdicts are the
 * model's real output, and they survive the gates.
 *
 * The arithmetic then happens here, in code, from the rubric's own weights. Given
 * identical verdicts this function returns an identical score, every time. The
 * remaining variance is the model's per-rule judgement, which is both much smaller
 * than whole-score variance and inspectable rule by rule.
 *
 * Any numbers the model does return are kept as `model_reported` rather than
 * discarded, so the gap between what it claimed and what its own verdicts imply is
 * itself measurable — and a large gap is a real signal about the run.
 *
 * Coverage is reported, never silently priced in. A rule the model did not evaluate
 * is not a rule the candidate failed, so the share of weight evaluated is reported
 * separately as `coverage`: a score of 90 at 40% coverage and a score of 90 at 100%
 * coverage are different claims and must look different.
 *
 * Pure and deterministic. No model call, no I/O, never throws.
 */

'use strict';

const { ruleIsConsidered, isInterviewProbe, isYearsFloorRule } = require('./ruleScope');
const { isLearnAlternativeLine } = require('./optionalSignals');
const { normalizeMatchedClause } = require('./matchedClause');
const { hasYearsShortfall, yearsCreditOf } = require('./yearsGap');

// A candidate must clear this much of the rubric's weight before "P0" means
// anything. Below it the score is computed from too little of the rubric to
// support the strongest classification the system can award.
//
// These two values are defaults. Both are per-rubric settings (rubricCompiler's
// scoring_config), because a graduate role and a staff role should not be held to
// the same bar, and a rubric without that block resolves to exactly these — see
// scoringConfigOf.
const MIN_P0_COVERAGE = 0.6;

// P0 threshold on the computed 0-100 score. Matches the value the scoring prompt
// states, so the model's own reasoning and the server's arithmetic are aimed at the
// same bar.
const P0_THRESHOLD = 75;

// How close a COMPUTED score has to sit to P0_THRESHOLD before the result is
// treated as unsettled (screeningPipeline buys a second scoring pass inside it).
// Sized from the observed granularity of this scoring scheme: on a typical rubric
// one mid-weight rule moving a single notch moves the score by 15-17 points, so
// anything inside this margin could land on either side of the line on a rerun.
// Outside it a resample cannot change the band, which is why the default
// borderline band in screeningPipeline is exactly [threshold - margin,
// threshold + margin] and nothing wider.
const THRESHOLD_MARGIN = 12;

// The same margin on a v3 (scaled) rubric. The 12 above fits the earlier scales, where a computed score near the bar is rare. The v3
// scale spreads the scores across 50-80 (levelled requirements share, no cap, headline = computed score), so 12 would catch far
// more candidates, and the second opinion triples the scoring calls of every candidate it fires for (EXPECTED_ESCALATION_RATE in
// evals/costEstimate.js). It should fire only where a repeat can move the band. Replayed on two sets of stored applications (53
// mid-level on one job / 80 mid and senior), the number and share inside threshold +/- margin:
//   margin 12: 29 (0.55) / 6 (0.08)    margin 10: 18 (0.34) / 2 (0.03)    margin 8: 10 (0.19) / 2 (0.03)
//   margin  6:  2 (0.04) / 2 (0.03)    margin  4:  0 (0.00) / 0 (0.00)
// 8 is the widest margin that keeps the dense first set under 0.2 (the cost estimate's order of magnitude), and it still
// reaches the candidates nearest the bar: 6 would leave 8 of those 10 without a second opinion, 4 all of them. A v1 or v2
// rubric keeps THRESHOLD_MARGIN, so a frozen rubric escalates as it always has.
const SCALED_THRESHOLD_MARGIN = 8;

/** The escalation margin for one resolved scoring config (scoringConfigOf). */
const thresholdMarginOf = (config) => (config && config.scaled ? SCALED_THRESHOLD_MARGIN : THRESHOLD_MARGIN);

// The most that verified red flags may take off a score between them. A risk signal
// is allowed to cost points; it is not allowed to become a rejection by arithmetic,
// bypassing the hard-filter gate, the evidence rules and the human confirmation a
// rejection requires.
const MAX_TOTAL_RED_FLAG_PENALTY = 25;

// The scale marker. v1 = a rubric with no scoring_config; v2 = a scoring_config without the marker, a frozen rubric that keeps
// its own maths; v3 = a scoring_config carrying `scale_version: 3`, written by every compile (rubricCompiler.compileRubric).
// v3 is the "no banding, no caps" scale: the headline IS the computed score and a missed stated requirement costs its own marks
// only. The compiler owns writing the marker and this file owns what it means, so the value lives here, beside the seam that
// reads it.
const SCORE_SCALE_VERSION = 3;

/**
 * The thresholds this rubric is judged by.
 *
 * This is the seam between v1 and later rubrics. A rubric with no `scoring_config`
 * (a frozen v1 rubric, which is never recompiled) resolves to the module constants
 * and to `graded: false`, which routes computeScore down the v1 code path. That is
 * how frozen v1 rubrics keep scoring byte-identically.
 */
const scoringConfigOf = (rubricConfig) => {
    const supplied = asObject(asObject(rubricConfig).scoring_config);
    const graded = Object.keys(supplied).length > 0;
    const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
    // 1 = v1 (no config), 2 = a config with no marker (every rubric frozen before the marker), else the marker itself.
    const scaleVersion = graded ? num(supplied.scale_version, 2) : 1;
    return {
        graded,
        scaleVersion,
        // The v3 scale: headline = the computed score, no band remap, no cap from a missed requirement.
        // Everything that differs between the scales hangs off this one boolean.
        scaled: graded && scaleVersion >= SCORE_SCALE_VERSION,
        p0Threshold: num(supplied.p0_threshold, P0_THRESHOLD),
        minCoverage: num(supplied.min_coverage, MIN_P0_COVERAGE),
        mustHaveCreditFloor: num(supplied.must_have_credit_floor, 0),
        mustHaveWeightShare: num(supplied.must_have_weight_share, 0),
        // Measurement only (evals/replayStored.js --override p0_partial_credit=<x>): what a partial verdict on a P0 rule
        // earns on the v3 scale. No compile writes it and no rubric carries it, so every rubric scores partial at VERDICT_CREDIT.partial
        // (shared and frozen); it exists so a what-if can show what a kinder P0 partial would do before anyone changes the default.
        p0PartialCredit: graded && scaleVersion >= SCORE_SCALE_VERSION && Number(supplied.p0_partial_credit) > 0 && Number(supplied.p0_partial_credit) <= 1
            ? Number(supplied.p0_partial_credit) : null,
    };
};

// Classification bands for the headline score.
//
// REJECT is the stored name of a legacy band: some older rows put a candidate who missed a hard requirement
// into 0-29. computeScore does not produce it: a missed requirement is
// scored normally, cuts only its own rule's marks, and the candidate is banded by that score like
// anyone else. The key and the stored classification 'Reject' are kept only because old rows, filters
// and RANK read them (headlineScore.js labels such a row "Low match"); nothing shown to a
// recruiter says Reject, and nothing here changes an application's status.
const BAND = Object.freeze({
    REJECT: [0, 29],
    BASELINE: [30, 69],
    P0: [70, 100],
});

// What a verdict is worth against the rule it answers.
//
// `needs_review` earns nothing, deliberately: it is the absence of a decision, and
// it must not be worth the same as a decided pass. But it also does not count as a
// failure — it lowers coverage instead, which is the honest description of what
// happened.
const VERDICT_CREDIT = Object.freeze({
    pass: 1,
    partial: 0.5,
    fail: 0,
});

// Classification ordering, so a gate ceiling can be compared without string games.
const RANK = Object.freeze({ Reject: 0, Baseline: 1, P0: 2 });

const asArray = (v) => (Array.isArray(v) ? v : []);
const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/**
 * Active rules with usable numeric weights — the scored pool.
 *
 * In v1 that is the P0 rules and nothing else: baseline checks are pass/fail gates
 * worth zero points.
 *
 * From v2 non-knockout baseline rules carry weight too and join the same pool. True
 * knockouts never do — they still have `weight: null` and stay pure gates, because a
 * weighted knockout is one a candidate could buy their way past with points earned
 * elsewhere, which is the single thing a knockout exists to prevent.
 *
 * The one exception is the years floor: a hard requirement whose miss costs only its own marks, so on a rubric compiled with
 * knockouts.ensureOneYearsRule it carries a weight and is counted here (ruleScope.isScoredRule). Nothing about it can be bought
 * back: a shortfall is scaled by its size (yearsGap.js: x0.9 to x0 by the gap) and it never earns another rule's marks.
 *
 * @returns {Map<string, {weight: number, type: string}>}
 */
const scoredRulesOf = (rubricConfig, { graded }) => {
    const rules = asArray(asObject(asObject(rubricConfig).rubric_dsl).rules);
    const out = new Map();
    for (const rule of rules) {
        const r = asObject(rule);
        // An interview probe is never scored, whatever weight the row carries
        // (ruleScope.js). Its type already keeps it out of the two branches
        // below; naming it here keeps that true if a new scored type is ever added.
        if (isInterviewProbe(r)) continue;
        const isP0 = r.type === 'p0';
        // The weighted years floor is a hard requirement that ALSO holds marks (ruleScope.isScoredRule): a miss earns the graded
        // fraction of its weight (yearsGap.js; 0 beyond 4 years short) and nothing else moves. Its weight is only positive when
        // knockouts.ensureOneYearsRule set it at compile; an older stored gate has weight null and is skipped by the weight test
        // below.
        const isGradedMustHave = graded && r.type === 'baseline' && (!r.hard_filter || isYearsFloorRule(r));
        if (!isP0 && !isGradedMustHave) continue;
        // ruleScope.js: disabled, or an explicit weight of 0, is out of play.
        if (!ruleIsConsidered(r)) continue;
        const weight = Number(r.weight);
        if (!Number.isFinite(weight) || weight <= 0) continue;
        const id = String(r.rule_id || '').trim();
        // `required_by_description` travels with the rule because the gate below
        // needs it. This map is deliberately narrow — it carried only weight and
        // type — so anything the scoring loop reads has to be added here or it is
        // silently absent and the gate silently never fires.
        if (id) {
            out.set(id, {
                weight,
                type: r.type,
                requiredByDescription: r.required_by_description ? asObject(r.required_by_description) : null,
                // demoteOptionalSignals' reading: the description calls this optional.
                // Still scored for points; never counted as a requirement.
                optional: Boolean(r.demoted_as_optional),
            });
        }
    }
    return out;
};

/**
 * The model's own headline numbers, preferring the pre-gate snapshot.
 *
 * `enforceHardFilters` stashes `model_claimed` immediately before its first write,
 * because it overwrites the model's classification/scores/confidence in place. When
 * that snapshot exists it is the only surviving record of what the model actually
 * claimed; without it the gated fields are the model's own and are read directly.
 *
 * Total: never throws, whatever shape it is handed.
 */
// Absent is null, not 0: Number(null) and Number('') are both 0, which would record a
// model that claimed nothing as a model that claimed a score of zero.
const numberOrNull = (v) => {
    if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return null;
    return Number.isFinite(Number(v)) ? Number(v) : null;
};

const modelClaimOf = (gated) => {
    const g = asObject(gated);
    const claimed = g.model_claimed && typeof g.model_claimed === 'object' && !Array.isArray(g.model_claimed)
        ? g.model_claimed
        : g;
    const claim = {
        classification: claimed.classification ?? null,
        p0Score: numberOrNull(claimed.p0_score),
        overallScore: numberOrNull(claimed.overall_score),
        confidence: claimed.confidence ?? null,
    };
    // The scoring prompt does not ask for a classification, a score or a confidence: with none of the four there is
    // no "model said" to record. Null, not a record of nulls, so the audit tile reads "not recorded" and nothing
    // downstream compares a number that was never given.
    return Object.values(claim).every((v) => v === null) ? null : claim;
};

/**
 * Map a 0-100 P0 score into the headline band its classification implies.
 * Monotone within the band, so ranking by overall score never disagrees with
 * ranking by P0 score among candidates of the same classification.
 */
const bandedOverall = (classification, p0Score, p0Threshold = P0_THRESHOLD) => {
    if (classification === 'P0') {
        const [lo, hi] = BAND.P0;
        const span = Math.max(1, 100 - p0Threshold);
        const within = (p0Score - p0Threshold) / span;
        return Math.round(clamp(lo + within * (hi - lo), lo, hi));
    }

    const [lo, hi] = BAND.BASELINE;
    return Math.round(clamp(lo + (p0Score / 100) * (hi - lo), lo, hi));
};

/**
 * Confidence, derived from things that were actually measured.
 *
 * It is not self-reported by the model, which would ask it to assess its own
 * reliability — the one judgement it is least able to make. Every input here is
 * something the pipeline measured: coverage, quote verification, blocking quality
 * issues, integrity flags, whether the baseline passed, verified red flags, and
 * whether the candidate got the second independent read (the resume lens) at all.
 */
const deriveConfidence = ({
    coverage, verifiedQuoteRate, blockingQuality, integrityFlags, baselinePass, redFlags = 0, lensDegraded = false,
    // Count of distinct edge-case signals on this candidate (a structural parse gap,
    // a thin-document flag, and so on) — a real-but-not-disqualifying reduction in how
    // much this specific read can be trusted, so it CAPS rather than floors, the same
    // treatment as lensDegraded. Without it, a candidate with a structural parse gap or
    // a thin document could still be scored at 'high' confidence.
    edgeCaseCount = 0,
}) => {
    if (blockingQuality > 0) return 'low';
    if (!baselinePass) return 'low';
    if (coverage < MIN_P0_COVERAGE) return 'low';

    const verified = verifiedQuoteRate === null ? 1 : verifiedQuoteRate;
    let confidence;
    if (coverage >= 0.8 && verified >= 0.8 && integrityFlags === 0 && redFlags === 0) confidence = 'high';
    else if (coverage >= MIN_P0_COVERAGE && verified >= 0.5) confidence = 'medium';
    else confidence = 'low';

    // A missing second read is a real reduction in evidence, but unlike a blocking
    // quality problem or a failed baseline it is not itself a reason to distrust
    // the verdict entirely — so this CAPS confidence at 'medium' rather than
    // flooring it at 'low'. It can only pull 'high' down; it never raises a 'low'
    // that was earned on other grounds, and it never forces human review (see the
    // call site) — the lens is interpretive colour, not evidence, so its absence
    // lowers certainty without creating an unproven claim.
    if (lensDegraded && confidence === 'high') confidence = 'medium';
    // Same cap, same reasoning, for an edge-case flag: real doubt about the READ,
    // not proof of anything wrong, so 'high' becomes 'medium' and a 'low' earned
    // elsewhere is untouched.
    if (edgeCaseCount > 0 && confidence === 'high') confidence = 'medium';

    return confidence;
};

/**
 * Recompute the candidate's metrics from the gated evidence.
 *
 * @param {object}   args.result         the result AFTER the evidence and hard-filter gates
 * @param {object}   args.rubricConfig   the compiled rubric (source of the weights)
 * @param {object[]} args.evidenceItems  gated per-rule verdicts
 * @param {object}   [args.quality]      resume-quality triage
 * @param {number}   [args.integrityFlags] count of integrity findings
 * @returns {object} computed metrics, plus what the model claimed, for comparison
 */
const computeScore = ({
    result,
    rubricConfig,
    evidenceItems = [],
    quality = {},
    integrityFlags = 0,
    /**
     * Red-flag patterns observed and quote-verified on this resume (job-hopping,
     * contribution-only language, domain mismatch, seniority inflation).
     *
     * Unless the rubric gives a flag a penalty it does not subtract points, because a
     * deduction with no stated weight would be arithmetic with no basis. What a risk
     * signal does is stop the result being treated as settled: a verified flag costs
     * confidence and can route the candidate to a person.
     */
    redFlags = [],
    // True when this candidate was scored without the resume lens — the second,
    // independent read of the resume — either because the call failed or because
    // it was deliberately skipped (SCREENING_SKIP_LENS). Threaded into
    // deriveConfidence below so the missing read costs confidence instead of
    // vanishing silently. See deriveConfidence for why it caps rather than floors.
    lensDegraded = false,
    // Count of edge-case signals on this candidate (a structural parse gap,
    // a thin-document flag, ...). See deriveConfidence for why it caps.
    edgeCaseCount = 0,
}) => {
    const gated = asObject(result);
    const config = scoringConfigOf(rubricConfig);
    const scoredRules = scoredRulesOf(rubricConfig, config);
    const totalWeight = [...scoredRules.values()].reduce((a, r) => a + r.weight, 0);

    // Latest verdict wins per rule: a rule answered twice is the model repeating
    // itself, not two independent pieces of evidence.
    const verdictByRule = new Map();
    // The scorer's matched clause (pass | partial | fails) for each rule, when it gave one
    // the evidence gate accepted. Recorded beside the verdict for the score audit; it is never
    // an input to the arithmetic below, and a verdict without one (older stored scores) simply
    // has no entry.
    const clauseByRule = new Map();
    // A years shortfall's size and credit (yearsGap.js), as the deterministic years rule computed them. The one input that is
    // not a bare verdict: Partly met on a years rule is worth 0.9 or 0.8 of its marks, not the flat 0.5 a partial is worth
    // elsewhere.
    const yearsGapByRule = new Map();
    for (const item of asArray(evidenceItems)) {
        const e = asObject(item);
        const id = String(e.rule_id || '').trim();
        if (!id) continue;
        verdictByRule.set(id, String(e.verdict || '').trim().toLowerCase());
        const clause = normalizeMatchedClause(e.matched_clause);
        if (clause) clauseByRule.set(id, clause);
        else clauseByRule.delete(id);
        if (hasYearsShortfall(e)) yearsGapByRule.set(id, e.years_gap);
        else yearsGapByRule.delete(id);
    }
    const clauseField = (ruleId) => (clauseByRule.has(ruleId) ? { matched_clause: clauseByRule.get(ruleId) } : null);

    let earned = 0;
    let evaluatedWeight = 0;
    const perRule = [];

    // Graded must-haves are tracked separately as well as scored, because they do
    // two different jobs: they contribute points like any other rule, AND their
    // credit fraction is a gate. A candidate can be strong on the P0 signals and
    // still only barely satisfy what the role actually requires, and that is a
    // Baseline, not a top match.
    let mustHaveEarned = 0;
    let mustHaveTotal = 0;
    let mustHaveEvaluated = 0;

    // Must-haves the DESCRIPTION ITSELF marked mandatory, that the candidate failed.
    //
    // The credit floor gates on the must-have pool as a fraction, which means a
    // single requirement can only reach the floor if it is heavy enough on its own.
    // For example, a description that states "Must have skills: ..." can compile to one
    // rule worth 6.939 of a 30-point must-have pool; failing it alone leaves credit at
    // 0.769 against a floor of 0.7, so a candidate with none of what the employer
    // called mandatory would stay eligible for top match.
    //
    // Raising the weight instead does not work: the pool is normalised to
    // must_have_weight_share, so a requirement can only be made to gate on its own by
    // taking the room from the other requirements, and four marked skills cannot each
    // hold more than a third of a 30-point pool at a 0.7 floor. So the mark is
    // recorded separately and handled below.
    const failedStatedMustHaves = [];

    for (const [ruleId, rule] of scoredRules) {
        const { weight, type } = rule;
        const verdict = verdictByRule.get(ruleId) || null;
        // The years floor's graded credit replaces the verdict credit only on the verdicts a shortfall can carry
        // (partial up to 2 years short, fail beyond); a stored credit that is not a fraction is ignored (yearsCreditOf).
        const yearsGap = yearsGapByRule.get(ruleId) || null;
        const gapCredit = yearsGap && (verdict === 'partial' || verdict === 'fail') ? yearsCreditOf({ years_gap: yearsGap }) : null;
        const credit = gapCredit !== null
            ? gapCredit
            : (verdict === 'partial' && type === 'p0' && config.p0PartialCredit !== null
                ? config.p0PartialCredit
                : (verdict !== null && Object.prototype.hasOwnProperty.call(VERDICT_CREDIT, verdict)
                    ? VERDICT_CREDIT[verdict]
                    : null));

        // A must-have the description calls optional (demoteOptionalSignals) earns
        // points like any rule, but is not one of the things the role requires, so
        // it stays out of the credit floor and can never be a stated must-have.
        // An older frozen rubric has no such mark on a baseline rule and is unaffected.
        const requirement = type === 'baseline' && !rule.optional;
        if (requirement) mustHaveTotal += weight;

        if (credit === null) {
            // Unevaluated or undecided. Costs coverage — and, since v2, costs the
            // realized score too, because a rule nobody could answer is not a rule
            // the candidate satisfied. See realizedScore below.
            perRule.push({
                rule_id: ruleId, rule_type: type, weight,
                verdict: verdict || 'not_evaluated', earned: 0, counted: false,
                ...clauseField(ruleId),
            });
            continue;
        }

        evaluatedWeight += weight;
        earned += weight * credit;
        if (requirement) {
            mustHaveEvaluated += weight;
            mustHaveEarned += weight * credit;
            // Only an actual negative verdict. An undecided must-have already costs
            // the realized score and pushes the credit fraction down; treating it as
            // a failed mandatory requirement would turn a parsing miss into a cap.
            // A years shortfall that reads Not met (more than 2 years short) is a failed mandatory requirement even though it may
            // still hold part of its marks; one that reads Partly met is not.
            // v3 scale only: a frozen rule can carry a line such as "X or the willingness to learn X" as its stated requirement.
            // The rule still loses its marks; the line is not a requirement to have X, so it is not a missed one.
            if ((credit === 0 || (yearsGap !== null && verdict === 'fail')) && rule.requiredByDescription
                && !(config.scaled && isLearnAlternativeLine(rule.requiredByDescription.phrase))) {
                failedStatedMustHaves.push({
                    rule_id: ruleId,
                    phrase: String(rule.requiredByDescription.phrase || '').slice(0, 160),
                });
            }
        }
        perRule.push({
            rule_id: ruleId, rule_type: type, weight, verdict,
            earned: Number((weight * credit).toFixed(2)), counted: true,
            ...clauseField(ruleId),
            ...(yearsGap !== null && gapCredit !== null ? { years_gap: yearsGap } : {}),
        });
    }

    // A rubric with NO RULES AT ALL is not a rubric that everyone satisfies — it is
    // a rubric that asks nothing, and it can judge no one.
    //
    // This is reachable: the JD-analysis prompt is instructed to return EMPTY signal
    // arrays when it rates the job description below 4/10, so a thin JD compiles to an
    // empty rubric. Without this branch every applicant would come out P0 / 100 / high
    // confidence because the engine had been given nothing to check.
    // Probes do not count as rules here: a rubric of nothing but interview questions asks
    // nothing of the resume, so it is as empty as one with no rules.
    const hasAnyRule = asArray(asObject(asObject(rubricConfig).rubric_dsl).rules)
        .some((rule) => !isInterviewProbe(rule));

    // With no P0 weights but real baseline rules, the rubric is hard-filter-only.
    // There is nothing further to cover, so coverage is complete — not zero.
    const coverage = totalWeight > 0
        ? evaluatedWeight / totalWeight
        : (hasAnyRule ? 1 : 0);

    // ── Two scores, both reported ────────────────────────────────────────────
    //
    // evaluated_score = earned / evaluatedWeight — the v1 number. It answers "of the
    //   rules we could judge, how well did they do?" and it is the right question
    //   when the engine's failure to evaluate a rule says nothing about the person.
    //
    // realized_score  = earned / totalWeight — undecided counts as zero. It answers
    //   "how much of this rubric did the candidate actually demonstrate?"
    //
    // With only the first, a candidate with 40% of the rubric undecided can still
    // score at full strength: on the golden set, the keyword-stuffer's two
    // unanswerable rules cost 35 points of coverage and nothing of the score, which
    // came out at 50 instead of 33.
    //
    // Classification uses REALIZED from v2 onward. Both are surfaced either way, so
    // that a 90 at 40% coverage does not render identically to a 90 at 100%.
    const noScoredRules = totalWeight === 0 && hasAnyRule;
    const evaluatedScore = evaluatedWeight > 0
        ? clamp(Math.round((earned / evaluatedWeight) * 100), 0, 100)
        : (noScoredRules ? 100 : 0);
    const realizedScore = totalWeight > 0
        ? clamp(Math.round((earned / totalWeight) * 100), 0, 100)
        : (noScoredRules ? 100 : 0);

    // ── Verified red flags may cost points, when the rubric says so ──────────
    //
    // This lets a recruiter express that a pattern counts against a candidate
    // without a hard filter, which is far too blunt. The penalty is bounded twice —
    // per flag at compile, and in total here — because an unbounded penalty is a
    // rejection in effect.
    const flagPenalty = config.graded
        ? Math.min(
            MAX_TOTAL_RED_FLAG_PENALTY,
            asArray(redFlags).reduce((sum, f) => sum + Math.max(0, Number(asObject(f).score_penalty) || 0), 0)
        )
        : 0;

    const baseScore = config.graded ? realizedScore : evaluatedScore;
    const p0Score = clamp(baseScore - flagPenalty, 0, 100);

    // Graded must-have credit: how completely the candidate satisfied the things the
    // role actually requires, on its own 0-1 scale. Undecided must-haves count
    // against it for the same reason they count against the realized score.
    const mustHaveCredit = mustHaveTotal > 0
        ? Number((mustHaveEarned / mustHaveTotal).toFixed(3))
        : null;

    const baselinePass = gated.baseline_pass !== false;

    const checked = asArray(evidenceItems).filter((e) => asObject(e).quote_verified !== null
        && asObject(e).quote_verified !== undefined);
    const verified = checked.filter((e) => asObject(e).quote_verified === true);
    const verifiedQuoteRate = checked.length > 0
        ? Number((verified.length / checked.length).toFixed(3))
        : null;

    const blockingQuality = asArray(quality.blocking).length;

    // Below the must-have credit floor a candidate cannot exceed Baseline, however
    // strong the rest of the rubric looks. This is the gate that "graded must-haves"
    // exists for: clearing every requirement by a hair is not the same as clearing
    // them convincingly, and only one of those is a top match.
    // On the v3 scale this is still MEASURED (the summary explains it) but it caps nothing: a candidate who is
    // below the credit fraction already lost those marks in the score itself.
    const mustHaveFloorMissed = config.graded
        && mustHaveCredit !== null
        && mustHaveCredit < config.mustHaveCreditFloor;

    // A requirement the employer wrote down as mandatory, and the candidate does not
    // have. Capped at Baseline, not rejected: "must have" is the employer saying this
    // is not a top match without it, which is exactly what the credit floor already
    // expresses — so it takes the same consequence.
    //
    // Inert on a frozen rubric whose rules carry no required_by_description mark.
    // Gated on `graded` as well, so a v1 rubric scores byte-identically.
    //
    // v3 scale: the miss costs exactly its own rule's marks (already 0 in the loop above) and nothing else. It is
    // recorded here and routed to a person by the pipeline (statedMustHaveForcesReview), but it holds no band down: no
    // cap, and capReason below never names one. `capsByMiss` is the behaviour of the earlier scales.
    const statedMustHaveMissed = config.graded && failedStatedMustHaves.length > 0;
    const capsByMiss = !config.scaled;
    const floorCaps = capsByMiss && mustHaveFloorMissed;
    const statedCaps = capsByMiss && statedMustHaveMissed;

    let classification;
    if (!hasAnyRule) {
        // Nothing was checked, so nothing is decided. Never Reject — the candidate
        // did nothing wrong — and never P0.
        classification = 'Baseline';
    } else if (p0Score >= config.p0Threshold && coverage >= config.minCoverage
        && !floorCaps && !statedCaps) {
        classification = 'P0';
    } else {
        classification = 'Baseline';
    }

    // A gate may have established a ceiling — a result too thin to stand. Arithmetic is allowed to lower a
    // classification but never to climb back over a gate, or the deterministic recomputation would quietly
    // overturn the very guarantees the gates exist to provide.
    //
    // Note this reads the GATE's ceiling, not the model's own classification. The model's headline call is
    // the unreliable thing being replaced; if its per-rule verdicts genuinely add up to P0, the candidate
    // gets P0 even though the model said Baseline. Only a gate can hold them down.
    //
    // 'Reject' is not a ceiling: a missed hard requirement does not cap the band, it costs only its own rule's
    // marks. The hard-filter gate does not write it; a stored or stubbed one is ignored here.
    const ceiling = String(gated.gate_ceiling || '').trim();
    if (ceiling && ceiling !== 'Reject' && RANK[ceiling] !== undefined && RANK[classification] > RANK[ceiling]) {
        classification = ceiling;
    }

    // A score earned from too little of the rubric is reported as what it is,
    // rather than quietly promoted or quietly zeroed.
    const coverageLimited = p0Score >= config.p0Threshold && coverage < config.minCoverage;

    // ── A missed requirement cuts its own marks and nothing else ─────────────
    //
    // See docs/ATS_SCORING_STRATEGY.md. The years requirement is a P0 that is Met at or above the floor: a shortfall
    // earned the graded fraction of its rule in the loop above (yearsGap.js: that is the whole cost of the miss, 0 only
    // beyond 4 years short), and everything from here is the ordinary arithmetic — the same red-flag penalty, the same
    // bands, the same headline. `baselinePass` is still reported, and the pipeline still names the miss in a note, because
    // a person deserves to see it; it does not move the score by any other route. (A separate low band for a miss would
    // put a candidate one year short of a floor at 23 beside a comparable candidate at 80.)
    //
    // v3 scale: overallScore IS p0Score. The earlier scales remap the Baseline band to 30 + 0.39 x score and the P0 band
    // to 70-100 by distance over the bar, so a candidate who met every requirement shows ~54, and 71 / 72 show as 58 / 70.
    // On v3 nothing is remapped, so the list, the sort, Application.atsScore and the headline are one number
    // and there is no cliff at the threshold. The classification is still computed (above) for the stored enum, the
    // sort and the second-opinion margin, but it is not a number anyone reads.
    const overallScore = config.scaled ? p0Score : bandedOverall(classification, p0Score, config.p0Threshold);
    const headline = p0Score;

    // The one thing that actually decided this candidate's band — the sentence a
    // recruiter reads instead of working it out from four numbers. Computed here,
    // where the decision is made, because it cannot be reconstructed downstream
    // without re-deriving the whole classification.
    let capReason;
    if (!hasAnyRule) capReason = 'empty_rubric';
    else if (!baselinePass) capReason = 'hard_requirement_failed';
    else if (classification === 'P0') capReason = 'cleared_every_gate';
    // Named before the credit floor: when both apply, the specific reason ("the
    // description calls this mandatory and they do not have it") is the one a
    // recruiter can act on, and the fraction is the more abstract restatement of it.
    else if (statedCaps) capReason = 'stated_must_have_missing';
    else if (floorCaps) capReason = 'must_have_credit_below_floor';
    else if (coverageLimited) capReason = 'coverage_below_minimum';
    else if (flagPenalty > 0 && baseScore >= config.p0Threshold) capReason = 'red_flag_penalty';
    else capReason = 'score_below_threshold';

    return {
        classification,
        // The headline: the (penalised) rubric score, whether or not a hard requirement was met.
        p0Score: headline,
        overallScore,
        baselinePass,
        confidence: hasAnyRule
            ? deriveConfidence({
                coverage, verifiedQuoteRate, blockingQuality, integrityFlags, baselinePass,
                redFlags: asArray(redFlags).length,
                lensDegraded,
                edgeCaseCount,
            })
            : 'low',
        redFlags: asArray(redFlags),
        // A verified risk pattern is never a rejection. Whether it summons a person
        // depends on what else it already did:
        //   v1 rubric (no penalties) — the flag's ONLY effect is review, so it forces it.
        //   graded rubric, flag cost points — the score already carries the risk.
        //     Forcing review on top of that would put most candidates of a job into
        //     the review queue for flags that had already cost them points, which
        //     makes "needs review" mean nothing. It still forces review when
        //     the candidate lands P0 despite the penalty: a top match carrying a
        //     verified risk pattern is exactly what a human should see before
        //     anyone acts on the score. Below P0 the flag is reported, not escalated.
        redFlagsForceReview: asArray(redFlags).length > 0
            && (!config.graded || flagPenalty === 0 || classification === 'P0'),
        // True when the rubric contained no rules to check. The caller must route
        // this to a human — there is no verdict here to trust.
        emptyRubric: !hasAnyRule,

        // ── The measurable part: how much of the rubric this score rests on ──
        coverage: Number(coverage.toFixed(3)),
        // Both readings, always. `p0Score` above is whichever one this rubric's
        // version classifies on (realized from v2, evaluated for v1) minus any red
        // flag penalty — these two are the unpenalised inputs to it.
        realizedScore,
        evaluatedScore,
        redFlagPenalty: flagPenalty,
        // The rubric's result before a risk-check penalty: p0Score is clamped at 0, so without this a rubric
        // score of 9 with 23 points of penalty would read as 0 and the 9 would be nowhere in the record.
        rubricScoreBeforeFlags: baseScore,
        mustHaveCredit,
        mustHaveCreditFloor: config.graded ? config.mustHaveCreditFloor : null,
        mustHaveFloorMissed,
        // Which requirements the description called mandatory and the candidate does
        // not have, with the employer's own phrase — so the cap can be explained by
        // quoting the description rather than by quoting a fraction.
        statedMustHaveMissed,
        failedStatedMustHaves,
        // v3 scale: the miss held nothing down, so a person is asked to look instead (the pipeline raises the review
        // reason carrying the employer's phrase). False on a rubric without the scale marker, where the cap does that job.
        statedMustHaveForcesReview: config.scaled && statedMustHaveMissed,
        mustHaveWeight: Number(mustHaveTotal.toFixed(2)),
        mustHaveEvaluatedWeight: Number(mustHaveEvaluated.toFixed(2)),
        capReason,
        thresholds: {
            p0_threshold: config.p0Threshold,
            min_coverage: config.minCoverage,
            must_have_credit_floor: config.graded ? config.mustHaveCreditFloor : null,
            graded: config.graded,
            // Only written on the v3 scale, so a stored v1 / v2 row (and its replay) is byte-identical.
            ...(config.scaled ? { scale_version: config.scaleVersion } : {}),
        },
        evaluatedWeight: Number(evaluatedWeight.toFixed(2)),
        totalWeight: Number(totalWeight.toFixed(2)),
        verifiedQuoteRate,
        quotesChecked: checked.length,
        quotesVerified: verified.length,
        coverageLimited,
        perRule,

        // ── What the model claimed, kept for comparison, never used as the score ──
        //
        // Read from `model_claimed` when the hard-filter gate left one. The gate
        // overwrites classification / p0_score / overall_score / confidence in place,
        // so after it has acted `gated` does not hold what the model said, and reading
        // it would record the GATE's numbers as the model's claim and hide the drift
        // where it is largest. Falls back to the gated object when no snapshot is
        // present (a result that never went through the gate).
        modelReported: modelClaimOf(gated),
    };
};

/**
 * How far the model's own headline numbers drifted from what its per-rule verdicts
 * imply. Large drift is not necessarily an error, but it is always worth knowing:
 * it is the clearest available signal that a run was unstable.
 */
const scoreDrift = (computed) => {
    const reported = asObject(asObject(computed).modelReported);
    const drift = {
        classificationChanged: reported.classification != null
            && String(reported.classification) !== computed.classification,
        p0Delta: reported.p0Score == null ? null : computed.p0Score - reported.p0Score,
        overallDelta: reported.overallScore == null ? null : computed.overallScore - reported.overallScore,
    };
    return drift;
};

module.exports = {
    computeScore,
    scoreDrift,
    scoringConfigOf,
    bandedOverall,
    numberOrNull,
    MIN_P0_COVERAGE,
    P0_THRESHOLD,
    THRESHOLD_MARGIN,
    SCALED_THRESHOLD_MARGIN,
    thresholdMarginOf,
    MAX_TOTAL_RED_FLAG_PENALTY,
    SCORE_SCALE_VERSION,
    VERDICT_CREDIT,
    BAND,
};
