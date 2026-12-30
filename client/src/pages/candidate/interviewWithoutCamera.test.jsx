import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import axios from 'axios';
import apiClient from '../../api/apiClient';
import { ToastProvider } from '../../components/ToastProvider';
import { openMedia } from '../../utils/recording';
import { useProctoringSnapshots } from '../../utils/proctoringSnapshots';
import CandidateInterviewInvitePage from './CandidateInterviewInvitePage';

const demo = vi.hoisted(() => ({ on: true }));
vi.mock('../../hooks/useDemoConfig', () => ({
    default: () => ({ loaded: true, demoMode: demo.on, recordingOff: demo.on }),
    useRecordingOff: () => demo.on,
}));
vi.mock('../../utils/recording', () => ({ openMedia: vi.fn() }));

const invite = {
    application: { status: 'assessment', job: { title: 'Backend Engineer' } },
    assignment: { id: 'as1', status: 'PENDING', questionCount: 4, videoQuestionCount: 0, mcqQuestions: [] },
};

const openConsent = async () => {
    render(
        <MemoryRouter initialEntries={['/candidate/interview-invite/a1']}>
            <ToastProvider>
                <Routes>
                    <Route path="/candidate/interview-invite/:id" element={<CandidateInterviewInvitePage />} />
                    <Route path="/chat/:id" element={<p>Chat round</p>} />
                </Routes>
            </ToastProvider>
        </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Start AI Round/ }));
    return screen.getByRole('dialog');
};

beforeEach(() => {
    vi.restoreAllMocks();
    openMedia.mockReset().mockResolvedValue({ getTracks: () => [] });
    vi.spyOn(apiClient, 'get').mockResolvedValue({ data: invite });
    vi.spyOn(apiClient, 'post').mockResolvedValue({ data: { interviewId: 'iv1', nextRoute: '/chat/iv1' } });
});

describe('starting an assigned interview', () => {
    it('uses no camera in the demo and says who can read the answers', async () => {
        demo.on = true;
        const dialog = await openConsent();
        expect(dialog.textContent).toMatch(/your camera, microphone and screen are not used/);
        expect(dialog.textContent).toMatch(/Any visitor to this demo can open the staff pages/);
        expect(dialog.textContent).not.toMatch(/never shared publicly|snapshots|solely for recruitment/i);
        fireEvent.click(screen.getByRole('checkbox'));
        fireEvent.click(screen.getByRole('button', { name: /I Accept/ }));
        await screen.findByText('Chat round');
        expect(openMedia).not.toHaveBeenCalled();
    });

    it('asks for the camera as before outside the demo', async () => {
        demo.on = false;
        const dialog = await openConsent();
        expect(dialog.textContent).toMatch(/Your camera takes a picture when a round starts/);
        expect(dialog.textContent).toMatch(/never shared publicly/);
        fireEvent.click(screen.getByRole('checkbox'));
        fireEvent.click(screen.getByRole('button', { name: /I Accept/ }));
        await screen.findByText('Chat round');
        expect(openMedia).toHaveBeenCalledWith({ video: true, audio: false });
    });

    it('can be cancelled while the browser still asks, and a late answer starts nothing', async () => {
        demo.on = false;
        let allow;
        openMedia.mockReturnValue(new Promise((resolve) => { allow = resolve; }));
        await openConsent();
        fireEvent.click(screen.getByRole('checkbox'));
        fireEvent.click(screen.getByRole('button', { name: /I Accept/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        const stop = vi.fn();
        await act(async () => { allow({ getTracks: () => [{ stop }] }); });
        expect(stop).toHaveBeenCalled();
        expect(apiClient.post).not.toHaveBeenCalled();
    });
});

describe('snapshots during a round', () => {
    const Round = ({ toast }) => {
        useProctoringSnapshots({ active: true, interviewId: 'iv1', round: 'chat', token: 't', toast, questionIndex: 0 });
        return null;
    };

    it('sends nothing and does not complain about a missing camera in the demo', async () => {
        vi.useFakeTimers();
        try {
            const post = vi.spyOn(axios, 'post').mockResolvedValue({});
            openMedia.mockRejectedValue(Object.assign(new Error('off'), { demo: true }));
            const toast = vi.fn();
            render(<Round toast={toast} />);
            await act(() => vi.advanceTimersByTimeAsync(65_000));
            expect(post).not.toHaveBeenCalled();
            expect(toast).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('still says so when a real interview has no camera', async () => {
        openMedia.mockRejectedValue(new Error('denied'));
        const toast = vi.fn();
        render(<Round toast={toast} />);
        await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringMatching(/Camera access is required/), 'warn'));
    });
});
