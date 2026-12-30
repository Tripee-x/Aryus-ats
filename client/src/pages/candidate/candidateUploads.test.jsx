import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom';

const { api, toast } = vi.hoisted(() => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() }, toast: vi.fn() }));
vi.mock('../../api/apiClient', () => ({ default: api }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../../hooks/useDemoConfig', () => ({
    default: () => ({ loaded: true, demoMode: true, recordingOff: true, accounts: [], hiddenModules: [] }),
    useRecordingOff: () => true,
}));
vi.mock('../../components/candidate/CandidateLayout', () => ({ CandidateLayout: ({ children }) => <div>{children}</div> }));

import ApplicationFormPage from './ApplicationFormPage';
import CandidateSettingsPage from './CandidateSettingsPage';
import JobsListingPage from './JobsListingPage';

const USER = { id: 'u1', name: 'Asha Rao', email: 'asha@example.com', roles: ['candidate'] };
const JOB = { id: 'j1', title: 'React Developer', status: 'published', screeningQuestions: [] };
let answers;

function pdf(bytes) {
    const file = new File(['%PDF-1.4'], 'resume.pdf', { type: 'application/pdf' });
    Object.defineProperty(file, 'size', { value: bytes });
    return file;
}

async function mount(path, element, url) {
    await act(async () => {
        render(<MemoryRouter initialEntries={[url]}><Routes><Route path={path} element={element} /><Route path="*" element={<p>elsewhere</p>} /></Routes></MemoryRouter>);
    });
}
const mountForm = () => mount('/jobs/:id/apply', <ApplicationFormPage />, '/jobs/j1/apply');
const choose = async (selector, file) => act(async () => {
    fireEvent.change(document.querySelector(selector), { target: { files: [file] } });
});

beforeEach(() => {
    localStorage.setItem('token', 't');
    localStorage.setItem('user', JSON.stringify(USER));
    answers = { '/jobs/j1': JOB, '/user': USER, '/applications/my': [], '/jobs/public': [], '/candidate-ai/status': {} };
    api.get.mockImplementation(async (url) => {
        const data = answers[url.split('?')[0]];
        if (data instanceof Error) throw data;
        return { data: data ?? [] };
    });
    window.scrollTo = vi.fn();
});
afterEach(() => { cleanup(); vi.clearAllMocks(); localStorage.clear(); });

describe('resume pickers', () => {
    it('application form: refuses a file over 4 MB beside the picker, without a request', async () => {
        await mountForm();
        await choose('#resume-file', pdf(5 * 1024 * 1024));
        expect(screen.getByRole('alert')).toHaveTextContent(/4 MB/);
        expect(screen.queryByText(/resume\.pdf attached/)).toBeNull();
        expect(api.post).not.toHaveBeenCalled();
    });

    it('application form: a file that fits is read, and clears the message', async () => {
        api.post.mockResolvedValue({ data: {} });
        await mountForm();
        await choose('#resume-file', pdf(5 * 1024 * 1024));
        await choose('#resume-file', pdf(1024));
        expect(screen.queryByRole('alert')).toBeNull();
        expect(api.post).toHaveBeenCalledWith('/applications/parse-resume', expect.any(FormData), expect.anything());
        expect(screen.getByText(/resume\.pdf attached/)).toBeInTheDocument();
    });

    it('application form: a file picked before the profile loads stays chosen', async () => {
        api.post.mockResolvedValue({ data: {} });
        let finish;
        const slow = new Promise((resolve) => { finish = resolve; });
        api.get.mockImplementation(async (url) => {
            if (url === '/user') { await slow; return { data: { ...USER, resumeUrl: 'https://files.example/old.pdf' } }; }
            return { data: answers[url] ?? [] };
        });
        await mountForm();
        await choose('#resume-file', pdf(1024));
        await act(async () => { finish(); });
        expect(screen.getByText(/Saved Resumes/)).toBeInTheDocument();
        expect(screen.getByText(/resume\.pdf attached/)).toBeInTheDocument();
    });

    it('settings: refuses a file over 4 MB beside the picker, without a request', async () => {
        await mount('/s', <CandidateSettingsPage />, '/s');
        await choose('input[aria-label="Resume PDF"]', pdf(5 * 1024 * 1024));
        expect(screen.getByRole('alert')).toHaveTextContent(/4 MB/);
        expect(api.post).not.toHaveBeenCalled();
    });
});

describe('failed loads', () => {
    it('application form says the job could not be loaded', async () => {
        answers['/jobs/j1'] = Object.assign(new Error('x'), { response: { status: 404, data: {} } });
        await mountForm();
        expect(screen.getByText('This job is no longer available.')).toBeInTheDocument();
    });

    it('a staff account is told to apply as a candidate', async () => {
        localStorage.setItem('user', JSON.stringify({ ...USER, role: 'recruiter' }));
        await mountForm();
        expect(screen.getByRole('alert')).toHaveTextContent(/Sign in as a candidate/);
    });

    it('settings cannot be saved over a profile that did not load', async () => {
        answers['/user'] = new Error('offline');
        await mount('/s', <CandidateSettingsPage />, '/s');
        expect(screen.getByRole('alert')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /save/i })).toBeDisabled();
    });

    it('the job list offers a retry instead of saying there are no jobs', async () => {
        answers['/jobs/public'] = new Error('offline');
        await mount('/jobs', <JobsListingPage />, '/jobs');
        expect(screen.getByRole('alert')).toBeInTheDocument();
        answers['/jobs/public'] = [JOB];
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /try again/i })); });
        expect(screen.getByText('React Developer')).toBeInTheDocument();
    });
});
