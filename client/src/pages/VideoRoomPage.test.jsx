import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom';
import VideoRoomPage from './VideoRoomPage';

const open = (address) => render(
    <MemoryRouter initialEntries={[address]}><Routes><Route path="/video-room/:roomCode" element={<VideoRoomPage />} /></Routes></MemoryRouter>
);
// The server names the interview only for staff, or once the invite is checked.
beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async (url, options) => {
        const answer = url.endsWith('/verify-guest') ? { valid: true, candidateName: 'Meera', roomTitle: 'Backend Engineer, round 2' }
            : url.endsWith('/ice-servers') ? { iceServers: [] }
                : { room: { status: 'waiting', title: options?.headers?.Authorization ? 'Backend Engineer, round 2' : 'Video Interview' } };
        return { ok: true, status: 200, json: async () => answer };
    }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });
const roomRequest = () => fetch.mock.calls.find(([url]) => url.endsWith('/video-rooms/abc'));

describe('the name of the interview in the lobby', () => {
    it('is asked for with the sign-in of the host', async () => {
        localStorage.setItem('token', 't1');
        localStorage.setItem('user', JSON.stringify({ role: 'recruitment_manager', name: 'Asha' }));
        open('/video-room/abc?role=host');
        expect(await screen.findByText('Backend Engineer, round 2')).toBeInTheDocument();
        expect(roomRequest()[1].headers.Authorization).toBe('Bearer t1');
    });

    it('comes with the checked invite for a guest', async () => {
        open('/video-room/abc?token=g1');
        expect(await screen.findByText('Backend Engineer, round 2')).toBeInTheDocument();
        expect(roomRequest()[1]).toBeUndefined();
    });
});
