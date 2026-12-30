import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import apiClient from '../../api/apiClient';
import { ToastProvider } from '../../components/ToastProvider';
import CandidateDetailPage from './CandidateDetailPage';

vi.mock('../../components/ats/AdminSidebar', () => ({ default: () => null }));
vi.mock('../../hooks/useNotifications', () => ({ useNotifications: () => ({ candidateUnreadMap: {}, notifications: [], unreadCount: 0 }) }));

let app;
beforeEach(() => {
    app = {
        id: 'a1', status: 'applied', pipelineStage: 'ats_review', atsScore: null, atsFailureReason: 'The model did not answer. Retry.',
        candidate: { name: 'Meera Rao', email: 'meera@example.com' },
        job: { id: 'j1', title: 'Node.js Developer', pipelineConfig: JSON.stringify({ stages: ['shortlist', 'manager_approval', 'real_interview'] }) },
    };
    vi.spyOn(apiClient, 'get').mockImplementation((url) => (url === '/applications/a1'
        ? Promise.resolve({ data: app })
        : url === '/jobs/pipeline-stages'
            ? Promise.resolve({ data: { stages: ['shortlist', 'manager_approval', 'ai_round', 'real_interview'].map((key) => ({ key, label: key })) } })
            : Promise.reject({ response: { status: 404, data: {} } })));
});
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

const open = async (role) => {
    localStorage.setItem('token', 't');
    localStorage.setItem('user', JSON.stringify({ id: 'u1', role, roles: [role] }));
    render(
        <MemoryRouter initialEntries={['/admin/candidate/a1']}>
            <ToastProvider><Routes><Route path="/admin/candidate/:id" element={<CandidateDetailPage />} /></Routes></ToastProvider>
        </MemoryRouter>,
    );
    await screen.findAllByText('Meera Rao');
};

it.each([['recruitment_manager', true], ['recruiter', false]])('offers Re-score to a %s: %s', async (role, offered) => {
    await open(role);
    expect((await screen.findAllByText('Not scored')).length).toBeGreaterThan(0);
    expect(screen.queryAllByRole('button', { name: 'Re-score' }).length > 0).toBe(offered);
});

it('shows the AI round as the current stage on a job that does not list one', async () => {
    app.pipelineStage = 'ai_round';
    await open('recruitment_manager');
    expect((await screen.findAllByText('AI Round')).length).toBeGreaterThan(0);
    expect((await screen.findAllByText('Current')).length).toBeGreaterThan(0);
});
