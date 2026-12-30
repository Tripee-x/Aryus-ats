'use strict';

/**
 * Why a rule's weight is what it is, in words, for the recruiter summary. The compile post-step (rubricPostprocess.js)
 * writes these labels on a rule:
 *
 *   jd_line_shared       the id of the rule whose job-description line this one quotes too (a line is scored once);
 *   weight_shared_from   the weight this rule held before that; equal to its weight when the rule kept it (it already held the lowest
 *                        weight of its group), higher when it was lowered;
 *   weight_capped_from   the weight it held before the 20-point cap took the excess off.
 *
 * A rule is only ever described as REDUCED when its recorded earlier weight is above the weight it holds now: a rule that kept its
 * weight says so, and a stored rubric without `weight_shared_from` says only that the line is shared. The comparison is made in
 * whole points: the editor rows and every freeze/edit (applyRuleRowsToDsl) store Math.round(weight), so a kept
 * weight of 17.4 that reads back as 17 is not a reduction. A rule whose weight a recruiter has since raised to or above the old figure is not described as reduced either.
 */

const num = (v) => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
const fmt = (n) => String(Math.round(n * 10) / 10);

/**
 * @param {object} rule         a rubric_dsl rule
 * @param {(ruleId: string) => string} labelOf   the other rule's short label
 * @returns {{ text: string, reducedText: string }} `text` is every sentence that applies ('' for none); `reducedText` is the part that
 *          explains a LOWER weight (what the marks lines add), '' when the rule's weight was not lowered.
 */
function ruleWeightNote(rule, labelOf = (id) => id) {
    const r = rule && typeof rule === 'object' ? rule : {};
    const weight = num(r.weight);
    const parts = [];
    const reduced = [];

    const sharedWith = r.jd_line_shared ? String(r.jd_line_shared) : '';
    if (sharedWith) {
        const other = `“${labelOf(sharedWith) || sharedWith}”`;
        const from = num(r.weight_shared_from);
        if (from !== null && weight !== null && Math.round(from) > Math.round(weight)) {
            const s = `Weight lowered from ${fmt(from)} to ${fmt(weight)}: the job description line it checks is also checked by ${other}, so the line is not paid twice.`;
            parts.push(s); reduced.push(s);
        } else if (from !== null) {
            parts.push(`Checks the same job description line as ${other}; its weight was not lowered (it already held the lowest weight of its group), so that line is scored by both rules.`);
        } else {
            parts.push(`Checks the same job description line as ${other}.`);
        }
    }

    const cappedFrom = num(r.weight_capped_from);
    if (cappedFrom !== null && weight !== null && Math.round(cappedFrom) > Math.round(weight)) {
        const s = `Weight capped at ${fmt(weight)} (it was ${fmt(cappedFrom)}) so that no single rule decides the score.`;
        parts.push(s); reduced.push(s);
    }
    return { text: parts.join(' '), reducedText: reduced.join(' ') };
}

module.exports = { ruleWeightNote };
