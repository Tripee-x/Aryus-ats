import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import axios from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ToastProvider } from '../components/ToastProvider';
import MCQInterviewPage from './MCQInterviewPage';

vi.mock('../hooks/useDemoConfig', () => ({ default: () => ({ loaded: true, demoMode: true, recordingOff: true }), useRecordingOff: () => true }));
vi.mock('../utils/proctoringSnapshots', () => ({ useProctoringSnapshots: () => {} }));

let details;
const mock = { isMock: true, mcqCompleted: false, videoRoundEnabled: false };
beforeEach(() => {
    details = { questionCount: 3, videoQuestionCount: 0, mcqQuestions: [{ question: 'Which one?', options: ['a', 'b'] }], assignment: mock };
    vi.spyOn(axios, 'get').mockImplementation(async () => ({ data: details }));
    vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const open = () => render(
    <MemoryRouter initialEntries={['/mcq/i1?autostart=1']}><ToastProvider><Routes>
        <Route path="/mcq/:interviewId" element={<MCQInterviewPage />} />
        <Route path="/chat/:id" element={<p>Chat page</p>} />
        <Route path="/record/:id" element={<p>Video page</p>} />
        <Route path="/report/:id" element={<p>Report page</p>} />
        <Route path="/candidate/interview-invite/:id" element={<p>Invite page</p>} />
    </Routes></ToastProvider></MemoryRouter>,
);
const answer = async () => {
    fireEvent.click(await screen.findByRole('radio', { name: /a/ }));
    fireEvent.click(screen.getByRole('button', { name: /Submit|Finish|Next/ }));
};

const cases = [
    ['a mock with chat', {}, 'Chat page'],
    ['a mock with MCQ only', { questionCount: 0 }, 'Report page'],
    ['a mock with video', { questionCount: 0, videoQuestionCount: 2, assignment: { ...mock, videoRoundEnabled: true } }, 'Video page'],
    ['an assigned interview with chat', { assignment: { applicationId: 'a1' } }, 'Chat page'],
    ['an assigned interview with MCQ only', { questionCount: 0, assignment: { applicationId: 'a1' } }, 'Invite page'],
];
it.each(cases)('after the answers of %s', async (_name, change, page) => {
    details = { ...details, ...change };
    open();
    await answer();
    expect(await screen.findByText(page)).toBeTruthy();
});
it.each(cases)('after a reload when the answers of %s are in', async (_name, change, page) => {
    details = { ...details, ...change };
    details.assignment = { ...details.assignment, mcqCompleted: true };
    open();
    expect(await screen.findByText(page)).toBeTruthy();
});
