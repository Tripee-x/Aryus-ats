import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { canActOnPipeline, isShortlistStage, submitDecision } from './applicationDecision';
import * as sync from './applicationSync';

// Shortlist / Hold / Reject is one action wherever it is taken (My Reviews or the application page).
// It records the reviewer's recommendation and, for someone who runs the pipeline, moves the candidate
// on.
const ok = (data = {}) => Promise.resolve({ data, status: 200 });

describe('canActOnPipeline mirrors the server pipeline roles', () => {
    it('recruiters and managers move candidates; an employee reviewer only recommends', () => {
        for (const r of ['hr_admin', 'super_admin', 'recruitment_manager', 'recruiter', 'bdm', 'hiring_manager']) expect(canActOnPipeline(r)).toBe(true);
        for (const r of ['employee', 'spoc', 'company_hr', '', undefined, null]) expect(canActOnPipeline(r)).toBe(false);
    });
    it('reads a role list too: any pipeline role in it is enough', () => {
        expect(canActOnPipeline(['employee', 'recruiter'])).toBe(true);
        expect(canActOnPipeline(['employee'])).toBe(false);
    });
    it('the shortlist stages are the ones whose next round is the AI interview', () => {
        for (const s of ['shortlist', 'ats_review', 'applied']) expect(isShortlistStage(s)).toBe(true);
        for (const s of ['ai_round', 'tech_team_review', 'management_round', undefined]) expect(isShortlistStage(s)).toBe(false);
    });
});

describe('submitDecision', () => {
    let api; let publish;
    beforeEach(() => {
        api = { post: vi.fn(() => ok({ interviewLink: 'https://x/y' })), patch: vi.fn(() => ok()) };
        publish = vi.spyOn(sync, 'publishApplicationChange').mockImplementation(() => {});
    });
    afterEach(() => vi.restoreAllMocks());

    const base = { apiClient: null, applicationId: 'a1', stage: 'ats_review', note: 'looks good', canAct: true, pipelineStage: 'ats_review' };
    const run = (over) => submitDecision({ ...base, apiClient: api, ...over });

    it('shortlist by a recruiter at the shortlist stage forwards the AI round first, then records the recommendation, then announces it', async () => {
        const out = await run({ decision: 'shortlist', assign: { questionCount: 10, videoQuestionCount: 5, completeBy: '2026-10-02T10:00' } });
        expect(out.ok).toBe(true);
        expect(api.post.mock.calls.map((c) => c[0])).toEqual(['/applications/a1/assign-interview', '/applications/a1/reviewer-feedback']);
        expect(api.post.mock.calls[0][1]).toMatchObject({ questionCount: 10, videoQuestionCount: 5 });
        expect(api.post.mock.calls[1][1]).toEqual({ stage: 'ats_review', feedback: 'looks good', recommendation: 'hire' });
        expect(api.patch).not.toHaveBeenCalled();
        expect(publish).toHaveBeenCalledWith('a1', 'shortlist');
        expect(out.movedToNextRound).toBe(true);
    });

    it('a failed forward records nothing and says so', async () => {
        api.post.mockImplementationOnce(() => Promise.reject({ response: { status: 400, data: { error: 'Job has no interview settings' } } }));
        const out = await run({ decision: 'shortlist', assign: { completeBy: '2026-10-02T10:00' } });
        expect(out.ok).toBe(false);
        expect(out.error).toBe('Job has no interview settings');
        expect(api.post).toHaveBeenCalledTimes(1);
        expect(publish).not.toHaveBeenCalled();
    });

    it('the email-testing 409 is handed back for the person to answer, then the retry carries the answer', async () => {
        api.post.mockImplementationOnce(() => Promise.reject({ response: { status: 409, data: { requiresApplicantEmailDecision: true, message: 'Send it?' } } }));
        const first = await run({ decision: 'shortlist', assign: { completeBy: '2026-10-02T10:00' } });
        expect(first.needsEmailDecision).toEqual({ message: 'Send it?' });
        expect(first.ok).toBe(false);
        expect(api.post).toHaveBeenCalledTimes(1);
        const second = await run({ decision: 'shortlist', assign: { completeBy: '2026-10-02T10:00' }, sendApplicantEmail: false });
        expect(second.ok).toBe(true);
        expect(api.post.mock.calls[1][1]).toMatchObject({ sendApplicantEmail: false });
    });

    it('shortlist by an employee reviewer only records the recommendation: nothing moves', async () => {
        const out = await run({ decision: 'shortlist', canAct: false });
        expect(out.ok).toBe(true);
        expect(api.post.mock.calls.map((c) => c[0])).toEqual(['/applications/a1/reviewer-feedback']);
        expect(api.patch).not.toHaveBeenCalled();
        expect(out.movedToNextRound).toBe(false);
    });

    it('shortlist at a later review stage records only: the next round there is the Pipeline tab\'s call', async () => {
        const out = await run({ decision: 'shortlist', pipelineStage: 'tech_team_review', stage: 'tech_team_review' });
        expect(api.post.mock.calls.map((c) => c[0])).toEqual(['/applications/a1/reviewer-feedback']);
        expect(out.movedToNextRound).toBe(false);
    });

    it('hold by a recruiter records the recommendation then puts the application on hold', async () => {
        const out = await run({ decision: 'hold' });
        expect(out.ok).toBe(true);
        expect(api.post.mock.calls[0][1]).toEqual({ stage: 'ats_review', feedback: 'looks good', recommendation: 'hold' });
        expect(api.patch).toHaveBeenCalledWith('/applications/a1/status', { status: 'on_hold' });
        expect(publish).toHaveBeenCalledWith('a1', 'hold');
    });

    it('reject by a recruiter records it and rejects (a person decided); an employee only recommends it', async () => {
        await run({ decision: 'reject' });
        expect(api.patch).toHaveBeenCalledWith('/applications/a1/status', { status: 'rejected' });
        api.patch.mockClear(); api.post.mockClear();
        await run({ decision: 'reject', canAct: false });
        expect(api.patch).not.toHaveBeenCalled();
        expect(api.post).toHaveBeenCalledTimes(1);
    });

    it('a status change that fails after the recommendation was recorded is reported as partial and still announced', async () => {
        api.patch.mockImplementationOnce(() => Promise.reject({ response: { status: 403, data: { error: 'Not allowed' } } }));
        const out = await run({ decision: 'hold' });
        expect(out.ok).toBe(false);
        expect(out.partial).toBe(true);
        expect(out.error).toBe('Not allowed');
        expect(publish).toHaveBeenCalledWith('a1', 'hold');
    });

    it('refuses an unknown decision or a missing stage before calling anything', async () => {
        expect((await run({ decision: 'maybe' })).ok).toBe(false);
        expect((await run({ decision: 'hold', stage: '' })).ok).toBe(false);
        expect(api.post).not.toHaveBeenCalled();
    });
});
