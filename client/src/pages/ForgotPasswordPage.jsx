import { useState } from 'react';
import axios from 'axios';
import { useNavigate, useLocation, useSearchParams, Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, CheckCircle2, KeyRound, Mail, RotateCcw, ShieldCheck } from 'lucide-react';
import { useToast } from '../hooks/useToast';
import Loader from '../components/Loader';
import '../marketing/marketing.css';
import { API_BASE } from '../api/apiBase';
import { useEmailSignInPath } from '../hooks/useDemoConfig';


export default function ForgotPasswordPage() {
    const signInPath = useEmailSignInPath();
    const navigate = useNavigate();
    const location = useLocation();
    const [searchParams] = useSearchParams();
    const { toast } = useToast();

    const initialEmail = location.state?.email || searchParams.get('email') || '';
    const [email, setEmail] = useState(initialEmail);
    const [loading, setLoading] = useState(false);
    const [answer, setAnswer] = useState('');
    const [error, setError] = useState('');

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!email.trim()) {
            toast('Please enter your email address', 'error');
            return;
        }

        setError('');
        setLoading(true);
        try {
            const { data } = await axios.post(`${API_BASE}/auth/forgot-password`, { email: email.trim() });
            // The same answer for every address, so it does not tell who has an account.
            setAnswer(data.message);
            toast(data.message, 'success');
        } catch (err) {
            setError(err.response?.data?.error || 'The reset email could not be sent. Please check your connection and try again.');
        } finally {
            setLoading(false);
        }
    };

    return (
        <main className="mk-login-page">
            {loading && <Loader text="Sending reset link…" />}

            {/* Left Story Panel */}
            <section className="mk-login-story">
                <span className="mk-eyebrow"><i />Account Recovery</span>
                <h1>Secure password <em>recovery.</em></h1>
                <p>Don't worry — we'll send a secure one-time link to your email to help you set a new password and return to your candidate workspace.</p>

                <div className="mk-login-journey">
                    <div>
                        <span><Mail size={18} /></span>
                        <b>Request Link</b>
                        <small>Enter your registered email address to receive a secure link.</small>
                    </div>
                    <div>
                        <span><ShieldCheck size={18} /></span>
                        <b>Verify Identity</b>
                        <small>Click the one-time link delivered securely to your inbox.</small>
                    </div>
                    <div>
                        <span><KeyRound size={18} /></span>
                        <b>Set New Password</b>
                        <small>Choose your new password and regain immediate access.</small>
                    </div>
                </div>

                <div className="mk-login-proof">
                    <Check size={15} />
                    <span>Your current password remains active until you confirm a new one.</span>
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

                    {!answer ? (
                        <>
                            <span className="mk-eyebrow">Account help</span>
                            <h2>Forgot your password?</h2>
                            <p>Enter your registered email address and we'll send you instructions to reset your password.</p>

                            <form onSubmit={handleSubmit}>
                                <label>
                                    Email Address
                                    <input
                                        type="email"
                                        value={email}
                                        onChange={e => setEmail(e.target.value)}
                                        placeholder="you@email.com"
                                        required
                                        autoFocus
                                    />
                                </label>

                                {error && <div role="alert" className="mk-status-info-box">{error}</div>}

                                <button className="mk-login-submit" type="submit" disabled={loading}>
                                    Send Reset Link <ArrowRight size={17} />
                                </button>
                            </form>

                            <p className="mk-login-register">
                                Remember your password? <Link to={signInPath}>Sign in</Link>
                            </p>
                        </>
                    ) : (
                        <div className="mk-status-card">
                            <div className="mk-status-icon is-success">
                                <CheckCircle2 size={30} />
                            </div>
                            <h3>Check your inbox</h3>
                            <p>{answer}</p>
                            <div className="mk-status-info-box">
                                Please check your inbox (and spam folder) of <strong>{email}</strong> and click the link in the email to set a new password. The link is valid for 1 hour.
                            </div>
                            <button
                                type="button"
                                className="mk-login-submit"
                                style={{ width: '100%', marginTop: '6px' }}
                                onClick={() => navigate(signInPath)}
                            >
                                Return to Sign In <ArrowRight size={17} />
                            </button>
                            <p className="mk-login-register" style={{ marginTop: '10px' }}>
                                Didn't receive the email?{' '}
                                <button
                                    type="button"
                                    onClick={() => setAnswer('')}
                                    style={{
                                        background: 'none',
                                        border: 'none',
                                        color: '#4a7c3f',
                                        fontWeight: 800,
                                        cursor: 'pointer',
                                        textDecoration: 'underline',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '4px',
                                        fontSize: '12px'
                                    }}
                                >
                                    <RotateCcw size={12} /> Try again
                                </button>
                            </p>
                        </div>
                    )}
                </div>
            </section>
        </main>
    );
}
