import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import apiClient from '../../api/apiClient';
import { SingleUploadPanel } from './ManualUploadPage';

beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(apiClient, 'get').mockResolvedValue({ data: [{ id: 'j1', title: 'Backend Engineer', status: 'published', screeningQuestions: '[]' }] });
});

describe('single upload', () => {
    it('shows the Confirm step before anything is submitted', async () => {
        const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: {} });
        render(<MemoryRouter><SingleUploadPanel initialJobId="j1" /></MemoryRouter>);
        const next = async (name = 'Continue') => fireEvent.click(await screen.findByRole('button', { name }));
        await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Continue' }).disabled).toBe(false));
        await next();
        await next('Skip Resume & Continue');
        const fill = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
        fill(/name/i, 'Meera Iyer');
        fill(/email/i, 'meera@example.com');
        await next();
        await next();
        const last = screen.getByRole('button', { name: 'Continue' });
        fireEvent.click(last);
        const submit = screen.getByRole('button', { name: /^Submit/ });
        // The same element would carry the click over from Continue to Submit.
        expect(submit).not.toBe(last);
        expect(post).not.toHaveBeenCalled();
    });
});
