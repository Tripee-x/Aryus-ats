import { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { CandidateLayout } from '../../components/candidate/CandidateLayout';
import apiClient from '../../api/apiClient';
import { formatISTDate } from '../../utils/dateUtils';
import PageHeader from '../../components/common/PageHeader';
import LoadError from '../../components/common/LoadError';
import {
    CheckSquare,
    CheckCircle2,
    AlertTriangle,
    Play,
    Mic,
    Video,
    Brain,
    Clock,
    Building2,
    Sparkles,
    ChevronRight,
    Calendar,
} from 'lucide-react';

const TASK_TYPES = {
    ai_round:         { label: 'AI Assessment',    icon: Brain,       colorCls: 'bg-indigo-50 text-indigo-700', badgeCls: 'bg-indigo-50 border-indigo-200 text-indigo-700', cta: 'Start AI Round' },
    chat_round:       { label: 'Chat Interview',   icon: Mic,         colorCls: 'bg-amber-50 text-amber-700',   badgeCls: 'bg-amber-50 border-amber-200 text-amber-700',   cta: 'Start Chat Interview' },
    video_round:      { label: 'Video Interview',  icon: Video,       colorCls: 'bg-violet-50 text-violet-700', badgeCls: 'bg-violet-50 border-violet-200 text-violet-700', cta: 'Start Video Interview' },
    real_interview:   { label: 'Live Interview',   icon: Video,       colorCls: 'bg-blue-50 text-blue-700',     badgeCls: 'bg-blue-50 border-blue-200 text-blue-700',       cta: 'View Interview Room' },
    management_round: { label: 'Management Round', icon: Video,       colorCls: 'bg-cyan-50 text-cyan-700',     badgeCls: 'bg-cyan-50 border-cyan-200 text-cyan-700',       cta: 'View Interview Room' },
};

const isMissedTask = (app) => {
    const s = app.assignmentSummary;
    return s && (s.expired || s.status === 'EXPIRED');
};

const isCompletedTask = (app) => {
    const stage = app.pipelineStage;
    if (stage === 'ai_round') return !!app.assignmentSummary?.aiCompleted || !!app.interviewAssignment?.aiCompleted || !!app.assignmentSummary?.videoCompleted;
    if (stage === 'chat_round')  return !!app.assignmentSummary?.chatCompleted  || !!app.interviewAssignment?.chatCompleted;
    if (stage === 'video_round') return !!app.assignmentSummary?.videoCompleted || !!app.interviewAssignment?.videoCompleted;
    return false;
};

export default function CandidateTasksPage() {
    const [applications, setApplications] = useState([]);
    const [loading, setLoading]           = useState(true);
    const [loadError, setLoadError]       = useState('');
    const [activeFilter, setActiveFilter] = useState('all');
    const navigate = useNavigate();

    const loadApplications = () => apiClient.get('/applications/my')
        .then(res => { setApplications(res.data || []); setLoadError(''); })
        .catch(err => setLoadError(err.response?.data?.error || 'Your applications could not be loaded. Please check your connection and try again.'))
        .finally(() => setLoading(false));

    useEffect(() => { loadApplications(); }, []);

    const tasks     = useMemo(() => applications.filter(a => Object.keys(TASK_TYPES).includes(a.pipelineStage) && !['rejected', 'hired'].includes(a.status)), [applications]);
    const missed    = useMemo(() => tasks.filter(a => isMissedTask(a)), [tasks]);
    const pending   = useMemo(() => tasks.filter(a => !isMissedTask(a) && !isCompletedTask(a)), [tasks]);
    const completed = useMemo(() => tasks.filter(a => !isMissedTask(a) && isCompletedTask(a)), [tasks]);

    const displayedTasks = useMemo(() => {
        if (activeFilter === 'pending') return pending;
        if (activeFilter === 'completed') return completed;
        if (activeFilter === 'missed') return missed;
        return tasks;
    }, [activeFilter, tasks, pending, completed, missed]);

    return (
        <CandidateLayout>
            <div className="space-y-6">
                {/* ── Module Header ── */}
                <PageHeader
                    icon={CheckSquare}
                    eyebrow="Candidate Assessments"
                    title="Tasks & Tests"
                    subtitle="Actions and evaluations required from you to progress your applications."
                    actions={
                        <div className="flex items-center gap-2 flex-wrap">
                            <div className="bg-white border border-slate-200 rounded-xl px-3 py-1.5 shadow-sm text-xs font-semibold text-slate-600 flex items-center gap-2">
                                <span className="w-2 h-2 rounded-full bg-amber-500" />
                                <span>{pending.length} Pending</span>
                            </div>
                            <div className="bg-white border border-slate-200 rounded-xl px-3 py-1.5 shadow-sm text-xs font-semibold text-slate-600 flex items-center gap-2">
                                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                                <span>{completed.length} Done</span>
                            </div>
                        </div>
                    }
                />

                {/* ── Filter Tabs ── */}
                <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-2 flex items-center gap-1.5 overflow-x-auto text-xs font-medium">
                    {[
                        { id: 'all', label: 'All Tasks', count: tasks.length },
                        { id: 'pending', label: 'Pending Action', count: pending.length },
                        { id: 'completed', label: 'Completed', count: completed.length },
                        { id: 'missed', label: 'Missed Deadlines', count: missed.length },
                    ].map(tab => (
                        <button
                            key={tab.id}
                            onClick={() => setActiveFilter(tab.id)}
                            className={`px-3 py-1.5 rounded-xl whitespace-nowrap transition-all flex items-center gap-1.5 cursor-pointer ${
                                activeFilter === tab.id
                                    ? 'bg-[#0d2352] text-white font-bold shadow-sm'
                                    : 'text-slate-600 hover:bg-slate-100'
                            }`}
                        >
                            <span>{tab.label}</span>
                            <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${
                                activeFilter === tab.id ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
                            }`}>
                                {tab.count}
                            </span>
                        </button>
                    ))}
                </div>

                {/* ── Content ── */}
                {loading ? (
                    <div className="space-y-3">
                        {[1, 2].map(i => (
                            <div key={i} className="bg-white rounded-2xl border border-slate-100 p-6 animate-pulse flex items-center gap-4">
                                <div className="w-12 h-12 bg-slate-100 rounded-xl shrink-0" />
                                <div className="flex-1 space-y-2">
                                    <div className="h-4 bg-slate-100 rounded w-1/3" />
                                    <div className="h-3 bg-slate-50 rounded w-1/4" />
                                </div>
                                <div className="w-28 h-9 bg-slate-100 rounded-xl" />
                            </div>
                        ))}
                    </div>
                ) : loadError ? (
                    <LoadError message={loadError} onRetry={loadApplications} />
                ) : tasks.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-20 bg-white rounded-2xl border border-slate-200 shadow-sm text-center p-6">
                        <div className="w-14 h-14 rounded-2xl bg-emerald-50 border border-emerald-100 flex items-center justify-center text-emerald-600 mb-4">
                            <CheckCircle2 size={28} />
                        </div>
                        <h3 className="text-base font-bold text-slate-800 mb-1">All caught up!</h3>
                        <p className="text-xs text-slate-400 max-w-sm">No pending tests or assessments right now. Recruiters will assign rounds as your applications advance.</p>
                        <button
                            onClick={() => navigate('/candidate/applications')}
                            className="mt-5 bg-[#0d2352] hover:bg-[#183b72] text-white px-5 py-2 rounded-xl text-xs font-bold transition-all shadow-sm cursor-pointer"
                        >
                            View Applications
                        </button>
                    </div>
                ) : displayedTasks.length === 0 ? (
                    <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-xs text-slate-400 shadow-sm">
                        No tasks match the selected filter.
                    </div>
                ) : (
                    <div className="space-y-3.5 max-w-3xl">
                        {displayedTasks.map(app => {
                            const isMissed = isMissedTask(app);
                            const isDone = isCompletedTask(app);
                            const meta = TASK_TYPES[app.pipelineStage];
                            if (!meta) return null;

                            const Icon = meta.icon;
                            const isLive = ['real_interview', 'management_round'].includes(app.pipelineStage);
                            const summary = app.assignmentSummary;

                            const handleCta = () => {
                                if (isLive) navigate(`/candidate/application/${app.id}`);
                                else navigate(`/candidate/interview-invite/${app.id}`);
                            };

                            if (isMissed) {
                                return (
                                    <div key={app.id} className="bg-red-50/70 border border-red-200 rounded-2xl p-5 flex items-start gap-4 relative overflow-hidden shadow-sm">
                                        <div className="absolute left-0 top-0 bottom-0 w-1.5 bg-red-500 rounded-l-2xl" />
                                        <div className="w-11 h-11 rounded-xl bg-red-100 flex items-center justify-center text-red-600 shrink-0">
                                            <AlertTriangle size={20} />
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <div className="flex items-center gap-2 flex-wrap mb-1">
                                                <span className="font-bold text-red-900 text-sm">{meta.label}</span>
                                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700 border border-red-200">
                                                    Deadline Missed
                                                </span>
                                            </div>
                                            <div className="text-xs font-bold text-slate-800">{app.job?.title || 'Unknown Role'}</div>
                                            <div className="text-xs text-slate-500 mt-0.5 flex items-center gap-1.5">
                                                <Building2 size={12} className="text-slate-400" />
                                                <span className="truncate">{[app.job?.createdBy?.companyName, app.job?.location].filter(Boolean).join(' · ') || 'Location not stated'}</span>
                                            </div>
                                            {summary?.completeBy && (
                                                <div className="text-[11px] text-red-600 font-semibold mt-2 flex items-center gap-1">
                                                    <Clock size={12} />
                                                    <span>Deadline was {formatISTDate(summary.completeBy, { weekday: 'short', month: 'short', day: 'numeric' })}</span>
                                                </div>
                                            )}
                                        </div>
                                        <button
                                            onClick={() => navigate(`/candidate/application/${app.id}`)}
                                            className="px-3 py-1.5 rounded-xl border border-red-200 bg-white hover:bg-red-50 text-red-700 text-xs font-semibold transition-all shrink-0 cursor-pointer"
                                        >
                                            Details
                                        </button>
                                    </div>
                                );
                            }

                            return (
                                <div
                                    key={app.id}
                                    className={`bg-white border rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm transition-all ${
                                        isDone
                                            ? 'border-slate-200 opacity-75'
                                            : 'border-slate-200 hover:border-slate-300 hover:shadow-md'
                                    }`}
                                >
                                    <div className="flex items-start sm:items-center gap-3.5 min-w-0">
                                        <div className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${
                                            isDone ? 'bg-emerald-50 text-emerald-600' : meta.colorCls
                                        }`}>
                                            {isDone ? <CheckCircle2 size={20} /> : <Icon size={20} />}
                                        </div>
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-2 flex-wrap mb-1">
                                                <span className="font-bold text-slate-900 text-sm">{meta.label}</span>
                                                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                                                    isDone ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : meta.badgeCls
                                                }`}>
                                                    {isDone ? 'Completed' : 'Pending Action'}
                                                </span>
                                            </div>
                                            <div className="text-xs font-semibold text-slate-800 truncate">{app.job?.title || 'Unknown Role'}</div>
                                            <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1.5 truncate">
                                                <Building2 size={12} className="text-slate-400 shrink-0" />
                                                <span className="truncate">{[app.job?.createdBy?.companyName, app.job?.location].filter(Boolean).join(' · ') || 'Location not stated'}</span>
                                            </div>
                                        </div>
                                    </div>

                                    <div className="flex items-center gap-2 self-end sm:self-auto shrink-0">
                                        <button
                                            onClick={() => navigate(`/candidate/application/${app.id}`)}
                                            className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-bold transition-all cursor-pointer"
                                        >
                                            Details
                                        </button>
                                        {!isDone && (
                                            <button
                                                onClick={handleCta}
                                                className="inline-flex items-center gap-1.5 bg-[#0d2352] hover:bg-[#183b72] text-white px-4 py-2 rounded-xl text-xs font-bold transition-all shadow-sm cursor-pointer"
                                            >
                                                <Play size={12} fill="currentColor" />
                                                <span>{meta.cta}</span>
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
