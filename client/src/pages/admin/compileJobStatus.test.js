import { describe, it, expect } from 'vitest';
import { compilePollStep, COMPILE_PAUSED_MESSAGE } from './compileJobStatus';

// A job the queue parked as paused_billing (scoringQueue.js, when the AI balance
// runs out) is a wait, not a failure: the queue resumes it after a top-up, so
// the screen has to keep polling and say why.
describe('compilePollStep', () => {
    it('keeps polling while the job is queued or running', () => {
        expect(compilePollStep({ status: 'queued' })).toEqual({ next: 'poll', paused: false });
        expect(compilePollStep({ status: 'running' })).toEqual({ next: 'poll', paused: false });
    });

    it('keeps polling on a billing pause and says why, instead of failing', () => {
        expect(compilePollStep({ status: 'paused_billing', error: null })).toEqual({
            next: 'poll', paused: true, message: COMPILE_PAUSED_MESSAGE,
        });
        expect(COMPILE_PAUSED_MESSAGE).toBe('Paused: the AI balance is low; this resumes automatically after a top-up');
    });

    it('stops on done', () => {
        expect(compilePollStep({ status: 'done', error: null })).toEqual({ next: 'done', reused: false });
    });

    // A compile whose inputs had not changed returns the latest rubric
    // with no model call; the screen has to say so rather than "generated".
    it('says when a done compile reused the unchanged rubric', () => {
        expect(compilePollStep({ status: 'done', result: { version: 4, reused: true } })).toEqual({ next: 'done', reused: true });
        expect(compilePollStep({ status: 'done', result: { version: 5, reused: false } })).toEqual({ next: 'done', reused: false });
    });

    it('stops on failed and carries the server error', () => {
        expect(compilePollStep({ status: 'failed', error: 'The job description is too thin to build a rubric.' }))
            .toEqual({ next: 'failed', error: 'The job description is too thin to build a rubric.' });
    });

    it('a failed job with no error text still gets a readable message', () => {
        expect(compilePollStep({ status: 'failed', error: null }))
            .toEqual({ next: 'failed', error: 'Could not generate the rubric.' });
    });

    it('an unknown status stops rather than polling forever', () => {
        expect(compilePollStep({ status: 'something_new' }))
            .toEqual({ next: 'failed', error: 'Could not generate the rubric.' });
        expect(compilePollStep(null)).toEqual({ next: 'failed', error: 'Could not generate the rubric.' });
    });
});
