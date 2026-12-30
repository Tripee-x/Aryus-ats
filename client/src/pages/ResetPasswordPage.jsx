import { useState, useEffect } from 'react';
import axios from 'axios';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { AlertCircle, ArrowLeft, ArrowRight, Check, CheckCircle2, Eye, EyeOff, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { useToast } from '../hooks/useToast';
import Loader from '../components/Loader';
import '../marketing/marketing.css';
import { API_BASE } from '../api/apiBase';
import { useEmailSignInPath } from '../hooks/useDemoConfig';


export default function ResetPasswordPage() {
    const signInPath = useEmailSignInPath();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const { toast } = useToast();

    const token = searchParams.get('token') || '';
    const emailParam = searchParams.get('email') || '';

    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [showPass, setShowPass] = useState(false);
    const [loading, setLoading] = useState(false);
    const [validating, setValidating] = useState(true);
    const [alreadyUsed, setAlreadyUsed] = useState(false);
    const [tokenError, setTokenError] = useState('');
    const [success, setSuccess] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        if (!token) {
            setValidating(false);
            return;
        }

        axios.post(`${API_BASE}/auth/validate-reset-token`, { token })
            .then(() => {
                setAlreadyUsed(false);
            })
            .catch(err => {
                const data = err.response?.data;
                if (data?.alreadyUsed) {
                    setAlreadyUsed(true);
                } else {
                    setTokenError(data?.error || 'Password reset link is invalid or has expired.');
                }
            })
            .finally(() => {
                setValidating(false);
            });
    }, [token]);

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!token) {
            toast('Invalid or missing password reset link.', 'error');
            return;
        }
        if (newPassword.length < 6) {
            toast('New password must be at least 6 characters long.', 'error');
            return;
        }
        if (newPassword !== confirmPassword) {
            toast('Passwords do not match. Please re-enter.', 'error');
            return;
        }

        setError('');
        setLoading(true);
        try {
            await axios.post(`${API_BASE}/auth/reset-password`, {
                token,
                newPassword
            });
            setSuccess(true);
            toast('Password reset successfully!', 'success');
        } catch (err) {
            const data = err.response?.data;
            if (data?.alreadyUsed) {
                setAlreadyUsed(true);
            }
            else setError(data?.error || 'The password could not be reset. Please check your connection and try again.');
        } finally {
            setLoading(false);
        }
    };

    if (validating) {
        return (
            <main className="mk-login-page" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Loader text="Verifying reset link…" />
            </main>
        );
    }

    return (
        <main className="mk-login-page">
            {loading && <Loader text="Updating password…" />}

            {/* Left Story Panel */}
            <section className="mk-login-story">
                <span className="mk-eyebrow"><i />Account Security</span>
                <h1>Create a new, <em>strong password.</em></h1>
                <p>Choose a unique password to safeguard your candidate profile, applications, and interview records.</p>

                <div className="mk-login-journey">
                    <div>
                        <span><ShieldCheck size={18} /></span>
                        <b>One-time Link</b>
                        <small>The link from your email can be used once.</small>
                    </div>
                    <div>
                        <span><Lock size={18} /></span>
                        <b>Strong Security</b>
                        <small>Use at least 6 characters with letters and numbers.</small>
                    </div>
                    <div>
                        <span><CheckCircle2 size={18} /></span>
                        <b>Immediate Access</b>
                        <small>Sign in immediately once your new password is set.</small>
                    </div>
                </div>

                <div className="mk-login-proof">
                    <Check size={15} />
                    <span>Each reset link works once and expires.</span>
                </div>
            </section>

            {/* Right Form Panel */}
            <section className="mk-login-panel">
                <div className="mk-login-portals">
                    <Link to="/company-login">Company portal</Link>
                    <Link to="/staff-login">Staff portal</Link>
                </div>

                <div className="mk-login-form-wrap">
                    <button
                        type="button"
                        onClick={() => navigate(signInPath)}
                        className="mk-back-action"
                    >
                        <ArrowLeft size={16} /> Back to Sign In
                    </button>

                    {!token || tokenError ? (
                        <div className="mk-status-card">
                            <div className="mk-status-icon is-error">
                                <AlertCircle size={30} />
                            </div>
                            <h3>Invalid or Expired Link</h3>
                            <p>
                                {tokenError || 'This password reset link is invalid or missing required parameters.'}
                            </p>
                            <div className="mk-status-info-box">
                                Password reset links are valid for one-time use and expire after a set time. Please request a fresh reset link.
                            </div>
                            <button
                                type="button"
                                className="mk-login-submit"
                                style={{ width: '100%', marginTop: '8px' }}
                                onClick={() => navigate('/forgotpassword')}
                            >
                                Request New Link <ArrowRight size={17} />
                            </button>
                        </div>
                    ) : alreadyUsed ? (
                        <div className="mk-status-card">
                            <div className="mk-status-icon is-warning">
                                <KeyRound size={30} />
                            </div>
                            <h3>Link Already Used</h3>
                            <p>
                                This password reset link has already been used. For security, each link can only be used once.
                            </p>
                            <div className="mk-status-info-box">
                                If you still need to change your password, you can request a new reset link at any time.
                            </div>
                            <button
                                type="button"
                                className="mk-login-submit"
                                style={{ width: '100%', marginTop: '8px' }}
                                onClick={() => navigate(signInPath)}
                            >
                                Sign In Now <ArrowRight size={17} />
                            </button>
                            <p className="mk-login-register" style={{ marginTop: '12px' }}>
                                Need a new link? <Link to="/forgotpassword">Request here</Link>
                            </p>
                        </div>
                    ) : success ? (
                        <div className="mk-status-card">
                            <div className="mk-status-icon is-success">
                                <CheckCircle2 size={30} />
                            </div>
                            <h3>Password Updated!</h3>
                            <p>
                                Your password has been successfully reset. You can now sign in with your new credentials.
                            </p>
                            <button
                                type="button"
                                className="mk-login-submit"
                                style={{ width: '100%', marginTop: '8px' }}
                                onClick={() => navigate(signInPath)}
                            >
                                Sign In Now <ArrowRight size={17} />
                            </button>
                        </div>
                    ) : (
                        <>
                            <span className="mk-eyebrow">Set new password</span>
                            <h2>Create new password.</h2>
                            <p>
                                {emailParam ? (
                                    <>For account <strong style={{ color: '#0d2352' }}>{emailParam}</strong></>
                                ) : (
                                    'Please enter your new password below.'
                                )}
                            </p>

                            <form onSubmit={handleSubmit}>
                                <label>
                                    New Password
                                    <div className="mk-password-field">
                                        <input
                                            type={showPass ? 'text' : 'password'}
                                            value={newPassword}
                                            onChange={e => setNewPassword(e.target.value)}
                                            placeholder="Enter at least 6 characters"
                                            required
                                            minLength={6}
                                            autoFocus
                                        />
                                        <button
                                            type="button"
                                            tabIndex={-1}
                                            onClick={() => setShowPass(v => !v)}
                                            aria-label={showPass ? 'Hide password' : 'Show password'}
                                        >
                                            {showPass ? <EyeOff size={18} /> : <Eye size={18} />}
                                        </button>
                                    </div>
                                </label>

                                <label>
                                    Confirm New Password
                                    <div className="mk-password-field">
                                        <input
                                            type={showPass ? 'text' : 'password'}
                                            value={confirmPassword}
                                            onChange={e => setConfirmPassword(e.target.value)}
                                            placeholder="Re-enter your new password"
                                            required
                                            minLength={6}
                                        />
                                    </div>
                                </label>

                                {error && <div role="alert" className="mk-status-info-box">{error}</div>}

                                <button className="mk-login-submit" type="submit" disabled={loading}>
                                    Save New Password <ArrowRight size={17} />
                                </button>
                            </form>

                            <p className="mk-login-register">
                                Return to <Link to={signInPath}>Sign in</Link>
                            </p>
                        </>
                    )}
                </div>
            </section>
        </main>
    );
}
