import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom';
import ReportPage from './ReportPage';
import InterviewHistoryPage from './InterviewHistoryPage';

const get = vi.fn();
const toast = vi.fn();
vi.mock('axios', () => ({ default: { get: (...args) => get(...args), post: vi.fn() } }));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ toast }) }));

beforeEach(() => localStorage.setItem('user', JSON.stringify({ role: 'recruitment_manager' })));
afterEach(() => { cleanup(); localStorage.clear(); });

const openReport = async (report, interview) => {
    get.mockResolvedValue({ data: { interview: { cheatWarnings: 0, chatTranscript: [], videoRounds: [], mcqResults: [], ...interview }, report: { summary: 'S', strengths: [], areas_for_improvement: [], ...report } } });
    render(<MemoryRouter initialEntries={['/report/iv1']}><Routes><Route path="/report/:interviewId" element={<ReportPage />} /></Routes></MemoryRouter>);
    await screen.findByText('Performance');
    return (label) => screen.getByText(label).parentElement;
};

describe('interview scores', () => {
    it('shows rounds that were not held as such, never as 0', async () => {
        const row = await openReport({ score: 72, chat_score: 72, mcq_score: null, video_average_score: null }, { hasChat: true });
        expect(row('Chat Round')).toHaveTextContent('72/100');
        expect(row('MCQ Round')).toHaveTextContent('Not held');
        expect(row('Video Round')).toHaveTextContent('Not held');
        expect(document.body).not.toHaveTextContent(/(^|\D)0\/100|null/);
    });

    it('keeps a real 0 and gives a held round without a score no number', async () => {
        const row = await openReport(
            { score: 0, chat_score: 0, video_average_score: null, video_round_ratings: [{ round: 1, score: null }] },
            { hasChat: true, hasVideo: true, videoRounds: [{ round: 1, question: 'Q', transcript: 'A' }] },
        );
        expect(row('Chat Round')).toHaveTextContent('0/100');
        expect(row('Video Round')).toHaveTextContent('Not scored');
        expect(document.body).not.toHaveTextContent('null/100');
    });

    it('shows an answer we failed to transcribe as not assessed and leaves it out of the video average', async () => {
        const lost = { round: 1, question: 'Q1', transcript: '', videoPath: 'https://x.test/a.mp4', transcriptionFailed: true };
        const heard = { round: 2, question: 'Q2', transcript: 'A', transcriptionFailed: false };
        const ratings = [{ round: 1, score: 50 }, { round: 2, score: 80 }];
        let row = await openReport({ video_average_score: 65, video_round_ratings: ratings }, { hasVideo: true, videoRounds: [lost, heard] });
        expect(row('Video Round')).toHaveTextContent('80/100');
        expect(screen.getByText('1 of 2 answers not assessed')).toBeInTheDocument();
        expect(screen.getByText('Not assessed')).toBeInTheDocument();
        expect(screen.getByText('Score: 80/100')).toBeInTheDocument();
        expect(document.body).not.toHaveTextContent('50/100');
        expect(document.querySelector('video')).toHaveAttribute('src', 'https://x.test/a.mp4');
        cleanup();
        row = await openReport({ video_average_score: 50, video_round_ratings: [ratings[0]] }, { hasVideo: true, videoRounds: [lost] });
        expect(row('Video Round')).toHaveTextContent('Not assessed');
        expect(document.body).not.toHaveTextContent('50/100');
    });

    it('lists a null score as not held and leaves it out of the average', async () => {
        const interviews = [80, 0, null].map((score, i) => ({ id: `iv${i}`, jobRole: `Role ${i}`, createdAt: '2026-12-20T10:00:00Z', aiReport: JSON.stringify({ score, summary: 'S' }) }));
        get.mockResolvedValue({ data: { interviews } });
        render(<MemoryRouter><InterviewHistoryPage /></MemoryRouter>);
        expect(await screen.findByText('Avg score: 40/100')).toBeInTheDocument();
        expect(screen.getByText('0/100')).toBeInTheDocument();
        expect(screen.getByText('Not held')).toBeInTheDocument();
    });
});
