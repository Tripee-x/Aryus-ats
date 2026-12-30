import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import axios from 'axios';
import { formatISTDate } from '../utils/dateUtils';
import { reportScore, averageReportScore, isFailedReport } from '../utils/interviewScore';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faChartLine, faArrowUpRightFromSquare, faHourglass } from '@fortawesome/free-solid-svg-icons';
import { Video } from 'lucide-react';
import LoadError from '../components/common/LoadError';
import PageHeader from '../components/common/PageHeader';
import { API_BASE } from '../api/apiBase';

function InterviewHistoryPage() {
    const [user, setUser]     = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');

    useEffect(() => {
        const token = localStorage.getItem('token');
        axios.get(`${API_BASE}/user`, { headers: { Authorization: `Bearer ${token}` } })
            .then(res => setUser(res.data))
            .catch(err => setLoadError(err.response?.data?.error || 'Your interviews could not be loaded.'))
            .finally(() => setLoading(false));
    }, []);

    if (loading) return <div className="flex items-center justify-center min-h-[calc(100vh-64px)] text-slate-400 text-sm">Loading interviews...</div>;
    if (!user)   return <div className="flex items-center justify-center min-h-[calc(100vh-64px)] text-sm px-5"><LoadError message={loadError} /></div>;

    const interviews = user.interviews || [];
    // Only reports with a real score: a failed generation stores none (reportScore).
    const scored = interviews.map(iv => {
        try { const r = iv.aiReport ? JSON.parse(iv.aiReport) : null; return r ? { ...iv, report: r } : null; } catch { return null; }
    }).filter(item => item && reportScore(item.report) !== null);
    const averageScore = averageReportScore(scored.map(item => item.report));
    const sorted = [...interviews].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    // Build chart data
    const trendSource = scored.map(item => ({
        ...item, score: Math.max(0, Math.min(100, reportScore(item.report))),
        createdAt: new Date(item.createdAt)
    })).sort((a, b) => a.createdAt - b.createdAt);
    const trend = trendSource.slice(-10);
    const trendCount = trend.length;
    const chartW = 520, chartH = 160, pad = 18;
    const innerW = chartW - pad * 2, innerH = chartH - pad * 2;
    const points = trend.map((item, i) => {
        const x = trendCount <= 1 ? chartW / 2 : pad + (i / (trendCount - 1)) * innerW;
        const y = pad + (1 - item.score / 100) * innerH;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    const hasTrend = trendCount > 0;
    const latestScore = hasTrend ? trend[trendCount - 1].score : null;
    const firstLabel  = hasTrend ? formatISTDate(trend[0].createdAt) : '';
    const lastLabel   = hasTrend ? formatISTDate(trend[trendCount - 1].createdAt) : '';

    return (
        <div className="max-w-4xl mx-auto px-5 py-8">
            <PageHeader
                icon={Video}
                eyebrow="Interview History"
                title="All Interviews"
                subtitle="Review every session and track progress over time."
                actions={averageScore !== null && (
                    <span className="text-xs font-bold px-3 py-1.5 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700">
                        Avg score: {averageScore}/100
                    </span>
                )}
            />

            {/* Summary stats */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4 mb-5">
                {[
                    { label: 'Total Interviews',  value: interviews.length },
                    { label: 'Reports Ready',     value: scored.length },
                    { label: 'Completion Rate',   value: interviews.length ? `${Math.round((scored.length / interviews.length) * 100)}%` : '0%' },
                ].map(stat => (
                    <div key={stat.label} className="bg-white border border-slate-100 rounded-2xl px-5 py-4 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                        <div className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1">{stat.label}</div>
                        <div className="text-2xl font-black text-slate-900">{stat.value}</div>
                    </div>
                ))}
            </div>

            {/* Trend chart */}
            <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)] mb-5">
                <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                        <FontAwesomeIcon icon={faChartLine} className="text-indigo-400" />
                        Score Trend
                    </div>
                    {latestScore !== null && (
                        <span className="text-xs font-semibold text-slate-500">Latest: {latestScore}/100</span>
                    )}
                </div>
                {!hasTrend ? (
                    <p className="text-sm text-slate-400 text-center py-6">No scored interviews yet.</p>
                ) : (
                    <div className="overflow-x-auto">
                        <svg viewBox={`0 0 ${chartW} ${chartH}`} className="w-full" style={{ minWidth: 280, maxHeight: 160 }}>
                            <defs>
                                <linearGradient id="tgStroke" x1="0%" y1="0%" x2="100%" y2="0%">
                                    <stop offset="0%" stopColor="#818cf8" /><stop offset="100%" stopColor="#6366f1" />
                                </linearGradient>
                                <linearGradient id="tgFill" x1="0%" y1="0%" x2="0%" y2="100%">
                                    <stop offset="0%" stopColor="rgba(99,102,241,0.15)" /><stop offset="100%" stopColor="rgba(99,102,241,0)" />
                                </linearGradient>
                            </defs>
                            <rect x="0" y="0" width={chartW} height={chartH} rx="12" fill="rgba(249,250,251,0.6)" />
                            <line x1={pad} y1={chartH-pad} x2={chartW-pad} y2={chartH-pad} stroke="rgba(0,0,0,0.06)" strokeWidth="1" />
                            <line x1={pad} y1={pad} x2={pad} y2={chartH-pad} stroke="rgba(0,0,0,0.06)" strokeWidth="1" />
                            <path d={`M ${pad} ${chartH-pad} L ${points} L ${chartW-pad} ${chartH-pad} Z`} fill="url(#tgFill)" />
                            <polyline points={points} fill="none" stroke="url(#tgStroke)" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
                            {trend.map((item, i) => {
                                const x = trendCount <= 1 ? chartW / 2 : pad + (i / (trendCount - 1)) * innerW;
                                const y = pad + (1 - item.score / 100) * innerH;
                                return <circle key={`${item.id}-${i}`} cx={x} cy={y} r="4" fill="#6366f1" stroke="#fff" strokeWidth="2" />;
                            })}
                        </svg>
                        <div className="flex justify-between text-[0.65rem] text-slate-400 mt-1 px-1">
                            <span>{firstLabel}</span><span>{lastLabel}</span>
                        </div>
                    </div>
                )}
            </div>

            {/* Interview list */}
            <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-50 text-sm font-semibold text-slate-800">All Interviews</div>
                {sorted.length === 0 ? (
                    <div className="py-16 text-center text-slate-400 text-sm">You haven't taken any interviews yet.</div>
                ) : (
                    <div className="divide-y divide-slate-50">
                        {sorted.map(iv => {
                            let report = null;
                            try { report = iv.aiReport ? JSON.parse(iv.aiReport) : null; } catch { /* unreadable report: shown as pending */ }
                            const score = reportScore(report);
                            return (
                                <div key={iv.id} className="flex items-center gap-4 px-5 py-3.5 hover:bg-slate-50/50 transition-colors">
                                    <div className="flex-1 min-w-0">
                                        <div className="font-semibold text-slate-800 text-sm truncate">{iv.jobRole}</div>
                                        <div className="text-xs text-slate-400 mt-0.5">{formatISTDate(iv.createdAt)}</div>
                                    </div>
                                    {score != null ? (
                                        <span className={`text-xs font-bold px-2.5 py-1 rounded-full border ${
                                            score >= 70 ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-amber-50 border-amber-200 text-amber-700'
                                        }`}>
                                            {score}/100
                                        </span>
                                    ) : (
                                        <span className="inline-flex items-center gap-1 text-xs text-slate-400 bg-slate-100 px-2.5 py-1 rounded-full">
                                            <FontAwesomeIcon icon={faHourglass} className="text-[9px]" />
                                            {!report ? 'Pending' : isFailedReport(report) ? 'Not scored' : 'Not held'}
                                        </span>
                                    )}
                                    {report ? (
                                        <Link to={`/report/${iv.id}`} className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-700 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-1.5 rounded-lg transition-colors">
                                            <FontAwesomeIcon icon={faArrowUpRightFromSquare} className="text-[9px]" />
                                            Report
                                        </Link>
                                    ) : (
                                        <span className="text-[0.65rem] text-slate-400 w-16 text-right">—</span>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        </div>
    );
}

export default InterviewHistoryPage;
