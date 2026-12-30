import { useState, useEffect, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AdminLayout } from './AdminDashboardPage';
import PipelineStatusTag from '../../components/ats/PipelineStatusTag';
import InterviewReportModal from '../../components/ats/InterviewReportModal';
import apiClient from '../../api/apiClient';
import { formatISTDate } from '../../utils/dateUtils';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faStar, faUser } from '@fortawesome/free-solid-svg-icons';
import { Star } from 'lucide-react';
import LoadError from '../../components/common/LoadError';
import PageHeader from '../../components/common/PageHeader';
import { numberOrNull, overallReportScore } from '../../components/ats/reportScores';
import ScreeningReviewQueue from '../../components/ats/ScreeningReviewQueue';
import ReviewDecisionPanel from '../../components/ats/ReviewDecisionPanel';
import { useApplicationChanges } from '../../utils/applicationSync';
import { decisionNotice } from '../../utils/applicationDecision';

// Who may see which tab. Both lists mirror the API's own role guards, so a tab never opens onto a 403:
// GET /applications/my-reviews (applicationRoutes.js) and GET /screening/review-queue (RUBRIC_READ_ROLES in screeningRoutes.js).
const ASSIGNED_REVIEW_ROLES = ['hr_admin', 'super_admin', 'employee', 'recruitment_manager', 'hiring_manager'];
const REVIEW_QUEUE_ROLES = ['hr_admin', 'super_admin', 'recruitment_manager', 'recruiter', 'spoc', 'company_hr', 'company_admin'];
const TAB_LABELS = { pending: 'Pending Reviews', completed: 'Completed Reviews', queue: 'Review Queue' };

const stageText = (stage) => STAGE_LABELS[stage] || String(stage || '—').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const STAGE_LABELS = {
    ats_review:       'ATS Review',
    chat_review:      'Chat Review',
    video_review:     'Video Review',
    management_round: 'Management Round',
};

function parseStoredJSON(value, fallback = null) {
    if (value == null || value === '') return fallback;
    let parsed = value;
    for (let i = 0; i < 3; i++) {
        if (typeof parsed !== 'string') return parsed;
        try { parsed = JSON.parse(parsed); } catch { return fallback; }
    }
    return parsed;
}

function getScoreMeta(scoreValue) {
    const score = numberOrNull(scoreValue);
    if (score === null) return null;
    if (score >= 80) return { label: 'Top Tier', bg: 'bg-emerald-50', border: 'border-emerald-200', color: 'text-emerald-700' };
    if (score >= 65) return { label: 'Strong',   bg: 'bg-blue-50',    border: 'border-blue-200',    color: 'text-blue-700' };
    if (score >= 50) return { label: 'Mid',       bg: 'bg-amber-50',   border: 'border-amber-200',   color: 'text-amber-700' };
    return               { label: 'Low',          bg: 'bg-red-50',     border: 'border-red-200',     color: 'text-red-700' };
}

export default function MyReviewsPage() {
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const user = JSON.parse(localStorage.getItem('user') || '{}');
    const canReview = ASSIGNED_REVIEW_ROLES.includes(user?.role);
    const canQueue = REVIEW_QUEUE_ROLES.includes(user?.role);
    const tabs = [...(canReview ? ['pending', 'completed'] : []), ...(canQueue ? ['queue'] : [])];
    // ?tab=queue is what the retired /admin/review-queue link redirects to.
    const requested = searchParams.get('tab');
    const filter = tabs.includes(requested) ? requested : tabs[0];

    const [reviews, setReviews] = useState([]);
    const [loading, setLoading] = useState(canReview);
    const [error,   setError]   = useState(null);

    // The spinner is for the first load only: a decision taken on the application page (or in another tab)
    // refreshes this list in place.
    const reload = useCallback(() => {
        if (!canReview) return;
        apiClient.get('/applications/my-reviews')
            .then(res => { setReviews(res.data || []); setError(null); })
            .catch(err => setError(err.response?.data?.error || 'Failed to load reviews'))
            .finally(() => setLoading(false));
    }, [canReview]);

    useEffect(() => { reload(); }, [reload]);
    useApplicationChanges(reload);
    const [notice, setNotice] = useState('');

    const pending   = reviews.filter(r => !r.myAssignment?.submittedAt);
    const completed = reviews.filter(r => !!r.myAssignment?.submittedAt);
    const displayed = filter === 'pending' ? pending : completed;
    const onQueue = filter === 'queue';

    if (loading && !onQueue) return <AdminLayout><div className="flex items-center justify-center h-60 text-slate-400 text-sm">Loading...</div></AdminLayout>;
    if (error && !onQueue)   return <AdminLayout><LoadError message={error} onRetry={reload} /></AdminLayout>;

    return (
        <AdminLayout>
            <PageHeader
                icon={Star}
                eyebrow="Review Workspace"
                title="My Reviews"
                subtitle={canReview && canQueue ? 'Candidates assigned to you, and candidates the screening engine routed to a person'
                    : canQueue ? 'Candidates the screening engine routed to a person' : 'Candidates assigned to you for review'}
                actions={canReview && (
                    <div className="flex gap-2">
                        <span className={`px-3 py-1.5 rounded-full text-xs font-semibold border ${
                            pending.length > 0
                                ? 'bg-amber-50 border-amber-200 text-amber-700'
                                : 'bg-slate-50 border-slate-200 text-slate-500'
                        }`}>
                            {pending.length} Pending
                        </span>
                        <span className="px-3 py-1.5 rounded-full text-xs font-semibold border bg-emerald-50 border-emerald-200 text-emerald-700">
                            {completed.length} Completed
                        </span>
                    </div>
                )}
            />

            <div role="tablist" className="flex gap-0 mb-6 border-b border-slate-200">
                {tabs.map((key) => (
                    <button
                        key={key}
                        role="tab"
                        aria-selected={filter === key}
                        onClick={() => setSearchParams(key === tabs[0] ? {} : { tab: key }, { replace: true })}
                        className={`px-5 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors ${
                            filter === key
                                ? 'border-indigo-500 text-indigo-600 font-semibold'
                                : 'border-transparent text-slate-500 hover:text-slate-800'
                        }`}
                    >
                        {TAB_LABELS[key]}
                    </button>
                ))}
            </div>

            {notice && !onQueue && (
                <div role="status" className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
                    <span>{notice}</span>
                    <button type="button" aria-label="Dismiss" onClick={() => setNotice('')} className="text-emerald-600 hover:text-emerald-800">×</button>
                </div>
            )}

            {onQueue ? (
                <ScreeningReviewQueue />
            ) : displayed.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-20 text-center">
                    <div className="w-14 h-14 rounded-2xl bg-slate-100 flex items-center justify-center text-slate-400 text-2xl mb-4">
                        <FontAwesomeIcon icon={faStar} />
                    </div>
                    <div className="font-semibold text-slate-700 mb-1">
                        {filter === 'pending' ? 'No pending reviews' : 'No completed reviews yet'}
                    </div>
                    <div className="text-sm text-slate-400">
                        {filter === 'pending' ? 'You are all caught up.' : 'Submitted reviews will appear here.'}
                    </div>
                </div>
            ) : (
                <div className="flex flex-col gap-3">
                    {displayed.map(app => (
                        <ReviewCard key={app.id} app={app} onDecided={(result) => { setNotice(decisionNotice(result)); reload(); }} navigate={navigate} />
                    ))}
                </div>
            )}
        </AdminLayout>
    );
}

function ReviewCard({ app, onDecided, navigate }) {
    const assignment = app.myAssignment;
    const submitted  = !!assignment?.submittedAt;
    const stage      = assignment?.stage;
    const isInterviewReview = ['chat_review', 'video_review'].includes(stage);

    const report       = parseStoredJSON(app.interviewAssignment?.interview?.aiReport, null);
    const primaryScore = numberOrNull(report?.chat_score) ?? overallReportScore(report);
    const scoreMeta = getScoreMeta(primaryScore);

    const recMeta = {
        hire:   { bg: 'bg-emerald-50', border: 'border-emerald-200', color: 'text-emerald-700', label: 'Shortlisted' },
        reject: { bg: 'bg-red-50',     border: 'border-red-200',     color: 'text-red-700',     label: 'Rejected' },
        hold:   { bg: 'bg-amber-50',   border: 'border-amber-200',   color: 'text-amber-700',   label: 'On Hold' },
    };
    const rec = assignment?.recommendation ? recMeta[assignment.recommendation] : null;

    // One decision window for every screen: the same panel the application page opens.
    const [showPanel,   setShowPanel]   = useState(false);
    const [showAIModal, setShowAIModal] = useState(false);

    const handleReviewNow = () => {
        if (isInterviewReview && app.interviewAssignment?.interview?.id) setShowAIModal(true);
        else setShowPanel(true);
    };

    return (
        <>
            <div className="bg-white rounded-2xl border border-slate-100 shadow-[0_1px_4px_rgba(15,23,42,0.06)] transition-all">
                <div className="p-5">
                    {/* Header */}
                    <div className="flex flex-col sm:flex-row sm:justify-between items-start gap-3">
                        <div className="min-w-0 sm:flex-1">
                            <div className="flex items-center gap-2 mb-0.5">
                                <div className="w-7 h-7 rounded-lg bg-indigo-100 flex items-center justify-center text-indigo-600 text-xs flex-shrink-0">
                                    <FontAwesomeIcon icon={faUser} />
                                </div>
                                <span className="font-semibold text-slate-800">{app.candidate?.name || 'Candidate'}</span>
                            </div>
                            <div className="text-xs text-slate-400 mb-2 pl-9 [overflow-wrap:anywhere]">{app.candidate?.email}</div>
                            <div className="flex flex-wrap items-center gap-2 pl-9">
                                <span className="text-sm font-medium text-slate-700">{app.job?.title || '—'}</span>
                                {app.job?.department && (
                                    <span className="text-xs text-slate-400">{app.job.department}</span>
                                )}
                                <PipelineStatusTag status={app.status} />
                                {scoreMeta && (
                                    <span className={`text-[0.68rem] font-bold px-2.5 py-0.5 rounded-full border ${scoreMeta.bg} ${scoreMeta.border} ${scoreMeta.color}`}>
                                        AI: {scoreMeta.label}
                                    </span>
                                )}
                            </div>
                        </div>

                        <div className="flex-shrink-0 flex flex-wrap sm:flex-col items-center sm:items-end gap-2 pl-9 sm:pl-0">
                            {submitted ? (
                                rec && (
                                    <span className={`text-[0.68rem] font-bold px-2.5 py-1 rounded-full border ${rec.bg} ${rec.border} ${rec.color}`}>
                                        {rec.label}
                                    </span>
                                )
                            ) : (
                                <span className="text-[0.68rem] font-semibold px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-700">
                                    Awaiting Review
                                </span>
                            )}
                            <div className="flex gap-2">
                                <button
                                    onClick={() => navigate(`/admin/candidate/${app.id}`)}
                                    className="text-xs font-semibold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 px-3 py-1.5 rounded-lg transition-colors"
                                >
                                    Profile
                                </button>
                                {!submitted && (
                                    <button
                                        onClick={handleReviewNow}
                                        className="text-xs font-semibold text-white bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 px-3 py-1.5 rounded-lg transition-all"
                                    >
                                        {isInterviewReview && app.interviewAssignment?.interview?.id ? 'Open AI Report' : 'Review Now'}
                                    </button>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Meta row */}
                    <div className="mt-3 pt-3 border-t border-slate-50 flex flex-wrap gap-4 text-xs text-slate-500">
                        <span>Review stage: <strong className="text-slate-700">{stageText(stage)}</strong></span>
                        {app.pipelineStage && app.pipelineStage !== stage && (
                            <span>Now at: <strong className="text-slate-700">{stageText(app.pipelineStage)}</strong></span>
                        )}
                        {primaryScore !== null && (
                            <span>AI Score: <strong className="text-slate-700">{primaryScore}/100</strong></span>
                        )}
                        {submitted && assignment.submittedAt && (
                            <span>Reviewed: <strong className="text-slate-700">{formatISTDate(assignment.submittedAt)}</strong></span>
                        )}
                        {submitted && assignment.feedback && (
                            <span className="italic">"{assignment.feedback.length > 80 ? `${assignment.feedback.slice(0, 80)}...` : assignment.feedback}"</span>
                        )}
                    </div>
                </div>
            </div>

            {showPanel && (
                <ReviewDecisionPanel
                    app={app}
                    stage={stage}
                    onClose={() => setShowPanel(false)}
                    onDone={onDecided}
                />
            )}

            {showAIModal && (
                <InterviewReportModal
                    assignment={app.interviewAssignment}
                    title="AI Review Pack"
                    subtitle="Review the AI report, score, and transcript. When done, submit your decision below."
                    primaryActionLabel="Submit My Decision"
                    onPrimaryAction={() => { setShowAIModal(false); setShowPanel(true); }}
                    onClose={() => setShowAIModal(false)}
                />
            )}
        </>
    );
}
