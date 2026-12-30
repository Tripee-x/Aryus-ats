/**
 * Which risk checks are an absence, and so must not fire on absence alone.
 *
 * A rubric risk check such as "The entire engineering history is academic research, coursework or personal projects
 * with no full-time professional engineering role" says the candidate lacks something. The rubric's scored rules already
 * charge that fact when they fail ("all work is academic ... with no production users"), so a flag would charge it twice
 * and can push a low headline score to 0. An absence also cannot be quoted: the evidence gate only asks that the "quote"
 * traces to the resume, so any real line satisfies it. A flag may be shown only when it fired with evidence.
 *
 * What stays: a check with a positive pattern to quote (passive language, employer type, a skills list the roles
 * never use, titles against the work). The skills-list-against-roles check in particular keeps firing: the skills
 * line is the quotable half.
 *
 * Only a rubric risk check is classified. A flag the code derives from measured facts (the years shortfall) is not a
 * rubric rule, and any rule that carries a predicate or a deterministic evaluator is decided in code, so neither is ever
 * an absence flag here.
 *
 * A regex over compiled prose is a heuristic, and the compiled wording varies. It is deliberately narrow: it names the
 * negated thing (a professional or full-time role, professional or paid experience, exposure to scale, production
 * deployment) rather than any "no ...", so a check that merely says "with no evidence of ownership" still fires.
 * Pure, never throws.
 */

'use strict';

const ABSENCE_DROP_REASON = 'absence';

const textOf = (rule) => {
    for (const key of ['description', 'check', 'label']) {
        if (typeof rule[key] === 'string' && rule[key].trim()) return rule[key].trim();
    }
    return '';
};

// A sentence that opens by negating: "No role in work_experience mentions ...", "Lacks any ...", "Does not mention ...".
const OPENS_WITH_NEGATION = /^\s*(?:no|without|lacks?|lacking|never|does\s+not|doesn['’]t|has\s+no|have\s+no|shows\s+no|contains\s+no|absence\s+of)\b/i;

const NO = String.raw`\b(?:no\s+|without\s+(?:any\s+)?)`;
const FEW = String.raw`(?:[\w-]+\s+){0,3}?`;
// "no full-time professional engineering role", "no professional experience", "no full-time analyst role"
const NO_PROFESSIONAL_ROLE = new RegExp(
    `${NO}${FEW}(?:full[- ]time|professional|paid|commercial|industry|in-house)\\s+${FEW}(?:role|roles|position|positions|employment|job|jobs|experience|engineering|work)\\b`,
    'i',
);
// "no exposure to high-scale ...", "no experience with production systems"
const NO_EXPOSURE = new RegExp(`${NO}(?:[\\w-]+\\s+){0,2}?(?:exposure|experience)\\s+(?:to|with|of|in)\\b`, 'i');
// "no production deployment", "no production on-call or operational accountability" (not "no production ownership")
const NO_PRODUCTION = new RegExp(
    `${NO}(?:[\\w-]+\\s+)?production\\s+(?:[\\w-]+\\s+)?(?:on-call|deployments?|experience|environments?|systems?|roles?|work|responsibility|accountability)\\b`,
    'i',
);

// "skills lists X ... but/while no role uses it": the skills line is a positive claim to quote, so this shape is a
// claim-against-evidence check, not an absence.
const SKILLS_AGAINST_ROLES = /\bskills?\b/i;
const CONTRAST = /\b(?:while|but|yet|though|although|whereas|despite)\b/i;

const isCodeOwned = (rule) => rule.derived === true
    || ['code', 'derived', 'computed'].includes(String(rule.source || '').toLowerCase())
    || String(rule.evaluator || '').toLowerCase() === 'deterministic'
    || (rule.predicate !== undefined && rule.predicate !== null);

/**
 * @param {object} rule a rubric rule ({type, description|check|label, ...})
 * @returns {boolean} true when the rule is a risk check whose whole point is that something is missing
 */
const isAbsenceFlag = (rule) => {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return false;
    if (rule.type !== 'red_flag' || isCodeOwned(rule)) return false;
    const text = textOf(rule);
    if (!text) return false;
    if (SKILLS_AGAINST_ROLES.test(text) && CONTRAST.test(text)) return false;
    return OPENS_WITH_NEGATION.test(text)
        || NO_PROFESSIONAL_ROLE.test(text)
        || NO_EXPOSURE.test(text)
        || NO_PRODUCTION.test(text);
};

module.exports = { isAbsenceFlag, ABSENCE_DROP_REASON };
