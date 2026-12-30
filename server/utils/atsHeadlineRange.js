/**
 * The applicants list's score range filter and score sort, on the number the ring shows.
 *
 * A row's banded overallScore (scoreModel: the P0 score squeezed into 30-100 with a floor at 30) can
 * be what Application.atsScore holds. What a recruiter sees beside every candidate is the headline
 * p0Score (headlineScore.js), which the stored atsBreakdown carries. A range or a sort that read the
 * banded number would list a candidate shown as 68 under "40 - 60%" (banded 57), and a low match
 * shown as 17 under a band that starts at 30. So both read the headline.
 *
 * Done in memory, like the list's other post-query filters: Application.atsBreakdown is a JSON
 * string, and the whole list is already loaded. A row with no stored headline falls back to
 * atsScore, the only number it has.
 */

'use strict';

const finite = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

/** The number this application's ring shows, or null when it has no score. */
function headlineOfApplication(application) {
    if (!application || typeof application !== 'object') return null;
    let breakdown = application.atsBreakdown;
    if (typeof breakdown === 'string') {
        try { breakdown = JSON.parse(breakdown); } catch { breakdown = null; }
    }
    const fromBreakdown = breakdown && typeof breakdown === 'object' ? finite(breakdown.p0Score) : null;
    return fromBreakdown !== null ? fromBreakdown : finite(application.atsScore);
}

// The bounds the list offers (lower bound inclusive, upper inclusive except "<40").
const RANGES = {
    '<40': (n) => n < 40,
    below_40: (n) => n < 40,
    '40-60': (n) => n >= 40 && n <= 60,
    '60-80': (n) => n >= 60 && n <= 80,
    '80-100': (n) => n >= 80 && n <= 100,
};

function atsRangeMatches(application, range) {
    const test = RANGES[range];
    if (!test) return true; // an unknown range filters nothing
    const headline = headlineOfApplication(application);
    return headline !== null && test(headline);
}

function filterByAtsRange(applications, range) {
    if (!range || !RANGES[range]) return applications;
    return applications.filter((a) => atsRangeMatches(a, range));
}

/** Sorts in place by headline; a missing score counts as 0. */
function sortByHeadline(applications, sortOrder) {
    return applications.sort((a, b) => (sortOrder === 'asc'
        ? (headlineOfApplication(a) || 0) - (headlineOfApplication(b) || 0)
        : (headlineOfApplication(b) || 0) - (headlineOfApplication(a) || 0)));
}

module.exports = { headlineOfApplication, atsRangeMatches, filterByAtsRange, sortByHeadline };
