/**
 * Deterministic pronoun guard for generated recruiter-facing text.
 *
 * WHY THIS EXISTS
 *
 * The model is never given a gender: the name is masked to [[NAME]] before any call
 * (piiMask.js) and prompts/resumeLens.js already says "Say 'they' or use the
 * candidate's name". A model can still ignore that and fall back to a male default
 * ("nothing in the resume shows him owning a service"), which misgenders a candidate
 * in a report a recruiter reads. Another sentence in the prompt cannot make that
 * reliable, so the text is checked in code, after the model, before anything is stored.
 *
 * WHAT IT DOES
 *
 * he/she/him/his/her/hers/himself/herself become "the candidate", "the candidate's"
 * or "themselves". "The candidate" is used rather than "they" on purpose: it keeps
 * the verb agreeing ("he has" -> "the candidate has", not "they has"), and a
 * rewritten sentence must stay grammatical with nobody to proofread it. A rewrite
 * is counted, and the caller records the count, so how often the model misgenders is
 * a measured number and not an anecdote.
 *
 * WHAT IT DELIBERATELY DOES NOT DO
 *
 * It has no coreference resolution. A pronoun that refers to somebody else in the
 * text ("her manager said she was strong") is rewritten too. That is the safer
 * failure: an odd "the candidate" reads as a wording slip, a wrong gender reads as
 * a claim about a person. It never touches text quoted from the resume
 * (value_from_resume, evidence_quote), because those must stay verbatim, and it
 * never touches an all-capitals token such as HE, HIS or HER (Higher Education,
 * Hospital Information System, and so on).
 *
 * Pure, deterministic, never throws.
 */

'use strict';

const { REVIEW_REASON, reviewReason } = require('./reviewReasons');

const THE_CANDIDATE = 'the candidate';
const THE_CANDIDATES = "the candidate's";
const THEMSELVES = 'themselves';

const capitalise = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// "his or her", "he/she" and friends: one phrase, not the same phrase twice.
const PAIRED = [
    [/\b(?:he\s*\/\s*she|she\s*\/\s*he|s\/he|he\s+or\s+she|she\s+or\s+he)\b/gi, THE_CANDIDATE],
    [/\b(?:his\s*\/\s*her|her\s*\/\s*his|his\s+or\s+her|her\s+or\s+his)\b/gi, THE_CANDIDATES],
    [/\b(?:him\s*\/\s*her|her\s*\/\s*him|him\s+or\s+her|her\s+or\s+him)\b/gi, THE_CANDIDATE],
    [/\b(?:himself\s*\/\s*herself|herself\s*\/\s*himself|himself\s+or\s+herself|herself\s+or\s+himself)\b/gi, THEMSELVES],
];

// One pronoun, optionally with a contraction ('s, 'd, 'll). Not glued to a
// neighbouring word, apostrophe or hyphen: "Hershey", "the", "hero" and "she-wolf"
// never match.
const PRONOUN = /(?<![\w'’-])(he|she|him|his|her|hers|himself|herself)(?:['’](s|d|ll))?(?![\w'’-])/gi;

// After "her" these words mean "her" is an object ("relied on her to", "gave her
// the"), not a possessive ("her team"). Anything else after "her" is a noun or
// adjective, so it is the possessive.
const OBJECT_FOLLOWERS = new Set([
    'and', 'or', 'but', 'nor', 'to', 'in', 'on', 'at', 'for', 'with', 'as', 'from', 'by', 'that',
    'which', 'who', 'whom', 'when', 'while', 'so', 'than', 'into', 'onto', 'about', 'of', 'over',
    'under', 'through', 'after', 'before', 'since', 'until', 'if', 'because', 'though', 'although',
    'is', 'was', 'are', 'were', 'has', 'have', 'had', 'will', 'would', 'can', 'could', 'the', 'a',
    'an', 'this', 'these', 'those', 'it', 'them', 'us', 'me', 'out', 'up', 'down', 'off', 'being',
    'not', 'also', 'then', 'yet', 'both', 'either',
]);
// Verbs that take a bare-infinitive object: "let her lead".
const OBJECT_TAKING_VERBS = new Set(['let', 'lets', 'letting']);

// Past participles that do not end in "ed", so "he's <participle>" reads as "has".
const IRREGULAR_PARTICIPLES = new Set([
    'been', 'had', 'got', 'gotten', 'gone', 'done', 'made', 'taken', 'built', 'led', 'run', 'written',
    'shown', 'held', 'kept', 'left', 'grown', 'driven', 'given', 'begun', 'seen', 'known', 'set',
    'put', 'sold', 'spent', 'won', 'found', 'brought', 'thought', 'taught', 'become', 'overseen',
]);

const isSentenceStart = (text, index) => {
    const before = text.slice(0, index);
    // Opening quotes and brackets do not change whether a sentence is starting.
    const trimmed = before.replace(/[ \t"'“‘([]+$/, '');
    if (trimmed === '' || /\n$/.test(trimmed)) return true;
    if (/(?:^|\n)[ \t]*[-•*][ \t]*$/.test(trimmed)) return true;
    return /[.!?]$/.test(trimmed);
};

const nextWordOf = (text, end) => {
    const rest = text.slice(end);
    if (/^[ \t]*\d/.test(rest)) return { digit: true, word: null };
    const m = /^[ \t]*([A-Za-z][A-Za-z'’-]*)/.exec(rest);
    return { digit: false, word: m ? m[1].toLowerCase() : null };
};

const previousWordOf = (text, index) => {
    const m = /([A-Za-z]+)[ \t]*$/.exec(text.slice(0, index));
    return m ? m[1].toLowerCase() : null;
};

const isParticiple = (word) => Boolean(word) && (IRREGULAR_PARTICIPLES.has(word) || /ed$/.test(word));

/** The replacement for one matched pronoun, before sentence-start capitalisation. */
const replacementFor = (base, contraction, text, index, end) => {
    const b = base.toLowerCase();
    if (contraction) {
        // Only he/she carry a contraction that means something. "her's" is not a word.
        if (b !== 'he' && b !== 'she') return null;
        const { word } = nextWordOf(text, end);
        if (contraction.toLowerCase() === 'll') return `${THE_CANDIDATE} will`;
        if (contraction.toLowerCase() === 'd') return `${THE_CANDIDATE} ${isParticiple(word) ? 'had' : 'would'}`;
        return `${THE_CANDIDATE} ${isParticiple(word) ? 'has' : 'is'}`;
    }
    switch (b) {
        case 'he':
        case 'she':
        case 'him':
            return THE_CANDIDATE;
        case 'his':
        case 'hers':
            return THE_CANDIDATES;
        case 'himself':
        case 'herself':
            return THEMSELVES;
        case 'her': {
            const { digit, word } = nextWordOf(text, end);
            if (digit) return THE_CANDIDATES;
            if (word === null) return THE_CANDIDATE; // punctuation or end of text
            if (OBJECT_FOLLOWERS.has(word)) return THE_CANDIDATE;
            if (OBJECT_TAKING_VERBS.has(previousWordOf(text, index))) return THE_CANDIDATE;
            return THE_CANDIDATES;
        }
        default:
            return null;
    }
};

/**
 * Rewrite gendered pronouns in `text`.
 * @param {string} text
 * @returns {{text: string, replaced: number}}
 */
const pronounGuard = (text) => {
    if (typeof text !== 'string' || text === '') return { text, replaced: 0 };
    let replaced = 0;
    let out = text;

    // Paired forms first, so "his or her team" is one rewrite.
    for (const [pattern, phrase] of PAIRED) {
        out = out.replace(pattern, (match, offset, whole) => {
            replaced += 1;
            return isSentenceStart(whole, offset) ? capitalise(phrase) : phrase;
        });
    }

    out = out.replace(PRONOUN, (match, base, contraction, offset, whole) => {
        // HE / HIS / HER in capitals is an acronym, not a pronoun.
        if (base.length > 1 && base === base.toUpperCase()) return match;
        const phrase = replacementFor(base, contraction, whole, offset, offset + match.length);
        if (phrase === null) return match;
        replaced += 1;
        return isSentenceStart(whole, offset) ? capitalise(phrase) : phrase;
    });

    return replaced === 0 ? { text, replaced: 0 } : { text: out, replaced };
};

// ── The generated narrative of a scored result ───────────────────────────────

// Text taken verbatim from the resume, or an identifier: never rewritten.
const VERBATIM_KEYS = new Set([
    'file_name', 'evidence_quote', 'value_from_resume', 'quote', 'source_text', 'candidate_name', 'rule_id',
]);

/** Rewrite every string under `value` in place; returns how many pronouns changed. */
const guardDeep = (value, depth = 0) => {
    if (depth > 6 || value === null || typeof value !== 'object') return 0;
    let replaced = 0;
    for (const key of Array.isArray(value) ? value.keys() : Object.keys(value)) {
        if (VERBATIM_KEYS.has(key)) continue;
        const child = value[key];
        if (typeof child === 'string') {
            const out = pronounGuard(child);
            if (out.replaced > 0) { value[key] = out.text; replaced += out.replaced; }
        } else if (child && typeof child === 'object') {
            replaced += guardDeep(child, depth + 1);
        }
    }
    return replaced;
};

const guardField = (obj, key) => {
    if (!obj || typeof obj[key] !== 'string') return 0;
    const out = pronounGuard(obj[key]);
    if (out.replaced > 0) obj[key] = out.text;
    return out.replaced;
};

/**
 * Rewrite a lens reading IN PLACE, as soon as the lens call returns.
 * The lens is pasted into the scoring prompt, so a gendered lens would reach the scorer
 * and could be copied into its notes; guarding only the stored result is too late.
 * Pass the count on to guardNarrative so the review reason still counts it.
 *
 * @param {object} lens the parsed lens object
 * @returns {number} pronouns rewritten
 */
const guardLens = (lens) => guardDeep(lens);

/**
 * Rewrite the model-generated narrative of a scored result IN PLACE: the reasoning,
 * each rule's note, red-flag notes, strength claims and every string of the lens
 * reading. Quotes from the resume are left exactly as written.
 *
 * When anything was rewritten one informational review reason is appended
 * (PRONOUN_REWRITTEN, never forcing review) so the misgendering rate is countable.
 *
 * @param {object} result the scored result, before the name is restored
 * @param {{ alreadyRewritten?: number }} [options] pronouns guardLens already rewrote in
 *   this result's lens, so they are counted although lens_json is clean by now
 * @returns {number} pronouns rewritten, including alreadyRewritten
 */
const guardNarrative = (result, { alreadyRewritten = 0 } = {}) => {
    if (!result || typeof result !== 'object') return 0;
    let replaced = (Number.isFinite(alreadyRewritten) && alreadyRewritten > 0 ? alreadyRewritten : 0)
        + guardField(result, 'reasoning');
    for (const match of Array.isArray(result.field_matches) ? result.field_matches : []) {
        replaced += guardField(match, 'note');
    }
    for (const flag of Array.isArray(result.red_flags) ? result.red_flags : []) {
        replaced += guardField(flag, 'note');
    }
    for (const strength of Array.isArray(result.strengths) ? result.strengths : []) {
        replaced += guardField(strength, 'claim');
    }
    replaced += guardDeep(result.lens_json);

    if (replaced > 0) {
        if (!Array.isArray(result.review_reasons)) result.review_reasons = [];
        result.review_reasons.push(reviewReason(REVIEW_REASON.PRONOUN_REWRITTEN, {
            detail: `${replaced} gendered pronoun(s) in generated text rewritten to "the candidate".`,
        }));
    }
    return replaced;
};

module.exports = { pronounGuard, guardLens, guardNarrative };
