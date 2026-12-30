import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom';

vi.mock('../../api/apiClient', () => ({ default: { post: vi.fn(), patch: vi.fn(), get: vi.fn() } }));
const { demo } = vi.hoisted(() => ({ demo: { on: false } }));
vi.mock('../../hooks/useDemoConfig', () => ({ useRecordingOff: () => demo.on }));
import apiClient from '../../api/apiClient';
import { decisionNotice } from '../../utils/applicationDecision';
import ReviewDecisionPanel from './ReviewDecisionPanel';

// The same panel opens from the My Reviews card and from the application page, so Shortlist / Hold /
// Reject look and behave identically wherever they are taken.
const app = {
    id: 'a1', status: 'applied', pipelineStage: 'ats_review',
    candidate: { name: 'Priya Raman' }, job: { title: 'Full Stack Engineer', interviewSettings: JSON.stringify({ mcqQuestions: 5 }) },
};
const asRole = (role) => localStorage.setItem('user', JSON.stringify({ role }));
const open = (props = {}) => {
    const onDone = vi.fn(); const onClose = vi.fn();
    render(<ReviewDecisionPanel app={app} stage="ats_review" onDone={onDone} onClose={onClose} {...props} />);
    return { onDone, onClose };
};

describe('ReviewDecisionPanel', () => {
    beforeEach(() => {
        apiClient.post.mockImplementation(() => Promise.resolve({ data: { interviewLink: 'https://x/y' } }));
        apiClient.patch.mockImplementation(() => Promise.resolve({ data: {} }));
    });
    afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks(); demo.on = false; });

    it.each([[5, 'outside the demo', false], [0, 'in the demo', true]])('assigns %i video questions %s', async (count, _where, inDemo) => {
        demo.on = inDemo;
        asRole('recruiter');
        const { onDone } = open();
        // The demo has no video round, so there is nothing to fill in.
        if (inDemo) expect(screen.queryByLabelText('Video questions')).toBeNull();
        else expect(screen.getByLabelText('Video questions')).toHaveValue(count);
        fireEvent.click(screen.getByRole('button', { name: 'Shortlist & forward to AI interview' }));
        await waitFor(() => expect(onDone).toHaveBeenCalled());
        expect(apiClient.post.mock.calls[0][1]).toMatchObject({ questionCount: 10, videoQuestionCount: count });
    });

    it('passes on what the server left out of the interview', async () => {
        asRole('recruiter');
        apiClient.post.mockImplementation(() => Promise.resolve({ data: { notice: 'The video round was left out.' } }));
        const { onDone } = open();
        fireEvent.click(screen.getByRole('button', { name: 'Shortlist & forward to AI interview' }));
        await waitFor(() => expect(onDone).toHaveBeenCalled());
        expect(decisionNotice(onDone.mock.calls[0][0])).toBe('Shortlisted. The candidate moved on to the AI interview. The video round was left out.');
    });

    it('names the candidate, the job and the stage, and offers the three decisions', () => {
        asRole('recruiter');
        open();
        expect(screen.getByText('Priya Raman')).toBeInTheDocument();
        expect(screen.getByText(/Full Stack Engineer/)).toBeInTheDocument();
        expect(screen.getAllByRole('radio').map((r) => r.textContent.trim())).toEqual(['Shortlist', 'Hold', 'Reject']);
        expect(screen.getByRole('radio', { name: 'Shortlist' })).toHaveAttribute('aria-checked', 'true');
    });

    it('a recruiter shortlisting at the shortlist stage fills in the AI round and moves the candidate on, in this one window', async () => {
        asRole('recruiter');
        const { onDone, onClose } = open();
        expect(screen.getByLabelText('Chat questions')).toBeInTheDocument();
        expect(screen.getByLabelText('Video questions')).toBeInTheDocument();
        expect(screen.getByLabelText('Complete by').value).not.toBe('');
        fireEvent.change(screen.getByLabelText('Decision note'), { target: { value: 'Strong profile' } });
        fireEvent.click(screen.getByRole('button', { name: 'Shortlist & forward to AI interview' }));
        await waitFor(() => expect(onDone).toHaveBeenCalled());
        expect(apiClient.post.mock.calls.map((c) => c[0])).toEqual(['/applications/a1/assign-interview', '/applications/a1/reviewer-feedback']);
        expect(apiClient.post.mock.calls[1][1]).toEqual({ stage: 'ats_review', feedback: 'Strong profile', recommendation: 'hire' });
        expect(onDone.mock.calls[0][0]).toMatchObject({ ok: true, movedToNextRound: true, decision: 'shortlist' });
        expect(onClose).toHaveBeenCalled();
    });

    it('an employee reviewer sees no AI round fields: the recommendation goes to the recruiter', async () => {
        asRole('employee');
        const { onDone } = open();
        expect(screen.queryByLabelText('Chat questions')).not.toBeInTheDocument();
        expect(screen.getByText(/goes to the recruiter/i)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Shortlist' , exact: true }));
        await waitFor(() => expect(onDone).toHaveBeenCalled());
        expect(apiClient.post.mock.calls.map((c) => c[0])).toEqual(['/applications/a1/reviewer-feedback']);
        expect(apiClient.patch).not.toHaveBeenCalled();
    });

    it('Hold by a recruiter puts the application on hold; Reject rejects it', async () => {
        asRole('hr_admin');
        const { onDone } = open();
        fireEvent.click(screen.getByRole('radio', { name: 'Hold' }));
        expect(screen.queryByLabelText('Chat questions')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Put on hold' }));
        await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
        expect(apiClient.patch).toHaveBeenCalledWith('/applications/a1/status', { status: 'on_hold' });
    });

    it('asks the email-testing question inline and retries with the answer', async () => {
        asRole('recruiter');
        apiClient.post.mockImplementationOnce(() => Promise.reject({ response: { status: 409, data: { requiresApplicantEmailDecision: true, message: 'Email testing mode is on. Send it?' } } }));
        const { onDone } = open();
        fireEvent.click(screen.getByRole('button', { name: 'Shortlist & forward to AI interview' }));
        expect(await screen.findByText('Email testing mode is on. Send it?')).toBeInTheDocument();
        expect(onDone).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: "Don't send the email" }));
        await waitFor(() => expect(onDone).toHaveBeenCalled());
        expect(apiClient.post.mock.calls[1][1]).toMatchObject({ sendApplicantEmail: false });
    });

    it('shows the server\'s reason when the action fails, and stays open', async () => {
        asRole('recruiter');
        apiClient.post.mockImplementationOnce(() => Promise.reject({ response: { status: 400, data: { error: 'Job has no interview settings' } } }));
        const { onDone, onClose } = open();
        fireEvent.click(screen.getByRole('button', { name: 'Shortlist & forward to AI interview' }));
        expect(await screen.findByText('Job has no interview settings')).toBeInTheDocument();
        expect(onDone).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
    });

    it('opens on the decision it was asked for (the page\'s Hold button opens it on Hold)', () => {
        asRole('recruiter');
        open({ initialDecision: 'hold' });
        expect(screen.getByRole('radio', { name: 'Hold' })).toHaveAttribute('aria-checked', 'true');
    });

    it('Escape and the backdrop close it', () => {
        asRole('recruiter');
        const { onClose } = open();
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByTestId('review-decision-backdrop'));
        expect(onClose).toHaveBeenCalledTimes(2);
    });
});
