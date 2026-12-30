import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom';

vi.mock('../../api/apiClient', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
import apiClient from '../../api/apiClient';
import ScreeningReviewQueue from './ScreeningReviewQueue';

// The review queue lists candidates a person must look at. A candidate who missed a hard requirement
// is a LOW MATCH with a lowered score and the reason on the row, never a "Reject": only the
// recruiter's own decision button says that word, because only a person rejects anyone
// (docs/ATS_SCORING_STRATEGY.md §1).
const note = 'Requirement not met: 7+ years of experience (role dates show 5.1). Score lowered; the recruiter decides.';
const rows = [
    {
        scoreId: 's1', applicationId: 'a1', candidateName: 'Ananya', classification: 'Reject', overallScore: 2,
        p0Score: 2, band: 'Reject', bandLabel: 'Low match', p0Threshold: 75, confidence: 'medium', waitingSince: '2026-09-29T10:00:00Z',
        recruiterSummary: { reviewNeeded: [note], scoreBasis: { realized: 7 } },
    },
    {
        // An older row: no bandLabel, the old machine-rejection sentence, a legacy reason record.
        scoreId: 's2', applicationId: 'a2', candidateName: 'Karan', classification: 'Reject', overallScore: 30,
        p0Score: 0, band: 'Reject', p0Threshold: 75, confidence: 'low', waitingSince: '2026-09-28T10:00:00Z',
        recruiterSummary: { reviewNeeded: [
            'This is a machine-generated rejection; a human must confirm it before it stands.',
            { code: 'machine_reject', detail: 'Automatic rejection: a computed requirement failed' },
        ] },
    },
    {
        scoreId: 's3', applicationId: 'a3', candidateName: 'Rohan', classification: 'Baseline', overallScore: 60,
        p0Score: 61, band: 'Baseline', bandLabel: 'Partial match', p0Threshold: 75, confidence: 'high', waitingSince: '2026-09-27T10:00:00Z',
        recruiterSummary: { reviewNeeded: ['Evidence quote for Docker was not found in the resume.'] },
    },
];

describe('ScreeningReviewQueue', () => {
    beforeEach(() => {
        localStorage.setItem('user', JSON.stringify({ role: 'admin' }));
        apiClient.get.mockImplementation((url) => {
            if (url === '/jobs') return Promise.resolve({ data: [{ id: 'job-1', title: 'Backend Engineer' }] });
            if (url.startsWith('/screening/review-queue')) return Promise.resolve({ data: { data: rows } });
            return Promise.reject(new Error(`unexpected GET ${url}`));
        });
    });
    afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks(); });

    const open = async () => {
        const view = render(<MemoryRouter><ScreeningReviewQueue /></MemoryRouter>);
        await screen.findByRole('option', { name: 'Backend Engineer' }); // the job list has loaded
        fireEvent.change(screen.getByLabelText('Job'), { target: { value: 'job-1' } });
        await screen.findByText('Ananya');
        return view;
    };

    it('shows Low match with the requirement reason and the labelled pre-requirement score', async () => {
        await open();
        const ananya = screen.getByText('Ananya').closest('div.rounded-xl');
        expect(ananya).toHaveTextContent('Low match');
        expect(ananya).toHaveTextContent(note);
        expect(ananya).toHaveTextContent('Rubric score before the requirement: 7%');
        // The headline is p0Score (2), not the banded overallScore.
        expect(ananya.querySelector('[role="img"]')).toHaveTextContent('2%');
    });

    it('reads a pre-rename row in today\'s words, from the mirror when bandLabel is absent', async () => {
        await open();
        const karan = screen.getByText('Karan').closest('div.rounded-xl');
        expect(karan).toHaveTextContent('Low match');
        const reasons = karan.querySelector('ul');
        expect(reasons.textContent).toMatch(/Requirement not met: a hard requirement was not met/);
        expect(reasons.textContent).not.toMatch(/machine|automatic|reject/i);
        // The three pieces of the row above the buttons (ring, band, reasons) never say it.
        expect(karan.querySelector('p').textContent).not.toMatch(/reject/i);
    });

    it('a partial match keeps its own words and reasons', async () => {
        await open();
        const rohan = screen.getByText('Rohan').closest('div.rounded-xl');
        expect(rohan).toHaveTextContent('Partial match');
        expect(rohan).toHaveTextContent('Evidence quote for Docker was not found in the resume.');
        expect(rohan.textContent).not.toMatch(/Requirement not met/);
    });

    it('the only place the word Reject appears is the recruiter\'s own decision button', async () => {
        const { container } = await open();
        await waitFor(() => expect(container.querySelectorAll('button').length).toBeGreaterThan(0));
        const withWord = [...container.querySelectorAll('*')].filter((el) => (
            [...el.childNodes].some((n) => n.nodeType === 3 && /reject/i.test(n.textContent))
        ));
        expect(withWord.length).toBe(3); // one decision button per row
        for (const el of withWord) expect(el.tagName).toBe('BUTTON');
    });
});
