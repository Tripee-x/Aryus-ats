/**
 * The one place a recruiter's rubric edits reach the scorer.
 *
 * A rubric lives twice: as `RubricRule` rows (what the review screen reads and
 * `updateRubric` edits — weight, mandatory, disabled, wording, penalty) and as
 * the `rubricDsl` JSON that `scoreCandidate` is actually handed. The JSON is
 * written at compile, so without this step every edit a person made on the review
 * screen would stay on the rows and the scorer would judge candidates against the
 * machine's first draft.
 *
 * This copies the rows onto the DSL. It is pure and total: the input is not
 * mutated, rules the rows do not mention are untouched, and nothing here can
 * throw on a shape it does not recognise — a rubric that fails to sync must
 * fall back to what it was, not take the freeze down with it.
 *
 * Called after every applied edit (screeningRunner.updateRubric) and once more
 * at freeze (screeningRunner.freezeRubric), so a draft whose edits were never
 * synced is still corrected when it is finalised.
 *
 * The knockout decision also lives twice. rubric_dsl.rules[].hard_filter is what
 * the freeze gate counts (hardFilterBudget). The gate that applies a knockout at
 * scoring time (hardFilterRules, called from enforceHardFilters in
 * screeningPipeline.js) reads a separate copy:
 * scoring_rubric.baseline_checks[].reject_if_missing. If only the first were
 * updated, a recruiter who demoted a knockout would see the freeze screen agree
 * while the scorer kept enforcing it, and a promoted one would be counted but
 * never enforced. So the row is mirrored onto both copies here.
 */

'use strict';

const { isYearsFloorRule } = require('./ruleScope');

const asArray = (v) => (Array.isArray(v) ? v : []);
const finite = (v) => (v === null || v === undefined ? null : (Number.isFinite(Number(v)) ? Number(v) : null));

function applyRuleRowsToDsl(rubricDsl, rules) {
    if (!rubricDsl || typeof rubricDsl !== 'object') return rubricDsl;
    const dslRules = asArray(rubricDsl.rubric_dsl && rubricDsl.rubric_dsl.rules);
    if (dslRules.length === 0) return JSON.parse(JSON.stringify(rubricDsl));

    const byId = new Map(asArray(rules).filter((r) => r && r.ruleId).map((r) => [String(r.ruleId), r]));

    const merged = dslRules.map((dslRule) => {
        const row = byId.get(String(dslRule.rule_id));
        if (!row) return { ...dslRule };
        const out = { ...dslRule };

        if (row.status) out.status = String(row.status);
        const description = String(row.description || '').trim();
        if (description) out.description = description;

        const hardFilter = Boolean(row.hardFilter);
        out.hard_filter = hardFilter;
        // A knockout is a gate, not a scored rule: it never carries weight,
        // whatever the row says (scoreModel.js).
        // The one exception is the years floor: a hard requirement that holds marks, so a miss costs exactly its own
        // weight. Its weight is the compile's (knockouts.ensureOneYearsRule), not the row's integer rounding.
        if (hardFilter) {
            if (!isYearsFloorRule(out)) out.weight = null;
        } else {
            const rowWeight = finite(row.weight);
            if (rowWeight !== null) out.weight = rowWeight;
        }

        if (dslRule.type === 'red_flag') {
            const penalty = finite(row.scorePenalty);
            if (penalty !== null) out.score_penalty = penalty;
        }
        return out;
    });

    const cloned = JSON.parse(JSON.stringify(rubricDsl));
    const out = {
        ...cloned,
        rubric_dsl: { ...rubricDsl.rubric_dsl, rules: merged },
    };

    // Mirror the same row onto scoring_rubric.baseline_checks[] — the copy
    // hardFilterRules actually reads at scoring time. Matched by rule_id, same
    // as the DSL side above; a rubric that has never round-tripped through this
    // overlay (or one edited before baseline_checks existed) has no such array,
    // and that is left exactly alone rather than fabricated.
    const baselineChecks = asArray(cloned.scoring_rubric && cloned.scoring_rubric.baseline_checks);
    if (baselineChecks.length > 0) {
        out.scoring_rubric = {
            ...cloned.scoring_rubric,
            baseline_checks: baselineChecks.map((check) => {
                const row = byId.get(String(check.rule_id));
                if (!row) return check;
                return {
                    ...check,
                    ...(row.status ? { status: String(row.status) } : null),
                    // Same boolean the DSL rule's hard_filter was just set from —
                    // this IS that decision's other home, not an independent vote.
                    reject_if_missing: Boolean(row.hardFilter),
                };
            }),
        };
    }

    return out;
}

module.exports = { applyRuleRowsToDsl };
