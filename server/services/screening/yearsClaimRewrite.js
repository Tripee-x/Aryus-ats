/**
 * Deterministic guard for years figures in generated recruiter-facing text.
 *
 * WHY THIS EXISTS
 *
 * Years of experience are COMPUTED from role dates (timeline.js) and the resume's own "N years of
 * experience" sentence is kept as a claim (stated_experience_years). The report shows both, the claim
 * labelled as a claim. But the model reads the resume text, so its prose repeats the claim as a fact
 * beside the computed figure ("Four years total" next to 5.2 computed), and one report then carries two
 * answers to one question. Another sentence in the prompt cannot prevent that reliably, so the text is
 * checked in code, after the model.
 *
 * WHAT IT DOES
 *
 * When a resume's claim and its dated total differ by more than a year, a figure in generated text
 * that EQUALS THE CLAIM is replaced by the dated total ("Four years total" -> "5.2 years total"). The
 * claim is still shown, labelled, in the Experience block and the recruiter's read, so nothing is
 * hidden; the prose just stops asserting it.
 *
 * WHAT IT DELIBERATELY DOES NOT DO
 *
 * It only touches a figure equal to the claim, so a role's own tenure ("two years leading a team") is
 * left alone unless it happens to equal the claim; a duration attached to an employer, a role, a team
 * or an age ("four years at Acme", "four years ago") is skipped either way. It never touches text
 * quoted from the resume (value_from_resume, evidence_quote), which must stay verbatim, and it does
 * nothing when the claim or the dated total is unknown, or when they agree within a year.
 *
 * Pure, deterministic, never throws.
 *
 * TWO GUARDS, TWO LAYERS. This module rewrites the model's prose ONCE, at scoring time, before the
 * result is stored (screeningPipeline.js). yearsClaimGuard.js is the DISPLAY-time guard (report,
 * recruiter card, ATS panel): it also covers stored rows this module never saw, and rewrites a
 * total-experience statement that is neither the claim nor the dated total, relabelling the claim
 * ("Resume states 4 years total"). Run in that order they agree: after this rewrite the display guard
 * finds a figure within a year of the computed total and leaves it alone.
 */

'use strict';

const STATED_DISCREPANCY_YEARS = 1;

const NUMBER_WORDS = {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
    eighteen: 18, nineteen: 19, twenty: 20,
};
const WORDS = Object.keys(NUMBER_WORDS).join('|');

// "<number>[+] years" not followed by a word that attaches the duration to a role, employer, team or age.
const YEARS_PHRASE = new RegExp(
    `(?<![\\w.])(\\d+(?:\\.\\d+)?|${WORDS})(\\+?)(\\s*(?:years?|yrs?)\\b)(?!\\s+(?:at|with|as|on|for|by|old|ago|under|in\\s+the\\s+role)\\b)`,
    'gi'
);

const finiteOrNull = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const oneDecimal = (n) => Math.round(n * 10) / 10;
const capitalise = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The claim and the dated total, when they disagree by more than a year and both are known; else null.
 * Only a total computed from role dates counts: a stated total with no dates is the claim itself.
 */
const claimContext = (facts) => {
    const f = facts && typeof facts === 'object' ? facts : {};
    if (f.total_experience_source !== 'role_dates') return null;
    const claimed = finiteOrNull(f.stated_experience_years);
    const computed = finiteOrNull(f.total_experience_years);
    if (claimed === null || computed === null) return null;
    if (oneDecimal(Math.abs(claimed - computed)) <= STATED_DISCREPANCY_YEARS) return null;
    return { claimed, computed };
};

const numberOf = (token) => {
    const lower = String(token).toLowerCase();
    return Object.prototype.hasOwnProperty.call(NUMBER_WORDS, lower) ? NUMBER_WORDS[lower] : Number(token);
};

/**
 * @param {string} text
 * @param {{claimed: number|null, computed: number|null}} context
 * @returns {{text: string, replaced: number}}
 */
const guardYearsClaims = (text, context) => {
    const ctx = context && typeof context === 'object' ? context : {};
    const claimed = finiteOrNull(ctx.claimed);
    const computed = finiteOrNull(ctx.computed);
    if (typeof text !== 'string' || !text || claimed === null || computed === null) return { text, replaced: 0 };
    if (oneDecimal(Math.abs(claimed - computed)) <= STATED_DISCREPANCY_YEARS) return { text, replaced: 0 };

    let replaced = 0;
    const out = text.replace(YEARS_PHRASE, (match, number, plus, unit, offset, whole) => {
        if (Math.abs(numberOf(number) - claimed) > 0.05) return match;
        replaced += 1;
        const startOfSentence = offset === 0 || /[.!?]\s*$/.test(whole.slice(0, offset));
        const figure = `${oneDecimal(computed)}`;
        return `${startOfSentence && /^[a-z]/i.test(figure) ? capitalise(figure) : figure}${unit}`;
    });
    return replaced === 0 ? { text, replaced: 0 } : { text: out, replaced };
};

// Text taken verbatim from the resume, or an identifier: never rewritten (same set as the pronoun guard).
const VERBATIM_KEYS = new Set([
    'file_name', 'evidence_quote', 'value_from_resume', 'quote', 'source_text', 'candidate_name', 'rule_id',
]);

const guardDeep = (value, context, depth = 0) => {
    if (depth > 6 || value === null || typeof value !== 'object') return 0;
    let replaced = 0;
    for (const key of Array.isArray(value) ? value.keys() : Object.keys(value)) {
        if (VERBATIM_KEYS.has(key)) continue;
        const child = value[key];
        if (typeof child === 'string') {
            const out = guardYearsClaims(child, context);
            if (out.replaced > 0) { value[key] = out.text; replaced += out.replaced; }
        } else if (child && typeof child === 'object') {
            replaced += guardDeep(child, context, depth + 1);
        }
    }
    return replaced;
};

const guardField = (obj, key, context) => {
    if (!obj || typeof obj[key] !== 'string') return 0;
    const out = guardYearsClaims(obj[key], context);
    if (out.replaced > 0) obj[key] = out.text;
    return out.replaced;
};

/**
 * Rewrite the model-generated narrative of a scored result IN PLACE: the reasoning, each rule's note,
 * red-flag notes, strength claims and every string of the lens reading. Quotes from the resume are
 * left exactly as written.
 *
 * @param {object} result the scored result (or a lens object, via guardYearsInLens)
 * @param {object} facts  the enriched resume facts (timeline.js)
 * @returns {number} figures rewritten
 */
const guardYearsInResult = (result, facts) => {
    const context = claimContext(facts);
    if (!context || !result || typeof result !== 'object') return 0;
    let replaced = guardField(result, 'reasoning', context);
    for (const match of Array.isArray(result.field_matches) ? result.field_matches : []) replaced += guardField(match, 'note', context);
    for (const flag of Array.isArray(result.red_flags) ? result.red_flags : []) replaced += guardField(flag, 'note', context);
    for (const strength of Array.isArray(result.strengths) ? result.strengths : []) replaced += guardField(strength, 'claim', context);
    replaced += guardDeep(result.lens_json, context);
    return replaced;
};

/** The same rewrite for a lens reading on its own (it is pasted into the scoring prompt). */
const guardYearsInLens = (lens, facts) => {
    const context = claimContext(facts);
    return context ? guardDeep(lens, context) : 0;
};

module.exports = { guardYearsClaims, guardYearsInResult, guardYearsInLens, claimContext };
