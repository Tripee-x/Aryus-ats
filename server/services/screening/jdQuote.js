'use strict';
// Does a rule's jd_quote really come from the job description?
//
// A rubric rule has to be tied to a line of the JD, because a model can invent a
// condition ("product company, not services firms"). knockouts.js disables
// a rule whose quote does not trace. The check has to fail a paraphrase or an
// invented condition, and pass a quote the model copied honestly, whatever the
// JD's typography. In practice "honestly" looks like this: the JD writes
// "on-call" or joins two words with an em dash, and the quote spaces them out; a
// quote drops a bullet or swaps curly quotes for straight ones; or it skips part
// of a long line with "…".
//
// So a quote traces when, on whole-token boundaries:
//   1. it is a contiguous span of the JD on the evidence gate's fold (the same
//      fold that checks resume quotes: case, punctuation, whitespace, ligatures);
//   2. or it is one once every dash, bullet and quote mark on both sides is read
//      as a word break (the fold above fuses "on-call" into "oncall", so a quote
//      that spells it "on call" is missed there); or
//   3. it is an ellipsis-joined quote whose parts all trace on one of those two
//      folds, in the order the JD has them.
// Nothing looser: no word-overlap score, no fuzzy match. A paraphrase ("has spent
// 3+ years building...") or an added condition ("at a product company") is not a
// contiguous span under any of these, so it still fails.
const { foldForCompare } = require('./evidenceGate');

// The evidence fold without its one asymmetry: it fuses a letter-dash-letter run
// ("on-call" -> "oncall"), so a quote that spaces the dash out cannot match. Here
// every dash, bullet and quote mark, like any other non-alphanumeric character,
// is read as a word break on both sides, never deleted.
//
// Unicode-aware: letters, numbers and the combining marks that carry a vowel sign are kept in any script; punctuation and
// symbols are word breaks. Keeping only [a-z0-9] would fold a Devanagari, Arabic, Tamil or CJK description to nothing, so every
// rule of a non-Latin job description would be switched off as untraceable and the rubric would come out empty.
const looseFold = (text) => String(text || '')
    .normalize('NFKC')
    .replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const ELLIPSIS = /\s*(?:\.{3,}|…)\s*/;
const TRAILING_ELLIPSIS = /\s*(?:\.{3,}|…)\s*$/;
const LEADING_ELLIPSIS = /^\s*(?:\.{3,}|…)\s*/;

// Every part as whole tokens of the folded JD, each after the one before it.
const tracesOn = (fold, parts, jdText) => {
    const source = ` ${fold(jdText)} `;
    if (!source.trim()) return false;
    let from = 0;
    for (const part of parts) {
        const folded = fold(part);
        const at = folded ? source.indexOf(` ${folded} `, from) : -1;
        if (at === -1) return false;
        from = at + folded.length + 1;
    }
    return true;
};

function tracesToJd(quote, jdText) {
    const parts = String(quote || '')
        .replace(TRAILING_ELLIPSIS, '')
        .replace(LEADING_ELLIPSIS, '')
        .split(ELLIPSIS)
        .filter((part) => looseFold(part));
    if (parts.length === 0) return false;
    // One fold for the whole quote, so the order of its parts is checked on it.
    return tracesOn(foldForCompare, parts, jdText) || tracesOn(looseFold, parts, jdText);
}

/**
 * WHERE in the description a quote lies: the set of word positions (on the loose fold, words split at every non-alphanumeric)
 * its parts cover, or null when the quote does not trace on that fold. An ellipsis-joined quote covers each of its parts.
 *
 * Used by consensus to tell that two rules were quoted from the same line of the description. Positions, not text, so two
 * rules that quote overlapping spans of one line agree even when the spans differ in length.
 * Not a tracing check: tracesToJd stays the authority on whether a quote is honest.
 */
function quoteTokenRange(quote, jdText) {
    const parts = String(quote || '')
        .replace(TRAILING_ELLIPSIS, '')
        .replace(LEADING_ELLIPSIS, '')
        .split(ELLIPSIS)
        .map((part) => looseFold(part))
        .filter(Boolean);
    const source = ` ${looseFold(jdText)} `;
    if (parts.length === 0 || !source.trim()) return null;
    const covered = new Set();
    let from = 0;
    for (const folded of parts) {
        const at = source.indexOf(` ${folded} `, from);
        if (at === -1) return null;
        const before = source.slice(0, at + 1).trim();
        const start = before ? before.split(' ').length : 0;
        const length = folded.split(' ').length;
        for (let i = start; i < start + length; i += 1) covered.add(i);
        from = at + folded.length + 1;
    }
    return covered;
}

module.exports = { tracesToJd, quoteTokenRange, looseFold, ELLIPSIS, TRAILING_ELLIPSIS, LEADING_ELLIPSIS };
