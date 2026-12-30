'use strict';

/**
 * Corrects the wording of a stored score when it is read. The stored row, its verdicts and its marks
 * are not touched, and nothing here reaches a model.
 *
 * Two things in a stored card can mislead a recruiter:
 *   - a requirement the resume does not show is named by the job-description line it was matched to. When that
 *     line is about something else ("4+ years building ..." for a rule on distributed systems), the card
 *     contradicts itself, so the rule's own label is shown instead;
 *   - calculated evidence names the resume section by its field name, "work_experience".
 */

const asArray = (v) => (Array.isArray(v) ? v : []);

const FIELD_NAME = /\bwork_experience\b/g;
// Words that say nothing about WHAT is required, so sharing one does not make two texts about the same thing.
const EMPTY_WORDS = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'from', 'in', 'is', 'no', 'not', 'of', 'on', 'or', 'our', 'that', 'the', 'their', 'to', 'with', 'work', 'worked', 'working', 'experience']);

const wordsOf = (text) => (String(text || '').toLowerCase().match(/[a-z0-9+#]+/g) || []).filter((w) => !EMPTY_WORDS.has(w));
const sameWord = (a, b) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));
const isAbout = (phrase, label) => {
    const words = wordsOf(phrase);
    return wordsOf(label).some((w) => words.some((p) => sameWord(w, p)));
};

const mapStrings = (value, fn) => {
    if (typeof value === 'string') return fn(value);
    if (Array.isArray(value)) return value.map((v) => mapStrings(v, fn));
    if (value && Object.getPrototypeOf(value) === Object.prototype) {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, fn)]));
    }
    return value;
};

/** A function that corrects any text or object stored with this score. */
function wordingOf(score) {
    const row = score || {};
    const labels = new Map(asArray(row.summaryJson && row.summaryJson.contributions).filter((c) => c && c.ruleId).map((c) => [c.ruleId, c.label]));
    const renamed = asArray(row.scoreMetricsJson && row.scoreMetricsJson.failed_stated_must_haves)
        .map((m) => ({ phrase: String((m && m.phrase) || '').replace(/[.;\s]+$/, ''), label: String(labels.get(m && m.rule_id) || '').trim() }))
        .filter(({ phrase, label }) => phrase && label && !isAbout(phrase, label));
    const correct = (text) => renamed.reduce((t, { phrase, label }) => t.split(phrase).join(label), text.replace(FIELD_NAME, 'work experience'));
    return (value) => mapStrings(value, correct);
}

/** The score row with its printed parts corrected; every number and verdict is the stored one. */
function withPlainWording(score) {
    if (!score) return score;
    const plain = wordingOf(score);
    const metrics = score.scoreMetricsJson;
    return {
        ...score,
        ...(score.summaryJson ? { summaryJson: plain(score.summaryJson) } : {}),
        ...(metrics && metrics.failed_stated_must_haves
            ? { scoreMetricsJson: { ...metrics, failed_stated_must_haves: plain(metrics.failed_stated_must_haves) } }
            : {}),
    };
}

module.exports = { withPlainWording, wordingOf };
