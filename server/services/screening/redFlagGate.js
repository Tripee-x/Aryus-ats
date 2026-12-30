/**
 * A "skills listed but never used" risk check must not be charged twice, and must not be charged at all when the
 * resume contradicts it.
 *
 * The check is shaped "the skills section lists X, Y or Z, but no role or project shows work with them" (a risk check
 * a rubric compile writes for almost any stack). Charging a flat penalty whenever the model declares it with a quote is wrong in three ways:
 *   - the role may show the skill: the model's own note can say "the skills are supported" and still declare the flag;
 *   - the gap may already be paid for: a scored rule on the same skill (a Kafka rule, a Go rule) may have come back
 *     partial or fail, so the same missing evidence would be charged a second time;
 *   - the decision would be the model's, so identical text could get different answers.
 *
 * The decision is therefore made in code, from the resume's own facts, once the model has declared the flag. For each
 * skill the check names AND the candidate lists:
 *   shown     a role or project description shows it (the corroborated predicate, the same one the deterministic rules
 *             use), so there is nothing unsupported to charge
 *   familiar  the candidate only lists it under a "familiar with" / "exposure to" / "basic" label: that is not a claim
 *             of expertise, so a risk check about unsupported claims does not apply to it
 *   paid      a scored rule that names the skill came back partial or fail, so the gap is already in the score
 *   unpaid    none of the above: the claim stands unsupported and the penalty applies
 * The outcome follows from the worst skill: any `unpaid` -> `charge`; all shown or familiar -> `drop`
 * (the flag is contradicted, so it is neither charged nor listed as a risk); otherwise -> `note` (reported, free).
 *
 * Only a flag whose rubric rule is that shape is assessed (skillClaimShape); any other risk check, and any skill claim
 * this cannot decide, returns null and is left to the caller's normal handling. Given identical text the same flag is
 * never charged on one resume and waived on another. Whether the model declares the flag at all is still the model's
 * call, which is a known limitation.
 *
 * Pure, never throws.
 */

'use strict';

const { termsFor, isAmbiguous } = require('./skillFamilies');
const { evaluatePredicate, containsTerm, exactPattern } = require('./predicates');
const { ruleIsConsidered, isInterviewProbe } = require('./ruleScope');

const OUTCOME = Object.freeze({ CHARGE: 'charge', DROP: 'drop', NOTE: 'note' });
const DROP_REASON = Object.freeze({ SHOWN: 'skill_shown_in_role', FAMILIAR: 'familiar_not_a_claim' });
const NOTE_REASON = 'gap_already_scored';

const asArray = (v) => (Array.isArray(v) ? v : []);
const ruleText = (rule) => {
    for (const key of ['description', 'check', 'label']) {
        if (rule && typeof rule[key] === 'string' && rule[key].trim()) return rule[key].trim();
    }
    return '';
};

// "the skills section lists X", "skills listed: X", "X is listed under skills" ... against "no role / project shows it".
// Both halves are required: a check that merely mentions skills, or merely says "no", is some other kind of risk.
const NAMES_A_SKILLS_CLAIM = /\bskills?\b(?:\s+(?:section|list|line|block))?\s+(?:lists?|names?|claims?|mentions?|includes?|shows?|says)\b|\b(?:lists?|listed|claims?|claimed|names?|named)\b[^.]{0,60}\b(?:in|under|on|as)\s+(?:the\s+|their\s+)?skills?\b/i;
const AGAINST_THE_WORK = /\b(?:no|not|never|without|none)\b[^.]{0,80}\b(?:role|roles|project|projects|work[_ ]experience|experience|description|descriptions|work|shows?|demonstrates?|describes?|uses?|evidence)\b/i;

/** Is this rubric risk check the "skills listed against the work" shape? */
function skillClaimShape(rule) {
    const text = ruleText(rule);
    return Boolean(text) && NAMES_A_SKILLS_CLAIM.test(text) && AGAINST_THE_WORK.test(text);
}

// A listed skill without the qualifier the parser kept ("Kafka (basic)" -> "Kafka").
const baseOf = (skill) => String(skill || '').replace(/\s*[([].*$/, '').trim();

/**
 * Does `text` name `skill`? A family-aware whole-word match (skillFamilies: Kafka, MSK, Confluent are one family); a
 * short ambiguous name ("Go", "R") counts only spelled exactly as the candidate wrote it, so "go" the verb never names it.
 */
function names(text, skill) {
    const base = baseOf(skill);
    if (!base || !text) return false;
    for (const term of termsFor(base)) {
        if (isAmbiguous(term)) { if (exactPattern(base).test(String(text))) return true; } else if (containsTerm(text, term)) return true;
    }
    return false;
}

// A familiarity word is a LABEL only when it opens a phrase: it must not be read out of a skill's own name ("Machine
// Learning", "Visual Basic", "Learning Management System") or out of another skill's qualifier ("Go (basic), Kafka").
// LABEL_BARE: a whole label or heading ("Familiar with", "Exposure:", "Basic knowledge"). LABEL_LEAD: a phrase that
// carries its own preposition and so may open a clause that runs straight into the skills ("Familiar with Go, Rust").
const LABEL_BARE = /^(?:also\s+)?(?:(?:currently\s+)?learning|familiar(?:ity)?(?:\s+(?:with|skills|tools|technologies|stack))?|exposure(?:\s+to)?|basic(?:\s+(?:knowledge|understanding|skills?|proficiency))?|beginner(?:\s+level)?|elementary|novice|awareness|aware\s+of|working\s+knowledge(?:\s+of)?|some\s+(?:experience|knowledge)(?:\s+(?:with|of|in))?)\s*$/i;
const LABEL_LEAD = /^(?:also\s+)?(?:currently\s+learning\b|familiar(?:ity)?\s+with\b|exposure\s+to\b|basic\s+(?:knowledge|understanding)\s+of\b|working\s+knowledge\s+(?:of|in)\b|some\s+(?:experience|knowledge)\s+(?:with|of|in)\b|aware(?:ness)?\s+of\b|beginner\s+(?:in|with)\b)/i;
const STRONG_LEAD = /^(?:expert|proficient|strong|advanced|experienced|extensive)\b/i;
const OWN_QUALIFIER = /^\s*\(\s*(?:basic|familiar|beginner|learning|exposure|elementary)/i;
const stripMarker = (t) => t.replace(/^[\s*\-–—•·▪●◦]+/, '').trim();

/** Does the text before a skill on its line put the skill under a familiarity label? */
function labelledFamiliar(before) {
    // The segment the skill sits in: a pipe, semicolon, bullet or spaced dash starts a new tier.
    const seg = before.split(/[|;•·▪●◦]|\s[-–—]\s/).pop();
    const parts = seg.split(':');
    for (const label of parts.slice(0, -1)) if (LABEL_BARE.test(stripMarker(label))) return true;
    // After the last sentence end, walk back over the list clauses to the one that opens it. Another skill's
    // qualifier never matches a LABEL_LEAD, so it cannot leak forward; a stronger tier ("expert in Java") stops the walk.
    const tail = parts[parts.length - 1].split(/[.!?]\s+/).pop();
    const clauses = tail.split(',');
    for (let i = clauses.length - 1; i >= 0; i -= 1) {
        const c = stripMarker(clauses[i]);
        if (LABEL_LEAD.test(c)) return true;
        if (STRONG_LEAD.test(c)) return false;
    }
    return false;
}

/**
 * Is every place the resume lists this skill under a familiarity label? A line counts when its own segment is labelled
 * ("Familiar with: Go, Rust", "Exposure: Go"), when the label of its block does (a short heading line above it that IS a
 * label, not one that merely contains the word), or when the skill is qualified in brackets ("Kafka (basic)").
 * A skill the text never mentions in these terms is a claim.
 */
function familiarOnly(resumeText, skill) {
    const base = baseOf(skill);
    const lines = String(resumeText || '').split('\n');
    const where = [];
    lines.forEach((line, i) => { if (names(line, base)) where.push(i); });
    if (where.length === 0) return false;
    return where.every((i) => {
        const line = lines[i];
        const at = line.toLowerCase().indexOf(base.toLowerCase());
        const before = at > 0 ? line.slice(0, at) : '';
        if (labelledFamiliar(before)) return true;
        if (at >= 0 && OWN_QUALIFIER.test(line.slice(at + base.length))) return true;
        let h = i - 1;
        while (h >= 0 && !lines[h].trim()) h -= 1;
        const heading = h >= 0 ? stripMarker(lines[h]).replace(/:$/, '').trim() : '';
        return Boolean(heading) && heading.length <= 45 && LABEL_BARE.test(heading);
    });
}

/**
 * Is `skill` shown by a role or project description? The same predicate the deterministic rules read, except for a short
 * ambiguous name: the predicate lets a skills-list claim vouch for a folded match, which reads "go-live" as Go, and a
 * risk check built on a claim must not be waived by that. Such a name counts only spelled exactly as listed.
 */
function shownInWork(skill, facts) {
    const base = baseOf(skill);
    if (isAmbiguous(base)) {
        const entries = [...asArray(facts && facts.work_experience), ...asArray(facts && facts.projects)];
        const text = entries.map((e) => (e && typeof e === 'object' ? [e.description, e.role, e.title, e.name].filter(Boolean).join(' ') : '')).join(' \n ');
        return exactPattern(base).test(text);
    }
    return ['work_experience', 'projects'].some((where) => evaluatePredicate({ type: 'corroborated', skill: base, in: where }, facts).verdict === 'pass');
}

/**
 * @param {object} args
 * @param {object} args.rule          the rubric's risk check the model's flag points at
 * @param {object} args.flag          the model's declared flag ({rule_id, note, ...})
 * @param {object} args.facts         the resume facts (skills, work_experience, projects)
 * @param {string} args.resumeText    the resume text, for the familiarity labels
 * @param {Array}  args.rules         every rubric rule ({rule_id, type, description, status, ...})
 * @param {Array}  args.evidenceItems the gated verdicts ({rule_id, verdict})
 * @returns {null | {outcome: string, reason?: string, skills: Array<{skill: string, status: string, scored_rules?: object[]}>}}
 *   null: not this kind of flag, or nothing decidable: the caller keeps its existing behaviour
 */
function assessSkillClaimFlag({ rule, flag, facts, resumeText, rules, evidenceItems } = {}) {
    try {
        if (!skillClaimShape(rule)) return null;
        const listed = asArray(facts && facts.skills).filter((s) => typeof s === 'string' && baseOf(s));
        if (listed.length === 0) return null;

        // The skills the check is ABOUT, from the rubric's own wording, so the answer is the same on every run. The
        // model's note is read only when the rule names no skill the candidate lists.
        let claimed = listed.filter((s) => names(ruleText(rule), s));
        if (claimed.length === 0 && flag && typeof flag.note === 'string') claimed = listed.filter((s) => names(flag.note, s));
        claimed = claimed.filter((s, i) => claimed.findIndex((t) => baseOf(t).toLowerCase() === baseOf(s).toLowerCase()) === i);
        if (claimed.length === 0) return null;

        const verdicts = new Map(asArray(evidenceItems).filter((e) => e && e.rule_id).map((e) => [e.rule_id, String(e.verdict || '').toLowerCase()]));
        const scored = asArray(rules).filter((r) => r && r.rule_id && r.type !== 'red_flag' && !isInterviewProbe(r) && ruleIsConsidered(r));

        const skills = claimed.map((skill) => {
            if (shownInWork(skill, facts)) return { skill, status: 'shown' };
            if (familiarOnly(resumeText, skill)) return { skill, status: 'familiar' };
            const paidBy = scored
                .filter((r) => names(ruleText(r), skill) && ['partial', 'fail'].includes(verdicts.get(r.rule_id)))
                .map((r) => ({ rule_id: r.rule_id, verdict: verdicts.get(r.rule_id) }));
            return paidBy.length ? { skill, status: 'paid', scored_rules: paidBy } : { skill, status: 'unpaid' };
        });

        if (skills.some((s) => s.status === 'unpaid')) return { outcome: OUTCOME.CHARGE, skills };
        if (skills.every((s) => s.status === 'shown')) return { outcome: OUTCOME.DROP, reason: DROP_REASON.SHOWN, skills };
        if (skills.every((s) => s.status === 'shown' || s.status === 'familiar')) return { outcome: OUTCOME.DROP, reason: DROP_REASON.FAMILIAR, skills };
        return { outcome: OUTCOME.NOTE, reason: NOTE_REASON, skills };
    } catch {
        return null;
    }
}

module.exports = { assessSkillClaimFlag, skillClaimShape, familiarOnly, OUTCOME, DROP_REASON, NOTE_REASON };
