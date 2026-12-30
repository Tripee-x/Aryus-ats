import { useState } from 'react';
import axios from 'axios';
import { useNavigate, Link } from 'react-router-dom';
import { ArrowRight, Building2, Check, FileSearch, Lock, Video } from 'lucide-react';
import { useToast } from '../hooks/useToast';
import Loader from '../components/Loader';
import { API_BASE } from '../api/apiBase';


export default function CompanyAccessCodePage() {
    const [accessCode, setAccessCode] = useState('');
    const [loading, setLoading]       = useState(false);
    const navigate                    = useNavigate();
    const { toast }                   = useToast();

    const handleVerifyCode = async (e) => {
        e.preventDefault();
        const code = accessCode.trim();
        if (!code) {
            toast('Please enter your company portal access code.', 'error');
            return;
        }

        setLoading(true);
        try {
            const res = await axios.post(`${API_BASE}/auth/verify-company-access-code`, { accessCode: code });
            if (res.data?.valid) {
                const targetCode = (res.data.portalAccessCode || code).toLowerCase();
                toast(`Portal verified for ${res.data.companyName}`, 'success');
                navigate(`/company-login/${targetCode}`);
            }
        } catch (err) {
            toast(err.response?.data?.error || 'Invalid company portal access code.', 'error');
        } finally {
            setLoading(false);
        }
    };

    return (
        <main className="mk-login-page">
            {loading && <Loader text="Verifying portal code…" />}

            {/* Left Story Panel */}
            <section className="mk-login-story">
                <span className="mk-eyebrow"><i />Client Workspace</span>
                <h1>Your company hiring portal, <em>simplified.</em></h1>
                <p>Review pre-screened talent, review candidate assessments, manage requisitions, and collaborate with your dedicated recruitment team.</p>

                <div className="mk-login-journey">
                    <div>
                        <span><Building2 size={18} /></span>
                        <b>Dedicated Portal</b>
                        <small>Access custom requisitions and candidate shortlists.</small>
                    </div>
                    <div>
                        <span><Video size={18} /></span>
                        <b>AI Screening Reports</b>
                        <small>Review interview answers, MCQ scores, and AI summaries.</small>
                    </div>
                    <div>
                        <span><FileSearch size={18} /></span>
                        <b>SPOC Collaboration</b>
                        <small>Submit feedback, request interviews, and track hires.</small>
                    </div>
                </div>

                <div className="mk-login-proof">
                    <Check size={15} />
                    <span>Each company sees only its own jobs and candidates.</span>
                </div>
            </section>

            {/* Right Form Panel */}
            <section className="mk-login-panel">
                <div className="mk-login-portals">
                    <Link to="/login">Candidate portal</Link>
                    <Link to="/staff-login">Staff portal</Link>
                </div>

                <div className="mk-login-form-wrap">
                    <span className="mk-eyebrow">Client Portal Sign In</span>
                    <h2>Company Code Access</h2>
                    <p>Enter your organization's dedicated portal access code to proceed.</p>

                    <form onSubmit={handleVerifyCode}>
                        <label>
                            Portal Access Code
                            <input
                                type="text"
                                value={accessCode}
                                onChange={e => setAccessCode(e.target.value)}
                                placeholder="e.g. yourcode or org123"
                                required
                                autoFocus
                                style={{ fontFamily: 'monospace', fontWeight: 'bold', letterSpacing: '0.05em' }}
                            />
                        </label>

                        <button className="mk-login-submit" type="submit" disabled={loading}>
                            Continue to Company Portal <ArrowRight size={17} />
                        </button>
                    </form>

                    <div className="mk-security-card">
                        <Lock size={16} />
                        <div>
                            <b>Company Portal Access Code</b>
                            <br />
                            Unique access codes (e.g., <code style={{ color: '#4a7c3f', fontWeight: 'bold' }}>yourcode</code>) are assigned to your company by your recruitment team. Contact them if you need your code.
                        </div>
                    </div>

                    <p className="mk-login-register">
                        Looking for candidate sign in? <Link to="/login">Candidate Login</Link>
                    </p>
                </div>
            </section>
        </main>
    );
}
