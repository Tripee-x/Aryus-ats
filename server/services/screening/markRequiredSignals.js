/**
 * Mark the rules that cover something the job description called MANDATORY.
 *
 * The mirror of demoteOptionalSignals, with a different lever.
 *
 * WHY NOT WEIGHT. The graded must-have pool is normalised to
 * must_have_weight_share, so a requirement can only be made heavy enough to gate on
 * its own by taking the room from the other requirements. Example: a description
 * states "Must have skills: O2C, ERP, Fintech, Account receivable experience" and the
 * rubric carries that as one rule worth 6.939 of the 30-point pool. A candidate who
 * fails it alone has must-have credit of 0.769 against a floor of 0.7: clear, and
 * still eligible for top match with none of the domain the employer called mandatory.
 * To gate on its own it would need more than 9 of the 30, and several marked rules
 * cannot each hold a third of the pool.
 *
 * So the mark is recorded as a fact on the rule and scoreModel gates on it: on rubrics
 * frozen before scale_version 3, failing a requirement the description marked mandatory
 * caps the candidate at Baseline (on scale_version 3 it costs its own marks and raises
 * stated_must_have_missing instead). Not
 * a rejection — "must have" is the employer saying this is not a top match without
 * it, which is precisely what the credit floor already expresses, so it takes the
 * same consequence rather than inventing a harsher one.
 *
 * HARD FILTERS ARE LEFT ALONE. A knockout is already a gate and carries no weight;
 * marking it would be redundant, and this must never turn a scored requirement into
 * a rejection.
 */

'use strict';

const { requiredFragments, optionalFragments, matchRuleToFragments } = require('./optionalSignals');

/**
 * @param {object} config  the reconciled rubric config, mutated in place
 * @param {string} jdText  the description the rules were compiled from
 * @returns {{rule_id: string, phrase: string, matched: string[]}[]}
 */
function markRequiredSignals(config, jdText) {
    const fragments = requiredFragments(jdText);
    if (fragments.length === 0) return [];
    // A rule quoted from an optional line is never a stated must-have, whatever
    // requirement its text happens to restate.
    const optional = optionalFragments(jdText);
    const how = { restated: true, unlessIn: optional };

    // Both paths. Weights and checks live under scoring_rubric.baseline_checks; the
    // rules the scorer actually reads live under rubric_dsl.rules. Writing only the
    // first is a silent no-op.
    const checks = Array.isArray(config?.scoring_rubric?.baseline_checks)
        ? config.scoring_rubric.baseline_checks
        : [];
    const dslRules = (Array.isArray(config?.rubric_dsl?.rules) ? config.rubric_dsl.rules : [])
        .filter((r) => r && r.type === 'baseline' && !r.hard_filter);
    if (checks.length === 0 && dslRules.length === 0) return [];

    const marks = [];
    const markByRuleId = new Map();

    for (const item of checks) {
        if (!item || typeof item !== 'object') continue;
        // reject_if_missing is a knockout: already a gate, and not ours to touch.
        if (item.reject_if_missing) continue;

        const match = matchRuleToFragments({ text: item.check, quote: item.jd_quote }, fragments, jdText, how);
        if (!match) continue;

        const mark = { rule_id: item.rule_id || null, phrase: match.phrase.slice(0, 160), matched: match.shared };
        item.required_by_description = { phrase: mark.phrase, matched: mark.matched };
        if (item.rule_id) markByRuleId.set(item.rule_id, mark);
        marks.push(mark);
    }

    // The compiled rules carry their own copy of everything the scorer reads, so the
    // mark has to be written there too. Matched by rule_id where the check already
    // produced one — carrying the SAME phrase across, rather than re-deriving it —
    // and by rule text otherwise.
    for (const rule of dslRules) {
        const existing = rule.rule_id ? markByRuleId.get(rule.rule_id) : undefined;
        const match = existing ? null : matchRuleToFragments({ text: rule.description, quote: rule.jd_quote }, fragments, jdText, how);
        if (!existing && !match) continue;

        if (existing) {
            rule.required_by_description = { phrase: existing.phrase, matched: existing.matched };
            continue;
        }
        const mark = { rule_id: rule.rule_id || null, phrase: match.phrase.slice(0, 160), matched: match.shared };
        rule.required_by_description = { phrase: mark.phrase, matched: mark.matched };
        marks.push(mark);
    }

    return marks;
}

module.exports = { markRequiredSignals };
