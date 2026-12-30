import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom';

vi.mock('../../api/apiClient', () => ({ default: { get: vi.fn() } }));
vi.mock('../../pages/admin/AdminDashboardPage', () => ({ AdminLayout: ({ children }) => children }));
import apiClient from '../../api/apiClient';
import InterviewManagementPage from '../../pages/admin/InterviewManagementPage';
import InterviewReportModal from './InterviewReportModal';
import { interviewRoundsLabel, videoRoundSummary, overallReportScore } from './reportScores';

afterEach(cleanup);

describe('overallReportScore', () => {
    it('reads score out of 100, or an older rating out of 10', () => {
        expect(overallReportScore({ score: 72 })).toBe(72);
        expect(overallReportScore({ score: 0, overall_rating: 9 })).toBe(0);
        expect(overallReportScore({ overall_rating: 8 })).toBe(80);
    });
    it('is null without a number, and for a failed report', () => {
        expect(overallReportScore({ score: null, overall_rating: null })).toBeNull();
        expect(overallReportScore(null)).toBeNull();
        expect(overallReportScore({ generation_failed: true, overall_rating: 7 })).toBeNull();
    });
});

const show = (report, interview = {}) => render(
    <InterviewReportModal embedded onClose={() => {}} assignment={{ interview: { aiReport: JSON.stringify(report), ...interview } }} />
);
const tile = (label) => screen.getByText(label).parentElement;

describe('InterviewReportModal round scores', () => {
    it('says "Not held", with no band, for rounds that never took place', () => {
        show({ score: 70, mcq_score: null, chat_score: 70, video_average_score: null });
        expect(tile('MCQ Score')).toHaveTextContent(/^MCQ ScoreNot held$/);
        expect(tile('Video Score')).toHaveTextContent(/^Video ScoreNot held$/);
        expect(tile('Chat Score')).toHaveTextContent('70/100');
    });
    it('still shows a real 0 with its band', () => {
        show({ score: 0, mcq_score: 0, chat_score: 0, video_average_score: 0 });
        for (const label of ['Overall Score', 'MCQ Score', 'Chat Score', 'Video Score']) expect(tile(label)).toHaveTextContent('0/100Low');
    });
    it('says "Not scored" when a round was held but has no number', () => {
        show({ score: null, mcq_score: null, chat_score: null, video_average_score: null }, { chatTranscript: JSON.stringify([{ sender: 'ai', text: 'Hello' }]) });
        expect(tile('Chat Score')).toHaveTextContent('Not scored');
    });
});

it('the interviews list shows scores out of 100, and a dash without a number', async () => {
    const row = (id, report) => ({ id, candidateEmail: `${id}@example.test`, status: 'COMPLETED', interview: { id, aiReport: JSON.stringify(report) } });
    apiClient.get.mockResolvedValue({ data: [row('new', { score: 72 }), row('old', { overall_rating: 6 }), row('none', { score: null })] });
    render(<MemoryRouter><InterviewManagementPage /></MemoryRouter>);
    expect(await screen.findByText('72/100')).toHaveClass('text-emerald-600');
    expect(screen.getByText('60/100')).toHaveClass('text-amber-600');
    expect(screen.queryByText(/\/10$/)).toBeNull();
    expect(screen.getByText('No score')).toBeInTheDocument();
});

describe('interviewRoundsLabel', () => {
    const app = { applicationId: 'a', questionCount: 4, videoQuestionCount: 0, mcqQuestions: '[]' };
    it('does not add a video round that has no questions', () => {
        expect(interviewRoundsLabel(app, { workflow: 'ai_round', videoRoundEnabled: true })).toBe('Chat');
    });
    it('names every round, and a video round that is still closed', () => {
        const all = { ...app, videoQuestionCount: 2, mcqQuestions: '[{"question":"Q"}]' };
        expect(interviewRoundsLabel(all, { videoRoundEnabled: true })).toBe('MCQ + Chat + Video');
        expect(interviewRoundsLabel(all, {})).toBe('MCQ + Chat + Video (video not open yet)');
    });
});

describe('video answers that could not be transcribed', () => {
    const lost = { transcriptionFailed: true, transcript: '', aiAnalysis: { score: 0, feedback: 'No answer.' } };
    const good = { transcript: 'An answer', aiAnalysis: { score: 80, feedback: 'Good.' } };
    it('are left out of the average', () => {
        expect(videoRoundSummary([lost, good], { video_average_score: 40 })).toEqual({ average: 80, score: 80, text: '80/100' });
        expect(videoRoundSummary([lost], { video_average_score: 0 })).toEqual({ average: null, score: null, text: 'Not assessed' });
        expect(videoRoundSummary([good], { video_average_score: 78 }).text).toBe('78/100');
        expect(videoRoundSummary([], {}).text).toBe('Not held');
    });
    it('read "Not assessed" in the report, never 0', () => {
        show({ score: 70, video_average_score: 0 }, { videoRounds: JSON.stringify([lost]) });
        expect(tile('Video Score')).toHaveTextContent(/^Video ScoreNot assessed$/);
        expect(screen.getByText(/AI Feedback/)).toHaveTextContent('(Score: Not assessed)');
    });
});
