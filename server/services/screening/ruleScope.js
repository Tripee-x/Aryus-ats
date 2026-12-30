/**
 * Which rules COUNT — the one predicate every consumer of a rubric shares.
 *
 * A recruiter has two ways to take a rule out of play: disable it, or set its
 * weight to 0. Both must mean the same thing everywhere, or a rule the scorer
 * ignores still gets sent to the model (a verdict nobody uses), still shows
 * under Concerns ("Missing: …" for a check the recruiter zeroed), still counts
 * in "Skill checks: 2 of 4", and still trips the prompt gate that insists every
 * active rule be shown.
 *
 *   counts  = active AND ( mandatory | risk check | unweighted | weight > 0 )
 *
 * Mandatory checks are gates, never weighted. Risk checks are penalties, never
 * weighted (a penalty of 0 still routes to a human, so it still counts). An
 * unweighted check (weight null — every v1 baseline check) is a pass/fail the
 * engine asks about and reports without points; it counts. A scored check at
 * an EXPLICIT 0 is the recruiter saying "not this one" — treat it as such.
 *
 * Accepts both shapes: a DSL rule (hard_filter, snake_case) and a RubricRule row
 * (hardFilter, camelCase), so the freeze guard and the scorer agree by
 * construction.
 *
 * An interview probe never counts. It is a question a resume cannot answer -
 * tradeoffs, what was tried and failed - kept as a prompt for the interviewer, not
 * a criterion. It has no weight, is never a gate, is never sent to the scorer and
 * never moves a score or a band, so no consumer of this predicate may treat it as a
 * rule that was checked. It is still SHOWN: the report and the score audit list
 * probes through isInterviewProbe.
 */

'use strict';

const isActive = (rule) => String(rule.status || 'active') === 'active';

const INTERVIEW_PROBE_TYPE = 'interview_probe';

/** Both rule shapes carry `type`; a hand-typed row may differ in case or padding. */
const isInterviewProbe = (rule) => Boolean(rule)
    && typeof rule === 'object'
    && String(rule.type || '').trim().toLowerCase() === INTERVIEW_PROBE_TYPE;

function ruleIsConsidered(rule) {
    if (!rule || typeof rule !== 'object') return false;
    if (!isActive(rule)) return false;
    // Before the hard-filter line on purpose: a probe that somehow carries hard_filter
    // is still not a gate.
    if (isInterviewProbe(rule)) return false;
    const hardFilter = rule.hard_filter !== undefined ? rule.hard_filter : rule.hardFilter;
    if (hardFilter === true) return true;
    if (rule.type === 'red_flag') return true;
    // No weight at all is a v1 baseline check: an unweighted pass/fail the
    // engine still asks about (scoreModel.js, "worth zero points"). It counts.
    // An explicit 0 is a recruiter's decision on a weighted rule. It does not.
    if (rule.weight === null || rule.weight === undefined) return true;
    const weight = Number(rule.weight);
    return !Number.isFinite(weight) || weight > 0;
}

/**
 * The years floor: a min_years predicate on total_experience_years. It is the one requirement that is Met at or above the floor
 * (a shortfall is graded by its size: yearsGap.js), and the one hard requirement
 * that also holds marks: a miss costs only this rule's own marks (a fraction of its weight by the gap, all of it beyond 4 years
 * short), the band follows the score, and the recruiter is still told (baseline_pass false, the "Requirement not met" note).
 * Every other hard filter is a pure gate with no weight.
 */
const isYearsFloorRule = (rule) => Boolean(rule)
    && typeof rule === 'object'
    && Boolean(rule.predicate)
    && typeof rule.predicate === 'object'
    && rule.predicate.type === 'min_years'
    && String(rule.predicate.field || 'total_experience_years') === 'total_experience_years';

/**
 * Does this rule hold marks in the 100-point pool? The one definition: the compiler's weight
 * normalisation, its validation totals, the knockout bookkeeping and the scorer's pool all ask this.
 *
 *   active, not a probe, not a risk check, a positive weight, and either not a hard filter or the weighted years floor.
 *
 * An older stored rubric's years gate has weight null, so it is NOT scored; only a rubric whose floor was given a weight by
 * knockouts.ensureOneYearsRule counts it.
 */
const isScoredRule = (rule) => Boolean(rule)
    && typeof rule === 'object'
    && isActive(rule)
    && !isInterviewProbe(rule)
    && rule.type !== 'red_flag'
    && Number(rule.weight) > 0
    && (!rule.hard_filter || isYearsFloorRule(rule));

module.exports = { ruleIsConsidered, isInterviewProbe, INTERVIEW_PROBE_TYPE, isYearsFloorRule, isScoredRule };
