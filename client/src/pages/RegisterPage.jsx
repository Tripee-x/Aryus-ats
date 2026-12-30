import { useState } from 'react';
import axios from 'axios';
import { useNavigate, Link } from 'react-router-dom';
import { GoogleLogin } from '@react-oauth/google';
import { ArrowRight, Check, Eye, EyeOff, FileSearch, Sparkles, UserPlus } from 'lucide-react';
import { useToast } from '../hooks/useToast';
import Loader from '../components/Loader';
import '../marketing/marketing.css';
import { API_BASE } from '../api/apiBase';
import { useEmailSignInPath } from '../hooks/useDemoConfig';

const STAFF_ROLES      = ['hr_admin', 'super_admin', 'recruiter', 'employee', 'recruitment_manager'];
const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID;

export default function RegisterPage() {
    const [name, setName]         = useState('');
    const [email, setEmail]       = useState('');
    const [password, setPassword] = useState('');
    const [showPass, setShowPass] = useState(false);
    const [loading, setLoading]   = useState(false);
    const signInPath = useEmailSignInPath();
    const navigate  = useNavigate();
    const { toast } = useToast();

    const completeAuth = (payload) => {
        localStorage.setItem('token', payload.token);
        localStorage.setItem('user', JSON.stringify(payload.user));
        window.dispatchEvent(new Event('auth-change'));
        if (STAFF_ROLES.includes(payload.user.role)) {
            navigate('/admin');
        } else {
            navigate('/candidate/dashboard');
        }
    };

    const handleRegister = async (e) => {
        e.preventDefault();
        if (password.length < 6) {
            toast('Password must be at least 6 characters', 'error');
            return;
        }
        setLoading(true);
        try {
            const res = await axios.post(`${API_BASE}/auth/register`, { name, email, password });
            completeAuth(res.data);
        } catch (err) {
            toast(err.response?.data?.error || 'Registration failed', 'error');
        } finally {
            setLoading(false);
        }
    };

    const handleGoogleRegister = async (credentialResponse) => {
        const credential = credentialResponse?.credential;
        if (!credential) {
            toast('Google sign up failed', 'error');
            return;
        }
        setLoading(true);
        try {
            const res = await axios.post(`${API_BASE}/auth/google`, { credential });
            completeAuth(res.data);
        } catch (err) {
            toast(err.response?.data?.error || 'Google sign up failed', 'error');
        } finally {
            setLoading(false);
        }
    };

    const strength = password.length === 0 ? 0
        : password.length < 6 ? 1
        : password.length < 10 ? 2
        : /[A-Z]/.test(password) && /[0-9]/.test(password) && /[^A-Za-z0-9]/.test(password) ? 4
        : 3;
    const strengthLabels = ['', 'Weak', 'Fair', 'Good', 'Strong'];
    const strengthClass  = ['', 'is-weak', 'is-fair', 'is-good', 'is-strong'];

    return (
        <main className="mk-login-page">
            {loading && <Loader text="Creating your account…" />}

            {/* Left Story Panel */}
            <section className="mk-login-story">
                <span className="mk-eyebrow"><i />Candidate Registration</span>
                <h1>Your next opportunity, <em>starts right here.</em></h1>
                <p>Create your candidate profile to find open roles, track applications, and complete AI interviews.</p>

                <div className="mk-login-journey">
                    <div>
                        <span><UserPlus size={18} /></span>
                        <b>Build Profile</b>
                        <small>Create your profile once and reuse it for every application.</small>
                    </div>
                    <div>
                        <span><FileSearch size={18} /></span>
                        <b>Resume Autofill</b>
                        <small>Upload a resume and your application form is filled in for you to check.</small>
                    </div>
                    <div>
                        <span><Sparkles size={18} /></span>
                        <b>AI Screening</b>
                        <small>Complete your assessments on your own schedule.</small>
                    </div>
                </div>

                <div className="mk-login-proof">
                    <Check size={15} />
                    <span>One account for your applications, interviews and status updates.</span>
                </div>
            </section>

            {/* Right Form Panel */}
            <section className="mk-login-panel">
                <div className="mk-login-portals">
                    <Link to="/company-login">Company portal</Link>
                    <Link to="/staff-login">Staff portal</Link>
                </div>

                <div className="mk-login-form-wrap">
                    <span className="mk-eyebrow">New account</span>
                    <h2>Create your account.</h2>
                    <p>Apply for jobs and follow your progress from one account.</p>

                    <form onSubmit={handleRegister}>
                        <label>
                            Full Name
                            <input
                                type="text"
                                value={name}
                                onChange={e => setName(e.target.value)}
                                placeholder="Your full name"
                                required
                                autoFocus
                            />
                        </label>

                        <label>
                            Email Address
                            <input
                                type="email"
                                value={email}
                                onChange={e => setEmail(e.target.value)}
                                placeholder="you@email.com"
                                required
                            />
                        </label>

                        <label>
                            Password
                            <div className="mk-password-field">
                                <input
                                    type={showPass ? 'text' : 'password'}
                                    value={password}
                                    onChange={e => setPassword(e.target.value)}
                                    placeholder="Create a strong password"
                                    required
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

                        {/* Password strength indicator */}
                        {password.length > 0 && (
                            <div className="mk-strength-meter">
                                <div className="mk-strength-bars">
                                    {[1, 2, 3, 4].map(i => (
                                        <div
                                            key={i}
                                            className={`mk-strength-bar ${i <= strength ? strengthClass[strength] : ''}`}
                                        />
                                    ))}
                                </div>
                                <p className={`mk-strength-text ${strengthClass[strength]}`}>
                                    {strengthLabels[strength]} password
                                </p>
                            </div>
                        )}

                        <button className="mk-login-submit" type="submit" disabled={loading}>
                            Create Account <ArrowRight size={17} />
                        </button>
                    </form>

                    {GOOGLE_CLIENT_ID && (
                        <>
                            <div className="mk-login-divider">
                                <span>or continue with</span>
                            </div>
                            <div className="mk-google-login">
                                <GoogleLogin
                                    onSuccess={handleGoogleRegister}
                                    onError={() => toast('Google sign up failed', 'error')}
                                />
                            </div>
                        </>
                    )}

                    <p className="mk-auth-terms">
                        By creating an account you agree to our{' '}
                        <Link to="/terms">Terms of Service</Link> and{' '}
                        <Link to="/privacy">Privacy Policy</Link>.
                    </p>

                    <p className="mk-login-register">
                        Already have an account? <Link to={signInPath}>Sign in</Link>
                    </p>
                </div>
            </section>
        </main>
    );
}
