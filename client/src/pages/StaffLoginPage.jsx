import { useState, useEffect } from 'react';
import axios from 'axios';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { ArrowRight, BriefcaseBusiness, Check, Eye, EyeOff, FileSearch, Lock, Sparkles } from 'lucide-react';
import { useToast } from '../hooks/useToast';
import { usePermissions } from '../hooks/usePermissions';
import Loader from '../components/Loader';
import ChangePasswordModal from '../components/ChangePasswordModal';
import { API_BASE } from '../api/apiBase';
import { safeRedirect } from '../utils/safeRedirect';


export default function StaffLoginPage() {
    const [email, setEmail]       = useState('');
    const [password, setPassword] = useState('');
    const [showPass, setShowPass] = useState(false);
    const [loading, setLoading]   = useState(false);
    const [showChangePassword, setShowChangePassword] = useState(false);
    const [stats, setStats] = useState({ activeJobs: null, inPipeline: null, placedThisMonth: null });
    const navigate  = useNavigate();
    const location  = useLocation();
    const { toast } = useToast();
    const { refreshPermissions } = usePermissions();

    useEffect(() => {
        axios.get(`${API_BASE}/auth/platform-stats`)
            .then(res => {
                if (res.data) {
                    setStats({
                        activeJobs: res.data.activeJobs ?? 0,
                        inPipeline: res.data.inPipeline ?? 0,
                        placedThisMonth: res.data.placedThisMonth ?? 0
                    });
                }
            })
            .catch(() => {
                // Unknown is not zero.
                setStats({ activeJobs: '–', inPipeline: '–', placedThisMonth: '–' });
            });
    }, []);

    const handlePasswordChanged = () => {
        localStorage.clear();
        window.dispatchEvent(new Event('auth-change'));
        setShowChangePassword(false);
        toast('Password updated! Please log in again.', 'success', 5000);
        navigate('/staff-login', { replace: true });
    };

    const completeLogin = async (payload) => {
        localStorage.setItem('token', payload.token);
        localStorage.setItem('user', JSON.stringify(payload.user));
        window.dispatchEvent(new Event('auth-change'));
        try {
            await refreshPermissions();
        } catch { /* ignore */ }
        if (payload.user.mustChangePassword) { setShowChangePassword(true); return; }
        const params     = new URLSearchParams(location.search);
        const redirectTo = safeRedirect(params.get('redirect'));
        if (redirectTo) { navigate(redirectTo, { replace: true }); return; }
        navigate('/admin');
    };

    const signIn = async (loginEmail, loginPassword) => {
        setLoading(true);
        try {
            const res = await axios.post(`${API_BASE}/auth/staff-login`, { email: loginEmail, password: loginPassword });
            await completeLogin(res.data);
        } catch (err) {
            toast(err.response?.data?.error || 'Sign-in failed. Please check your connection and try again.', 'error');
        } finally { setLoading(false); }
    };

    const handleLogin = (e) => {
        e.preventDefault();
        signIn(email, password);
    };

    return (
        <main className="mk-login-page">
            {showChangePassword && <ChangePasswordModal onPasswordChanged={handlePasswordChanged} />}
            {loading && <Loader text="Signing in…" />}

            {/* Left Story Panel */}
            <section className="mk-login-story">
                <span className="mk-eyebrow"><i />Staff Command Centre</span>
                <h1>Recruitment Operations, <em>all in one place.</em></h1>
                <p>Manage candidate pipelines, review AI screening assessments, coordinate placements, and oversee client accounts seamlessly.</p>

                <div className="mk-login-journey">
                    <div>
                        <span><FileSearch size={18} /></span>
                        <b>ATS & Screening</b>
                        <small>Review resume matches, scorecards, and applicant stages.</small>
                    </div>
                    <div>
                        <span><Sparkles size={18} /></span>
                        <b>AI Evaluation</b>
                        <small>Access interviews, MCQ results, and AI screening reports.</small>
                    </div>
                    <div>
                        <span><BriefcaseBusiness size={18} /></span>
                        <b>Client Operations</b>
                        <small>Track company requisitions, SPOC feedback, and placements.</small>
                    </div>
                </div>

                {/* Live platform statistics */}
                <div className="grid grid-cols-3 gap-4 mb-8">
                    {[
                        { label: 'Active Jobs',     value: stats.activeJobs !== null ? stats.activeJobs : '...' },
                        { label: 'In Pipeline',     value: stats.inPipeline !== null ? stats.inPipeline : '...' },
                        { label: 'Placed This Mo.', value: stats.placedThisMonth !== null ? stats.placedThisMonth : '...' },
                    ].map((s, i) => (
                        <div key={i} className="rounded-xl bg-white/5 border border-white/10 p-3.5">
                            <div className="text-white font-black text-xl">{s.value}</div>
                            <div className="text-slate-500 text-[0.68rem] mt-1 font-medium">{s.label}</div>
                        </div>
                    ))}
                </div>

                <div className="mk-login-roles">
                    {['Super Admin', 'HR Admin', 'Recruiter', 'Rec. Manager', 'BDM', 'Hiring Manager', 'Employee'].map(r => (
                        <span key={r} className="mk-role-chip"><i />{r}</span>
                    ))}
                </div>

                <div className="mk-login-proof">
                    <Check size={15} />
                    <span>Role-based access, with an activity log on every application.</span>
                </div>
            </section>

            {/* Right Form Panel */}
            <section className="mk-login-panel">
                <div className="mk-login-portals">
                    <Link to="/login">Candidate portal</Link>
                    <Link to="/company-login">Company portal</Link>
                </div>

                <div className="mk-login-form-wrap">
                    <span className="mk-eyebrow">Internal Staff Access</span>
                    <h2>Staff Sign In</h2>
                    <p>Access is restricted to authorized staff.</p>

                    <form onSubmit={handleLogin}>
                        <label>
                            Work Email
                            <input
                                type="email"
                                value={email}
                                onChange={e => setEmail(e.target.value)}
                                placeholder="you@company.com"
                                required
                            />
                        </label>

                        <label>
                            <span>
                                Password
                                <button
                                    type="button"
                                    onClick={() => navigate(`/forgotpassword${email ? `?email=${encodeURIComponent(email)}` : ''}`, { state: { email } })}
                                >
                                    Forgot password?
                                </button>
                            </span>
                            <div className="mk-password-field">
                                <input
                                    type={showPass ? 'text' : 'password'}
                                    value={password}
                                    onChange={e => setPassword(e.target.value)}
                                    aria-label="Password"
                                    placeholder="Enter your password"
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

                        <button className="mk-login-submit" type="submit" disabled={loading}>
                            Sign in to Staff Portal <ArrowRight size={17} />
                        </button>
                    </form>

                    <div className="mk-security-card">
                        <Lock size={16} />
                        <div>
                            <b>Authorized Access Only</b>
                            <br />
                            Staff accounts are managed by your administrator. If you require access or password assistance, contact your HR Admin.
                        </div>
                    </div>

                    <p className="mk-login-register">
                        Looking for jobs? <Link to="/login">Go to Candidate Login</Link>
                    </p>
                </div>
            </section>
        </main>
    );
}
