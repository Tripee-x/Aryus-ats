import { useEffect, useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import apiClient from '../../api/apiClient';
import { formatISTDate } from '../../utils/dateUtils';
import { useToast } from '../../hooks/useToast';
import {
    ArrowLeft,
    Briefcase,
    MapPin,
    Building2,
    Clock,
    CheckCircle2,
    Calendar,
    ChevronRight,
    ChevronDown,
    Share2,
    Check,
    Layers,
    FileText,
    Sparkles,
    X,
} from 'lucide-react';
import LoginPage from '../LoginPage';

function CompanyAvatar({ name }) {
    return (
        <div className="w-12 h-12 rounded-xl bg-[#0d2352] flex items-center justify-center text-base font-bold text-white shrink-0 shadow-xs">
            {name?.charAt(0)?.toUpperCase() || 'C'}
        </div>
    );
}

export default function JobDetailPage() {
    const { id } = useParams();
    const navigate = useNavigate();
    const { toast } = useToast();
    const [job, setJob]                         = useState(null);
    const [loading, setLoading]                 = useState(true);
    const [loadError, setLoadError]             = useState('');
    const [userApplication, setUserApplication] = useState(null);
    const [copied, setCopied]                   = useState(false);
    const [descExpanded, setDescExpanded]       = useState(false);
    const [showLoginModal, setShowLoginModal]   = useState(false);

    const checkApplicationStatus = () => {
        const token = localStorage.getItem('token');
        if (!token) return;

        apiClient.get('/applications/my')
            .then(res => {
                const found = (res.data || []).find(a => a.jobId === id || a.job?.id === id || String(a.jobId) === String(id));
                setUserApplication(found || null);
            })
            .catch(err => console.error(err));
    };

    useEffect(() => {
        apiClient.get(`/jobs/${id}`)
            .then(res => setJob(res.data))
            .catch(err => {
                if (err.response?.status !== 404) setLoadError(err.response?.data?.error || 'Please check your connection and try again.');
            })
            .finally(() => setLoading(false));

        checkApplicationStatus();
    }, [id]); // eslint-disable-line react-hooks/exhaustive-deps -- load once per job

    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape') setShowLoginModal(false);
        };
        if (showLoginModal) {
            window.addEventListener('keydown', handleKeyDown);
        }
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [showLoginModal]);

    const safeParseJSON = (v) => { try { return JSON.parse(v); } catch { return []; } };

    const handleShare = async () => {
        try {
            await navigator.clipboard.writeText(window.location.href);
        } catch {
            toast('The link could not be copied. Please copy it from the address bar.', 'warn');
            return;
        }
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    };

    const handleApplyClick = () => {
        const token = localStorage.getItem('token');
        if (!token) {
            setShowLoginModal(true);
            return;
        }
        navigate(`/jobs/${id}/apply`);
    };

    const handleLoginSuccess = async () => {
        setShowLoginModal(false);
        try {
            const res = await apiClient.get('/applications/my');
            const found = (res.data || []).find(a => a.jobId === id || a.job?.id === id || String(a.jobId) === String(id));
            if (found) {
                setUserApplication(found);
                toast('You have already applied for this position!', 'info');
                return;
            }
        } catch {
            // ignore
        }
        navigate(`/jobs/${id}/apply`);
    };

    if (loading) {
        return (
            <div className="min-h-screen bg-[#f8fafb] pt-28 pb-20 flex items-center justify-center">
                <div className="flex flex-col items-center gap-2.5">
                    <div className="w-7 h-7 rounded-full border-2 border-[#0d2352] border-t-transparent animate-spin" />
                    <span className="text-xs font-medium text-slate-500">Loading position details...</span>
                </div>
            </div>
        );
    }

    if (!job) {
        return (
            <div className="min-h-screen bg-[#f8fafb] pt-28 pb-20 flex items-center justify-center px-4">
                <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center max-w-sm w-full shadow-xs">
                    <div className="w-11 h-11 rounded-xl bg-slate-100 flex items-center justify-center text-slate-500 mx-auto mb-3">
                        <Briefcase size={20} />
                    </div>
                    <h2 className="text-sm font-bold text-slate-900">{loadError ? 'This job could not be loaded' : 'Position Not Found'}</h2>
                    <p className="text-xs text-slate-500 mt-1">{loadError || 'This job may have been closed or removed.'}</p>
                    <button
                        onClick={() => navigate('/jobs')}
                        className="mt-4 inline-flex items-center gap-1.5 bg-[#0d2352] hover:bg-[#183b72] text-white px-4 py-2 rounded-xl text-xs font-bold transition-all shadow-xs cursor-pointer"
                    >
                        <ArrowLeft size={13} />
                        <span>Browse Open Jobs</span>
                    </button>
                </div>
            </div>
        );
    }

    const requiredSkills  = safeParseJSON(job.requiredSkills);
    const preferredSkills = safeParseJSON(job.preferredSkills);
    const hasApplied      = Boolean(userApplication);
    const companyName     = job.company?.name || job.createdBy?.companyName || '';
    const isLongDesc      = job.description && (job.description.length > 350 || job.description.split('\n').length > 6);

    return (
        <div className="min-h-screen bg-[#f8fafb] pt-24 pb-20">
            <div className="max-w-6xl mx-auto px-4 sm:px-6">

                {/* ── Top Navigation / Utility Bar ── */}
                <div className="flex items-center justify-between mb-5">
                    <button
                        onClick={() => navigate('/jobs')}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 bg-white hover:bg-slate-50 px-3.5 py-2 rounded-xl border border-slate-200 shadow-xs transition-all cursor-pointer"
                    >
                        <ArrowLeft size={13} />
                        <span>Back to Jobs</span>
                    </button>

                    <button
                        onClick={handleShare}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 bg-white hover:bg-slate-50 px-3.5 py-2 rounded-xl border border-slate-200 shadow-xs transition-all cursor-pointer"
                    >
                        {copied ? <Check size={13} className="text-emerald-600" /> : <Share2 size={13} />}
                        <span>{copied ? 'Link Copied' : 'Share'}</span>
                    </button>
                </div>

                {/* ── Clean & Simple Header Card ── */}
                <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-7 shadow-xs mb-6">
                    <div className="flex flex-col md:flex-row md:items-start justify-between gap-5">
                        <div className="flex items-start gap-4">
                            <CompanyAvatar name={companyName || job.title} />
                            <div>
                                <div className="flex items-center gap-2 flex-wrap mb-1">
                                    {companyName && (
                                        <span className="text-xs font-bold text-slate-700 uppercase tracking-wide">
                                            {companyName}
                                        </span>
                                    )}
                                    {hasApplied && (
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
                                            <CheckCircle2 size={11} className="text-emerald-600" />
                                            Applied
                                        </span>
                                    )}
                                </div>

                                <h1 className="text-[1.6rem] font-bold text-slate-900 tracking-tight">
                                    {job.title}
                                </h1>

                                <div className="flex flex-wrap items-center gap-2 mt-3 text-xs text-slate-600">
                                    {job.location && (
                                        <span className="inline-flex items-center gap-1 bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200 text-slate-600">
                                            <MapPin size={12} className="text-slate-400" />
                                            <span>{job.location}</span>
                                        </span>
                                    )}
                                    <span className="inline-flex items-center gap-1 bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200 text-slate-600 capitalize">
                                        <Briefcase size={12} className="text-slate-400" />
                                        <span>{(job.jobType || 'Full time').replace('_', ' ')}</span>
                                    </span>
                                    {job.department && (
                                        <span className="inline-flex items-center gap-1 bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200 text-slate-600">
                                            <Building2 size={12} className="text-slate-400" />
                                            <span>{job.department}</span>
                                        </span>
                                    )}
                                    {job.minExperience != null && (
                                        <span className="inline-flex items-center gap-1 bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200 text-slate-600">
                                            <Clock size={12} className="text-slate-400" />
                                            <span>{job.maxExperience ? `${job.minExperience}–${job.maxExperience}` : `${job.minExperience}+`} yrs exp</span>
                                        </span>
                                    )}
                                </div>
                            </div>
                        </div>

                        {/* Salary Compensation */}
                        {(job.salaryMin || job.salaryMax) && (
                            <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 shrink-0 flex flex-col items-start md:items-end">
                                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Salary Package</span>
                                <span className="text-lg font-bold text-slate-900 tracking-tight mt-0.5">
                                    {job.salaryMin && job.salaryMax
                                        ? `₹${job.salaryMin}–${job.salaryMax} LPA`
                                        : job.salaryMin ? `From ₹${job.salaryMin} LPA` : `Up to ₹${job.salaryMax} LPA`}
                                </span>
                            </div>
                        )}
                    </div>
                </div>

                {/* ── 2-Column Layout ── */}
                <div className="grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-6 items-start">

                    {/* ── Left Column: Job Content ── */}
                    <div className="space-y-5">

                        {/* Job Description with See More Toggle */}
                        {job.description && (
                            <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs">
                                <div className="flex items-center gap-2 mb-3">
                                    <FileText size={16} className="text-slate-500" />
                                    <h2 className="text-sm font-bold text-slate-900">About the Role</h2>
                                </div>
                                <div className="relative">
                                    <div className={`text-xs sm:text-sm text-slate-600 leading-relaxed whitespace-pre-wrap font-normal ${isLongDesc && !descExpanded ? 'line-clamp-6' : ''}`}>
                                        {job.description}
                                    </div>
                                    {isLongDesc && (
                                        <button
                                            aria-expanded={descExpanded}
                                            onClick={() => setDescExpanded(v => !v)}
                                            className="mt-3.5 inline-flex items-center gap-1.5 text-xs font-bold text-[#0d2352] hover:text-[#183b72] cursor-pointer"
                                        >
                                            <span>{descExpanded ? 'See less' : 'See more'}</span>
                                            <ChevronDown size={14} className={`transition-transform duration-200 ${descExpanded ? 'rotate-180' : ''}`} />
                                        </button>
                                    )}
                                </div>
                            </div>
                        )}

                        {/* Required Skills */}
                        {requiredSkills.length > 0 && (
                            <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs">
                                <div className="flex items-center gap-2 mb-3">
                                    <Sparkles size={16} className="text-slate-500" />
                                    <h2 className="text-sm font-bold text-slate-900">Required Skills</h2>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                    {requiredSkills.map((skill, i) => (
                                        <span
                                            key={i}
                                            className="px-2.5 py-1 rounded-lg text-xs font-medium bg-slate-100 text-slate-800 border border-slate-200/80"
                                        >
                                            {skill}
                                        </span>
                                    ))}
                                </div>
                            </div>
                        )}

                        {/* Preferred Skills */}
                        {preferredSkills.length > 0 && (
                            <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs">
                                <div className="flex items-center gap-2 mb-3">
                                    <Layers size={16} className="text-slate-500" />
                                    <h2 className="text-sm font-bold text-slate-900">Preferred Qualifications</h2>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                    {preferredSkills.map((skill, i) => (
                                        <span
                                            key={i}
                                            className="px-2.5 py-1 rounded-lg text-xs font-medium bg-amber-50 text-amber-800 border border-amber-200"
                                        >
                                            {skill}
                                        </span>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>

                    {/* ── Right Column: Sticky Action Card ── */}
                    <div className="sticky top-24 space-y-4">
                        <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs">
                            <h3 className="text-sm font-bold text-slate-900 mb-1">
                                {hasApplied ? 'Your Application' : 'Apply for this position'}
                            </h3>
                            <p className="text-xs text-slate-500 mb-4 leading-relaxed">
                                {hasApplied
                                    ? 'You have already submitted an application for this position.'
                                    : 'Apply with a saved resume or upload a new one.'}
                            </p>

                            {!hasApplied ? (
                                <div className="space-y-2.5">
                                    <button
                                        onClick={handleApplyClick}
                                        className="w-full h-11 bg-[#0d2352] hover:bg-[#183b72] text-white font-bold rounded-xl text-xs transition-all shadow-xs flex items-center justify-center gap-1.5 cursor-pointer"
                                    >
                                        <span>Apply Now</span>
                                        <ChevronRight size={14} />
                                    </button>

                                    <button
                                        onClick={() => navigate('/mock-interview/setup')}
                                        className="w-full h-9 bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200 font-semibold rounded-xl text-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                                    >
                                        <Sparkles size={13} className="text-emerald-600" />
                                        <span>Practice Mock Interview</span>
                                    </button>
                                </div>
                            ) : (
                                <div className="space-y-3">
                                    <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5">
                                        <div className="flex items-center gap-2 text-emerald-800 text-xs font-bold mb-0.5">
                                            <CheckCircle2 size={15} className="text-emerald-600" />
                                            <span>Already Applied</span>
                                        </div>
                                        {userApplication.createdAt && (
                                            <p className="text-[11px] text-emerald-700">
                                                Submitted on {formatISTDate(userApplication.createdAt, { month: 'short', day: 'numeric', year: 'numeric' })}
                                            </p>
                                        )}
                                    </div>

                                    <button
                                        onClick={() => navigate(`/candidate/application/${userApplication.id}`)}
                                        className="w-full h-10 bg-[#0d2352] hover:bg-[#183b72] text-white font-bold rounded-xl text-xs transition-all shadow-xs flex items-center justify-center gap-1.5 cursor-pointer"
                                    >
                                        <span>View Application Progress</span>
                                        <ChevronRight size={14} />
                                    </button>
                                </div>
                            )}

                            {/* Job Info Table */}
                            <div className="mt-5 pt-4 border-t border-slate-100 space-y-2.5 text-xs">
                                <div className="flex items-center justify-between text-slate-600">
                                    <span className="text-slate-400">Work Mode</span>
                                    <span className="font-medium text-slate-800 capitalize">{job.workMode || 'Not stated'}</span>
                                </div>
                                <div className="flex items-center justify-between text-slate-600">
                                    <span className="text-slate-400">Location</span>
                                    <span className="font-medium text-slate-800">{job.location || 'Not stated'}</span>
                                </div>
                                <div className="flex items-center justify-between text-slate-600">
                                    <span className="text-slate-400">Posted</span>
                                    <span className="font-medium text-slate-800">{formatISTDate(job.createdAt, { month: 'short', day: 'numeric' })}</span>
                                </div>
                            </div>
                        </div>
                    </div>

                </div>
            </div>

            {/* ── Candidate Login Modal (LoginPage inside popup modal) ── */}
            {showLoginModal && (
                <div
                    className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 cursor-pointer"
                    onClick={() => setShowLoginModal(false)}
                >
                    <div
                        role="dialog"
                        aria-modal="true"
                        aria-label="Sign in to apply"
                        className="bg-[#fbfaf6] rounded-2xl border border-slate-200 shadow-2xl max-w-md w-full p-6 sm:p-8 relative cursor-default max-h-[92vh] overflow-y-auto"
                        onClick={e => e.stopPropagation()}
                    >
                        <button
                            onClick={() => setShowLoginModal(false)}
                            className="absolute right-4 top-4 text-slate-400 hover:text-slate-600 p-2 rounded-lg hover:bg-slate-200/50 transition-colors cursor-pointer z-10"
                            aria-label="Close modal"
                        >
                            <X size={18} />
                        </button>

                        <LoginPage
                            inModal={true}
                            onSuccess={handleLoginSuccess}
                        />
                    </div>
                </div>
            )}
        </div>
    );
}
