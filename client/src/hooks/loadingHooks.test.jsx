import { renderHook, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../api/apiClient', () => ({ default: { get: vi.fn() } }));
import apiClient from '../api/apiClient';
import useApplicantList from './useApplicantList';
import useAuthedFileUrl from './useAuthedFileUrl';
import useCountdown from './useCountdown';
import useCompanyList from './useCompanyList';
import useSession from './useSession';

// Each request stays open until the test answers it.
let requests;
beforeEach(() => {
    requests = [];
    apiClient.get.mockImplementation((url, options) => new Promise((resolve, reject) => { requests.push({ url, options, resolve, reject }); }));
});
afterEach(() => { vi.clearAllMocks(); localStorage.clear(); });
const answer = (index, data) => act(async () => { requests[index].resolve({ data }); });

describe('useApplicantList', () => {
    const filters = (patch) => ({ jobId: '', status: '', search: '', includeRejected: false, ...patch });

    it('sends only the filters in use and leaves rejected applicants out', async () => {
        const first = filters();
        const { result } = renderHook(() => useApplicantList(first));
        expect(result.current.loading).toBe(true);
        expect(requests[0]).toMatchObject({ url: '/applications/all', options: { params: { includeRejected: false } } });
        await answer(0, [{ id: 1, status: 'applied' }, { id: 2, status: 'rejected' }, { id: 3, status: 'applied', companySelectionStatus: 'rejected' }]);
        expect(result.current).toMatchObject({ loading: false, applications: [{ id: 1 }], error: '' });
    });

    it('keeps rejected applicants when that status is chosen', async () => {
        const chosen = filters({ status: 'rejected', jobId: 'j1' });
        const { result } = renderHook(() => useApplicantList(chosen));
        expect(requests[0]).toMatchObject({ url: '/applications/job/j1', options: { params: { status: 'rejected', includeRejected: true } } });
        await answer(0, [{ id: 2, status: 'rejected' }]);
        expect(result.current.applications).toHaveLength(1);
    });

    it('ignores the late answer to an earlier filter', async () => {
        const { result, rerender } = renderHook(({ value }) => useApplicantList(value), { initialProps: { value: filters() } });
        rerender({ value: filters({ status: 'hired' }) });
        await answer(1, [{ id: 9, status: 'hired' }]);
        await answer(0, [{ id: 1, status: 'applied' }]);
        expect(result.current.applications).toEqual([{ id: 9, status: 'hired' }]);
    });

    it('reports a failure, and clears it while the list loads again', async () => {
        const { result, rerender } = renderHook(({ value }) => useApplicantList(value), { initialProps: { value: filters() } });
        await act(async () => { requests[0].reject({ response: { data: { error: 'No access.' } } }); });
        expect(result.current).toMatchObject({ loading: false, applications: [], error: 'No access.' });
        rerender({ value: filters() });
        expect(result.current).toMatchObject({ loading: true, error: '' });
    });
});

describe('useCompanyList', () => {
    it('never shows the rows of the previous company', async () => {
        const { result, rerender } = renderHook(({ id }) => useCompanyList(id, 'groups'), { initialProps: { id: 'a' } });
        await answer(0, [{ id: 'g-a' }]);
        expect(result.current).toEqual({ rows: [{ id: 'g-a' }], loading: false });
        rerender({ id: 'b' });
        expect(result.current).toEqual({ rows: [], loading: true });
        rerender({ id: 'c' });
        await answer(2, [{ id: 'g-c' }]);
        await answer(1, [{ id: 'g-b' }]);
        expect(result.current.rows).toEqual([{ id: 'g-c' }]);
        rerender({ id: '' });
        expect(result.current).toEqual({ rows: [], loading: false });
    });

    it('is empty when the request fails', async () => {
        const { result } = renderHook(() => useCompanyList('a', 'spocs'));
        await act(async () => { requests[0].reject(new Error('offline')); });
        expect(result.current).toEqual({ rows: [], loading: false });
    });
});

describe('useAuthedFileUrl', () => {
    beforeEach(() => {
        let count = 0;
        URL.createObjectURL = vi.fn(() => `blob:${++count}`);
        URL.revokeObjectURL = vi.fn();
    });

    it('passes an outside address through and asks for nothing', () => {
        const { result } = renderHook(() => useAuthedFileUrl('https://files.example/cv.pdf'));
        expect(result.current).toEqual({ url: 'https://files.example/cv.pdf', loading: false, error: null });
        expect(requests).toHaveLength(0);
    });

    it('loads our own file again after its blob address was released', async () => {
        const { result, rerender } = renderHook(({ url }) => useAuthedFileUrl(url), { initialProps: { url: '/api/files/a' } });
        expect(result.current.loading).toBe(true);
        await answer(0, new Blob(['a']));
        expect(result.current.url).toBe('blob:1');
        rerender({ url: null });
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:1');
        expect(result.current).toEqual({ url: null, loading: false, error: null });
        rerender({ url: '/api/files/a' });
        expect(result.current).toEqual({ url: null, loading: true, error: null });
        await answer(1, new Blob(['a']));
        expect(result.current.url).toBe('blob:2');
    });

    it('explains a missing file', async () => {
        const { result } = renderHook(() => useAuthedFileUrl('/api/files/a'));
        await act(async () => { requests[0].reject({ response: { status: 404 } }); });
        await waitFor(() => expect(result.current).toEqual({ url: null, loading: false, error: 'This file could not be found.' }));
    });
});

describe('useSession', () => {
    it('follows a sign-in and a sign-out', () => {
        const { result } = renderHook(() => useSession());
        expect(result.current).toEqual({ token: null, user: {} });
        act(() => { localStorage.setItem('token', 't'); localStorage.setItem('user', '{"id":"1","role":"recruiter"}'); window.dispatchEvent(new Event('auth-change')); });
        expect(result.current).toEqual({ token: 't', user: { id: '1', role: 'recruiter' } });
        act(() => { localStorage.clear(); window.dispatchEvent(new Event('auth-change')); });
        expect(result.current).toEqual({ token: null, user: {} });
    });
});

describe('useCountdown', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime('2026-10-01T10:00:00Z'); });
    afterEach(() => { vi.useRealTimers(); });

    it('opens the room half an hour before the start', () => {
        const { result } = renderHook(() => useCountdown('2026-10-01T10:30:02Z'));
        expect(result.current).toEqual({ text: '30m 2s', now: false, soon: false });
        act(() => { vi.advanceTimersByTime(2000); });
        expect(result.current).toEqual({ text: '30m 0s', now: false, soon: true });
        act(() => { vi.advanceTimersByTime(30 * 60 * 1000); });
        expect(result.current).toEqual({ text: '', now: true, soon: true });
    });

    it('stays closed while there is no time', () => {
        const { result } = renderHook(() => useCountdown(null));
        expect(result.current).toEqual({ text: '', now: false, soon: false });
    });
});
