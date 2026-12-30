/**
 * Evidence cards: compact, pre-verified grounded claims.
 *
 * Every card's source_text is traced back to the original resume via
 * evidenceGate.verifyQuote at build time. A card whose quote is not an exact
 * (boundary-aligned, whitespace-folded) substring of the resume is dropped, so a
 * fabricated or drifted quote can never reach the scorer.
 *
 * The scorer prefers these cards for its one-line evidence quotes because they are
 * already known to be verbatim; it still gets server-side quote verification on the
 * value_from_resume it ultimately emits, so this is defence in depth, not a bypass.
 *
 * Pure and deterministic. No model call. Never throws.
 */

'use strict';

const { verifyQuote, compactQuote } = require('./evidenceGate');

const MAX_CARDS = 16;
// verifyQuote cannot meaningfully verify a quote shorter than this (a 1-2 word
// fragment appears all over any resume), so a candidate source_text below it is
// not worth proposing.
const MIN_QUOTE_WORDS = 3;

const asArray = (v) => (Array.isArray(v) ? v : []);
const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const wordCount = (s) => String(s || '').trim().split(/\s+/).filter(Boolean).length;

/**
 * Build quote-verified evidence cards from parsed facts + the ORIGINAL resume text.
 *
 * @param {object} structured  parsed facts (post-timeline enrichment).
 * @param {string} rawText     the uncompacted resume text — the source of truth for
 *                             every quote. Verification MUST run against this, never
 *                             against a compacted copy.
 * @param {object} [opts]
 * @param {string[]} [opts.allowlist]  rubric.required_resume_fields — cards whose
 *        field is referenced by the rubric are ranked first and kept preferentially.
 * @param {number} [opts.max]  hard cap on returned cards (default 16).
 * @returns {{cards: object[], dropped: number}} verified cards (capped) and the count
 *          of candidate cards dropped because their quote did not trace to source.
 */
const buildEvidenceCards = (structured, rawText, { allowlist, max = MAX_CARDS } = {}) => {
    const facts = asObject(structured);
    const source = String(rawText || '');
    const allow = Array.isArray(allowlist) && allowlist.length > 0 ? new Set(allowlist) : null;

    // Propose candidate cards; each carries one or more possible source_texts. The
    // first that verifies wins; if none verify, the card is dropped.
    const candidates = [];

    for (const role of asArray(facts.work_experience)) {
        const r = asObject(role);
        const where = [r.role, r.company].filter((x) => x && String(x).trim()).join(' at ');
        const when = [r.start_date, r.end_date].filter(Boolean).join('–');
        const dur = Number.isFinite(Number(r.duration_months)) ? `, ${Number(r.duration_months)} mo` : '';
        const claim = [where, when && `(${when}${dur})`].filter(Boolean).join(' ') || 'work experience';
        candidates.push({
            field: 'work_experience',
            claim: compactQuote(claim, 160),
            sources: [r.description, where].filter((s) => s && wordCount(s) >= MIN_QUOTE_WORDS),
        });
    }

    for (const edu of asArray(facts.education)) {
        const e = asObject(edu);
        const claim = [e.degree, e.institution].filter(Boolean).join(', ') || 'education';
        candidates.push({
            field: 'education',
            claim: compactQuote(claim, 120),
            sources: [
                [e.degree, e.institution].filter(Boolean).join(' '),
                e.institution,
                e.degree,
            ].filter((s) => s && wordCount(s) >= MIN_QUOTE_WORDS),
        });
    }

    // Verify each candidate against the ORIGINAL text; keep the first source that traces.
    let dropped = 0;
    const verified = [];
    for (const cand of candidates) {
        const source_text = cand.sources.find((s) => verifyQuote(s, source));
        if (!source_text) {
            dropped += 1;
            continue;
        }
        verified.push({
            field: cand.field,
            claim: cand.claim,
            source_text: compactQuote(source_text, 220),
            confidence: 'high',
        });
    }

    // Rank rubric-relevant fields first, preserving order within a rank.
    const ranked = verified
        .map((card, i) => ({ card, i, relevant: allow ? allow.has(card.field) : true }))
        .sort((a, b) => (Number(b.relevant) - Number(a.relevant)) || (a.i - b.i))
        .map((x) => x.card);

    return { cards: ranked.slice(0, max), dropped };
};

/**
 * The cards the scorer still needs to be shown: those whose source_text is not already in the resume_text it reads.
 *
 * Every card is the first 220 characters of a role description (or a degree line), so on a complete resume_text
 * each one is a second copy of words the model already has, ~280 tokens per call billed as fresh input.
 * A card earns its place only where resume_text does not carry its source: the
 * middle of a long resume was cut (payloadCompactor's elision marker), or compaction rewrote the line. A trailing
 * "..." (compactQuote's truncation) is dropped before the comparison; the comparison is evidenceGate.verifyQuote, so
 * bullet marks, line breaks and punctuation are folded on both sides.
 * The gate still verifies quotes against every card (screeningPipeline gateSources), sent or not.
 *
 * @param {object[]} cards
 * @param {string} resumeText  the compacted text the model is shown
 * @returns {object[]}
 */
const cardsMissingFrom = (cards, resumeText) => {
    const haystack = String(resumeText || '');
    return (Array.isArray(cards) ? cards : []).filter((card) => {
        // verifyQuote is the gate's own test: a boundary-aligned span of the FOLDED text, so the bullet marks, line
        // breaks and punctuation the parser joined its description across do not hide a card that is in resume_text.
        const needle = String((card && card.source_text) || '').replace(/(\.{3}|…)$/, '').trim();
        return !needle || !haystack.trim() || !verifyQuote(needle, haystack);
    });
};

module.exports = { buildEvidenceCards, cardsMissingFrom, MAX_CARDS };
