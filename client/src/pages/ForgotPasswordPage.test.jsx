import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { it, expect, vi, afterEach } from 'vitest';
import '@testing-library/jest-dom';

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('axios', () => ({ default: { post: vi.fn(), get: vi.fn(() => Promise.resolve({ data: {} })) } }));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ toast }) }));
import axios from 'axios';
import ForgotPasswordPage from './ForgotPasswordPage';

afterEach(cleanup);

it('shows the answer of the server and does not claim that an email was sent', async () => {
    const message = 'If an account with that email exists, a password reset link has been sent.';
    axios.post.mockResolvedValue({ data: { message } });
    render(<MemoryRouter><ForgotPasswordPage /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Email Address'), { target: { value: 'someone@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /Send Reset Link/ }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith(message, 'success');
    expect(document.body.textContent).not.toMatch(/We've sent/);
    fireEvent.click(screen.getByRole('button', { name: /Try again/ }));
    expect(screen.getByLabelText('Email Address')).toHaveValue('someone@example.com');
});
