import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { NotificationProvider } from './NotificationContext';
import apiClient from '../api/apiClient';

const { io, socket } = vi.hoisted(() => {
    const socket = { on: vi.fn(), disconnect: vi.fn() };
    return { socket, io: vi.fn(() => socket) };
});
vi.mock('socket.io-client', () => ({ io }));
vi.mock('../api/apiClient', () => ({ default: { get: vi.fn(() => Promise.resolve({ data: {} })), post: vi.fn() } }));

let go;
const Page = () => {
    const navigate = useNavigate();
    useEffect(() => { go = navigate; }, [navigate]);
    return null;
};
const start = async (user) => {
    if (user) {
        localStorage.setItem('token', 't');
        localStorage.setItem('user', JSON.stringify(user));
    }
    render(<MemoryRouter><NotificationProvider><Page /></NotificationProvider></MemoryRouter>);
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
};

beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); });
afterEach(cleanup);

describe('NotificationProvider', () => {
    it.each([
        ['a visitor', null],
        ['a candidate', { id: '1', role: 'candidate' }],
        ['a candidate whose sign-in answer had no role', { id: '1', roles: [null] }],
    ])('does not connect or ask for counts for %s', async (_who, user) => {
        await start(user);
        expect(io).not.toHaveBeenCalled();
        expect(apiClient.get).not.toHaveBeenCalled();
    });

    it('keeps one connection for staff while they change page', async () => {
        await start({ id: '1', role: 'recruiter' });
        await waitFor(() => expect(io).toHaveBeenCalledTimes(1));
        await act(async () => go('/admin/candidate/app-1'));
        expect(io).toHaveBeenCalledTimes(1);
        expect(socket.disconnect).not.toHaveBeenCalled();
    });

    it('knows the current page: no popup for the chat that is open', async () => {
        await start({ id: '1', role: 'recruiter' });
        await waitFor(() => expect(io).toHaveBeenCalled());
        const receive = socket.on.mock.calls.find(([event]) => event === 'chat-notification')[1];
        await act(async () => go('/admin/candidate/app-1'));
        await act(async () => receive({ id: 'n1', applicationId: 'app-1', authorId: '2', content: 'hello' }));
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        await act(async () => receive({ id: 'n2', applicationId: 'app-2', authorId: '2', content: 'other' }));
        expect(screen.getByRole('alert')).toHaveTextContent('other');
    });
});
