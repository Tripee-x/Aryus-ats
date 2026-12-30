/**
 * One read-only line under a rule in the rubric editor: why its weight is what it is, when the compile post-step moved it
 * (server/services/screening/ruleWeightNote.js is the same reading, kept in step by hand; this one has no "kept" wording).
 *
 * The compile writes `jd_line_shared` (the rule whose job description line this one quotes too), `weight_shared_from` (the weight
 * before) and `weight_capped_from` (the weight before the 20-point cap). A rule is described as reduced only when the weight it has
 * NOW (compared in whole points, as the rows store them: 17.4 kept as 17 is not a reduction), with the recruiter's own edit counted, is below that earlier figure: a rule that kept its weight, or that a recruiter raised
 * again, says nothing.
 */

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const fmt = (n) => String(Math.round(n * 10) / 10);

export function ruleWeightNote(dslRule, weight, labelOf = (id) => id) {
    const r = dslRule && typeof dslRule === 'object' ? dslRule : {};
    const now = num(weight);
    if (now === null) return '';
    const parts = [];
    const sharedFrom = num(r.weight_shared_from);
    if (r.jd_line_shared && sharedFrom !== null && Math.round(sharedFrom) > Math.round(now)) {
        parts.push(`Weight lowered from ${fmt(sharedFrom)} to ${fmt(now)}: the job description line it checks is also checked by “${labelOf(String(r.jd_line_shared))}”, so the line is not paid twice.`);
    }
    const cappedFrom = num(r.weight_capped_from);
    if (cappedFrom !== null && Math.round(cappedFrom) > Math.round(now)) {
        parts.push(`Weight capped at ${fmt(now)} (it was ${fmt(cappedFrom)}) so that no single rule decides the score.`);
    }
    return parts.join(' ');
}
