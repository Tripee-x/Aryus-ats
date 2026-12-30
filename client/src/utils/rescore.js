// The re-score button's one round trip, shared by the admin and company candidate pages.
//
// POST /ats/score/:id answers with the STORED score when nothing changed (same resume, same frozen
// rubric), because a temperature-0 read of unchanged inputs is a paid resample, not new information.
// Only a person who says "score again anyway" sends force: true, and the server allows that once per
// candidate per 10 minutes. A 202 means the scoring queue is already on it.
//
// Returns { tone, message } for a toast. Refusals (409 rubric not frozen, 429 forced too soon) are
// thrown as they come, for the caller's own handling.
//
// The score is worded the way every headline is: the raw P0 score and band from the application's
// refreshed atsBreakdown, which the response carries as `data`, never overallScore, the banded 30-100
// remap. A response without a P0 score falls back to that number, labelled legacy.
import { headlineScoreOf, headlineText, bandLabelFor } from '../components/ats/atsDisplay';

const scoreWords = (reply) => {
    const scored = reply?.scored || {};
    const headline = headlineScoreOf(reply?.data?.atsBreakdown, scored.overallScore);
    const text = headlineText(headline);
    if (headline.kind === 'p0') return text;
    // The stored classification is a code (P0 / Baseline / Reject); the toast says Strong / Partial / Low
    // match.
    const band = bandLabelFor(scored.classification, scored.bandLabel) || '';
    return text ? `${text} · ${band || 'Not assessed'}` : band;
};

const freshMessage = (reply) => (
    reply?.scored && reply.scored.status === 'scored'
        ? `Re-scored: ${scoreWords(reply)}. Fresh read against the current rubric.`
        : 'Re-scored.'
);

export async function rescoreApplication({ apiClient, id, confirm }) {
    const first = await apiClient.post(`/ats/score/${id}`, {});
    if (first.status === 202) {
        return { tone: 'info', message: first.data?.message || 'This candidate is already being scored.' };
    }
    const scored = first.data?.scored;
    if (!scored || !scored.reused) return { tone: 'success', message: freshMessage(first.data) };

    const stands = `Nothing changed since the last score (same resume, same rubric), so ${scoreWords(first.data)} stands.`;
    const again = confirm(`${stands}\n\nScore again anyway? That is a new model call, and a candidate can be force re-scored once every 10 minutes.`);
    if (!again) return { tone: 'info', message: stands };

    const forced = await apiClient.post(`/ats/score/${id}`, { force: true });
    if (forced.status === 202) {
        return { tone: 'info', message: forced.data?.message || 'This candidate is already being scored.' };
    }
    return { tone: 'success', message: freshMessage(forced.data) };
}
