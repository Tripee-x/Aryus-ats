import { describe, it, expect } from 'vitest';
import { rescoreApplication } from './rescore';

// POST /ats/score answers with the stored score when nothing changed (same resume, same rubric), with
// 202 while the queue is already scoring the candidate, and 429 for a second forced read inside 10
// minutes. The re-score button has to say which of those happened, and only a person's explicit "score
// again anyway" may send force: true.
const clientFor = (replies) => {
    const posts = [];
    return {
        posts,
        post: async (url, body) => {
            posts.push({ url, body });
            const next = replies.shift();
            if (next instanceof Error) throw next;
            return next;
        },
    };
};

// `data` is the refreshed application the endpoint sends back; its atsBreakdown carries the raw P0
// score and band the toast words the score with.
const scored = (over = {}, p0Score = 78) => {
    const s = { status: 'scored', overallScore: 71, classification: 'P0', ...over };
    const atsBreakdown = JSON.stringify({ engine: 'advanced', p0Score, band: s.classification, p0Threshold: 75 });
    return { status: 200, data: { scored: s, data: { atsBreakdown } } };
};

describe('rescoreApplication', () => {
    it('reports a fresh score', async () => {
        const api = clientFor([scored()]);
        const out = await rescoreApplication({ apiClient: api, id: 'app-1', confirm: () => { throw new Error('not asked'); } });
        expect(out).toEqual({ tone: 'success', message: 'Re-scored: ATS 78% · Strong match. Fresh read against the current rubric.' });
        expect(api.posts).toEqual([{ url: '/ats/score/app-1', body: {} }]);
    });

    it('says nothing changed and does not force unless the person agrees', async () => {
        const api = clientFor([scored({ reused: true })]);
        const out = await rescoreApplication({ apiClient: api, id: 'app-1', confirm: () => false });
        expect(out.tone).toBe('info');
        expect(out.message).toMatch(/nothing changed/i);
        expect(out.message).toMatch(/ATS 78% · Strong match/);
        expect(out.message).not.toMatch(/71/);
        expect(api.posts).toHaveLength(1);
    });

    it('sends force: true only after the person confirms a new model call', async () => {
        const api = clientFor([scored({ reused: true }), scored({ overallScore: 64, classification: 'Baseline' }, 68)]);
        let question = '';
        const out = await rescoreApplication({ apiClient: api, id: 'app-1', confirm: (q) => { question = q; return true; } });
        expect(question).toMatch(/new model call/i);
        expect(question).toMatch(/10 minutes/);
        expect(api.posts[1]).toEqual({ url: '/ats/score/app-1', body: { force: true } });
        expect(out).toEqual({ tone: 'success', message: 'Re-scored: ATS 68% · Partial match. Fresh read against the current rubric.' });
    });

    it('words the banded number as legacy when the reply carries no P0 score', async () => {
        const api = clientFor([{ status: 200, data: { scored: { status: 'scored', overallScore: 71, classification: 'P0' } } }]);
        const out = await rescoreApplication({ apiClient: api, id: 'app-1', confirm: () => { throw new Error('not asked'); } });
        expect(out.message).toBe('Re-scored: Legacy ATS 71% · Strong match. Fresh read against the current rubric.');
    });

    it('says the candidate is already being scored on a 202', async () => {
        const api = clientFor([{ status: 202, data: { code: 'SCORING_IN_PROGRESS', message: 'This candidate is already being scored.' } }]);
        const out = await rescoreApplication({ apiClient: api, id: 'app-1', confirm: () => true });
        expect(out).toEqual({ tone: 'info', message: 'This candidate is already being scored.' });
        expect(api.posts).toHaveLength(1);
    });

    it('lets a refusal (409, 429) reach the caller\'s own error handling', async () => {
        const err = Object.assign(new Error('429'), { response: { status: 429, data: { code: 'FORCED_RESCORE_TOO_SOON', error: 'Try again in 7 minute(s).' } } });
        const api = clientFor([scored({ reused: true }), err]);
        await expect(rescoreApplication({ apiClient: api, id: 'app-1', confirm: () => true })).rejects.toBe(err);
    });

    // The toast never says Reject; a low match reads "Low match", from the server's bandLabel when the
    // reply carries it, else the mirror.
    it('words a low match as "Low match", never the stored Reject code', async () => {
        const api = clientFor([scored({ overallScore: 3, classification: 'Reject' }, 3)]);
        const out = await rescoreApplication({ apiClient: api, id: 'app-1', confirm: () => { throw new Error('not asked'); } });
        expect(out.message).toBe('Re-scored: ATS 3% · Low match. Fresh read against the current rubric.');
        expect(out.message).not.toMatch(/reject/i);
    });

    it('prefers the bandLabel the server sent in the refreshed breakdown', async () => {
        const reply = scored({ classification: 'Reject' }, 3);
        reply.data.data.atsBreakdown = JSON.stringify({ engine: 'advanced', p0Score: 3, band: 'Reject', bandLabel: 'Low match', p0Threshold: 75 });
        const out = await rescoreApplication({ apiClient: clientFor([reply]), id: 'app-1', confirm: () => { throw new Error('not asked'); } });
        expect(out.message).toMatch(/ATS 3% · Low match/);
    });

    it('a legacy reply for a Reject classification reads Low match too', async () => {
        const api = clientFor([{ status: 200, data: { scored: { status: 'scored', overallScore: 30, classification: 'Reject' } } }]);
        const out = await rescoreApplication({ apiClient: api, id: 'app-1', confirm: () => { throw new Error('not asked'); } });
        expect(out.message).toBe('Re-scored: Legacy ATS 30% · Low match. Fresh read against the current rubric.');
    });
});
