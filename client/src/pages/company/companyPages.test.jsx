import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom';

const { api } = vi.hoisted(() => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../../api/apiClient', () => ({ default: api, getAnalytics: () => api.get('/admin/analytics') }));
vi.mock('../../components/company/CompanySidebar', () => ({ CompanyLayout: ({ children }) => <div>{children}</div> }));
vi.mock('../../hooks/useDemoConfig', () => ({ default: () => ({ demoMode: true, accounts: [], hiddenModules: [] }) }));

import CompanyDashboardPage from './CompanyDashboardPage';
import CompanyJobsListPage from './CompanyJobsListPage';
import CompanyInterviewSchedulerBox from '../../components/company/CompanyInterviewSchedulerBox';

const show = (element) => act(async () => { render(<MemoryRouter>{element}</MemoryRouter>); });

beforeEach(() => {
    localStorage.setItem('user', JSON.stringify({ role: 'company_admin', companyId: 'c1' }));
    window.scrollTo = vi.fn();
});
afterEach(() => { cleanup(); vi.clearAllMocks(); localStorage.clear(); });

describe('company pages when a request fails', () => {
    it.each([['dashboard', CompanyDashboardPage], ['job list', CompanyJobsListPage]])('%s shows the error, not an empty result', async (_name, Page) => {
        api.get.mockRejectedValue(new Error('offline'));
        await show(<Page />);
        expect(await screen.findByRole('alert')).toHaveTextContent(/could not be loaded/);
        expect(screen.queryByText(/No jobs found|No job postings/)).toBeNull();
    });
});

describe('round feedback', () => {
    const application = {
        id: 'a1', status: 'rejected', companySelectionStatus: 'rejected',
        followUpNotes: JSON.stringify([{ note: 'Call back Monday' }]),
    };

    it('does not show the follow-up log as a rejection reason', async () => {
        await show(<CompanyInterviewSchedulerBox application={application} />);
        expect(document.body.textContent).not.toMatch(/\[object|Call back Monday/);
    });

    it('does not save ratings nobody gave', async () => {
        const round = { roundNumber: 1, roundName: 'Round 1', roundType: 'Technical', status: 'scheduled', scheduledAt: '2026-01-05T05:00:00Z' };
        await show(<CompanyInterviewSchedulerBox application={{ id: 'a1', status: 'interview_scheduled', companyRounds: [round] }} />);
        fireEvent.click(screen.getByTitle('Mark current round as completed'));
        const dialog = screen.getByRole('dialog', { name: 'Round feedback' });
        fireEvent.submit(dialog.querySelector('form'));
        expect(screen.getByText(/rate all four/)).toBeInTheDocument();
        expect(api.post).not.toHaveBeenCalled();

        api.post.mockResolvedValue({ data: {} });
        for (const button of screen.getAllByTitle(/^Rate 3 out of 5/)) fireEvent.click(button);
        fireEvent.submit(dialog.querySelector('form'));
        await waitFor(() => expect(api.post.mock.calls[0][1].overallScore).toBe(3));
    });
});
