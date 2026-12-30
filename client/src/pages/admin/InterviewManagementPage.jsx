import { useState, useEffect } from 'react';
import { AdminLayout } from './AdminDashboardPage';
import PipelineStatusTag from '../../components/ats/PipelineStatusTag';
import apiClient from '../../api/apiClient';
import { interviewRoundsLabel, overallReportScore } from '../../components/ats/reportScores';
import { formatISTDate, formatISTDateTime } from '../../utils/dateUtils';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faVideo, faArrowUpRightFromSquare } from '@fortawesome/free-solid-svg-icons';
import { Video } from 'lucide-react';
import LoadError from '../../components/common/LoadError';
import PageHeader from '../../components/common/PageHeader';

export default function InterviewManagementPage() {
    const [interviews, setInterviews] = useState([]);
    const [loading, setLoading]       = useState(true);
    const [error, setError]           = useState('');

    useEffect(() => {
        apiClient.get('/admin/interviews')
            .then(res => setInterviews(res.data))
            .catch(err => setError(err.response?.data?.error || 'Could not load interviews.'))
            .finally(() => setLoading(false));
    }, []);

    const safeParseJSON = (s, fb = null) => { try { return JSON.parse(s); } catch { return fb; } };

    const scoreColor = (score) => {
        if (score >= 70) return 'text-emerald-600 bg-emerald-50 border-emerald-200';
        if (score >= 50) return 'text-amber-600 bg-amber-50 border-amber-200';
        return 'text-red-600 bg-red-50 border-red-200';
    };

    return (
        <AdminLayout>
            <PageHeader
                icon={Video}
                eyebrow="Interview Operations"
                title="Interview Management"
                subtitle="Track all candidate interview sessions and scores"
            />

            {error ? (
                <LoadError message={error} />
            ) : loading ? (
                <div className="flex items-center justify-center h-60 text-slate-400 text-sm">Loading interviews...</div>
            ) : (
                <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] overflow-hidden">
                    <div className="flex items-center gap-3 px-6 py-4 border-b border-slate-50">
                        <div className="w-8 h-8 rounded-lg bg-cyan-50 flex items-center justify-center text-cyan-600 text-sm">
                            <FontAwesomeIcon icon={faVideo} />
                        </div>
                        <div className="text-sm font-semibold text-slate-800">
                            All Interviews
                            <span className="ml-2 text-xs font-medium text-slate-400 bg-slate-100 px-2 py-0.5 rounded-full">
                                {interviews.length}
                            </span>
                        </div>
                    </div>

                    <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="border-b border-slate-50">
                                    {['Candidate', 'Role', 'Type', 'Assigned', 'Due / Scheduled', 'Status', 'Score', 'Actions'].map(h => (
                                        <th key={h} className="text-left text-[0.72rem] font-semibold text-slate-400 uppercase tracking-wider px-5 py-3 whitespace-nowrap first:pl-6 last:pr-6">
                                            {h}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-50">
                                {interviews.length === 0 ? (
                                    <tr>
                                        <td colSpan="8" className="text-center text-slate-400 py-16 text-sm">
                                            No interviews found
                                        </td>
                                    </tr>
                                ) : interviews.map(iv => {
                                    const score         = overallReportScore(iv.interview?.aiReport ? safeParseJSON(iv.interview.aiReport) : null);
                                    const appCandidate  = iv.application?.candidate;
                                    const settings      = safeParseJSON(iv.settings, {}) || {};
                                    const dueLabel      = settings.completeBy
                                        ? formatISTDateTime(settings.completeBy)
                                        : iv.scheduledAt
                                            ? formatISTDateTime(iv.scheduledAt)
                                            : '—';
                                    const phaseLabel    = interviewRoundsLabel(iv, settings);

                                    return (
                                        <tr key={iv.id} className="hover:bg-slate-50/50 transition-colors">
                                            <td className="px-5 pl-6 py-3.5">
                                                <div className="font-semibold text-slate-800">{appCandidate?.name || iv.candidateEmail}</div>
                                                <div className="text-xs text-slate-400 mt-0.5">{appCandidate?.email || iv.candidateEmail}</div>
                                            </td>
                                            <td className="px-5 py-3.5 text-slate-700">{iv.application?.job?.title || iv.jobRole || '—'}</td>
                                            <td className="px-5 py-3.5">
                                                <span className="text-xs font-medium text-slate-600 bg-slate-100 px-2.5 py-1 rounded-full">
                                                    {phaseLabel || '—'}
                                                </span>
                                            </td>
                                            <td className="px-5 py-3.5 text-xs text-slate-400">{formatISTDate(iv.createdAt)}</td>
                                            <td className="px-5 py-3.5 text-xs text-slate-400">{dueLabel}</td>
                                            <td className="px-5 py-3.5"><PipelineStatusTag status={iv.status} /></td>
                                            <td className="px-5 py-3.5">
                                                {score !== null ? (
                                                    <span className={`text-xs font-bold px-2.5 py-1 rounded-full border ${scoreColor(score)}`}>
                                                        {score}/100
                                                    </span>
                                                ) : <span className="relative text-slate-400"><span aria-hidden="true">—</span><span className="sr-only">No score</span></span>}
                                            </td>
                                            <td className="px-5 pr-6 py-3.5">
                                                {iv.interview?.id && iv.canAccessAiReport && (
                                                    <a
                                                        href={`/report/${iv.interview.id}`}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-600 hover:text-indigo-700 bg-indigo-50 hover:bg-indigo-100 px-3 py-1.5 rounded-lg transition-colors"
                                                    >
                                                        <FontAwesomeIcon icon={faArrowUpRightFromSquare} className="text-[10px]" />
                                                        View Report
                                                    </a>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
        </AdminLayout>
    );
}
