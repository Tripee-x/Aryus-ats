/**
 * The bridge between a rubric's deterministic rules and the scoring pass.
 *
 * Three jobs, and the middle one is the point:
 *
 *   1. Find the rules this engine can decide in code.
 *   2. Hide them from the model. A deterministic rule stripped out of the payload
 *      cannot be answered by the model, so it cannot be overridden by one either.
 *      Leaving them in and then discarding the model's answer would be the same
 *      arithmetic and a worse guarantee: anyone reading the prompt would reasonably
 *      believe the model's verdict counted.
 *   3. Produce the field_matches and evidence items the rest of the pipeline reads,
 *      so a computed verdict flows through the hard-filter gate, the score model and
 *      the recruiter summary exactly like a judged one.
 *
 * A computed verdict carries no quote, because there is nothing to quote: the
 * evidence is the arithmetic, and it is written out in full ("total_experience_years
 * = 7.2, at or above the required 4") so a human can check it without rerunning
 * anything. `quote_verified` stays null, never `true`, because nothing was traced
 * to the resume text, and the verified-quote rate must not be inflated by rules that
 * were never quoted in the first place.
 *
 * HYBRID RULES. A keyword predicate ("Kafka is described in a role") that carries
 * PARTIAL/FAILS text is a gate, not the whole rule. Decided per candidate by
 * planRuleDispatch: gate not passed -> computed here as a fail, the model is never asked;
 * gate passed -> the rule stays in the model's payload and the model grades its clause
 * inside the existing scorer call. Nothing here makes a model call.
 *
 * CONCEPT RULES. A computed fail is final for every rule that names a concrete tool: a keyword search is complete evidence
 * about whether "Kafka" is described in a role. It is not complete evidence about a concept ("microservices", "code review"):
 * the work can be described in words no keyword list has, and a computed fail then says the candidate did not do something they
 * did. On scale_version 3 a gate that fails on a rule naming a concept is therefore handed to the model like a gate that passed,
 * inside the same CANDIDATE_SCORE call: the model quotes the resume or fails the rule, and the evidence gate verifies the quote
 * like any other. What counts as a concept is skillFamilies.isConceptTerm. On rubrics frozen without that scale marker the
 * model is never asked about a failed gate.
 */

'use strict';

const { evaluatePredicate, isMetaPredicate, corroboratedTerms } = require('./predicates');
const { isConceptTerm } = require('./skillFamilies');
const { scoringConfigOf } = require('./scoreModel');
const { gradedOutcome } = require('./yearsGap');
const { ruleIsConsidered } = require('./ruleScope');
const { MODE, evaluationModeOf, displayDescriptionOf, partialWordingSkipped } = require('./rubricRuleLint');

const asArray = (v) => (Array.isArray(v) ? v : []);
const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

// "Active" here means COUNTS (ruleScope.js): a scored rule at weight 0 is out of
// play for the code path exactly as it is for the model and the scorer.
const activeRulesOf = (rubricConfig) => asArray(asObject(asObject(rubricConfig).rubric_dsl).rules)
    .map(asObject)
    .filter((r) => r.rule_id && ruleIsConsidered(r));

/** Active rules this engine decides in code rather than asking about. */
const deterministicRulesOf = (rubricConfig) => activeRulesOf(rubricConfig)
    .filter((r) => r.evaluator === 'deterministic' && r.predicate);

/**
 * WHO DECIDES WHAT, FOR THIS CANDIDATE.
 *
 *   computedRules  decided in code and hidden from the model: every predicate that says all
 *                  the rule says, plus every hybrid rule whose keyword gate did NOT pass.
 *   gradedRules    hybrid rules whose gate passed. They stay in the model's payload; the
 *                  model grades their PARTIAL/FAILS clause inside the existing scorer call.
 *   gateOutcomes   rule_id -> predicate outcome, for the hybrid rules decided at the gate.
 *   conceptHandoffs rule_id -> the failed gate's outcome, for the rules whose gate failed on a CONCEPT and that went to the model
 *                  instead (gradedRules holds them too). New scale only.
 *
 * A gate that cannot be decided (the resume has no work section to look at) is
 * needs_review from code, exactly as a plain predicate would answer: the engine's blind
 * spot must never be read as "corroborated", and never as "not corroborated" either.
 *
 * Pure, and free: the gate is arithmetic over facts the parser already computed.
 */

/**
 * Does this rule's keyword check name a concept? A corroborated predicate is a concept gate when ANY of its alternatives is
 * one: the alternatives are "or", so a failed gate says no alternative was found, and a concept alternative is one a keyword
 * cannot be sure of.
 */
const isConceptGate = (rule) => {
    const predicate = asObject(rule.predicate);
    return predicate.type === 'corroborated' && corroboratedTerms(predicate).some(isConceptTerm);
};

/**
 * What the job's level and the rubric's scale change about how a keyword gate is read, both on scale_version 3 only: a concept
 * gate that fails goes to the model, and a non-entry role's skill done in a project (not a role) is partial. `level` is the job's
 * (rubricCompiler.levelOf), which reads an unknown minExperience as mid (the same as the compile's share), so the runner never
 * reaches the strict path; only a caller that passes no level at all (a bare unit call) keeps the strict reading.
 */
const readingOf = (rubricConfig, level) => {
    const { scaled } = scoringConfigOf(rubricConfig);
    return {
        conceptsToModel: scaled,
        projectsPartial: scaled && Boolean(level) && level !== 'entry',
    };
};

const planRuleDispatch = ({ rubricConfig, facts, now = new Date(), level = null }) => {
    const computedRules = [];
    const gradedRules = [];
    const gateOutcomes = new Map();
    const conceptHandoffs = new Map();
    const { conceptsToModel, projectsPartial } = readingOf(rubricConfig, level);
    for (const rule of deterministicRulesOf(rubricConfig)) {
        // A concept gate is handed over even when the rule says everything in its predicate: with no PARTIAL/FAILS wording the
        // model grades the rule's description, which is all the rule is.
        const mode = evaluationModeOf(rule);
        if (mode !== MODE.HYBRID && !(conceptsToModel && isConceptGate(rule))) {
            computedRules.push(rule);
            continue;
        }
        const outcome = evaluatePredicate(rule.predicate, asObject(facts), { now, projectsPartial });
        if (outcome.verdict === 'pass') {
            // A code-only concept rule that passes its keyword stays computed, like any other code-only rule.
            if (mode === MODE.HYBRID) gradedRules.push(rule); else computedRules.push(rule);
        } else if (conceptsToModel && outcome.verdict === 'fail' && isConceptGate(rule)) {
            gradedRules.push(rule);
            conceptHandoffs.set(rule.rule_id, outcome);
        } else {
            computedRules.push(rule);
            if (mode === MODE.HYBRID) gateOutcomes.set(rule.rule_id, outcome);
        }
    }
    return { computedRules, gradedRules, gateOutcomes, conceptHandoffs, level, projectsPartial };
};

/**
 * The rubric as the model should see it: rules decided in code removed.
 *
 * With a `plan` (planRuleDispatch) that is the plan's computed rules, so a hybrid rule
 * whose gate passed stays and is graded. Without one, every deterministic rule is
 * stripped.
 *
 * Returns the original object untouched when there is nothing to strip, so a v1
 * rubric's prompt stays byte-identical.
 */
const rubricForModel = (rubricConfig, plan = null) => {
    const hidden = plan ? plan.computedRules : deterministicRulesOf(rubricConfig);
    const deterministicIds = new Set(hidden.map((r) => r.rule_id));
    const rubric = asObject(asObject(rubricConfig).scoring_rubric);
    const dslById = new Map(
        asArray(asObject(asObject(rubricConfig).rubric_dsl).rules)
            .map(asObject)
            .filter((r) => r.rule_id)
            .map((r) => [String(r.rule_id).trim(), r])
    );
    // No DSL at all (a v1 shape, or a bare scoring_rubric in tests): nothing to
    // join against, so the payload is the compiler's input, byte-identical.
    if (dslById.size === 0) return rubric;

    // The model reads the rubric the recruiter finalised, not the compiler's input.
    //
    // scoring_rubric is what the build produced; rubric_dsl.rules is what the
    // review screen edits and rubricOverlay keeps current, and it is what the
    // scorer reads. Joining the two by rule id means: a rule the recruiter
    // disabled or zeroed is not shown (ruleScope.js — the model cannot answer a
    // rule it was never given), a reworded check is shown reworded, a rule made
    // mandatory is shown as reject_if_missing, a repriced risk check carries its
    // price. Deterministic rules are stripped for the reason above.
    const project = (list, textKey) => asArray(list).flatMap((item) => {
        const it = asObject(item);
        const id = String(it.rule_id || '').trim();
        if (deterministicIds.has(id)) return [];
        const rule = dslById.get(id);
        if (!rule) return [it];
        if (!ruleIsConsidered(rule)) return [];
        // Patch only what differs, so an unedited rubric produces the payload
        // the compiler produced, byte for byte.
        const out = { ...it };
        const text = String(rule.description || '').trim();
        if (text && text !== String(it[textKey] || '').trim()) out[textKey] = text;
        if (textKey === 'check' && rule.type !== 'red_flag' && Boolean(rule.hard_filter) !== Boolean(it.reject_if_missing)) {
            out.reject_if_missing = Boolean(rule.hard_filter);
        }
        if (rule.type === 'red_flag') {
            const penalty = Number(rule.score_penalty);
            if (Number.isFinite(penalty) && penalty !== Number(it.score_penalty)) out.score_penalty = penalty;
        } else if (!rule.hard_filter) {
            const weight = Number(rule.weight);
            if (rule.weight !== null && rule.weight !== undefined && Number.isFinite(weight) && weight !== Number(it.weight)) {
                out.weight = weight;
            }
        }
        return [out];
    });

    const out = { ...rubric };
    if (rubric.baseline_checks !== undefined) out.baseline_checks = project(rubric.baseline_checks, 'check');
    if (rubric.p0_weights !== undefined) out.p0_weights = project(rubric.p0_weights, 'signal');
    if (rubric.red_flag_checks !== undefined) out.red_flag_checks = project(rubric.red_flag_checks, 'check');
    return out;
};

/**
 * The rubric the SCORER BRIEFING is built from (finalEvaluationPrompt.js).
 *
 * The briefing leaves out any rule that is `evaluator: 'deterministic'` with a predicate,
 * which is right for a rule decided in code and wrong for a hybrid rule the model is about
 * to grade: it would be in the payload and absent from the instructions. Graded rules are
 * therefore presented as `hybrid` here, and only here. Same object back when there is
 * nothing to grade.
 */
const briefingRubricFor = (rubricConfig, plan) => {
    if (!plan || plan.gradedRules.length === 0) return rubricConfig;
    const graded = new Set(plan.gradedRules.map((r) => r.rule_id));
    const dsl = asObject(asObject(rubricConfig).rubric_dsl);
    return {
        ...rubricConfig,
        rubric_dsl: {
            ...dsl,
            rules: asArray(dsl.rules).map((r) => (graded.has(asObject(r).rule_id) ? { ...r, evaluator: MODE.HYBRID } : r)),
        },
    };
};

const evidenceItemFor = (rule, outcome) => ({
    rule_id: rule.rule_id,
    verdict: outcome.verdict,
    // The arithmetic, in words. Not a quote and never presented as one.
    evidence_quote: outcome.detail,
    // Never true: nothing was traced to the resume, so this must not count towards
    // the verified-quote rate in either direction.
    quote_verified: null,
    verification_level: 'computed',
    source_field: asObject(rule.predicate).field || null,
    reason_code: `deterministic:${asObject(rule.predicate).type}`,
    confidence: outcome.verdict === 'needs_review' ? 'low' : 'high',
    review_reasons: [],
    evaluator: 'deterministic',
    observed: outcome.observed,
    // The size of a years shortfall and what it costs (yearsGap.js); absent on every other outcome, so every other item is byte-identical.
    ...(outcome.years_gap ? { years_gap: outcome.years_gap } : {}),
});

const fieldMatchFor = (rule, outcome) => ({
    rule_id: rule.rule_id,
    field: (rule.field_targets && rule.field_targets[0]) || rule.field_target || null,
    // What the check does: a rubric frozen before years rules became Met / Not met may still carry "PARTIAL if" text.
    criteria_checked: displayDescriptionOf(rule),
    value_from_resume: outcome.detail,
    match: outcome.verdict,
    note: outcome.detail,
    evaluator: 'deterministic',
    // Read by the hard-filter gate: a years shortfall reads Partly met at the top of the ladder but is still a missed requirement.
    ...(outcome.years_gap ? { years_gap: outcome.years_gap } : {}),
});

/**
 * Evaluate every deterministic rule against the parsed facts.
 *
 * Two passes, because `n_of_m` counts other rules' verdicts and cannot run until
 * they exist. The first pass covers the ordinary predicates; the second runs the
 * meta ones against everything known by then — the model's judged verdicts included,
 * which is why the caller passes them in.
 *
 * @param {object} args.rubricConfig
 * @param {object} args.facts                 enriched, code-computed resume facts
 * @param {Map}    [args.judgedVerdicts]      rule_id -> verdict from the model pass
 * @param {Date}   [args.now]
 * @param {object} [args.plan]                planRuleDispatch's plan: evaluate only what code
 *                                            decides for this candidate (hybrid rules the model
 *                                            grades are left to it). It also carries the reading
 *                                            (projectsPartial) the gate used, so a rule is read
 *                                            the same way here as it was there.
 * @returns {{items: object[], matches: object[], byRule: Map<string,string>}}
 */
const evaluateDeterministicRules = ({ rubricConfig, facts, judgedVerdicts = new Map(), now = new Date(), plan = null }) => {
    const rules = plan ? plan.computedRules : deterministicRulesOf(rubricConfig);
    const items = [];
    const matches = [];
    const byRule = new Map();

    const run = (rule) => {
        // Meta predicates see every verdict known so far: the model's, plus the
        // deterministic ones already computed in this call.
        const combined = new Map(judgedVerdicts);
        for (const [id, verdict] of byRule) combined.set(id, verdict);

        // A years shortfall is graded, not binary: the predicate still says fail, and yearsGap.gradedOutcome turns that into
        // Partly met / Not met with the credit on `years_gap`. Any other outcome is untouched.
        let outcome = gradedOutcome(rule.predicate, evaluatePredicate(rule.predicate, facts, {
            now, verdictByRule: combined, projectsPartial: Boolean(plan && plan.projectsPartial),
        }));
        // A hybrid rule decided at its gate: say why its PARTIAL/FAILS wording was not
        // graded, so the report cannot read as if it had been. Only when there really was PARTIAL wording the gate skipped:
        // a rule with no PARTIAL clause has nothing to skip, and a PARTIAL that describes a peripheral use
        // inside a role or project cannot apply once the gate found the term in no role or project, so the rule's own text
        // and the gate agree and a note would only suggest that the gate overrode the rubric.
        if (plan && plan.gateOutcomes.has(rule.rule_id) && outcome.verdict === 'fail' && partialWordingSkipped(rule)) {
            outcome = { ...outcome, detail: `${outcome.detail} The rule's PARTIAL/FAILS wording was not graded because this keyword check did not pass.` };
        }
        byRule.set(rule.rule_id, outcome.verdict);
        items.push(evidenceItemFor(rule, outcome));
        matches.push(fieldMatchFor(rule, outcome));
    };

    for (const rule of rules) if (!isMetaPredicate(rule.predicate)) run(rule);
    for (const rule of rules) if (isMetaPredicate(rule.predicate)) run(rule);

    return { items, matches, byRule };
};

/**
 * Replace any model-supplied answer for a deterministic rule with the computed one.
 *
 * Belt and braces alongside `rubricForModel`: a model that answers a rule it was
 * never shown (or a stale payload from an older caller) must still not be able to
 * decide a deterministic rule. Order is preserved for everything else, and the
 * computed entries are appended so a rule the model skipped entirely still appears.
 */
const applyDeterministic = (existing, computed) => {
    const computedIds = new Set(computed.map((c) => String(asObject(c).rule_id || '').trim()));
    const kept = asArray(existing).filter((entry) => {
        const id = String(asObject(entry).rule_id || '').trim();
        return !id || !computedIds.has(id);
    });
    return [...kept, ...computed];
};

module.exports = {
    deterministicRulesOf,
    planRuleDispatch,
    briefingRubricFor,
    rubricForModel,
    evaluateDeterministicRules,
    applyDeterministic,
};
