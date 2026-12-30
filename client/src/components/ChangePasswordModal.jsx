import { useState } from 'react';
import axios from 'axios';
import { API_BASE } from '../api/apiBase';


export default function ChangePasswordModal({ onPasswordChanged }) {
    const [newPassword, setNewPassword]     = useState('');
    const [confirmPassword, setConfirm]     = useState('');
    const [showNew, setShowNew]             = useState(false);
    const [showConfirm, setShowConfirm]     = useState(false);
    const [loading, setLoading]             = useState(false);
    const [error, setError]                 = useState('');

    const handleSubmit = async (e) => {
        e.preventDefault();
        setError('');

        if (newPassword.length < 6) {
            setError('Password must be at least 6 characters.');
            return;
        }
        if (newPassword !== confirmPassword) {
            setError('Passwords do not match.');
            return;
        }

        setLoading(true);
        try {
            const token = localStorage.getItem('token');
            await axios.post(
                `${API_BASE}/auth/change-password`,
                { newPassword },
                { headers: { Authorization: `Bearer ${token}` } }
            );
            onPasswordChanged();
        } catch (err) {
            setError(err.response?.data?.error || 'Failed to change password. Please try again.');
        } finally {
            setLoading(false);
        }
    };

    const strength = (() => {
        if (!newPassword) return null;
        let score = 0;
        if (newPassword.length >= 8)              score++;
        if (/[A-Z]/.test(newPassword))            score++;
        if (/[0-9]/.test(newPassword))            score++;
        if (/[^A-Za-z0-9]/.test(newPassword))     score++;
        if (score <= 1) return { label: 'Weak',   color: 'bg-red-400',    w: 'w-1/4' };
        if (score === 2) return { label: 'Fair',   color: 'bg-amber-400',  w: 'w-2/4' };
        if (score === 3) return { label: 'Good',   color: 'bg-blue-400',   w: 'w-3/4' };
        return              { label: 'Strong', color: 'bg-emerald-500', w: 'w-full' };
    })();

    return (
        /* Full-screen overlay — cannot be dismissed */
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm px-4">
            <div role="dialog" aria-modal="true" aria-labelledby="set-password-title" className="w-full max-w-md max-h-[92vh] overflow-y-auto bg-white rounded-2xl shadow-2xl">

                {/* Header */}
                <div className="bg-gradient-to-r from-indigo-600 to-violet-600 px-6 py-5">
                    <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-xl bg-white/20 flex items-center justify-center">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
                                <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
                            </svg>
                        </div>
                        <div>
                            <h2 id="set-password-title" className="text-white font-bold text-base">Set Your Password</h2>
                            <p className="text-indigo-200 text-xs mt-0.5">You logged in with a temporary password</p>
                        </div>
                    </div>
                </div>

                {/* Body */}
                <div className="px-6 py-5">
                    <div className="mb-5 px-4 py-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-sm">
                        For your security, you must set a permanent password before continuing. You will be redirected to login after this step.
                    </div>

                    <form onSubmit={handleSubmit} className="space-y-4">
                        {/* New password */}
                        <div>
                            <label htmlFor="new-password" className="block text-sm font-semibold text-slate-700 mb-1.5">New Password</label>
                            <div className="relative">
                                <input
                                    id="new-password"
                                    type={showNew ? 'text' : 'password'}
                                    value={newPassword}
                                    onChange={e => setNewPassword(e.target.value)}
                                    placeholder="Enter new password"
                                    required
                                    className="w-full h-10 px-3.5 pr-10 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400"
                                />
                                <button type="button" aria-label={showNew ? 'Hide password' : 'Show password'} onClick={() => setShowNew(v => !v)}
                                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600">
                                    {showNew
                                        ? <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
                                        : <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                                    }
                                </button>
                            </div>
                            {/* Strength bar */}
                            {strength && (
                                <div className="mt-1.5">
                                    <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                                        <div className={`h-full rounded-full transition-all duration-300 ${strength.color} ${strength.w}`} />
                                    </div>
                                    <p className={`text-[0.7rem] mt-0.5 font-semibold ${strength.color.replace('bg-', 'text-').replace('-400', '-600').replace('-500', '-600')}`}>{strength.label}</p>
                                </div>
                            )}
                        </div>

                        {/* Confirm password */}
                        <div>
                            <label htmlFor="confirm-password" className="block text-sm font-semibold text-slate-700 mb-1.5">Confirm Password</label>
                            <div className="relative">
                                <input
                                    id="confirm-password"
                                    type={showConfirm ? 'text' : 'password'}
                                    value={confirmPassword}
                                    onChange={e => setConfirm(e.target.value)}
                                    placeholder="Re-enter new password"
                                    required
                                    className="w-full h-10 px-3.5 pr-10 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400"
                                />
                                <button type="button" aria-label={showConfirm ? 'Hide password' : 'Show password'} onClick={() => setShowConfirm(v => !v)}
                                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600">
                                    {showConfirm
                                        ? <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
                                        : <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                                    }
                                </button>
                            </div>
                            {confirmPassword && newPassword !== confirmPassword && (
                                <p className="text-[0.7rem] text-red-500 mt-0.5 font-medium">Passwords do not match</p>
                            )}
                        </div>

                        {error && (
                            <div role="alert" className="px-3 py-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">{error}</div>
                        )}

                        <button
                            type="submit"
                            disabled={loading || !newPassword || !confirmPassword}
                            className="w-full h-11 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-bold text-sm transition-all shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5 disabled:opacity-60 disabled:cursor-not-allowed disabled:translate-y-0"
                        >
                            {loading ? 'Saving…' : 'Set Password & Continue'}
                        </button>
                    </form>
                </div>
            </div>
        </div>
    );
}
