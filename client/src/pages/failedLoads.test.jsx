import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import axios from 'axios';
import apiClient from '../api/apiClient';
import { ToastProvider } from '../components/ToastProvider';

vi.mock('../components/ats/AdminSidebar', () => ({ default: () => null }));
vi.mock('../hooks/useNotifications', () => ({ useNotifications: () => ({ candidateUnreadMap: {}, notifications: [], unreadCount: 0 }) }));

const sentence = 'Something went wrong on our side.';
const refused = () => Promise.reject({ response: { status: 500, data: { error: sentence } } });

beforeEach(() => {
    localStorage.setItem('token', 't');
    localStorage.setItem('user', JSON.stringify({ role: 'super_admin', roles: ['super_admin'] }));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(apiClient, 'get').mockImplementation(refused);
    vi.spyOn(axios, 'get').mockImplementation(refused);
});
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

// Every page that lists or edits stored data: after a server error it shows the error and a
// retry button, never an empty list or an empty form that could be saved over the real values.
const pages = [
    ['admin dashboard', () => import('./admin/AdminDashboardPage')],
    ['jobs', () => import('./admin/JobsListPage')],
    ['edit a job', () => import('./admin/JobFormPage')],
    ['applicants', () => import('./admin/ApplicantsPage')],
    ['volume hiring', () => import('./admin/VolumeHiringPage')],
    ['companies', () => import('./admin/CompanyListPage')],
    ['company', () => import('./admin/CompanyDetailPage')],
    ['edit a company', () => import('./admin/CompanyFormPage')],
    ['work orders', () => import('./admin/WorkOrdersPage')],
    ['work order', () => import('./admin/WorkOrderFormPage')],
    ['client submissions', () => import('./admin/ClientTrackerPage')],
    ['client feedback', () => import('./admin/ClientFeedbackPage')],
    ['interviews', () => import('./admin/InterviewManagementPage')],
    ['follow-ups', () => import('./admin/FollowUpsPage')],
    ['roles', () => import('./admin/RolesPermissionsPage')],
    ['staff', () => import('./admin/StaffManagementPage')],
    ['settings', () => import('./admin/AdminSettingsPage')],
    ['AI usage', () => import('./admin/AiUsagePage')],
    ['candidate', () => import('./admin/CandidateDetailPage')],
    ['candidate profile', () => import('./admin/CandidateProfilePage')],
    ['single upload', () => import('./admin/ManualUploadPage')],
    ['bulk upload', () => import('./admin/BulkUploadPage')],
    ['interview history', () => import('./InterviewHistoryPage')],
    ['interview invite', () => import('./candidate/CandidateInterviewInvitePage')],
    ['mock interview setup', () => import('./candidate/MockInterviewSetupPage')],
];

it.each(pages)('%s: a failed load shows the error and a retry button', async (_name, load) => {
    const { default: Page } = await load();
    render(
        <MemoryRouter initialEntries={['/x/1/1/1/1']}>
            <ToastProvider>
                <Routes><Route path="/x/:id/:applicationId/:userId/:jobId" element={<Page />} /></Routes>
            </ToastProvider>
        </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Try again' }).length).toBeGreaterThan(0));
    expect(screen.getAllByRole('alert').some((box) => box.textContent.includes(sentence))).toBe(true);
    expect(document.body.textContent).not.toMatch(/\bNo [\w ]{0,40}(found|yet)\b|No published jobs/);
}, 15_000);
