import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { CandidateLayout } from '../../components/candidate/CandidateLayout';
import apiClient from '../../api/apiClient';
import useCountdown from '../../hooks/useCountdown';
import './CandidateDashboardPage.css';
import LoadError from '../../components/common/LoadError';
import { formatISTHeaderToday } from '../../utils/dateUtils';
import {
    Briefcase,
    Zap,
    Video,
    Trophy,
    ArrowUpRight,
    Search,
    Target,
    Clock,
    Settings,
    ChevronRight,
    Sparkles,
    AlertTriangle,
    Play,
    Building2,
    Calendar,
    BookOpen,
    HelpCircle,
    CheckCircle2,
} from 'lucide-react';

// ── Status config ─────────────────────────────────────────────────────────────
const STATUS = {
    applied:               { label: 'Applied',         cls: 'bg-indigo-50 text-indigo-700 border-indigo-200',    dot: 'bg-indigo-500' },
    ats_reviewed:          { label: 'ATS Reviewed',    cls: 'bg-violet-50 text-violet-700 border-violet-200',    dot: 'bg-violet-500' },
    under_review:          { label: 'Under Review',    cls: 'bg-cyan-50 text-cyan-700 border-cyan-200',          dot: 'bg-cyan-500' },
    shortlisted:           { label: 'Shortlisted',     cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', dot: 'bg-emerald-500' },
    interview_assigned:    { label: 'Interview Ready', cls: 'bg-amber-50 text-amber-700 border-amber-200',       dot: 'bg-amber-500' },
    interview_in_progress: { label: 'In Progress',     cls: 'bg-amber-50 text-amber-700 border-amber-200',       dot: 'bg-amber-500' },
    interview_completed:   { label: 'Completed',       cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', dot: 'bg-emerald-500' },
    on_hold:               { label: 'On Hold',         cls: 'bg-yellow-50 text-yellow-800 border-yellow-200',    dot: 'bg-yellow-500' },
    hired:                 { label: 'Hired / Offer',   cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', dot: 'bg-emerald-500' },
    rejected:              { label: 'Not Selected',    cls: 'bg-slate-100 text-slate-500 border-slate-200',      dot: 'bg-slate-400' },
};

const TIPS = [
    {
        icon: <BookOpen size={18} className="text-violet-600" />,
        title: 'Craft Your Story',
        desc: 'Create a compelling 2-minute intro that highlights your strengths and aligns with the role requirements.',
        accent: 'bg-violet-500',
        iconCls: 'bg-violet-50',
    },
    {
        icon: <Building2 size={18} className="text-blue-600" />,
        title: 'Research the Company',
        desc: 'Understand their products, latest announcements, culture, and core values before interview rounds.',
        accent: 'bg-blue-500',
        iconCls: 'bg-blue-50',
    },
    {
        icon: <HelpCircle size={18} className="text-emerald-600" />,
        title: 'Ask Smart Questions',
        desc: 'Prepare thoughtful technical and leadership questions that show curiosity and genuine enthusiasm.',
        accent: 'bg-emerald-500',
        iconCls: 'bg-emerald-50',
    },
];

const COMPANY_COLORS = [
    'from-blue-600 to-indigo-700',
    'from-emerald-600 to-teal-700',
    'from-violet-600 to-purple-700',
    'from-amber-600 to-orange-700',
    'from-rose-600 to-pink-700',
    'from-sky-600 to-cyan-700',
];

const greeting = () => {
    const h = new Date().getHours();
    if (h < 12) return 'Good morning';
    if (h < 17) return 'Good afternoon';
    return 'Good evening';
};

function daysSince(date) {
    const d = Math.floor((Date.now() - new Date(date)) / 86400000);
    if (d === 0) return 'Today';
    if (d === 1) return '1 day ago';
    return `${d} days ago`;
}

function CompanyLogo({ name }) {
    const idx = (name?.charCodeAt(0) || 65) % COMPANY_COLORS.length;
    return (
        <div className={`w-9 h-9 rounded-xl bg-gradient-to-br ${COMPANY_COLORS[idx]} flex items-center justify-center text-sm font-black text-white shrink-0 shadow-sm`}>
            {name?.charAt(0)?.toUpperCase() || '?'}
        </div>
    );
}

// ── Video Room ────────────────────────────────────────────────────────────────
function VideoRoomBanner({ appId, jobTitle }) {
    const [room, setRoom] = useState(null);
    const { text, now, soon } = useCountdown(room?.scheduledAt);
    const fired = useRef(false);

    useEffect(() => {
        apiClient.get(`/video-rooms/my-room/${appId}`).then(r => setRoom(r.data)).catch(() => {});
    }, [appId]);

    useEffect(() => {
        if (!room?.scheduledAt || fired.current) return;
        const ms = new Date(room.scheduledAt) - Date.now();
        if (ms <= 0 || ms > 4 * 3600000) return;
        if (window.Notification?.permission === 'default') Notification.requestPermission().catch(() => {});
        const t = setTimeout(() => {
            fired.current = true;
            if (window.Notification?.permission === 'granted')
                new Notification('Interview Starting!', { body: jobTitle, icon: '/favicon-32.png' });
        }, ms);
        return () => clearTimeout(t);
    }, [room, jobTitle]);

    if (!room) return null;
    const canJoin = !room.scheduledAt || soon;

    return (
        <div className="bg-blue-50 border border-blue-200 rounded-xl px-3 py-2 flex items-center justify-between text-xs font-semibold text-blue-700 mb-2">
            <span className="flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse" />
                {text && !now ? `Starts in ${text}` : 'Interview Starting now'}
            </span>
            <a
                href={room.guestLink}
                target="_blank"
                rel="noreferrer"
                className={`font-bold transition-colors ${canJoin ? 'text-blue-600 hover:text-blue-800 underline' : 'text-blue-300 pointer-events-none'}`}
            >
                {canJoin ? 'Join Room →' : 'Scheduled'}
            </a>
        </div>
    );
}

// ── App Card ─────────────────────────────────────────────────────────────────
const VIDEO_STAGES = ['real_interview', 'management_round'];
const TASK_STAGES  = ['ai_round', 'chat_round', 'video_round', 'mcq_round'];

function AppCard({ app, navigate }) {
    const cfg        = STATUS[app.status] || STATUS.applied;
    const isVideo    = VIDEO_STAGES.includes(app.pipelineStage);
    const isTask     = TASK_STAGES.includes(app.pipelineStage);
    const missed     = app.assignmentSummary?.expired || app.assignmentSummary?.status === 'EXPIRED';
    const isHired    = app.status === 'hired';
    const isRejected = app.status === 'rejected';
    const company    = app.job?.company?.name || app.job?.createdBy?.companyName || '';

    return (
        <div className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col gap-3.5 shadow-sm hover:shadow-md hover:border-slate-300 hover:-translate-y-0.5 transition-all duration-200">
            <div className="flex items-center justify-between">
                <CompanyLogo name={company || app.job?.title} />
                <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold border ${cfg.cls}`}>
                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${cfg.dot}`} />
                    {cfg.label}
                </span>
            </div>

            <div>
                <h3 className="text-sm font-bold text-slate-900 leading-snug mb-1">{app.job?.title || 'Unknown Role'}</h3>
                <div className="text-xs text-slate-500 font-medium flex items-center gap-1.5">
                    {company && <span>{company}</span>}
                    {app.job?.location && (
                        <>{company && <span className="text-slate-300">·</span>}<span>{app.job.location}</span></>
                    )}
                </div>
            </div>

            <div className="text-[11px] text-slate-400 font-medium">Applied {daysSince(app.createdAt)}</div>

            {missed && (
                <div className="bg-red-50 border border-red-200 text-red-600 text-xs font-semibold py-1.5 px-3 rounded-lg flex items-center gap-1.5">
                    <AlertTriangle size={13} className="shrink-0" />
                    <span>Assessment deadline missed</span>
                </div>
            )}
            {isVideo && !missed && <VideoRoomBanner appId={app.id} jobTitle={app.job?.title || ''} />}

            <div className="flex flex-col gap-2 mt-auto pt-2">
                <button
                    className="w-full bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-xl py-2 text-xs font-bold text-slate-700 transition-all cursor-pointer flex items-center justify-center gap-1"
                    onClick={() => navigate(`/candidate/application/${app.id}`)}
                >
                    <span>View Details</span>
                    <ChevronRight size={13} />
                </button>
                {isTask && !missed && !isHired && !isRejected && (
                    <button
                        className="w-full bg-[#0d2352] hover:bg-[#183b72] text-white rounded-xl py-2 text-xs font-bold transition-all shadow-sm cursor-pointer flex items-center justify-center gap-1.5"
                        onClick={() => navigate(`/candidate/interview-invite/${app.id}`)}
                    >
                        <Play size={12} fill="currentColor" />
                        <span>{app.interviewAssignment?.interviewId ? 'Continue Assessment' : 'Start Task'}</span>
                    </button>
                )}
            </div>
        </div>
    );
}

// ── Stat Card (Staff Portal Style) ───────────────────────────────────────────
function StatCard({ label, value, icon, sublabel, color = '#0d2352', onClick, loading }) {
    return (
        <button
            onClick={onClick}
            className="staff-stat-card group relative bg-white rounded-2xl border border-slate-200 shadow-sm p-5 flex items-center justify-between gap-3 w-full text-left cursor-pointer hover:-translate-y-0.5 hover:shadow-md hover:border-slate-300 transition-all duration-200"
        >
            <div className="flex-1 min-w-0">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">{label}</div>
                <div className="text-[1.85rem] font-black leading-none mb-2" style={{ color }}>
                    {loading ? <span className="text-slate-300">—</span> : value}
                </div>
                <div className="flex items-center gap-1">
                    <span className="text-[11px] font-bold" style={{ color }}>
                        {sublabel || 'View details'}
                    </span>
                    <ArrowUpRight size={12} style={{ color }} />
                </div>
            </div>
            <div
                className="rounded-xl p-3 flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-110"
                style={{ background: `${color}15`, color, border: `1px solid ${color}25` }}
            >
                {icon}
            </div>
            {/* bottom accent on hover */}
            <div
                className="absolute bottom-0 left-4 right-4 h-[2px] rounded-full opacity-0 group-hover:opacity-100 transition-opacity duration-200"
                style={{ background: `linear-gradient(90deg, ${color}, ${color}66)` }}
            />
        </button>
    );
}

// ── Quick Action Item ─────────────────────────────────────────────────────────
function QAItem({ icon, iconCls, title, desc, onClick }) {
    return (
        <button
            onClick={onClick}
            className="flex items-center gap-3 p-4 bg-white border border-slate-200 rounded-2xl shadow-sm hover:shadow-md hover:border-slate-300 hover:-translate-y-0.5 transition-all duration-200 text-left w-full cursor-pointer"
        >
            <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${iconCls}`}>
                {icon}
            </div>
            <div className="flex-1 min-w-0">
                <div className="text-xs font-bold text-slate-800 leading-snug">{title}</div>
                <div className="text-[11px] text-slate-400 mt-0.5">{desc}</div>
            </div>
            <ChevronRight size={14} className="text-slate-300 shrink-0" />
        </button>
    );
}

// ── Dashboard ─────────────────────────────────────────────────────────────────
export default function CandidateDashboardPage() {
    const [apps, setApps]         = useState([]);
    const [loading, setLoading]   = useState(true);
    const [loadError, setLoadError] = useState('');
    const [showArch, setShowArch] = useState(false);
    const navigate = useNavigate();
    const user = JSON.parse(localStorage.getItem('user') || '{}');

    const loadApplications = () => apiClient.get('/applications/my')
        .then(res => { setApps(res.data || []); setLoadError(''); })
        .catch(err => setLoadError(err.response?.data?.error || 'Your applications could not be loaded. Please check your connection and try again.'))
        .finally(() => setLoading(false));

    useEffect(() => { loadApplications(); }, []);

    const active     = apps.filter(a => !['rejected', 'hired'].includes(a.status));
    const archived   = apps.filter(a =>  ['rejected', 'hired'].includes(a.status));
    const interviews = apps.filter(a => ['interview_assigned', 'interview_in_progress', 'interview_completed'].includes(a.status)).length;
    const hired      = apps.filter(a => a.status === 'hired').length;
    const firstName  = user.name?.split(' ')[0] || 'there';
    const today      = formatISTHeaderToday();

    // Urgent pending tasks
    const pendingTasks = apps.filter(a => {
        const isTask = ['ai_round', 'chat_round', 'video_round', 'mcq_round', 'real_interview'].includes(a.pipelineStage);
        const summary = a.assignmentSummary;
        return isTask && !['rejected', 'hired'].includes(a.status) && !summary?.expired && !['EXPIRED', 'COMPLETED'].includes(summary?.status);
    });

    return (
        <CandidateLayout>
            <div className="candidate-dashboard flex flex-col gap-6 min-h-full">

                <section className="candidate-welcome" aria-labelledby="candidate-welcome-title">
                    <div className="candidate-welcome-main">
                        <div className="candidate-welcome-meta">
                            <span className="candidate-welcome-eyebrow"><Sparkles size={14} aria-hidden="true" /> YOUR CAREER, IN MOTION</span>
                            <span className="candidate-welcome-date"><Calendar size={14} aria-hidden="true" />{today}</span>
                        </div>
                        <h1 id="candidate-welcome-title">{greeting()},<br /><span>{firstName}.</span></h1>
                        <p className="candidate-welcome-description">
                            {loading || loadError
                                ? 'Your next chapter starts here. Let’s make it a great one.'
                                : active.length > 0
                                    ? 'You have ' + active.length + ' active application' + (active.length > 1 ? 's' : '') + '. Keep moving toward your next opportunity.'
                                    : 'A new opportunity is closer than you think. Find your next role and take the first step.'}
                        </p>
                        <div className="candidate-welcome-actions">
                            <button type="button" className="candidate-welcome-primary" onClick={() => navigate('/jobs')}>
                                <Search size={16} aria-hidden="true" /> Explore jobs <ArrowUpRight size={16} aria-hidden="true" />
                            </button>
                            <button type="button" className="candidate-welcome-secondary" onClick={() => navigate('/candidate/applications')}>
                                My applications <ChevronRight size={16} aria-hidden="true" />
                            </button>
                        </div>
                    </div>
                    <div className="candidate-welcome-practice">
                        <div className="candidate-welcome-art" aria-hidden="true">
                            <div className="candidate-welcome-orbit" />
                            <div className="candidate-welcome-orbit candidate-welcome-orbit-inner" />
                            <div className="candidate-welcome-target"><Target size={42} strokeWidth={1.4} /></div>
                            <span className="candidate-welcome-spark"><Sparkles size={18} /></span>
                            <span className="candidate-welcome-check"><CheckCircle2 size={20} /></span>
                        </div>
                        <span className="candidate-welcome-practice-label">A LITTLE PRACTICE. A BIG DIFFERENCE.</span>
                        <h2>Walk in with confidence.</h2>
                        <p>Sharpen your answers with an AI mock interview, at your own pace.</p>
                        <button type="button" onClick={() => navigate('/mock-interview/setup')}>
                            Practice an interview <ArrowUpRight size={16} aria-hidden="true" />
                        </button>
                    </div>
                </section>

                {/* ── STATS (Staff Stat Cards) ── */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <StatCard
                        label="Total Applied"
                        value={apps.length}
                        icon={<Briefcase size={22} />}
                        color="#0d2352"
                        sublabel="View all applications"
                        onClick={() => navigate('/candidate/applications')}
                        loading={loading || Boolean(loadError)}
                    />
                    <StatCard
                        label="Active In Review"
                        value={active.length}
                        icon={<Zap size={22} />}
                        color="#2563eb"
                        sublabel="View active"
                        onClick={() => navigate('/candidate/applications')}
                        loading={loading || Boolean(loadError)}
                    />
                    <StatCard
                        label="Interviews Stage"
                        value={interviews}
                        icon={<Video size={22} />}
                        color="#8b5cf6"
                        sublabel="Check interview schedule"
                        onClick={() => navigate('/candidate/applications')}
                        loading={loading || Boolean(loadError)}
                    />
                    <StatCard
                        label="Offers / Placed"
                        value={hired}
                        icon={<Trophy size={22} />}
                        color="#059669"
                        sublabel="Review offers"
                        onClick={() => navigate('/candidate/applications')}
                        loading={loading || Boolean(loadError)}
                    />
                </div>

                {/* ── PENDING TASKS ALERT (If any) ── */}
                {pendingTasks.length > 0 && (
                    <div className="bg-gradient-to-r from-amber-50 to-orange-50 border border-amber-200 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-sm">
                        <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-xl bg-amber-100 flex items-center justify-center text-amber-700 shrink-0">
                                <Clock size={20} />
                            </div>
                            <div>
                                <h3 className="text-xs font-bold text-amber-900">
                                    {pendingTasks.length} Actionable Assessment{pendingTasks.length > 1 ? 's' : ''} Pending
                                </h3>
                                <p className="text-[11px] text-amber-700 mt-0.5">
                                    Complete your scheduled assessments to advance your candidacy.
                                </p>
                            </div>
                        </div>
                        <button
                            onClick={() => navigate('/candidate/tasks')}
                            className="inline-flex items-center gap-1.5 bg-[#0d2352] hover:bg-[#183b72] text-white px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all shadow-sm shrink-0 cursor-pointer"
                        >
                            <span>Open Tasks</span>
                            <ChevronRight size={13} />
                        </button>
                    </div>
                )}

                {/* ── MAIN CONTENT GRID ── */}
                <div className="grid grid-cols-1 xl:grid-cols-[1.3fr_1fr] gap-6 items-start">

                    {/* Left: Active Applications Module */}
                    <div>
                        <div className="flex items-center justify-between mb-3.5">
                            <h2 className="text-sm font-bold text-slate-800 flex items-center gap-2">
                                <span className="w-2 h-2 rounded-full bg-[#0d2352]" />
                                Active Applications
                                {active.length > 0 && (
                                    <span className="px-2 py-0.5 bg-blue-50 text-blue-700 rounded-full text-[10px] font-bold border border-blue-200">
                                        {active.length}
                                    </span>
                                )}
                            </h2>
                            <button
                                className="text-xs font-bold text-[#0d2352] hover:text-[#183b72] transition-colors flex items-center gap-1 cursor-pointer"
                                onClick={() => navigate('/candidate/applications')}
                            >
                                <span>View all</span>
                                <ChevronRight size={13} />
                            </button>
                        </div>

                        {loading ? (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                                {[1, 2].map(i => (
                                    <div key={i} className="bg-white border border-slate-100 rounded-2xl p-5 animate-pulse space-y-3">
                                        <div className="h-9 w-9 bg-slate-100 rounded-xl mb-3" />
                                        <div className="h-3.5 bg-slate-100 rounded w-3/4 mb-2" />
                                        <div className="h-3 bg-slate-50 rounded w-1/2 mb-4" />
                                        <div className="h-8 bg-slate-100 rounded-xl" />
                                    </div>
                                ))}
                            </div>
                        ) : loadError ? (
                            <LoadError message={loadError} onRetry={loadApplications} />
                        ) : active.length === 0 ? (
                            <div className="bg-white border border-slate-200 rounded-2xl p-8 flex flex-col items-center gap-3 text-center shadow-sm">
                                <div className="w-12 h-12 rounded-2xl bg-slate-50 border border-slate-100 flex items-center justify-center text-slate-400">
                                    <Briefcase size={22} />
                                </div>
                                <p className="text-xs font-bold text-slate-700">No active applications currently</p>
                                <p className="text-[11px] text-slate-400 max-w-xs">Browse open roles and apply with the resume saved on your profile.</p>
                                <button
                                    className="bg-[#0d2352] hover:bg-[#183b72] text-white px-4 py-2 rounded-xl text-xs font-bold transition-all shadow-sm cursor-pointer"
                                    onClick={() => navigate('/jobs')}
                                >
                                    Browse Jobs
                                </button>
                            </div>
                        ) : (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                                {active.slice(0, 4).map(app => (
                                    <AppCard key={app.id} app={app} navigate={navigate} />
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Right: Interview Prep Tips & Quick Actions */}
                    <div className="space-y-6">
                        {/* Interview Prep Tips */}
                        <div>
                            <div className="flex items-center justify-between mb-3.5">
                                <h2 className="text-sm font-bold text-slate-800 flex items-center gap-2">
                                    <span className="w-2 h-2 rounded-full bg-amber-500" />
                                    Interview Preparation Tips
                                </h2>
                                <button
                                    onClick={() => navigate('/mock-interview/setup')}
                                    className="text-xs font-bold text-[#0d2352] hover:text-[#183b72] transition-colors cursor-pointer"
                                >
                                    Try AI Practice →
                                </button>
                            </div>
                            <div className="flex flex-col gap-3">
                                {TIPS.map(tip => (
                                    <div
                                        key={tip.title}
                                        className="bg-white border border-slate-200 rounded-2xl p-4 flex items-start gap-3 shadow-sm hover:shadow-md hover:border-slate-300 transition-all"
                                    >
                                        <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${tip.iconCls}`}>
                                            {tip.icon}
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <div className="text-xs font-bold text-slate-800 mb-0.5">{tip.title}</div>
                                            <div className="text-[11px] text-slate-500 leading-relaxed">{tip.desc}</div>
                                        </div>
                                        <div className={`w-1 h-7 rounded-full ${tip.accent} opacity-40 shrink-0 mt-0.5`} />
                                    </div>
                                ))}
                            </div>
                        </div>

                        {/* Quick Actions */}
                        <div>
                            <h2 className="text-sm font-bold text-slate-800 flex items-center gap-2 mb-3.5">
                                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                                Quick Shortcuts
                            </h2>
                            <div className="grid grid-cols-2 gap-3">
                                <QAItem
                                    icon={<Search size={18} className="text-indigo-600" />}
                                    iconCls="bg-indigo-50"
                                    title="Find Jobs"
                                    desc="Explore open roles"
                                    onClick={() => navigate('/jobs')}
                                />
                                <QAItem
                                    icon={<Target size={18} className="text-rose-600" />}
                                    iconCls="bg-rose-50"
                                    title="Mock Interview"
                                    desc="Practice AI session"
                                    onClick={() => navigate('/mock-interview/setup')}
                                />
                                <QAItem
                                    icon={<Clock size={18} className="text-teal-600" />}
                                    iconCls="bg-teal-50"
                                    title="Session History"
                                    desc="Review past reports"
                                    onClick={() => navigate('/mock-interview/history')}
                                />
                                <QAItem
                                    icon={<Settings size={18} className="text-slate-600" />}
                                    iconCls="bg-slate-100"
                                    title="Settings"
                                    desc="Profile & resume links"
                                    onClick={() => navigate('/candidate/settings')}
                                />
                            </div>
                        </div>
                    </div>

                </div>

                {/* ── PAST APPLICATIONS ── */}
                {archived.length > 0 && (
                    <div className="pt-4 border-t border-slate-200">
                        <div className="flex items-center justify-between mb-4">
                            <h2 className="text-sm font-bold text-slate-800 flex items-center gap-2">
                                <span className="w-2 h-2 rounded-full bg-slate-400" />
                                Past Applications
                                <span className="px-2 py-0.5 bg-slate-100 text-slate-600 rounded-full text-[10px] font-bold">
                                    {archived.length}
                                </span>
                            </h2>
                            <button
                                className="text-xs font-bold text-[#0d2352] hover:text-[#183b72] transition-colors cursor-pointer"
                                onClick={() => setShowArch(v => !v)}
                            >
                                {showArch ? 'Collapse ↑' : 'Show all ↓'}
                            </button>
                        </div>
                        {showArch && (
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5 opacity-85">
                                {archived.map(app => (
                                    <AppCard key={app.id} app={app} navigate={navigate} />
                                ))}
                            </div>
                        )}
                    </div>
                )}

            </div>
        </CandidateLayout>
    );
}
