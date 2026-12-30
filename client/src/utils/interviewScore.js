// The overall score of a stored interview report, or null when it has none.
//
// A failed report generation stores score: null. Older failed reports carry a made-up passing 75
// instead, so a failed report (flagged, or recognised by the fallback summary the server also matches)
// has no score whatever its score field says. Number(null) is 0, so a plain Number.isFinite(Number(x))
// check would read null as a real 0.
const FAILED_REPORT_SUMMARY = 'AI analysis failed.';

export const isFailedReport = (report) => Boolean(
    report && (report.generation_failed === true
        || (typeof report.summary === 'string' && report.summary.startsWith(FAILED_REPORT_SUMMARY)))
);

export const reportScore = (report) => {
    if (!report || isFailedReport(report)) return null;
    const value = report.score;
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
};

// The rounded average over the reports that carry a real score, or null.
export const averageReportScore = (reports) => {
    const scores = (reports || []).map(reportScore).filter((s) => s !== null);
    return scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null;
};
