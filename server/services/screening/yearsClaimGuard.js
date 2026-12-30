/**
 * Years claim guard.
 *
 * WHY THIS EXISTS. The years figure a recruiter sees is computed from the role dates
 * (resumeParser / timeline.js). The narrative and red-flag prose next to it is written by a
 * model that reads the resume, and the resume's own sentence "N years of experience" is the
 * loudest number in it. Without a guard one report can print "Four years total" beside 5.2
 * computed: two figures, and the wrong one stated as fact.
 *
 * WHAT IT DOES. It finds a statement of the candidate's TOTAL experience in model-written text
 * ("Four years total", "Ten years of experience", "with 10+ years of experience", "Seven years in
 * Python/Django backend" opening a sentence) whose figure is more than a year from the total the
 * role dates give, and rewrites it:
 *
 *   - the figure is the resume's own claim (within a year of the stated figure): it stays, as a
 *     labelled claim, "Resume states 4 years total" / "(resume states 10+ years)";
 *   - it is neither the computed total nor the resume's claim: the model's own number, unsupported
 *     by either, replaced by the computed total.
 *
 * WHAT IT DELIBERATELY LEAVES ALONE. A figure within a year of the computed total; the duration of
 * one role, place or skill ("3 years at Acme", "2 years with Kafka", "for 4 years"); the JD's own
 * requirement ("needs 7 years of experience"); a figure the text already labels as a claim
 * ("the resume states 7 years"); ranges, ages and "7-year" adjectives. A guard that rewrote those
 * would put a false number into a true sentence, which is worse than the error it removes.
 *
 * ONLY ROLE-DATES TOTALS ARE A YARDSTICK. A stored row whose total has no recorded source, is a
 * model estimate, or is itself the stated figure cannot be told apart from the claim, so nothing
 * is rewritten against it.
 *
 * Pure and idempotent (the rewritten text is labelled, and labelled text is skipped). No model
 * call. Applied to generated prose only: never to a quote from the resume, never to the
 * requirement sentence, never to a number the engine computed.
 *
 * This is the display-time layer. yearsClaimRewrite.js is the scoring-time layer: it rewrites the
 * model's prose before the result is stored. This one runs when a report, the recruiter card or
 * the ATS panel is built, so it also covers stored rows the scoring-time layer never saw.
 */

'use strict';

const STATED_TOLERANCE_YEARS = 1;

const NUMBER_WORDS = {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
    eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
};
const WORD_ALT = Object.keys(NUMBER_WORDS).join('|');

// "Four" | "10" | "9.5" | "10+", then years / yrs. Group 1 is the figure, 2 an optional plus.
const CLAIM = new RegExp(`(?<![\\w.+/-])((?:\\d{1,2}(?:\\.\\d+)?)|(?:${WORD_ALT}))(\\+?)\\s*(years?|yrs?)\\b(?!\\s*old)`, 'gi');

// What can follow the figure in a statement of TOTAL experience.
const TOTAL_TAIL = new RegExp(
    '^\\s*,?\\s*(?:'
    + 'total\\b|overall\\b|combined\\b|in total\\b|altogether\\b'
    + '|(?:of\\s+)?(?:(?:total|overall|professional|industry|relevant|combined|hands-on|software|backend|back-end|frontend|front-end|full-stack|engineering|work|working|full-time|commercial|career|paid|related|direct|prior|progressive)\\s+)*(?:experience|roles?|career|work history)\\b'
    + '|of\\s+(?:total|overall|professional|industry|relevant|combined|hands-on|software|backend|back-end|frontend|front-end|full-stack|engineering|work|working|full-time|commercial|career|paid|related|direct|prior|progressive)\\s+(?:experience|roles?|career|work history)\\b'
    + ')',
    'i',
);
// Weaker: "Seven years in Python/Django backend", only where the figure opens a sentence or
// follows a word that introduces a candidate's total ("has", "with", "brings", "about"...).
const OPENING_TAIL = /^\s*(?:in|as|building|working|of|across|spent|delivering|shipping)\b/i;
const OPENER_BEFORE = /(?:^|[.!?]\s+|\n\s*|[:;—]\s+|[-•*]\s+|\b(?:has|have|had|with|brings|bringing|offers|boasts|around|about|approximately|nearly|roughly|almost|over|some)\s+|~\s*)$/i;
const SENTENCE_START = /(?:^|[.!?]\s+|\n\s*|[:;—]\s+|[-•*]\s+)$/;

// A duration of one thing, not the total: what follows...
const DURATION_TAIL = /^\s*,?\s*(?:at|with|on|using|under|before|after|each|per|between|from|until|since|prior|ago|to\b)/i;
// ...or what precedes it in the clause.
const DURATION_HEAD = /\b(?:for|during|after|before|spent|spend|last|past|next|within|every|each|of|to|in|than|between)\s+(?:the\s+|a\s+|an\s+|about\s+|over\s+|around\s+|nearly\s+|roughly\s+)*$/i;
// The JD's own requirement is not a claim about the candidate.
const REQUIREMENT_CUE = /\b(?:requir\w*|needs?|needed|asks?|asking|wants?|minimum|min\.|at least|seeks?|expects?|demands?|mandatory)\b/i;
// Already attributed to the resume.
const LABELLED_CUE = /\b(?:stat(?:es|ed|ing)|claim(?:s|ed|ing)?|says|said|listed|lists|self-reported|reports?|reported|according to)\b[^.!?\n]{0,30}$/i;

const finite = (v) => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
const yearsPhrase = (n) => `${Number.isInteger(n) ? n : n.toFixed(1)} year${n === 1 ? '' : 's'}`;

/**
 * The three experience figures out of the parsed-resume facts, nothing else.
 * @returns {{total: number|null, stated: number|null, source: 'role_dates'|'stated'|'model'|null}}
 */
function yearsFactsOf(facts) {
    const f = facts && typeof facts === 'object' ? facts : {};
    const source = ['role_dates', 'stated', 'model'].includes(f.total_experience_source) ? f.total_experience_source : null;
    return { total: finite(f.total_experience_years), stated: finite(f.stated_experience_years), source };
}

const figureOf = (raw) => {
    const w = String(raw).toLowerCase();
    return Object.prototype.hasOwnProperty.call(NUMBER_WORDS, w) ? NUMBER_WORDS[w] : Number(w);
};

// Sentence text before index i, back to the last sentence end.
const sentenceHead = (text, i) => {
    const before = text.slice(0, i);
    const m = before.match(/[^.!?\n]*$/);
    return m ? m[0] : before;
};

function isTotalClaim(text, start, end) {
    const before = text.slice(0, start);
    const after = text.slice(end);
    if (DURATION_TAIL.test(after) || DURATION_HEAD.test(before)) return false;
    if (REQUIREMENT_CUE.test(sentenceHead(text, start))) return false;
    if (LABELLED_CUE.test(before) || /^\s*\)?\s*(?:stated|claimed)\b/i.test(after)) return false;
    if (TOTAL_TAIL.test(after)) return true;
    return OPENING_TAIL.test(after) && OPENER_BEFORE.test(before);
}

/**
 * Rewrite total-experience statements that disagree with the computed total.
 * @param {string} text
 * @param {{total:number|null, stated:number|null, source:string|null}} facts  from yearsFactsOf()
 * @returns {{text: string, rewrites: {claimed:number, computed:number, from:string, to:string}[]}}
 */
function guardYearsClaims(text, facts) {
    if (typeof text !== 'string' || !text) return { text, rewrites: [] };
    const y = facts && typeof facts === 'object' ? facts : {};
    const total = finite(y.total);
    if (y.source !== 'role_dates' || total === null) return { text, rewrites: [] };
    const stated = finite(y.stated);

    const rewrites = [];
    let out = '';
    let last = 0;
    CLAIM.lastIndex = 0;
    let m;
    while ((m = CLAIM.exec(text)) !== null) {
        const start = m.index;
        const end = start + m[0].length;
        const claimed = figureOf(m[1]);
        if (!Number.isFinite(claimed) || claimed <= 0) continue;
        // A range ("5-7 years", "5 to 7 years") never matches: the lookbehind refuses a figure after a dash
        // and DURATION_HEAD refuses one after "to".
        if (Math.abs(claimed - total) <= STATED_TOLERANCE_YEARS) continue;
        if (!isTotalClaim(text, start, end)) continue;

        const isClaimOfResume = stated !== null && Math.abs(claimed - stated) <= STATED_TOLERANCE_YEARS;
        const atStart = SENTENCE_START.test(text.slice(0, start));
        const shown = `${Number.isInteger(claimed) ? claimed : claimed.toFixed(1)}${m[2]}`;
        let replacement;
        if (isClaimOfResume) replacement = atStart ? `Resume states ${shown} years` : `(resume states ${shown} years)`;
        else replacement = yearsPhrase(total);
        out += text.slice(last, start) + replacement;
        last = end;
        rewrites.push({ claimed, computed: total, from: m[0], to: replacement });
    }
    return { text: out + text.slice(last), rewrites };
}

/** The guarded text alone; non-strings pass through unchanged. */
function guardYearsClaim(text, facts) {
    return guardYearsClaims(text, facts).text;
}

module.exports = { guardYearsClaim, guardYearsClaims, yearsFactsOf, STATED_TOLERANCE_YEARS };
