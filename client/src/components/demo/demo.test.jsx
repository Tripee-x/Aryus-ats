import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom';

const get = vi.fn();
const post = vi.fn();
const toast = vi.fn();
vi.mock('axios', () => ({ default: { get: (...args) => get(...args), post: (...args) => post(...args) } }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../../hooks/usePermissions', () => ({ usePermissions: () => ({ refreshPermissions: async () => {} }) }));

const DEMO = {
    demoMode: true,
    liveAi: false,
    notice: 'This is a public demo.',
    hiddenModules: ['client_pool'],
    accounts: [
        { key: 'manager', label: 'Recruitment manager', role: 'recruitment_manager' },
        { key: 'recruiter', label: 'Recruiter', role: 'recruiter' },
        { key: 'candidate', label: 'Candidate', role: 'candidate' },
    ],
};
const SESSION = { data: { token: 't1', user: { id: 'u1', name: 'Demo user', role: 'recruiter' } } };
const refused = (status, error) => Object.assign(new Error('refused'), { response: { status, data: { error } } });
const role = (name) => screen.getByRole('button', { name });

// The hook keeps its answer for the life of the page, so each test loads it fresh.
async function mount(path = '/login') {
    vi.resetModules();
    const { default: DemoBanner } = await import('./DemoBanner');
    const { default: DemoGate } = await import('./DemoGate');
    const { MemoryRouter, Routes, Route, useLocation } = await import('react-router-dom');
    const Where = () => { const { pathname, search } = useLocation(); return <output>{pathname + search}</output>; };
    await act(async () => {
        render(
            <MemoryRouter initialEntries={[path]}>
                <DemoBanner />
                <Where />
                <Routes>
                    <Route path="/login" element={<DemoGate><form aria-label="Email sign-in" /></DemoGate>} />
                    <Route path="*" element={null} />
                </Routes>
            </MemoryRouter>,
        );
    });
}
const where = () => document.querySelector('output').textContent;

beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    get.mockResolvedValue({ data: DEMO });
    post.mockResolvedValue(SESSION);
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('sign-in pages', () => {
    it.each([
        ['the server is not a demo', () => get.mockResolvedValue({ data: { demoMode: false } })],
        ['the request fails', () => get.mockRejectedValue(new Error('offline'))],
        ['the answer is not a config', () => get.mockResolvedValue({ data: '<!doctype html>' })],
    ])('show the normal form and no demo parts when %s', async (_name, arrange) => {
        arrange();
        await mount();
        expect(screen.getByRole('form', { name: 'Email sign-in' })).toBeInTheDocument();
        expect(screen.queryByRole('button')).toBeNull();
        expect(document.documentElement).not.toHaveClass('has-demo-bar');
    });

    it('show neither the form nor the picker before the server has answered', async () => {
        get.mockReturnValue(new Promise(() => {}));
        await mount();
        expect(screen.queryByRole('form')).toBeNull();
        expect(screen.queryByText(/choose a role/i)).toBeNull();
    });

    it('show three roles and no email or password field in the demo', async () => {
        await mount();
        expect(get).toHaveBeenCalledTimes(1);
        expect([/^Recruitment manager/, /^Recruiter/, /^Candidate/].map(role)).toHaveLength(3);
        expect(document.querySelector('input')).toBeNull();
        expect(screen.getByRole('link', { name: 'sign in with email' })).toHaveAttribute('href', '/login?with=email');
        expect(screen.getByRole('link', { name: 'Register as a candidate' })).toHaveAttribute('href', '/register');
    });

    it('keep the email form for a visitor with their own test account', async () => {
        await mount('/login?with=email');
        expect(screen.getByRole('form', { name: 'Email sign-in' })).toBeInTheDocument();
    });
});

describe('opening the demo as a role', () => {
    it.each([
        ['/login', /^Recruiter/, 'recruiter', '/admin'],
        ['/login', /^Candidate/, 'candidate', '/candidate/dashboard'],
        ['/login?redirect=%2Fadmin%2Fjobs%3Fstatus%3Dopen', /^Recruitment manager/, 'manager', '/admin/jobs?status=open'],
        ['/login?redirect=%2Fadmin%2Fjobs', /^Candidate/, 'candidate', '/candidate/dashboard'],
        ['/login?redirect=https%3A%2F%2Fevil.example', /^Recruiter/, 'recruiter', '/admin'],
    ])('from %s with %s', async (path, button, key, landing) => {
        await mount(path);
        await act(async () => { fireEvent.click(role(button)); });
        expect(post).toHaveBeenCalledWith(expect.stringMatching(/\/demo\/session$/), { role: key });
        expect(localStorage.getItem('token')).toBe('t1');
        expect(where()).toBe(landing);
    });

    it('says who the requested page is for', async () => {
        await mount('/login?redirect=%2Fjobs%2F1%2Fapply');
        expect(screen.getByText(/is for candidates/)).toBeInTheDocument();
    });

    it.each([[429, 'Too many demo sessions. Try again in an hour.'], [503, 'The demo is resetting. Try again in a minute.']])('shows the message of a %i answer and lets the visitor retry', async (status, message) => {
        post.mockRejectedValue(refused(status, message));
        await mount();
        await act(async () => { fireEvent.click(role(/^Recruiter/)); });
        expect(screen.getByRole('alert')).toHaveTextContent(message);
        expect(role(/^Recruiter/)).toBeEnabled();
        expect(localStorage.getItem('token')).toBeNull();
        expect(where()).toBe('/login');
    });
});

describe('demo banner', () => {
    const signIn = () => localStorage.setItem('user', JSON.stringify({ id: 'u2', role: 'recruiter', demoRole: 'recruiter' }));

    it('has no role switch while signed out', async () => {
        await mount('/');
        expect(screen.getByText(DEMO.notice)).toBeInTheDocument();
        expect(screen.queryByRole('group', { name: 'Switch demo role' })).toBeNull();
    });

    it('marks the current role and switches to another', async () => {
        signIn();
        await mount('/admin');
        expect(role('Recruiter')).toHaveAttribute('aria-pressed', 'true');
        await act(async () => { fireEvent.click(role('Candidate')); });
        expect(post).toHaveBeenCalledWith(expect.any(String), { role: 'candidate' });
        expect(JSON.parse(localStorage.getItem('user')).demoRole).toBe('candidate');
    });

    it('keeps the current session when the switch is refused', async () => {
        signIn();
        post.mockRejectedValue(refused(429, 'Too many demo sessions.'));
        await mount('/admin');
        await act(async () => { fireEvent.click(role('Candidate')); });
        expect(toast).toHaveBeenCalledWith('Too many demo sessions.', 'error');
        expect(JSON.parse(localStorage.getItem('user')).demoRole).toBe('recruiter');
        expect(role('Candidate')).toBeEnabled();
    });

    it('keeps the notice dismissed for the session, but not the role switch', async () => {
        await mount('/');
        expect(document.documentElement).toHaveClass('has-demo-bar');
        fireEvent.click(role('Dismiss demo notice'));
        expect(screen.queryByText(DEMO.notice)).toBeNull();
        expect(document.documentElement).not.toHaveClass('has-demo-bar');
        cleanup();
        signIn();
        await mount('/admin');
        expect(screen.queryByText(DEMO.notice)).toBeNull();
        expect(role('Candidate')).toBeInTheDocument();
    });
});
