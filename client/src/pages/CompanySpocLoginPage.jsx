import { useState, useEffect } from 'react';
import axios from 'axios';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, BriefcaseBusiness, Check, Eye, EyeOff, FileText, FolderPlus, UserCheck, Video } from 'lucide-react';
import { useToast } from '../hooks/useToast';
import Loader from '../components/Loader';
import ChangePasswordModal from '../components/ChangePasswordModal';
import { API_BASE } from '../api/apiBase';


export default function CompanySpocLoginPage() {
    const { accessCode }            = useParams();
    const navigate                  = useNavigate();
    const { toast }                 = useToast();

    const [companyInfo, setCompanyInfo] = useState(null);
    const [verifying, setVerifying]     = useState(true);
    const [email, setEmail]             = useState('');
    const [password, setPassword]       = useState('');
    const [showPass, setShowPass]       = useState(false);
    const [loading, setLoading]         = useState(false);
    const [accountsList, setAccountsList] = useState(null);
    const [showChangePassword, setShowChangePassword] = useState(false);

    useEffect(() => {
        if (!accessCode) {
            navigate('/company-login', { replace: true });
            return;
        }

        setVerifying(true);
        axios.post(`${API_BASE}/auth/verify-company-access-code`, { accessCode })
            .then(res => {
                setCompanyInfo(res.data);
            })
            .catch(err => {
                toast(err.response?.data?.error || 'Invalid company access portal.', 'error');
                navigate('/company-login', { replace: true });
            })
            .finally(() => setVerifying(false));
    }, [accessCode, navigate, toast]);

    const handlePasswordChanged = () => {
        localStorage.clear();
        window.dispatchEvent(new Event('auth-change'));
        setShowChangePassword(false);
        toast('Password updated! Please log in with your new password.', 'success', 5000);
        navigate(`/company-login/${accessCode}`, { replace: true });
    };

    const completeSpocLogin = (payload) => {
        localStorage.setItem('token', payload.token);
        localStorage.setItem('user', JSON.stringify(payload.user));
        window.dispatchEvent(new Event('auth-change'));
        if (payload.accounts || accountsList) {
            localStorage.setItem('userAccounts', JSON.stringify(payload.accounts || accountsList || []));
        }
        if (payload.user.mustChangePassword) {
            setShowChangePassword(true);
            return;
        }
        toast(`Welcome back, ${payload.user.name || 'User'}!`, 'success');
        navigate('/company', { replace: true });
    };

    const handleLogin = async (e) => {
        if (e) e.preventDefault();
        setLoading(true);
        try {
            const res = await axios.post(`${API_BASE}/auth/company-spoc-login`, {
                accessCode,
                email: email.trim(),
                password
            });
            if (res.data.multipleAccounts && Array.isArray(res.data.accounts)) {
                setAccountsList(res.data.accounts);
                toast(`Multiple accounts found for ${email.trim()}. Please select your group account.`, 'info');
            } else {
                completeSpocLogin(res.data);
            }
        } catch (err) {
            toast(err.response?.data?.error || 'Company Portal login failed', 'error');
        } finally {
            setLoading(false);
        }
    };

    const handleSelectAccount = async (spocId) => {
        setLoading(true);
        try {
            const res = await axios.post(`${API_BASE}/auth/company-spoc-login`, {
                accessCode,
                email: email.trim(),
                password,
                spocId
            });
            completeSpocLogin(res.data);
        } catch (err) {
            toast(err.response?.data?.error || 'Account login failed', 'error');
        } finally {
            setLoading(false);
        }
    };

    if (verifying) {
        return (
            <main className="mk-login-page" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '70vh' }}>
                <Loader text="Loading company portal..." />
            </main>
        );
    }

    return (
        <main className="mk-login-page">
            {showChangePassword && <ChangePasswordModal onPasswordChanged={handlePasswordChanged} />}
            {loading && <Loader text="Signing into company portal…" />}

            {/* Left Story Panel */}
            <section className="mk-login-story">
                <span className="mk-eyebrow"><i />Client Workspace</span>
                <h1>{companyInfo?.companyName || 'Enterprise'} <em>Hiring Hub.</em></h1>
                <p>Welcome to your dedicated company portal. Access candidate pipelines, review AI interviews, and collaborate with your hiring team.</p>

                <div className="mk-company-hero-card">
                    {companyInfo?.logoUrl ? (
                        <img src={companyInfo.logoUrl} alt={companyInfo.companyName} className="mk-company-logo-avatar" />
                    ) : (
                        <div className="mk-company-logo-avatar">
                            {companyInfo?.companyName?.[0] || 'C'}
                        </div>
                    )}
                    <div className="mk-company-hero-info">
                        <h4>{companyInfo?.companyName || 'Company Portal'}</h4>
                        <p>Portal Code: <strong>{companyInfo?.portalAccessCode || accessCode}</strong></p>
                    </div>
                </div>

                <div className="mk-login-journey">
                    <div>
                        <span><BriefcaseBusiness size={18} /></span>
                        <b>Job Requisitions</b>
                        <small>Monitor active job openings & applicant progress.</small>
                    </div>
                    <div>
                        <span><Video size={18} /></span>
                        <b>Screening Reports</b>
                        <small>Review interviews, scores, and AI summaries.</small>
                    </div>
                    <div>
                        <span><UserCheck size={18} /></span>
                        <b>SPOC Reviews</b>
                        <small>Give feedback and schedule interview rounds.</small>
                    </div>
                </div>

                <div className="mk-login-proof">
                    <Check size={15} />
                    <span>Shows only the jobs and candidates of {companyInfo?.companyName || 'your organization'}.</span>
                </div>
            </section>

            {/* Right Form Panel */}
            <section className="mk-login-panel">
                <div className="mk-login-portals">
                    <Link to="/company-login">Change Code</Link>
                    <Link to="/login">Candidate portal</Link>
                    <Link to="/staff-login">Staff portal</Link>
                </div>

                <div className="mk-login-form-wrap">
                    {accountsList && accountsList.length > 0 ? (
                        <div>
                            <span className="mk-eyebrow" style={{ color: '#b45309' }}>
                                <FolderPlus size={14} style={{ marginRight: 4, verticalAlign: 'middle' }} />
                                Multiple Accounts Found ({accountsList.length})
                            </span>
                            <h2>Select Group Account</h2>
                            <p>We found {accountsList.length} group accounts for <strong>{email}</strong>. Select which group account to enter:</p>

                            <div style={{ margin: '24px 0' }}>
                                {accountsList.map(acc => (
                                    <button
                                        key={acc.spocId}
                                        type="button"
                                        onClick={() => handleSelectAccount(acc.spocId)}
                                        disabled={loading}
                                        className="mk-account-card"
                                    >
                                        <div>
                                            <h5>
                                                {acc.groupName}
                                                {acc.groupIdCode && <span className="mk-account-tag">{acc.groupIdCode}</span>}
                                            </h5>
                                            <p>
                                                {acc.name} {acc.designation ? `• ${acc.designation}` : ''} • <strong style={{ textTransform: 'capitalize' }}>{acc.role?.replace(/_/g, ' ')}</strong>
                                            </p>
                                        </div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 800, color: '#4a7c3f' }}>
                                            Select <ArrowRight size={14} />
                                        </div>
                                    </button>
                                ))}
                            </div>

                            <button
                                type="button"
                                onClick={() => setAccountsList(null)}
                                style={{ border: 0, background: 'transparent', color: '#67786f', fontSize: 12, fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
                            >
                                <ArrowLeft size={14} /> Back to Sign In
                            </button>
                        </div>
                    ) : (
                        <div>
                            <span className="mk-eyebrow">{companyInfo?.companyName || 'Company'} Sign In</span>
                            <h2>Company Portal Sign In</h2>
                            <p>Sign in with your assigned SPOC credentials for {companyInfo?.companyName || 'your organization'}.</p>

                            <form onSubmit={handleLogin}>
                                <label>
                                    Email Address
                                    <input
                                        type="email"
                                        value={email}
                                        onChange={e => setEmail(e.target.value)}
                                        placeholder="user@company.com"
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
                                    Sign In to Company Portal <ArrowRight size={17} />
                                </button>
                            </form>

                            <p className="mk-login-register">
                                Wrong company portal? <Link to="/company-login">Change Access Code</Link>
                            </p>
                        </div>
                    )}
                </div>
            </section>
        </main>
    );
}
