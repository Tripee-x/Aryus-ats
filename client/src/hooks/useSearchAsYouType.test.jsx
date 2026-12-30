import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import apiClient from '../api/apiClient';
import ApplicantsPage from '../pages/admin/ApplicantsPage';
import CompanyApplicantsPage from '../pages/company/CompanyApplicantsPage';
import { SEARCH_DELAY_MS } from './useSearchAsYouType';

vi.mock('../pages/admin/AdminDashboardPage', () => ({ AdminLayout: ({ children }) => <div>{children}</div> }));
vi.mock('../components/company/CompanyLayout', () => ({ CompanyLayout: ({ children }) => <div>{children}</div>, default: ({ children }) => <div>{children}</div> }));
vi.mock('./useNotifications', () => ({ useNotifications: () => ({ candidateUnreadMap: {}, notifications: [], unreadCount: 0 }) }));

beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(apiClient, 'get').mockResolvedValue({ data: [] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

const searches = () => apiClient.get.mock.calls.filter(([url]) => url === '/applications/all').map(([, o]) => o.params.search);
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it.each([['staff', ApplicantsPage], ['company', CompanyApplicantsPage]])('%s applicants: loads once the typing pauses, and only once after Enter', async (_name, Page) => {
    render(<MemoryRouter><Page /></MemoryRouter>);
    await wait(0);
    expect(searches()).toEqual([undefined]);
    const box = screen.getByLabelText('Search candidates');

    fireEvent.change(box, { target: { value: 'me' } });
    await wait(SEARCH_DELAY_MS - 50);
    fireEvent.change(box, { target: { value: 'meera' } });
    await wait(SEARCH_DELAY_MS - 50);
    expect(searches()).toHaveLength(1);
    await wait(50);
    expect(searches().slice(1)).toEqual(['meera']);

    fireEvent.change(box, { target: { value: 'aditi' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await wait(SEARCH_DELAY_MS * 2);
    expect(searches().slice(2)).toEqual(['aditi']);
});
