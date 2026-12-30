import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let demo;
vi.mock('../../hooks/useDemoConfig', () => ({ default: () => demo, useRecordingOff: () => demo.demoMode }));
vi.mock('../../api/apiClient', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../../components/candidate/CandidateLayout', () => ({ CandidateLayout: ({ children }) => <div>{children}</div> }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
import apiClient from '../../api/apiClient';
import MockInterviewHistoryPage from './MockInterviewHistoryPage';

beforeEach(() => {
    apiClient.get.mockImplementation((url) => Promise.resolve({ data: url === '/mock-interviews/my'
        ? [{ id: 'm1', status: 'active', isFreeTrial: true, jobTitle: 'Backend Engineer', rounds: '["chat"]', createdAt: '2026-12-30T00:00:00Z' }]
        : { isUnlocked: false, freeTrialAvailable: false } }));
});
afterEach(cleanup);
const open = () => render(<MemoryRouter><MockInterviewHistoryPage /></MemoryRouter>);

it('never says the free mock is used up in the demo, where each one is free', async () => {
    demo = { loaded: true, demoMode: true };
    open();
    expect(await screen.findByText('Mock interviews are free in this demo.')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Unlock|1 free mock|Action Required/i);
});

it('still asks for a key outside the demo', async () => {
    demo = { loaded: true, demoMode: false };
    open();
    expect(await screen.findByText(/You have used your 1 free mock interview/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Unlock More Mock Interviews/ })).toHaveLength(2);
});
