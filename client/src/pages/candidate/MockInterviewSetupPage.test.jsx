import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom';

vi.mock('../../api/apiClient', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../../components/candidate/CandidateLayout', () => ({ CandidateLayout: ({ children }) => <div>{children}</div> }));
import apiClient from '../../api/apiClient';
import MockInterviewSetupPage from './MockInterviewSetupPage';

let finishStart;
beforeEach(() => {
    apiClient.get.mockImplementation((url) => Promise.resolve({ data: url === '/jobs/public' ? [{ id: 'j1', title: 'Backend Engineer', requiredSkills: '[]' }] : { isUnlocked: true } }));
    apiClient.post.mockImplementation((url) => (url === '/mock-interviews'
        ? Promise.resolve({ data: { id: 'm1', isFreeTrial: true } })
        : new Promise((resolve, reject) => { finishStart = { resolve, reject }; })));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const starts = () => apiClient.post.mock.calls.filter(([url]) => url === '/mock-interviews/m1/pay').length;

async function openLastStep() {
    render(
        <MemoryRouter initialEntries={['/setup']}>
            <Routes><Route path="/setup" element={<MockInterviewSetupPage />} /><Route path="/mcq/i1" element={<p>First question</p>} /></Routes>
        </MemoryRouter>
    );
    fireEvent.click(await screen.findByText('Backend Engineer'));
    fireEvent.click(screen.getByRole('button', { name: /Configure Rounds|Next|Continue/ }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Review/ })); });
    return screen.findByRole('button', { name: 'Start Free Mock Interview' });
}

describe('starting a mock interview', () => {
    it('says how long it can take, and starts once however often it is clicked', async () => {
        const button = await openLastStep();
        expect(screen.getByRole('status')).toBeEmptyDOMElement();
        act(() => { button.click(); button.click(); });
        fireEvent.click(button);
        expect(starts()).toBe(1);
        expect(button).toBeDisabled();
        expect(screen.getByRole('status')).toHaveTextContent('about half a minute');
        await act(async () => { finishStart.resolve({ data: { nextRoute: '/mcq/i1', mcqQuestions: [] } }); });
        expect(screen.getByText('First question')).toBeInTheDocument();
    });

    it('can be tried again after a failure', async () => {
        const button = await openLastStep();
        fireEvent.click(button);
        await act(async () => { finishStart.reject({ response: { data: { error: 'The AI did not answer.' } } }); });
        expect(screen.getByText('The AI did not answer.')).toBeInTheDocument();
        expect(screen.getByRole('status')).toBeEmptyDOMElement();
        fireEvent.click(button);
        expect(starts()).toBe(2);
    });
});
