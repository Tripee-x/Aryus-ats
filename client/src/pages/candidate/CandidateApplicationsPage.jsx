import { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { CandidateLayout } from '../../components/candidate/CandidateLayout';
import apiClient from '../../api/apiClient';
import { formatISTDate } from '../../utils/dateUtils';
import PageHeader from '../../components/common/PageHeader';
import LoadError from '../../components/common/LoadError';
import {
    Briefcase,
    Search,
    Clock,
    CheckCircle2,
    Play,
    Video,
    Sparkles,
    ChevronRight,
    ArrowUpRight,
    Building2,
    Calendar,
    MapPin,
    AlertTriangle,
} from 'lucide-react';

const STATUS_CONFIG = {
    applied:               { label: 'Applied',          cls: 'bg-indigo-50 text-indigo-700 border-indigo-200',    dot: 'bg-indigo-500' },
    ats_reviewed:          { label: 'ATS Reviewed',     cls: 'bg-violet-50 text-violet-700 border-violet-200',    dot: 'bg-violet-500' },
    under_review:          { label: 'Under Review',     cls: 'bg-cyan-50 text-cyan-700 border-cyan-200',          dot: 'bg-cyan-500' },
    shortlisted:           { label: 'Shortlisted',      cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', dot: 'bg-emerald-500' },
    interview_assigned:    { label: 'Interview Ready',  cls: 'bg-amber-50 text-amber-700 border-amber-200',       dot: 'bg-amber-500' },
    interview_in_progress: { label: 'In Progress',      cls: 'bg-amber-50 text-amber-700 border-amber-200',       dot: 'bg-amber-500' },
    interview_completed:   { label: 'Completed',        cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', dot: 'bg-emerald-500' },
    on_hold:               { label: 'On Hold',          cls: 'bg-yellow-50 text-yellow-800 border-yellow-200',    dot: 'bg-yellow-500' },
    hired:                 { label: 'Hired / Offer',    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', dot: 'bg-emerald-500' },
    rejected:              { label: 'Not Selected',     cls: 'bg-slate-100 text-slate-500 border-slate-200',      dot: 'bg-slate-400' },
};

const STAGE_LABELS = {
    ats: 'Resume Screening',
    ai_round: 'AI Assessment',
    chat_round: 'Technical Chat',
    video_round: 'Video Interview',
    real_interview: 'Live Interview',
    management_round: 'Management Round',
};

const COMPANY_COLORS = [
    'from-blue-600 to-indigo-700',
    'from-emerald-600 to-teal-700',
    'from-violet-600 to-purple-700',
    'from-amber-600 to-orange-700',
    'from-rose-600 to-pink-700',
    'from-sky-600 to-cyan-700',
];

const interviewStatuses = ['interview_assigned', 'interview_in_progress', 'interview_completed'];
const activeStatuses = ['applied', 'ats_reviewed', 'under_review', 'shortlisted', ...interviewStatuses];

function CompanyBadge({ name }) {
    const idx = (name?.charCodeAt(0) || 65) % COMPANY_COLORS.length;
    return (
        <div className={`w-10 h-10 rounded-xl bg-gradient-to-br ${COMPANY_COLORS[idx]} flex items-center justify-center text-sm font-black text-white shrink-0 shadow-sm`}>
            {name?.charAt(0)?.toUpperCase() || '?'}
        </div>
    );
}

export default function CandidateApplicationsPage() {
    const navigate = useNavigate();
    const [apps, setApps] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [searchQuery, setSearchQuery] = useState('');
    const [activeTab, setActiveTab] = useState('all');

    const loadApplications = () => apiClient.get('/applications/my')
        .then(res => { setApps(res.data || []); setLoadError(''); })
        .catch(err => setLoadError(err.response?.data?.error || 'Your applications could not be loaded. Please check your connection and try again.'))
        .finally(() => setLoading(false));

    useEffect(() => { loadApplications(); }, []);

    const counts = useMemo(() => ({
        all: apps.length,
        active: apps.filter(a => activeStatuses.includes(a.status)).length,
        interview: apps.filter(a => interviewStatuses.includes(a.status)).length,
        shortlisted: apps.filter(a => a.status === 'shortlisted').length,
        hired: apps.filter(a => a.status === 'hired').length,
        archived: apps.filter(a => ['rejected', 'on_hold'].includes(a.status)).length,
    }), [apps]);

    const filteredApps = useMemo(() => {
        return apps.filter(app => {
            const matchesSearch = !searchQuery.trim() ||
                app.job?.title?.toLowerCase().includes(searchQuery.toLowerCase()) ||
                (app.job?.company?.name || app.job?.createdBy?.companyName)?.toLowerCase().includes(searchQuery.toLowerCase()) ||
                app.job?.location?.toLowerCase().includes(searchQuery.toLowerCase());

            if (!matchesSearch) return false;

            if (activeTab === 'active') return activeStatuses.includes(app.status);
            if (activeTab === 'interview') return interviewStatuses.includes(app.status);
            if (activeTab === 'shortlisted') return app.status === 'shortlisted';
            if (activeTab === 'hired') return app.status === 'hired';
            if (activeTab === 'archived') return ['rejected', 'on_hold'].includes(app.status);
            return true;
        });
    }, [apps, searchQuery, activeTab]);

    return (
        <CandidateLayout>
            <div className="space-y-6">
                {/* ── Module Header ── */}
                <PageHeader
                    icon={Briefcase}
                    eyebrow="Application Management"
                    title="My Applications"
                    subtitle="Track interview progression, assessment deadlines, and hiring outcomes."
                    actions={
                        <button
                            onClick={() => navigate('/jobs')}
                            className="inline-flex items-center gap-2 bg-[#0d2352] hover:bg-[#183b72] text-white px-4 py-2.5 rounded-xl text-xs font-bold transition-all shadow-sm cursor-pointer"
                        >
                            <Sparkles size={14} />
                            <span>Explore More Jobs</span>
                        </button>
                    }
                />

                {/* ── Search & Filter Bar ── */}
                <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 space-y-3">
                    <div className="flex flex-col md:flex-row items-center gap-3">
                        <div className="relative flex-1 w-full">
                            <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                            <input
                                type="text"
                                value={searchQuery}
                                onChange={e => setSearchQuery(e.target.value)}
                                aria-label="Search my applications"
                                placeholder="Search by role title, company, or location..."
                                className="w-full pl-10 pr-4 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all placeholder:text-slate-400"
                            />
                        </div>
                    </div>

                    {/* Filter Tabs */}
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-1 custom-scrollbar text-xs font-medium">
                        {[
                            { id: 'all', label: 'All', count: counts.all },
                            { id: 'active', label: 'Active', count: counts.active },
                            { id: 'interview', label: 'Interviewing', count: counts.interview },
                            { id: 'shortlisted', label: 'Shortlisted', count: counts.shortlisted },
                            { id: 'hired', label: 'Offers / Hired', count: counts.hired },
                            { id: 'archived', label: 'Archived', count: counts.archived },
                        ].map(tab => (
                            <button
                                key={tab.id}
                                onClick={() => setActiveTab(tab.id)}
                                className={`px-3 py-1.5 rounded-lg whitespace-nowrap transition-all flex items-center gap-1.5 cursor-pointer ${
                                    activeTab === tab.id
                                        ? 'bg-[#0d2352] text-white font-bold shadow-sm'
                                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                                }`}
                            >
                                <span>{tab.label}</span>
                                <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${
                                    activeTab === tab.id ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-600'
                                }`}>
                                    {tab.count}
                                </span>
                            </button>
                        ))}
                    </div>
                </div>

                {/* ── Applications List ── */}
                {loading ? (
                    <div className="space-y-3">
                        {[1, 2, 3].map(i => (
                            <div key={i} className="bg-white rounded-2xl border border-slate-100 p-6 animate-pulse space-y-3">
                                <div className="flex items-center justify-between">
                                    <div className="w-10 h-10 bg-slate-100 rounded-xl" />
                                    <div className="w-24 h-6 bg-slate-100 rounded-full" />
                                </div>
                                <div className="h-4 bg-slate-100 rounded w-1/3" />
                                <div className="h-3 bg-slate-50 rounded w-1/4" />
                            </div>
                        ))}
                    </div>
                ) : loadError ? (
                    <LoadError message={loadError} onRetry={loadApplications} />
                ) : filteredApps.length === 0 ? (
                    <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center shadow-sm">
                        <div className="w-14 h-14 rounded-2xl bg-slate-50 border border-slate-100 flex items-center justify-center text-slate-400 mx-auto mb-4">
                            <Briefcase size={24} />
                        </div>
                        <h3 className="text-base font-bold text-slate-800">No applications found</h3>
                        <p className="text-xs text-slate-400 mt-1 max-w-sm mx-auto">
                            {searchQuery || activeTab !== 'all'
                                ? 'No applications match your current filters. Try resetting the search or filter.'
                                : 'You have not submitted any applications yet. Browse open positions and apply today!'}
                        </p>
                        <button
                            onClick={() => { setSearchQuery(''); setActiveTab('all'); navigate('/jobs'); }}
                            className="mt-5 inline-flex items-center gap-2 bg-[#0d2352] hover:bg-[#183b72] text-white px-5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer shadow-sm"
                        >
                            <Sparkles size={14} />
                            <span>Browse Open Positions</span>
                        </button>
                    </div>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {filteredApps.map(app => {
                            const cfg = STATUS_CONFIG[app.status] || STATUS_CONFIG.applied;
                            const company = app.job?.company?.name || app.job?.createdBy?.companyName || '';
                            const stageName = STAGE_LABELS[app.pipelineStage] || app.pipelineStage || 'Application';
                            const isTaskStage = ['ai_round', 'chat_round', 'video_round', 'mcq_round'].includes(app.pipelineStage);
                            const isLiveStage = ['real_interview', 'management_round'].includes(app.pipelineStage);
                            const missed = app.assignmentSummary?.expired || app.assignmentSummary?.status === 'EXPIRED';
                            const isCompleted = ['hired', 'rejected'].includes(app.status);

                            return (
                                <div
                                    key={app.id}
                                    className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm hover:shadow-md hover:border-slate-300 transition-all flex flex-col justify-between gap-4"
                                >
                                    <div>
                                        {/* Top row: Company & Status */}
                                        <div className="flex items-start justify-between gap-3 mb-3">
                                            <div className="flex items-center gap-3 min-w-0">
                                                <CompanyBadge name={company || app.job?.title} />
                                                <div className="min-w-0">
                                                    <h3 className="text-sm font-bold text-slate-900 truncate leading-snug">
                                                        {app.job?.title || 'Unknown Role'}
                                                    </h3>
                                                    <div className="flex items-center gap-2 text-xs text-slate-500 mt-0.5 truncate">
                                                        {company && (
                                                            <span className="flex items-center gap-1 font-medium truncate">
                                                                <Building2 size={12} className="text-slate-400 shrink-0" />
                                                                {company}
                                                            </span>
                                                        )}
                                                        {app.job?.location && (
                                                            <>
                                                                {company && <span className="text-slate-300">·</span>}
                                                                <span className="flex items-center gap-1 truncate text-slate-400">
                                                                    <MapPin size={12} className="shrink-0" />
                                                                    {app.job.location}
                                                                </span>
                                                            </>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>

                                            <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold border shrink-0 ${cfg.cls}`}>
                                                <span className={`w-1.5 h-1.5 rounded-full ${cfg.dot}`} />
                                                {cfg.label}
                                            </span>
                                        </div>

                                        {/* Stage info */}
                                        <div className="bg-slate-50 rounded-xl p-3 border border-slate-100 flex items-center justify-between text-xs mb-3">
                                            <div className="flex items-center gap-2 text-slate-700">
                                                <Clock size={13} className="text-slate-400" />
                                                <span className="text-slate-500 font-medium">Stage:</span>
                                                <span className="font-bold text-slate-800">{stageName}</span>
                                            </div>
                                            <div className="flex items-center gap-1.5 text-slate-400 text-[11px]">
                                                <Calendar size={12} />
                                                <span>Applied {formatISTDate(app.createdAt, { month: 'short', day: 'numeric', year: 'numeric' })}</span>
                                            </div>
                                        </div>

                                        {/* Missed Deadline Warning */}
                                        {missed && (
                                            <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl p-2.5 flex items-center gap-2 text-xs font-semibold mb-3">
                                                <AlertTriangle size={14} className="text-red-500 shrink-0" />
                                                <span>Assessment deadline has passed</span>
                                            </div>
                                        )}
                                    </div>

                                    {/* Action Buttons */}
                                    <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
                                        <button
                                            onClick={() => navigate(`/candidate/application/${app.id}`)}
                                            className="flex-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl py-2 px-3 text-xs font-bold transition-all text-center flex items-center justify-center gap-1.5 cursor-pointer"
                                        >
                                            <span>View Details</span>
                                            <ChevronRight size={13} />
                                        </button>

                                        {isTaskStage && !missed && !isCompleted && (
                                            <button
                                                onClick={() => navigate(`/candidate/interview-invite/${app.id}`)}
                                                className="flex-1 bg-[#0d2352] hover:bg-[#183b72] text-white rounded-xl py-2 px-3 text-xs font-bold transition-all text-center flex items-center justify-center gap-1.5 cursor-pointer shadow-sm"
                                            >
                                                <Play size={12} fill="currentColor" />
                                                <span>{app.interviewAssignment?.interviewId ? 'Continue Assessment' : 'Start Task'}</span>
                                            </button>
                                        )}

                                        {isLiveStage && (
                                            <button
                                                onClick={() => navigate(`/candidate/application/${app.id}`)}
                                                className="flex-1 bg-blue-600 hover:bg-blue-700 text-white rounded-xl py-2 px-3 text-xs font-bold transition-all text-center flex items-center justify-center gap-1.5 cursor-pointer shadow-sm"
                                            >
                                                <Video size={13} />
                                                <span>Interview Room</span>
                                            </button>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        </CandidateLayout>
    );
}
