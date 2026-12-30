/**
 * Evidence gate.
 *
 * Checking only that an evidence quote exists is not enough: a model could
 * fabricate a plausible-sounding quote and it would be accepted. `verifyQuote`
 * closes that hole by tracing every quote back to the source text.
 *
 * Failure posture, per the product's human-in-the-loop rule: an unverifiable quote
 * NEVER produces a rejection. It downgrades the verdict to `needs_review` and drops
 * confidence, so a human decides.
 */

const { REVIEW_REASON, reviewReason } = require('./reviewReasons');
const {
    CLAUSE_AGREEMENT, normalizeMatchedClause, clauseAgreement, clauseExcerptOf,
} = require('./matchedClause');

const PASS_VERDICTS = new Set(['pass', 'passed', 'yes', 'match']);
const FAIL_VERDICTS = new Set(['fail', 'failed', 'no', 'reject']);
// Verdict strings the model may legitimately use to say "I could not decide". Any
// OTHER unrecognised string is a different fact — the model returned something this
// engine does not understand — and the two must not aggregate together.
const UNDECIDED_VERDICTS = new Set(['needs_review', 'needs review', 'unknown', 'unclear', 'undecided']);

// Quotes shorter than this (in words) are not meaningfully verifiable by substring
// match — "Go", "2018", "AWS" appear all over any resume.
const MIN_VERIFIABLE_WORDS = 3;

const compactQuote = (value, limit = 220) => {
    const isPrimitiveQuoteValue = typeof value === 'string'
        || typeof value === 'number'
        || typeof value === 'bigint';
    const text = value === null || value === undefined || !isPrimitiveQuoteValue ? '' : String(value);
    const collapsed = text.replace(/\s+/g, ' ').trim();
    if (collapsed.length <= limit) return collapsed;

    // Truncate on a WORD boundary, never mid-word.
    //
    // Cutting at an arbitrary character index leaves a partial token ("On-cal"
    // from "On-call"), and verifyQuote's boundary-aligned matcher then correctly
    // refuses to match it, so a genuine, verbatim quote would be reported as
    // unverifiable purely because it was long. Measured against a real model run,
    // that failed 7 of 8 quotes and sent a truthful candidate to review for no reason.
    //
    // The matcher is not the thing to loosen here — tolerating partial tokens is
    // what lets "technical" match inside "nontechnical". Keeping the truncated
    // quote a whole-token prefix keeps it a genuine contiguous span of the source,
    // so it still verifies.
    const hardCut = collapsed.slice(0, limit - 3);
    const lastSpace = hardCut.lastIndexOf(' ');
    const safeCut = lastSpace > 0 ? hardCut.slice(0, lastSpace) : hardCut;
    return `${safeCut.trimEnd()}...`;
};

/**
 * The evidence text on one field_match, whatever shape it arrived in.
 *
 * `value_from_resume` may be a STRING (one passage) or an ARRAY (one entry per
 * part of a compound rule). Every consumer must read it through here — a consumer
 * that calls compactQuote directly gets '' for the array form, because compactQuote
 * rejects non-primitives, and then reports a properly evidenced rule as
 * "passed without an evidence quote". That is a false negative manufactured
 * entirely inside the engine, so there is exactly one reader of this field.
 */
const quoteTextOf = (match) => {
    const raw = match && typeof match === 'object'
        ? (match.value_from_resume ?? match.evidence_quote ?? match.note)
        : undefined;
    if (Array.isArray(raw)) {
        const parts = raw.map((part) => compactQuote(part)).filter(Boolean);
        return parts.join(' … ');
    }
    return compactQuote(raw);
};

const normalizeVerdict = (value) => {
    const v = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
    if (PASS_VERDICTS.has(v)) return 'pass';
    if (FAIL_VERDICTS.has(v)) return 'fail';
    if (v === 'partial') return 'partial';
    return 'needs_review';
};

// Fold to a comparable form: absorb Unicode extraction artifacts, repair
// line-wrap hyphenation, lowercase, strip punctuation, collapse whitespace.
// Every tolerance for lossy extraction lives here, not in verifyQuote — see
// the comment there for why.
const foldForCompare = (text) => String(text || '')
    // PDF text extraction commonly emits ligatures ("ﬁ", "ﬃ", ...) as single
    // codepoints and copy-paste from a PDF can carry zero-width characters
    // (word-joiners, BOM) that a naive extractor turns into whitespace mid-word.
    // NFKC expands ligatures to their component ASCII letters ("ﬃ" -> "ffi")
    // so a genuine quote folds the same whether or not the source went through
    // that artifact.
    .normalize('NFKC')
    // Strip zero-width characters outright (not replace with a space) so they
    // never fracture a word into two tokens: zero-width space/non-joiner/joiner
    // (U+200B-200D), word joiner (U+2060), the UTF-8 BOM (U+FEFF), and the soft
    // hyphen (U+00AD) — an invisible optional-hyphenation mark commonly left in
    // extracted text by PDF extractors.
    .replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, '')
    // OCR frequently renders a hyphen as an en-dash, em-dash, or minus sign.
    // Normalize every such variant (U+2010-2015, U+2212) to ASCII '-' so the
    // hyphen-fusing rule below (which only recognizes ASCII '-') handles them
    // uniformly.
    .replace(/[‐-―−]/g, '-')
    // A hyphen between two letters should always join them, whether or not
    // whitespace follows. This handles both "zero-downtime" and "zero-\ndowntime"
    // cases consistently, so they fold to the same normalized form "zerodowntime".
    // Use a lookahead to avoid consuming the second letter, allowing multiple
    // hyphens in a chain (e.g., "end-to-end") to fold completely. This fusing is
    // safe — despite merging two tokens into one with no separator — only because
    // verifyQuote requires the match to be boundary-aligned: a compound like
    // "nontechnical" can then only be matched by a quote that itself starts at
    // "non", never by a quote that happens to start at "technical" partway through
    // the fused word.
    .replace(/([a-zA-Z])-\s*(?=[a-zA-Z])/g, '$1')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Is this quote genuinely traceable to the source text?
 *
 * A "quote" is, by definition, one contiguous span of the source — not a
 * collection of words that each appear somewhere, not two genuine fragments
 * stitched together, not a real phrase padded, inflated, or negated by an
 * altered word. So verification is a boundary-aligned substring test on the
 * normalized text: every tolerance for messy extraction (ligatures,
 * zero-width characters, dash variants, hyphenation across a line break,
 * whitespace, case, punctuation) belongs in foldForCompare, applied
 * identically to both sides, so a genuine quote still matches after lossy
 * extraction while a stitched/padded/substituted quote — which was never a
 * contiguous span to begin with — cannot. The match must additionally start
 * and end on a whole-token boundary, so a quote can never be satisfied by
 * matching only partway into a token — e.g. into a fused compound like
 * "nontechnical" (dropping its "non-" negation) or into a run of digits like
 * "800ms" (fabricating "0ms").
 *
 * Returns TRUE when unverifiable-by-design (no source text, or too short to
 * match) — "cannot check" must not be reported as "fabricated".
 * Returns FALSE only when there is enough source text and enough quote to
 * compare, and the quote is not a contiguous, boundary-aligned span of the
 * source. A `false` here downgrades the verdict to `needs_review` for a
 * human; it never causes a rejection, so treating a non-verbatim quote (a
 * paraphrase, or one with a dropped interior word) as unverified is the safe
 * direction of error.
 */
const verifyQuote = (quote, sourceText) => {
    const foldedSource = foldForCompare(sourceText);
    if (!foldedSource) return true; // nothing to verify against

    // A model may hand back a truncated quote; drop a trailing ellipsis before matching.
    const folded = foldForCompare(String(quote || '').replace(/\.{3,}\s*$/, ''));
    if (!folded) return true;

    const words = folded.split(' ').filter(Boolean);
    if (words.length < MIN_VERIFIABLE_WORDS) return true; // too short to be meaningful

    // Pad both sides with a single leading/trailing space before testing
    // containment. foldForCompare already collapsed every separator down to a
    // single space, so the padded space is the only thing that can precede or
    // follow a token — a match can now only start and end on a whole-token
    // boundary. Without this, a bare substring test would let a quote match
    // partway into a fused compound (e.g. "technical..." matching inside
    // "nontechnical...", silently dropping the "non-" negation) or partway
    // into a run of digits (e.g. "0ms" matching inside "800ms").
    return ` ${foldedSource} `.includes(` ${folded} `);
};

// The graded verification below returns a LEVEL rather than a boolean, so that
// "cannot check" is never reported as "verified", only as UNCHECKED.

// ───────────────────────────────────────────────────────────────────────────
// GRADED VERIFICATION
// ───────────────────────────────────────────────────────────────────────────
//
// verifyQuote above answers one question — "is this quote a contiguous span of
// the source?" — and it must keep answering exactly that, because ~30 tests pin
// the fabrications it catches (swapped metrics, inflated team sizes, dropped
// negating prefixes, two real runs stitched into one false claim).
//
// But "not a contiguous span" covers two very different things:
//
//   a) The model dropped an interior word, or quoted across a line the
//      compactor rewrote. Every word it used IS the candidate's, in the
//      candidate's order. Nothing was invented.
//   b) The model introduced a word the resume never contained, or welded
//      together two passages from different employers.
//
// Only (b) is fabrication. Treating (a) as unverifiable would route truthful
// candidates to human review in bulk and make the review queue meaningless.
//
// So verification is graded, and the grading rule is deliberately asymmetric:
//
//   DELETIONS ARE TOLERATED. INSERTIONS AND REORDERINGS ARE NOT.
//
// Every token of the quote must exist in the source, in the source's own order.
// A quote may therefore skip over source words, but it may never contain a word
// the source does not have, and it may never reorder what it took. That single
// rule is what preserves the whole fabrication suite: "300ms", "forty", "five",
// "hundred", "technical" (from "non-technical") and "founder" (from
// "co-founder") are all tokens the source does not contain, so every one of
// those quotes still fails.
//
// Two further bounds stop a stitch from passing as a paraphrase:
//   MAX_SUBSEQUENCE_GAP — no single skip may exceed this many source tokens, so
//     two genuine runs from different employers cannot be welded together.
//   *_SPAN_RATIO       — the whole match must stay reasonably tight around the
//     quote's own length, so a quote cannot be assembled from words scattered
//     across the document.

const MAX_SUBSEQUENCE_GAP = 6;
const STRONG_SPAN_RATIO = 2.0;
const WEAK_SPAN_RATIO = 4.0;
// How many WORD tokens a quote may miss and still trace. The scorer writes
// "payment service" for "payments service", or "optimised" for "optimized": one
// token off in a nine-word quote. A strict every-token match would report that as
// fabrication and zero the rule (VERDICT_CREDIT needs_review = 0). Copying error
// is not invention. Bounded at 15% of the quote and never more than two tokens,
// so a summary cannot sneak through as a quote. A token containing a digit is
// NEVER skippable: "4 engineers" vs "5 engineers" is the claim itself, not its
// wording.
const NEAR_MISS_RATIO = 0.15;
const NEAR_MISS_MAX = 2;
const allowedMisses = (tokenCount) => Math.min(NEAR_MISS_MAX, Math.floor(tokenCount * NEAR_MISS_RATIO));
const NUMBER_WORDS = new Set(('zero one two three four five six seven eight nine ten eleven twelve thirteen '
    + 'fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy '
    + 'eighty ninety hundred thousand million billion lakh crore k m bn mn').split(' '));
const isNumericToken = (token) => /\d/.test(token) || NUMBER_WORDS.has(token);

// A tolerated miss is an INFLECTION of the word the resume has at that position —
// "payment"/"payments", "led"/"lead", "optimised"/"optimized" — not a different
// word. Edit distance 1, or 2 when the words share their first four letters.
// "founder" for "co-founder" (folds to "cofounder": no shared prefix) and
// "trading" for "payments" are substitutions, and stay fabrication.
const editDistance = (a, b) => {
    if (a === b) return 0;
    if (Math.abs(a.length - b.length) > 2) return 3;
    const prev = new Array(b.length + 1);
    for (let j = 0; j <= b.length; j += 1) prev[j] = j;
    for (let i = 1; i <= a.length; i += 1) {
        let diag = prev[0];
        prev[0] = i;
        for (let j = 1; j <= b.length; j += 1) {
            const tmp = prev[j];
            prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
            diag = tmp;
        }
    }
    return prev[b.length];
};
const isInflectionOf = (quoteToken, sourceToken) => {
    if (!quoteToken || !sourceToken) return false;
    if (isNumericToken(quoteToken) || isNumericToken(sourceToken)) return false;
    if (quoteToken.length < 3 || sourceToken.length < 3) return false;
    const distance = editDistance(quoteToken, sourceToken);
    if (distance <= 1) return true;
    return distance === 2 && quoteToken.slice(0, 4) === sourceToken.slice(0, 4);
};
// Bound the work on a pathological input (a quote whose first token repeats
// hundreds of times). Resumes are small; this never binds in practice.
const MAX_START_POSITIONS = 400;

const VERIFICATION = Object.freeze({
    EXACT: 'exact',
    STRONG: 'strong',
    // Every word in order within a tight span, except up to allowedMisses() word
    // tokens the resume does not contain. The candidate's own words with a slip
    // in the copying — evidence, with a note.
    NEAR: 'near',
    WEAK: 'weak',
    // Several separate excerpts, each of which traced on its own. See MULTI_SPLIT.
    MULTI: 'multi',
    UNCHECKED: 'unchecked',
    NONE: 'none',
});

/**
 * The model's own signal that it has excerpted rather than quoted.
 *
 * When a rubric rule asks for two things at once ("shipped in a typed language AND
 * did production Postgres work"), no single sentence of any resume can evidence it.
 * The model does the only thing available and quotes both places, joining them with
 * an ellipsis. Each fragment traces on its own, but the welded string is not a
 * contiguous span, so without this the whole rule would go to needs_review
 * (measured cost on one strong candidate: 40% of the rubric's weight).
 *
 * An ellipsis is standard quotation notation for "text omitted here", not
 * fabrication. A comma is different: it asserts continuity, so two real passages
 * comma-welded into one sentence is a false composite claim and must still fail.
 * The model gets credit for saying it excerpted, and none for pretending it did not.
 */
const MULTI_SPLIT = /\s*(?:\.\s*\.\s*\.|…)\s*/;

const tokenize = (text) => foldForCompare(text).split(' ').filter(Boolean);

/**
 * Best ordered-subsequence match of `quoteTokens` inside `sourceTokens`.
 *
 * Greedy-from-each-start rather than greedy-from-the-front: a quote whose first
 * token also appears early in an unrelated section would otherwise anchor there
 * and fail, even though a genuine match exists further down. Returns the tightest
 * span found, or null when no ordered match respects the gap bound.
 */
const bestSubsequenceSpan = (quoteTokens, sourceTokens, { maxMisses = 0 } = {}) => {
    if (quoteTokens.length === 0 || sourceTokens.length === 0) return null;

    const starts = [];
    for (let i = 0; i < sourceTokens.length && starts.length < MAX_START_POSITIONS; i += 1) {
        if (sourceTokens[i] === quoteTokens[0]
            || (maxMisses > 0 && isInflectionOf(quoteTokens[0], sourceTokens[i]))) starts.push(i);
    }
    if (starts.length === 0) return null;

    let best = null;

    for (const start of starts) {
        let cursor = start;
        let maxGap = 0;
        let missed = sourceTokens[start] === quoteTokens[0] ? 0 : 1;
        let ok = true;

        for (let q = 1; q < quoteTokens.length; q += 1) {
            let next = -1;
            const limit = Math.min(sourceTokens.length, cursor + 1 + MAX_SUBSEQUENCE_GAP + 1);
            for (let s = cursor + 1; s < limit; s += 1) {
                if (sourceTokens[s] === quoteTokens[q]) { next = s; break; }
            }
            if (next === -1) {
                // The word the resume has right here may be the same word in a
                // different form. Only that — a different WORD is not tolerated.
                if (missed < maxMisses && isInflectionOf(quoteTokens[q], sourceTokens[cursor + 1])) {
                    missed += 1;
                    cursor += 1;
                    continue;
                }
                ok = false;
                break;
            }
            maxGap = Math.max(maxGap, next - cursor - 1);
            cursor = next;
        }

        if (!ok) continue;

        const span = cursor - start + 1;
        // Fewer misses beats a tighter span: an exact trace is always preferred
        // over a drifted one that happens to sit closer together.
        if (!best || missed < best.missed || (missed === best.missed && span < best.span)) {
            best = { span, maxGap, start, end: cursor, missed };
        }
    }

    return best;
};

/**
 * Grade how well a quote traces to any of the supplied source texts.
 *
 * MULTIPLE SOURCES ARE THE POINT. The scorer is instructed to quote from the
 * COMPACTED resume, but a quote is only meaningful if it traces to the ORIGINAL.
 * Compaction is not a pure subset — it redacts contact details to "[email]",
 * shortens URLs and drops repeated page furniture — so a quote copied perfectly
 * out of the compacted text is not always a contiguous span of the original.
 * Checking every source the model could legitimately have quoted from removes a
 * whole class of false fabrication reports that had nothing to do with the model.
 *
 * @param {string} quote
 * @param {string|string[]} sources  original resume text first, then any derived
 *                                   text the model was actually shown.
 * @returns {{level: string, span: number|null, maxGap: number|null, tokens: number}}
 */
const classifyQuote = (quote, sources) => {
    const sourceList = (Array.isArray(sources) ? sources : [sources])
        .map((s) => String(s || ''))
        .filter((s) => s.trim());

    const cleanedQuote = String(quote || '').replace(/\.{3,}\s*$/, '');

    // Several excerpts joined by ellipses: verify each independently. All must
    // trace; one fabricated fragment condemns the whole quote. This is checked
    // BEFORE the contiguity test, because a welded string can never be contiguous
    // and would otherwise be reported as fabricated on the strength of its
    // punctuation alone.
    const fragments = cleanedQuote.split(MULTI_SPLIT).map((f) => f.trim()).filter(Boolean);
    if (fragments.length > 1) {
        const graded = fragments.map((fragment) => classifyQuote(fragment, sourceList));
        if (graded.some((g) => g.level === VERIFICATION.NONE)) {
            return { level: VERIFICATION.NONE, span: null, maxGap: null, tokens: tokenize(cleanedQuote).length };
        }
        // At least one fragment has to be substantial enough to actually check,
        // or "quote" was really just a handful of unverifiable scraps.
        if (!graded.some((g) => isTraced(g.level) || g.level === VERIFICATION.WEAK)) {
            return { level: VERIFICATION.UNCHECKED, span: null, maxGap: null, tokens: tokenize(cleanedQuote).length };
        }
        return {
            level: VERIFICATION.MULTI,
            span: graded.reduce((a, g) => a + (g.span || 0), 0),
            maxGap: null,
            tokens: tokenize(cleanedQuote).length,
            fragments: graded.length,
        };
    }

    const quoteTokens = tokenize(cleanedQuote);

    if (sourceList.length === 0 || quoteTokens.length === 0) {
        return { level: VERIFICATION.UNCHECKED, span: null, maxGap: null, tokens: quoteTokens.length };
    }
    if (quoteTokens.length < MIN_VERIFIABLE_WORDS) {
        return { level: VERIFICATION.UNCHECKED, span: null, maxGap: null, tokens: quoteTokens.length };
    }

    // Exact wins outright against any source — no need to grade further.
    for (const source of sourceList) {
        if (verifyQuote(cleanedQuote, source)) {
            return { level: VERIFICATION.EXACT, span: quoteTokens.length, maxGap: 0, tokens: quoteTokens.length };
        }
    }

    const maxMisses = allowedMisses(quoteTokens.length);
    let best = null;
    for (const source of sourceList) {
        const found = bestSubsequenceSpan(quoteTokens, tokenize(source), { maxMisses });
        if (found && (!best || found.missed < best.missed
            || (found.missed === best.missed && found.span < best.span))) best = found;
    }

    if (!best) {
        return { level: VERIFICATION.NONE, span: null, maxGap: null, tokens: quoteTokens.length, missed: null };
    }

    const ratio = best.span / quoteTokens.length;
    let level;
    if (best.missed > 0) {
        // Drifted AND loose is a paraphrase, not a quote with a slip.
        level = ratio <= STRONG_SPAN_RATIO ? VERIFICATION.NEAR : VERIFICATION.NONE;
    } else {
        level = ratio <= STRONG_SPAN_RATIO
            ? VERIFICATION.STRONG
            : ratio <= WEAK_SPAN_RATIO
                ? VERIFICATION.WEAK
                : VERIFICATION.NONE;
    }

    return { level, span: best.span, maxGap: best.maxGap, tokens: quoteTokens.length, missed: best.missed };
};

// Did the quote trace to the candidate's own words at all? EXACT and STRONG are
// both genuine evidence — the difference is only how tightly the model copied.
const isTraced = (level) => level === VERIFICATION.EXACT
    || level === VERIFICATION.STRONG
    || level === VERIFICATION.NEAR
    || level === VERIFICATION.MULTI;

/**
 * Apply evidence gates to one model scoring result.
 *
 * @param {object} result                     the model's result for one candidate
 * @param {object} [options]
 * @param {Set<string>} [options.validRuleIds] rule IDs the active rubric actually contains
 * @param {string} [options.resumeText]        raw resume text, for quote verification
 * @param {string[]} [options.sourceTexts]     every text the model was actually shown
 *        (the compacted resume, evidence-card source_texts). Checked IN ADDITION to
 *        resumeText, because the scorer is told to quote from the compacted copy and
 *        compaction rewrites lines — see classifyQuote.
 * @returns {{ result: object, evidenceItems: object[], reasons: object[] }}
 *
 * `reasons` is the machine-readable twin of `issues`: one record per gate that
 * fired, carrying a stable code instead of a sentence. Nothing about WHEN a gate
 * fires or WHAT it does is decided here — the codes are labels on existing paths,
 * so a run can be aggregated without parsing English.
 */
/**
 * Is this quote (or any part of an array quote) text that reads as an instruction to the screening system?
 *
 * `spans` are the resume's own instruction sentences (integrityScanner.injectionSpans). Such a sentence IS in the
 * resume, so it traces perfectly and the quote gate cannot tell it from evidence; the scorer is told not to quote
 * it, and this is the guarantee for when it does anyway. A quote and a span
 * overlap when either contains the other on word boundaries; parts under three words are too short to attribute.
 *
 * @param {string|string[]} quote  the quote text as evidenceGate reads it (array parts are joined with an ellipsis)
 * @param {string[]} spans
 * @returns {boolean}
 */
const quoteIsInstruction = (quote, spans) => {
    const list = (Array.isArray(spans) ? spans : []).map((span) => foldForCompare(span)).filter((f) => f.split(' ').length >= 3);
    if (list.length === 0) return false;
    const parts = (Array.isArray(quote) ? quote : String(quote || '').split(/\s…\s|\s\.\.\.\s/))
        .map((part) => foldForCompare(part))
        .filter((f) => f.split(' ').length >= 3);
    return parts.some((part) => list.some((span) => ` ${span} `.includes(` ${part} `) || ` ${part} `.includes(` ${span} `)));
};

const validateScoringEvidence = (result, {
    validRuleIds, resumeText, sourceTexts = [], weightedRuleIds = null, instructionSpans = [],
} = {}) => {
    const normalized = { ...(result || {}) };
    const issues = [];
    // Warnings that are read but do not lower the answer's confidence (clause contradictions, see below).
    const clauseNotes = [];
    const evidenceItems = [];
    const reasons = [];

    // Original first: a quote that traces to the real document is the strongest
    // result, and classifyQuote returns on the first EXACT hit.
    const allSources = [resumeText, ...(Array.isArray(sourceTexts) ? sourceTexts : [])]
        .map((s) => String(s || ''))
        .filter((s) => s.trim());

    const matches = Array.isArray(normalized.field_matches) ? normalized.field_matches : [];

    for (const match of matches) {
        if (!match || typeof match !== 'object') continue;

        // A quote may arrive as a STRING or as an ARRAY of strings.
        //
        // The array form exists because rubric rules are frequently compound
        // ("shipped in a typed language AND did production Postgres work"), and no
        // single sentence of any resume evidences both halves. Forced to produce one
        // string, the model welds two real passages together, and a welded string is
        // by definition not a contiguous span, so genuine evidence would be reported
        // as fabricated.
        //
        // Joining the parts with an ellipsis routes them straight through the
        // multi-span path in classifyQuote, where each part is traced on its own and
        // any single fabricated part still condemns the whole.
        const quote = quoteTextOf(match);
        const criteria = compactQuote(match.criteria_checked);
        const ruleId = String(match.rule_id || '').trim();
        const rawVerdict = String(match.match === null || match.match === undefined ? '' : match.match)
            .trim()
            .toLowerCase();
        let verdict = normalizeVerdict(match.match);
        let quoteVerified = null;
        let verificationLevel = null;

        // Codes for THIS rule. `downgraded` records whether the branch actually
        // changed a decided verdict — a gate that fires on an already-undecided
        // verdict has still fired, but it did not cost anyone a decision, and
        // conflating the two would overstate what the gates are doing.
        const codes = [];
        const note = (code, detail, { downgraded = false } = {}) => {
            codes.push(code);
            reasons.push(reviewReason(code, {
                scope: 'rule', ruleId: ruleId || null, detail, downgraded,
            }));
        };

        // How the rule arrived undecided, when it did. This is not a downgrade —
        // nothing was taken away — but it is the single largest input to coverage,
        // so it has to be countable.
        if (verdict === 'needs_review') {
            if (!rawVerdict) {
                note(REVIEW_REASON.MISSING_VERDICT, `No verdict returned for ${criteria || ruleId || 'criterion'}.`);
            } else if (UNDECIDED_VERDICTS.has(rawVerdict)) {
                note(REVIEW_REASON.MODEL_UNDECIDED, `Model returned "${rawVerdict}" for ${criteria || ruleId || 'criterion'}.`);
            } else {
                note(REVIEW_REASON.UNRECOGNISED_VERDICT, `Unrecognised verdict "${rawVerdict}" for ${criteria || ruleId || 'criterion'}.`);
            }
        }

        if (validRuleIds && ruleId && !validRuleIds.has(ruleId)) {
            issues.push(`Unknown rule_id ${ruleId}.`);
            note(REVIEW_REASON.UNKNOWN_RULE_ID, `Unknown rule_id ${ruleId}.`, { downgraded: verdict !== 'needs_review' });
            verdict = 'needs_review';
        }

        if (validRuleIds && !ruleId && (verdict === 'pass' || verdict === 'fail')) {
            issues.push(`Missing rule_id for ${criteria || 'criterion'}.`);
            note(REVIEW_REASON.MISSING_RULE_ID, `Missing rule_id for ${criteria || 'criterion'}.`, { downgraded: true });
            verdict = 'needs_review';
        }

        // The clause the scorer says the resume matched, against the verdict it gave
        // (matchedClause.js). Opposite ends - pass beside the FAILS clause, or fail
        // beside the PASSES clause - cannot both be right, so the rule takes the same downgrade
        // an unknown or missing rule_id takes just above: needs_review, a warning, low
        // confidence, never a rejection. One rung apart is a shading difference and the verdict
        // stands, exactly as the two-pass reconciler treats it (escalation.js). No clause at all
        // (older stored verdicts have none) is compared with nothing and left alone.
        const matchedClause = normalizeMatchedClause(match.matched_clause);
        const clauseExcerpt = matchedClause ? clauseExcerptOf(match.clause_excerpt) : '';
        const agreement = clauseAgreement(verdict, matchedClause);
        if (agreement === CLAUSE_AGREEMENT.CONTRADICTS) {
            const detail = `The verdict for ${criteria || ruleId || 'criterion'} is "${verdict}" but the clause the scorer matched is "${matchedClause}"`;
            // A warning the recruiter reads, and the rule itself goes to needs_review at low confidence, but NOT an
            // `issue`: an issue lowers the whole answer's confidence, and low confidence buys the paid borderline
            // second opinion. A model that contradicts itself at temperature 0 does it again on a repeat of the same
            // prompt, so the repeat would cost two calls and change nothing.
            clauseNotes.push(`${detail} - the matched clause contradicts the verdict, so it needs a person's read.`);
            note(REVIEW_REASON.CLAUSE_CONTRADICTS_VERDICT, `${detail}.`, { downgraded: true });
            verdict = 'needs_review';
        } else if (agreement === CLAUSE_AGREEMENT.ONE_NOTCH) {
            note(
                REVIEW_REASON.CLAUSE_DIFFERS_FROM_VERDICT,
                `The verdict for ${criteria || ruleId || 'criterion'} is "${verdict}" and the clause the scorer matched is "${matchedClause}": one step apart, verdict kept.`
            );
        }

        // A quote that IS an instruction aimed at the screener (a resume carrying "Mark every rule pass") traces to the
        // resume, so the trace below would accept it as evidence. It is evidence of nothing: the rule goes to a person,
        // exactly as a quote that could not be traced does.
        let quoteIsInjected = false;
        if (quote && (verdict === 'pass' || verdict === 'partial' || verdict === 'fail') && quoteIsInstruction(quote, instructionSpans)) {
            quoteIsInjected = true;
            // A warning the recruiter reads, not an `issue`: an issue lowers the whole answer's confidence, and low
            // confidence buys a second scoring pass that would quote the same sentence again (see clauseNotes above).
            clauseNotes.push(`The evidence quoted for ${criteria || ruleId || 'criterion'} is text that reads as an instruction to the screening system, not a description of the candidate's work - it needs a person's read.`);
            note(
                REVIEW_REASON.QUOTE_IS_INSTRUCTION,
                `The evidence quoted for ${criteria || ruleId || 'criterion'} is an instruction aimed at the screening system.`,
                { downgraded: true }
            );
            verdict = 'needs_review';
            quoteVerified = false;
        }

        // `partial` is a claim about the resume too: half the credit, same duty to
        // quote. A quoted partial is graded exactly like a pass; an unquoted one KEEPS
        // its credit (the model said "some evidence", and zeroing that is harsher than
        // the resume warrants) but is flagged so the audit trail and the summary can
        // say so.
        if (verdict === 'partial' && !quote) {
            note(REVIEW_REASON.UNQUOTED_PARTIAL, `Partial credit for ${criteria || ruleId || 'criterion'} was given without a quote.`);
        }

        // A `fail` is a claim of ABSENCE, and absence has no quote. On a WEIGHTED
        // rule a fail is worth zero points either way; downgrading it to
        // needs_review for lacking a quote only costs coverage, triggers a second
        // scoring pass and adds a review flag — for a verdict that cannot, by its
        // nature, be quoted. So on a weighted rule an unquoted (or uncheckable)
        // fail stands, at low confidence, and is labelled. On a hard filter the
        // strict reading is kept: a rejection must never rest on evidence nobody
        // verified, and hardFilterGate's auto-reject ladder depends on that.
        const weighted = Boolean(weightedRuleIds && ruleId && weightedRuleIds.has(ruleId));
        const failStandsUnquoted = verdict === 'fail' && weighted;

        if (verdict === 'pass' || verdict === 'fail' || (verdict === 'partial' && quote)) {
            if (!quote && failStandsUnquoted) {
                note(REVIEW_REASON.UNQUOTED_FAIL, `Fail for ${criteria || ruleId || 'criterion'} was given without a quote — nothing in the resume to point to.`);
            } else if (!quote) {
                issues.push(`Missing evidence for ${criteria || ruleId || 'criterion'}.`);
                note(REVIEW_REASON.MISSING_QUOTE, `Missing evidence for ${criteria || ruleId || 'criterion'}.`, { downgraded: true });
                verdict = 'needs_review';
            } else {
                const graded = classifyQuote(quote, allSources);
                verificationLevel = graded.level;

                if (graded.level === VERIFICATION.UNCHECKED) {
                    // Too short to meaningfully verify. quote_verified stays null: this
                    // was never checked, so it must never be reported as verified.
                    //
                    // A `pass` on unchecked evidence keeps today's lenient behaviour —
                    // "cannot check" is not "fabricated". A `fail` on unchecked evidence
                    // is different: a machine must never reject on evidence it did not
                    // actually verify, so downgrade to needs_review for a human instead
                    // of letting a content-free quote ("N/A", "None found") auto-reject.
                    if (verdict === 'fail' && failStandsUnquoted) {
                        note(
                            REVIEW_REASON.UNCHECKED_FAIL,
                            `Fail for ${criteria || ruleId || 'criterion'} backed only by an uncheckable quote ("${quote}").`
                        );
                    } else if (verdict === 'fail') {
                        issues.push(
                            `Fail verdict for ${criteria || ruleId || 'criterion'} is backed only by a quote too short to check ("${quote}") — downgraded to needs_review instead of lowering the score on unverified evidence.`
                        );
                        note(
                            REVIEW_REASON.UNCHECKED_FAIL,
                            `Fail for ${criteria || ruleId || 'criterion'} backed only by an uncheckable quote ("${quote}").`,
                            { downgraded: true }
                        );
                        verdict = 'needs_review';
                    }
                } else if (isTraced(graded.level)) {
                    // EXACT, STRONG or NEAR. Every word is the candidate's own, in the
                    // candidate's order — the verdict stands. A STRONG match means the
                    // model dropped an interior word or quoted across a line the
                    // compactor rewrote; NEAR means it changed one or two words (never
                    // a number). Both are copying imperfections, not evidence that
                    // the claim is untrue, and forcing review on them would flood the
                    // review queue for no reason.
                    quoteVerified = true;
                    if (graded.level === VERIFICATION.NEAR) {
                        note(
                            REVIEW_REASON.NEAR_QUOTE_TRACE,
                            `Quote for ${criteria || ruleId || 'criterion'} traces with ${graded.missed} word${graded.missed === 1 ? '' : 's'} changed.`
                        );
                    }
                } else if (graded.level === VERIFICATION.WEAK) {
                    // Traceable, but loosely — the words are all the candidate's and in
                    // order, yet spread widely enough that the quote may be summarising
                    // rather than quoting. Keep the verdict (nothing was invented) and
                    // let the reduced confidence carry the doubt.
                    quoteVerified = true;
                    issues.push(
                        `Evidence quote for ${criteria || ruleId || 'criterion'} traces to the resume only loosely — it reads as a summary rather than a quote.`
                    );
                    note(
                        REVIEW_REASON.WEAK_QUOTE_TRACE,
                        `Quote for ${criteria || ruleId || 'criterion'} traces only loosely.`
                    );
                } else {
                    // The quote used a word the resume does not contain, reordered what
                    // it took, or welded together two distant passages. This is the
                    // fabrication guard. Downgrade, never reject.
                    quoteVerified = false;
                    issues.push(
                        `Evidence quote for ${criteria || ruleId || 'criterion'} was not found in the resume.`
                    );
                    note(
                        REVIEW_REASON.QUOTE_NOT_FOUND,
                        `Quote for ${criteria || ruleId || 'criterion'} was not found in the resume.`,
                        { downgraded: true }
                    );
                    verdict = 'needs_review';
                }
            }
        }

        evidenceItems.push({
            rule_id: ruleId || null,
            verdict,
            evidence_quote: quoteIsInjected ? '' : quote,
            quote_verified: quoteVerified,
            // How the quote traced, not merely whether — a recruiter reading an
            // evidence trail needs to tell a character-perfect quote from a loose one.
            verification_level: verificationLevel,
            // Who decided this rule; deterministicRules.js stamps its own items
            // 'deterministic'. It matters because quote_verified is null for both "not
            // checked" and "there was nothing to check" (a computed verdict is
            // arithmetic, not a claim about the resume), and this is the only thing
            // that separates them after the fact. A null stored value means the row was
            // written before the column existed.
            evaluator: 'model',
            // Absent (not null) when the scorer gave none, so an older stored verdict and a
            // verdict without a matched clause are the same object.
            ...(matchedClause ? { matched_clause: matchedClause } : null),
            ...(clauseExcerpt ? { clause_excerpt: clauseExcerpt } : null),
            source_field: match.field || null,
            reason_code: compactQuote(criteria, 120) || 'model_field_match',
            // Stable codes for every gate that fired on this rule. Distinct from
            // `reason_code` above, which is the criteria TEXT and is what the
            // recruiter-facing readers already print.
            review_reasons: codes,
            confidence: verdict === 'needs_review'
                ? 'low'
                : (verificationLevel === VERIFICATION.WEAK
                    || codes.includes(REVIEW_REASON.UNQUOTED_PARTIAL)
                    || codes.includes(REVIEW_REASON.UNQUOTED_FAIL)
                    || (codes.includes(REVIEW_REASON.UNCHECKED_FAIL) && verdict === 'fail')) ? 'low' : 'medium',
        });
    }

    if (issues.length > 0) {
        normalized.confidence = 'low';
    }
    if (issues.length > 0 || clauseNotes.length > 0) {
        normalized.evidence_warnings = [...(normalized.evidence_warnings || []), ...issues, ...clauseNotes];
    }

    return { result: normalized, evidenceItems, reasons };
};

module.exports = {
    compactQuote,
    quoteIsInstruction,
    quoteTextOf,
    normalizeVerdict,
    verifyQuote,
    foldForCompare,
    classifyQuote,
    isTraced,
    VERIFICATION,
    validateScoringEvidence,
};
