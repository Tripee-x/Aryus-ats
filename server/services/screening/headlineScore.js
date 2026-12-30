'use strict';

/**
 * The headline score, defined once.
 *
 * What a recruiter reads as "this candidate's score" is the raw P0 score, the
 * band it earned (scoreModel.js's classification: P0 / Baseline / Reject) and
 * the threshold this rubric judged it against — never `overallScore`, which is
 * scoreModel.js's bandedOverall: the P0 score squeezed into 30-100 with a floor
 * at 30. `p0_threshold` comes from the scoreMetricsJson thresholds block
 * screeningRunner.js persists with every score.
 *
 * A missed hard requirement is not a band and not a different number: scoreModel
 * scores the candidate normally, the requirement's own rule loses its marks, and
 * p0Score is the ordinary rubric score less any red-flag penalty. Older stored rows
 * may instead carry round(realised x 29 / 100) in a 0-29 "low band".
 *
 * Every serializer that hands a headline to a screen (the stored atsBreakdown,
 * the review queue, the bulk-upload rows) reads it through here, so no two
 * screens can hold two meanings of "band" or "threshold".
 */

/**
 * The words a recruiter reads for each band (docs/ATS_SCORING_STRATEGY.md).
 *
 * `band` stays the stored enum (P0 / Baseline / Reject) because filters, the
 * RANK ordering and every old row read it; it is a code, not a label, and it is
 * never meant to be printed. `bandLabel` is what a screen prints. The ATS
 * recommends and a person decides, so no screen may say "Reject". "Low match" is the
 * label of the legacy stored 'Reject' band, which the engine no longer produces (a
 * candidate who missed a hard requirement is banded by score like anyone else, with
 * the miss named beside the score), and also of a Baseline row far below the bar
 * (LOW_MATCH_FRACTION, bandLabelOf below).
 * "P0" is a rubric tier, never an outcome.
 */
const BAND_LABELS = Object.freeze({
    P0: 'Strong match',
    Baseline: 'Partial match',
    Reject: 'Low match',
});

/**
 * Where "Partial match" ends and "Low match" begins, as a fraction of the rubric's strong-match
 * bar. A Baseline row scoring 0 / 100 beside a bar of 72 must not read "Partial match". Below
 * 0.4 x the bar (72 -> below 28.8) the row reads "Low match", the word the legacy band already
 * uses, so no new vocabulary is introduced. The client mirror (atsDisplay.js LOW_MATCH_FRACTION)
 * carries the same number and bandLabels.test.js fails if the two drift.
 */
const LOW_MATCH_FRACTION = 0.4;

const finiteNumber = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * The words for a band. `p0Score` and `p0Threshold` are optional: with both, a Baseline row
 * below LOW_MATCH_FRACTION x the bar reads "Low match"; without either (an old caller, a row
 * with no stored bar) the label is the classification's alone, never a guess. P0 stays
 * "Strong match" and the legacy Reject band stays "Low match" whatever the numbers say.
 */
const bandLabelOf = (classification, p0Score, p0Threshold) => {
    const code = String(classification || '').trim();
    if (code === 'Baseline') {
        const score = finiteNumber(p0Score);
        const bar = finiteNumber(p0Threshold);
        if (score !== null && bar !== null && bar > 0 && score < LOW_MATCH_FRACTION * bar) return BAND_LABELS.Reject;
    }
    return BAND_LABELS[code] || null;
};

const headlineScore = (score) => {
    const s = score && typeof score === 'object' ? score : {};
    const metrics = s.scoreMetricsJson && typeof s.scoreMetricsJson === 'object' ? s.scoreMetricsJson : null;
    const rawThreshold = metrics ? metrics.thresholds?.p0_threshold : null;
    // Number(null) and Number('') are 0 — an absent threshold is null, never "needs 0".
    const threshold = rawThreshold == null || rawThreshold === '' ? NaN : Number(rawThreshold);
    const p0Score = Number.isFinite(s.p0Score) ? s.p0Score : null;
    const p0Threshold = Number.isFinite(threshold) ? threshold : null;
    return {
        p0Score,
        band: s.classification || null,
        bandLabel: bandLabelOf(s.classification, p0Score, p0Threshold),
        p0Threshold,
    };
};

module.exports = { headlineScore, bandLabelOf, BAND_LABELS, LOW_MATCH_FRACTION };
