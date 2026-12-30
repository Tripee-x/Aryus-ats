import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom';

vi.mock('../../api/apiClient', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
import apiClient from '../../api/apiClient';
import ScreeningReviewQueue from './ScreeningReviewQueue';

// The queue row's own band words follow the same score-against-bar rule as the ring.
const rows = [
    {
        scoreId: 's1', applicationId: 'a1', candidateName: 'Marcus', classification: 'Baseline', overallScore: 30,
        p0Score: 0, band: 'Baseline', bandLabel: 'Partial match', p0Threshold: 72, confidence: 'medium', waitingSince: '2026-09-29T10:00:00Z',
        recruiterSummary: { reviewNeeded: ['A person should look at this one.'] },
    },
    {
        scoreId: 's2', applicationId: 'a2', candidateName: 'Priya', classification: 'Baseline', overallScore: 50,
        p0Score: 40, band: 'Baseline', bandLabel: 'Partial match', p0Threshold: 72, confidence: 'medium', waitingSince: '2026-09-28T10:00:00Z',
        recruiterSummary: { reviewNeeded: ['A person should look at this one.'] },
    },
];

describe('ScreeningReviewQueue, the low-match line', () => {
    beforeEach(() => {
        localStorage.setItem('user', JSON.stringify({ role: 'admin' }));
        apiClient.get.mockImplementation((url) => {
            if (url === '/jobs') return Promise.resolve({ data: [{ id: 'job-1', title: 'Full Stack Engineer' }] });
            if (url.startsWith('/screening/review-queue')) return Promise.resolve({ data: { data: rows } });
            return Promise.reject(new Error(`unexpected GET ${url}`));
        });
    });
    afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks(); });

    it('reads Low match for the 0-of-72 row and Partial match for the 40-of-72 row', async () => {
        render(<MemoryRouter><ScreeningReviewQueue /></MemoryRouter>);
        await screen.findByRole('option', { name: 'Full Stack Engineer' }); // the job list has loaded
        fireEvent.change(screen.getByLabelText('Job'), { target: { value: 'job-1' } });
        await screen.findByText('Marcus');
        const marcus = screen.getByText('Marcus').closest('div.rounded-xl');
        expect(marcus).toHaveTextContent('Low match');
        expect(marcus).not.toHaveTextContent('Partial match');
        const priya = screen.getByText('Priya').closest('div.rounded-xl');
        expect(priya).toHaveTextContent('Partial match');
        expect(priya).not.toHaveTextContent('Low match');
    });
});
