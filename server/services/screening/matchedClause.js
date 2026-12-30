/**
 * The matched clause: which of a rule's own clauses the scorer says the resume matched.
 *
 * A check is written as "<what passes>. FAILS if: <edge case>". A bare verdict does not tie
 * back to the words of the rule, so a "pass" could sit beside evidence that hits the rule's
 * own FAILS-if pattern and nobody could tell. Each per-rule answer therefore also names the
 * clause it matched - pass, partial or fails - and quotes a short excerpt of that clause.
 * The evidence gate compares the two: a verdict and a clause on opposite ends contradict each
 * other, and the gate sends that rule to a person instead of scoring it.
 *
 * This file is only vocabulary and comparison. The clause never enters the score's
 * arithmetic (scoreModel.js records it beside the verdict), and a verdict without one, as in
 * older stored scores, is left alone everywhere.
 *
 * Pure. Never throws.
 */

'use strict';

const MATCHED_CLAUSES = Object.freeze(['pass', 'partial', 'fails']);

// The model's own words to the three clauses. Deliberately closed: anything else reads as
// "no clause given" and is left alone.
const CLAUSE_BY_WORD = Object.freeze({
    pass: 'pass',
    passes: 'pass',
    passed: 'pass',
    met: 'pass',
    partial: 'partial',
    partly: 'partial',
    partially: 'partial',
    'partly met': 'partial',
    'partially met': 'partial',
    fails: 'fails',
    fail: 'fails',
    failed: 'fails',
    'fails if': 'fails',
    not_met: 'fails',
    'not met': 'fails',
});

/** The model's value as 'pass' | 'partial' | 'fails', or null when it gave none we understand. */
const normalizeMatchedClause = (value) => {
    if (typeof value !== 'string') return null;
    const word = value.trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(CLAUSE_BY_WORD, word) ? CLAUSE_BY_WORD[word] : null;
};

// Rungs on fail < partial < pass, for a normalised verdict and for a clause alike.
const RUNG_OF_VERDICT = Object.freeze({ fail: 0, partial: 1, pass: 2 });
const RUNG_OF_CLAUSE = Object.freeze({ fails: 0, partial: 1, pass: 2 });

const CLAUSE_AGREEMENT = Object.freeze({
    /** Same rung. */
    AGREES: 'agrees',
    /** One rung apart: a shading difference. The verdict stands. */
    ONE_NOTCH: 'one_notch',
    /** Opposite ends. The gate will not score the rule. */
    CONTRADICTS: 'contradicts',
    /** No clause, or no decided verdict, so nothing to compare. */
    NONE: 'none',
});

/**
 * How a decided verdict (pass | partial | fail, as evidenceGate.normalizeVerdict returns them)
 * sits against a matched clause. An undecided verdict (needs_review) has nothing to contradict.
 */
const clauseAgreement = (verdict, clause) => {
    const c = normalizeMatchedClause(clause);
    const v = String(verdict === null || verdict === undefined ? '' : verdict).trim().toLowerCase();
    if (c === null || !Object.prototype.hasOwnProperty.call(RUNG_OF_VERDICT, v)) return CLAUSE_AGREEMENT.NONE;
    const gap = Math.abs(RUNG_OF_VERDICT[v] - RUNG_OF_CLAUSE[c]);
    if (gap === 0) return CLAUSE_AGREEMENT.AGREES;
    return gap === 1 ? CLAUSE_AGREEMENT.ONE_NOTCH : CLAUSE_AGREEMENT.CONTRADICTS;
};

const EXCERPT_LIMIT = 160;

/**
 * The clause excerpt as one short line. Truncated on a word boundary, like every other
 * quoted text in the gate; anything that is not a plain string is no excerpt.
 */
const clauseExcerptOf = (value) => {
    if (typeof value !== 'string') return '';
    const text = value.replace(/\s+/g, ' ').trim();
    if (text.length <= EXCERPT_LIMIT) return text;
    const hardCut = text.slice(0, EXCERPT_LIMIT - 3);
    const lastSpace = hardCut.lastIndexOf(' ');
    return `${(lastSpace > 0 ? hardCut.slice(0, lastSpace) : hardCut).trimEnd()}...`;
};

module.exports = {
    MATCHED_CLAUSES, CLAUSE_AGREEMENT, normalizeMatchedClause, clauseAgreement, clauseExcerptOf,
};
