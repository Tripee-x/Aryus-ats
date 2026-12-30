import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom';

vi.mock('../../api/apiClient', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));
vi.mock('./AdminDashboardPage', () => ({ AdminLayout: ({ children }) => <div>{children}</div> }));
vi.mock('../../components/ats/InterviewReportModal', () => ({ default: () => null }));
import apiClient from '../../api/apiClient';
import MyReviewsPage from './MyReviewsPage';
import { publishApplicationChange } from '../../utils/applicationSync';

// The screening review queue is a tab of My Reviews, beside Completed Reviews. The queue's API is open to more roles than
// /applications/my-reviews is (screeningRoutes RUBRIC_READ_ROLES vs applicationRoutes), so the
// tabs follow the role: a recruiter or company user sees only the queue, an employee never sees it.
const assigned = [
    { id: 'p1', candidate: { name: 'Pending Pat' }, job: { title: 'Backend Engineer' }, myAssignment: { stage: 'ats_review' } },
    { id: 'c1', candidate: { name: 'Done Dee' }, job: { title: 'Backend Engineer' }, myAssignment: { stage: 'ats_review', submittedAt: '2026-09-30T10:00:00Z', recommendation: 'hire' } },
];
const queueRows = [{
    scoreId: 's1', applicationId: 'a1', candidateName: 'Queued Quin', classification: 'Baseline', overallScore: 50,
    p0Score: 40, band: 'Baseline', bandLabel: 'Partial match', p0Threshold: 72, confidence: 'medium', waitingSince: '2026-09-29T10:00:00Z',
    recruiterSummary: { reviewNeeded: ['A person should look at this one.'] },
}];

const asRole = (role) => localStorage.setItem('user', JSON.stringify({ role }));
const open = (entry = '/admin/my-reviews') => render(<MemoryRouter initialEntries={[entry]}><MyReviewsPage /></MemoryRouter>);

describe('MyReviewsPage with the screening review queue', () => {
    beforeEach(() => {
        apiClient.get.mockImplementation((url) => {
            if (url === '/applications/my-reviews') return Promise.resolve({ data: assigned });
            if (url === '/jobs') return Promise.resolve({ data: [{ id: 'job-1', title: 'Backend Engineer' }] });
            if (url.startsWith('/screening/review-queue')) return Promise.resolve({ data: { data: queueRows } });
            return Promise.reject(new Error(`unexpected GET ${url}`));
        });
    });
    afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks(); });

    it('an admin sees the queue as a third tab right after Completed Reviews', async () => {
        asRole('hr_admin');
        open();
        await screen.findByText('Pending Pat');
        const tabs = screen.getAllByRole('tab').map((t) => t.textContent.trim());
        expect(tabs).toEqual(['Pending Reviews', 'Completed Reviews', 'Review Queue']);
        expect(screen.getByRole('tab', { name: 'Pending Reviews' })).toHaveAttribute('aria-selected', 'true');
    });

    it('opening the Review Queue tab loads the job picker and the routed candidates', async () => {
        asRole('hr_admin');
        open();
        await screen.findByText('Pending Pat');
        fireEvent.click(screen.getByRole('tab', { name: 'Review Queue' }));
        await screen.findByRole('option', { name: 'Backend Engineer' }); // the job list has loaded
        fireEvent.change(screen.getByLabelText('Job'), { target: { value: 'job-1' } });
        await screen.findByText('Queued Quin');
        expect(screen.queryByText('Pending Pat')).not.toBeInTheDocument();
        expect(screen.getByRole('tab', { name: 'Review Queue' })).toHaveAttribute('aria-selected', 'true');
    });

    it('?tab=queue opens the queue directly (the old /admin/review-queue link redirects here)', async () => {
        asRole('recruitment_manager');
        open('/admin/my-reviews?tab=queue');
        expect(await screen.findByLabelText('Job')).toBeInTheDocument();
        expect(screen.getByRole('tab', { name: 'Review Queue' })).toHaveAttribute('aria-selected', 'true');
    });

    it('a recruiter sees only the queue and never calls the assigned-reviews endpoint', async () => {
        asRole('recruiter');
        open();
        expect(await screen.findByLabelText('Job')).toBeInTheDocument();
        expect(screen.getAllByRole('tab').map((t) => t.textContent.trim())).toEqual(['Review Queue']);
        expect(apiClient.get).not.toHaveBeenCalledWith('/applications/my-reviews');
        expect(screen.queryByText(/Pending$/)).not.toBeInTheDocument();
    });

    it('a company user sees only the queue, and its candidate links go to the company portal', async () => {
        asRole('company_hr');
        open();
        await screen.findByRole('option', { name: 'Backend Engineer' }); // the job list has loaded
        fireEvent.change(screen.getByLabelText('Job'), { target: { value: 'job-1' } });
        const link = await screen.findByText('Queued Quin');
        expect(link.closest('a')).toHaveAttribute('href', '/company/candidate/a1');
        expect(apiClient.get).not.toHaveBeenCalledWith('/applications/my-reviews');
    });

    it('an employee keeps Pending and Completed and never sees the queue (the API refuses them)', async () => {
        asRole('employee');
        open('/admin/my-reviews?tab=queue');
        await screen.findByText('Pending Pat');
        expect(screen.getAllByRole('tab').map((t) => t.textContent.trim())).toEqual(['Pending Reviews', 'Completed Reviews']);
        expect(screen.queryByLabelText('Job')).not.toBeInTheDocument();
    });

    it('Completed Reviews still lists submitted reviews', async () => {
        asRole('super_admin');
        open();
        await screen.findByText('Pending Pat');
        fireEvent.click(screen.getByRole('tab', { name: 'Completed Reviews' }));
        await waitFor(() => expect(screen.getByText('Done Dee')).toBeInTheDocument());
        expect(screen.queryByText('Pending Pat')).not.toBeInTheDocument();
    });

    // One decision window and one source of truth for My Reviews and the application page.
    describe('the shared decision window', () => {
        beforeEach(() => {
            apiClient.post.mockImplementation(() => Promise.resolve({ data: {} }));
            apiClient.patch.mockImplementation(() => Promise.resolve({ data: {} }));
        });

        it('Review Now opens the same decision panel the application page opens, not an inline form', async () => {
            asRole('hr_admin');
            open();
            await screen.findByText('Pending Pat');
            fireEvent.click(screen.getByRole('button', { name: 'Review Now' }));
            const dialog = await screen.findByRole('dialog', { name: 'Review decision' });
            expect(dialog).toHaveTextContent('Pending Pat');
            expect(screen.getAllByRole('radio').map((r) => r.textContent.trim())).toEqual(['Shortlist', 'Hold', 'Reject']);
        });

        it('a decision taken in the panel re-reads the list, says what happened, and the candidate leaves Pending', async () => {
            asRole('hr_admin');
            open();
            await screen.findByText('Pending Pat');
            const readsBefore = apiClient.get.mock.calls.filter((c) => c[0] === '/applications/my-reviews').length;
            apiClient.get.mockImplementation((url) => {
                if (url === '/applications/my-reviews') {
                    return Promise.resolve({ data: [
                        { ...assigned[0], status: 'on_hold', myAssignment: { stage: 'ats_review', submittedAt: '2026-10-01T10:00:00Z', recommendation: 'hold' } },
                        assigned[1],
                    ] });
                }
                return Promise.reject(new Error(`unexpected GET ${url}`));
            });
            fireEvent.click(screen.getByRole('button', { name: 'Review Now' }));
            fireEvent.click(await screen.findByRole('radio', { name: 'Hold' }));
            fireEvent.click(screen.getByRole('button', { name: 'Put on hold' }));
            expect(await screen.findByRole('status')).toHaveTextContent('Put on hold.');
            await waitFor(() => expect(apiClient.get.mock.calls.filter((c) => c[0] === '/applications/my-reviews').length).toBeGreaterThan(readsBefore));
            expect(apiClient.patch).toHaveBeenCalledWith('/applications/p1/status', { status: 'on_hold' });
            await waitFor(() => expect(screen.queryByText('Pending Pat')).not.toBeInTheDocument());
        });

        it('a change made elsewhere (the application page, another tab) refreshes the list in place', async () => {
            asRole('hr_admin');
            open();
            await screen.findByText('Pending Pat');
            const reads = () => apiClient.get.mock.calls.filter((c) => c[0] === '/applications/my-reviews').length;
            const before = reads();
            publishApplicationChange('p1', 'shortlist');
            await waitFor(() => expect(reads()).toBe(before + 1));
            // no full-page spinner replaced the list while it re-read
            expect(screen.queryByText('Loading...')).not.toBeInTheDocument();
            expect(screen.getByText('Pending Pat')).toBeInTheDocument();
        });
    });
});
