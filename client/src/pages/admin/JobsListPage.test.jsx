import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, afterEach } from 'vitest';
import '@testing-library/jest-dom';

vi.mock('../../api/apiClient', () => ({ default: { get: vi.fn() } }));
vi.mock('./AdminDashboardPage', () => ({ AdminLayout: ({ children }) => <div>{children}</div> }));
// Both roles have the module permission, as they do in the demo.
vi.mock('../../hooks/usePermissions', () => ({ usePermissions: () => ({ hasPermission: () => true, isModuleHidden: () => false, isAdmin: false }) }));
import apiClient from '../../api/apiClient';
import JobsListPage from './JobsListPage';

afterEach(() => { cleanup(); localStorage.clear(); });

const open = async (role) => {
    localStorage.setItem('user', JSON.stringify({ id: 'u1', role }));
    apiClient.get.mockImplementation(async (url) => ({
        data: { '/user': { id: 'u1', role }, '/jobs': [{ id: 'j1', title: 'Backend Engineer', status: 'open', createdAt: '2026-12-01T00:00:00Z' }] }[url] || [],
    }));
    render(<MemoryRouter><JobsListPage /></MemoryRouter>);
    await screen.findAllByText('Backend Engineer');
};

describe('job actions follow what the server allows', () => {
    it('a recruitment manager can create and edit jobs', async () => {
        await open('recruitment_manager');
        expect(screen.getByRole('button', { name: /Create Job/ })).toBeInTheDocument();
        expect(screen.getAllByTitle('Edit').length).toBeGreaterThan(0);
    });

    it('a recruiter is not offered actions that would be refused', async () => {
        await open('recruiter');
        expect(screen.queryByRole('button', { name: /Create Job/ })).toBeNull();
        expect(screen.queryByTitle('Edit')).toBeNull();
    });
});
