import { useState, useEffect } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import axios from 'axios';
import { formatISTTime, formatISTDateTime } from '../utils/dateUtils';
import FormattedText from '../components/FormattedText';
import { useToast } from '../hooks/useToast';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowLeft, faChartBar, faStar, faShieldHalved, faComments, faVideo, faListCheck, faCheck, faTimes, faArrowUpRightFromSquare } from '@fortawesome/free-solid-svg-icons';
import { FileText } from 'lucide-react';
import PageHeader from '../components/common/PageHeader';
import { API_BASE, API_ORIGIN } from '../api/apiBase';
import { dashboardPath } from '../utils/dashboardPath';

function getScoreRank(scoreValue) {
    // A failed report generation has no score (null); Number(null) would rank it as 0.
    if (scoreValue === null || scoreValue === undefined || scoreValue === '') return null;
    const score = Number(scoreValue);
    if (!Number.isFinite(score)) return null;
    if (score >= 80) return { label: 'Top Tier',  cls: 'bg-emerald-50 border-emerald-200 text-emerald-700' };
    if (score >= 65) return { label: 'Strong',    cls: 'bg-blue-50 border-blue-200 text-blue-700' };
    if (score >= 50) return { label: 'Mid',       cls: 'bg-amber-50 border-amber-200 text-amber-700' };
    return                    { label: 'Needs Work',cls: 'bg-red-50 border-red-200 text-red-700' };
}

function ScoreCircle({ score, label, size = 'lg' }) {
    const rank = getScoreRank(score);
    const isLg = size === 'lg';
    return (
        <div className={`flex flex-col items-center gap-1 ${isLg ? '' : 'scale-90'}`}>
            <div className={`rounded-full border-4 flex items-center justify-center ${isLg ? 'w-20 h-20 border-indigo-200' : 'w-14 h-14 border-slate-200'}`}>
                <span className={`font-black text-slate-900 ${isLg ? 'text-2xl' : 'text-base'}`}>{score ?? '—'}</span>
            </div>
            <div className={`text-xs font-semibold text-slate-500 ${isLg ? '' : 'text-[0.65rem]'}`}>{label}</div>
            {rank && <span className={`text-[0.65rem] font-bold px-2 py-0.5 rounded-full border ${rank.cls}`}>{rank.label}</span>}
        </div>
    );
}

// A null score is not a 0: the round was not part of this interview, or has no score yet.
function RoundScore({ label, score, held, note, unscored = 'Not scored' }) {
    const hasScore = score !== null && score !== undefined && score !== '';
    return (
        <div className="w-full border-t border-slate-50 pt-4">
            <div className="flex items-center justify-between gap-2 mb-1">
                <span className="text-xs font-semibold text-slate-500">{label}</span>
                {held && hasScore
                    ? <span className="text-sm font-black text-slate-900">{score}/100</span>
                    : <span className="text-xs font-semibold text-slate-400">{held ? unscored : 'Not held'}</span>}
            </div>
            {held && note && <div className="text-xs text-slate-400">{note}</div>}
        </div>
    );
}

const STAFF_ROLES = ['hr_admin', 'super_admin', 'employee', 'recruitment_manager'];

const ROUND_META = {
    mcq:   { label: 'MCQ Round',   bg: 'bg-blue-50',    border: 'border-blue-200',    text: 'text-blue-700',    dot: 'bg-blue-400'    },
    chat:  { label: 'Chat Round',  bg: 'bg-violet-50',  border: 'border-violet-200',  text: 'text-violet-700',  dot: 'bg-violet-400'  },
    video: { label: 'Video Round', bg: 'bg-teal-50',    border: 'border-teal-200',    text: 'text-teal-700',    dot: 'bg-teal-400'    },
};

// The transcription failed on our side, so any stored score says nothing about the answer.
const isNotAssessed = (round) => Boolean(round?.transcriptionFailed && !round.transcript);

const getQuestionText = (value) => {
    if (typeof value === 'string' || typeof value === 'number') return String(value);
    if (!value || typeof value !== 'object') return '';
    return String(value.question ?? value.text ?? value.prompt ?? value.label ?? value.title ?? '').trim();
};

function SnapThumb({ snap, label, onOpen }) {
    return (
        <button
            type="button"
            onClick={() => onOpen(snap)}
            title={`${label} · ${snap.capturedAt ? formatISTTime(snap.capturedAt) : ''}`}
            className="relative group w-[108px] flex-shrink-0 rounded-xl overflow-hidden border border-slate-200 bg-slate-50 hover:border-indigo-300 hover:shadow-md transition-all text-left"
        >
            <img
                src={snap.imageData}
                alt={label}
                className="w-full aspect-[4/3] object-cover block"
            />
            <div className="px-2 py-1.5">
                <div className="text-[0.62rem] font-semibold text-slate-700 leading-tight truncate">{label}</div>
                <div className="text-[0.59rem] text-slate-400 mt-0.5">
                    {snap.capturedAt
                        ? formatISTTime(snap.capturedAt, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
                        : '—'}
                </div>
            </div>
        </button>
    );
}

function ReportPage() {
    const { interviewId } = useParams();
    const navigate = useNavigate();
    const location = useLocation();
    const [data, setData] = useState(null);
    const [blocked, setBlocked] = useState(false);
    const [loadError, setLoadError] = useState('');
    const [lightbox, setLightbox] = useState(null);
    const [retrying, setRetrying] = useState(false);
    const { toast } = useToast();

    const currentUser = JSON.parse(localStorage.getItem('user') || '{}');
    const isStaff = STAFF_ROLES.includes(currentUser.role);

    // retry=true asks the server to regenerate a report whose generation failed; a plain
    // view never does, so opening the page does not pay for another model call.
    const fetchReport = async ({ retry = false } = {}) => {
        try {
            const token = localStorage.getItem('token');
            const res = await axios.get(`${API_BASE}/report/${interviewId}`, {
                headers: { Authorization: `Bearer ${token}` },
                params: retry ? { retry: 1 } : undefined
            });
            if (!isStaff && !res.data.isMock) { setBlocked(true); return; }
            setLoadError('');
            setData(res.data);
        } catch (err) {
            console.error(err);
            if (err.response?.status === 403 && !isStaff) {
                setBlocked(true);
                return;
            }
            const message = err.response?.data?.error || 'The server could not be reached. Check your connection and try again.';
            if (retry) toast(message, 'error');
            else setLoadError(message);
        }
    };

    const retryReport = async () => {
        setRetrying(true);
        await fetchReport({ retry: true });
        setRetrying(false);
    };

    useEffect(() => {
        fetchReport();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [interviewId]);

    if (blocked) {
        return (
            <div className="min-h-[calc(100vh-64px)] flex items-center justify-center px-5">
                <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_4px_24px_rgba(15,23,42,0.08)] p-10 max-w-md w-full text-center">
                    <div className="w-16 h-16 rounded-2xl bg-indigo-50 border border-indigo-200 flex items-center justify-center text-indigo-500 text-2xl mx-auto mb-4">
                        <FontAwesomeIcon icon={faShieldHalved} />
                    </div>
                    <h2 className="text-xl font-black text-slate-900 mb-2">This report is for the hiring team</h2>
                    <p className="text-sm text-slate-500 leading-relaxed mb-6">
                        The hiring team reviews the answers that were sent during this interview.
                        Your dashboard shows where your application stands.
                    </p>
                    <div className="flex gap-3 justify-center flex-wrap">
                        <button onClick={() => navigate('/candidate/dashboard')} className="flex items-center gap-2 h-10 px-5 bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-semibold rounded-xl text-sm shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5 transition-all">
                            Back to Dashboard
                        </button>
                        <button onClick={() => navigate('/mock-interview/setup')} className="h-10 px-5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl text-sm transition-colors">
                            Try a Mock Interview
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    if (!data && loadError) {
        return (
            <div className="min-h-[calc(100vh-64px)] flex items-center justify-center px-5">
                <div role="alert" className="bg-white border border-slate-100 rounded-2xl shadow-[0_4px_24px_rgba(15,23,42,0.08)] p-10 max-w-md w-full text-center">
                    <h2 className="text-xl font-black text-slate-900 mb-2">The report could not be opened</h2>
                    <p className="text-sm text-slate-500 leading-relaxed mb-6">{loadError}</p>
                    <div className="flex gap-3 justify-center flex-wrap">
                        <button onClick={() => { setLoadError(''); fetchReport(); }} className="h-10 px-5 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-xl text-sm transition-colors">Try again</button>
                        <button onClick={() => navigate(dashboardPath())} className="h-10 px-5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl text-sm transition-colors">Back to Dashboard</button>
                    </div>
                </div>
            </div>
        );
    }

    if (!data) {
        return (
            <div className="min-h-[calc(100vh-64px)] flex items-center justify-center">
                <div className="flex flex-col items-center gap-3">
                    <div className="w-8 h-8 rounded-full border-[3px] border-slate-200 border-t-indigo-500 animate-spin" />
                    <p className="text-sm text-slate-400 font-medium">Getting your AI report (this may take a few seconds)...</p>
                </div>
            </div>
        );
    }

    const { interview } = data;
    const report = data.report || {};
    const isMock = Boolean(data?.isMock || interview?.isMock || location.state?.fromMock);
    const isAdminReview = Boolean(location.state?.fromAdminReview && location.state?.applicationId);
    const reviewStage = location.state?.reviewStage;
    const overallRank = getScoreRank(report.score);

    const mcqResults = Array.isArray(interview.mcqResults) ? interview.mcqResults : [];
    const mcqQuestions = Array.isArray(interview.mcqQuestions) ? interview.mcqQuestions : [];
    const hasMcq = interview.hasMcq || mcqResults.length > 0;
    const hasChat = interview.hasChat || (Array.isArray(interview.chatTranscript) && interview.chatTranscript.filter(m => m.sender).length > 1);
    const hasVideo = interview.hasVideo || (Array.isArray(interview.videoRounds) && interview.videoRounds.length > 0);

    const videoRounds = Array.isArray(interview.videoRounds) ? interview.videoRounds : [];
    const ratings = Array.isArray(report.video_round_ratings) ? report.video_round_ratings : [];
    const normalizedRatings = ratings.map((item, index) => ({ ...item, round: Number(item?.round) || index + 1 }));
    const ratingByRound = new Map(normalizedRatings.map(item => [item.round, item]));
    const fallbackRounds = interview.videoPath ? [{ round: 1, question: interview.videoTopic || 'Video response', transcript: interview.videoTranscript || '', videoPath: interview.videoPath }] : [];
    const displayRounds = (videoRounds.length ? videoRounds : fallbackRounds).map((round, idx) => ({
        ...round,
        question: getQuestionText(round?.question) || 'Question unavailable',
        rating: normalizedRatings[idx] || ratingByRound.get(Number(round?.round) || idx + 1),
        notAssessed: isNotAssessed(round)
    }));
    const notAssessedCount = displayRounds.filter(round => round.notAssessed).length;
    const assessedScores = displayRounds.filter(round => !round.notAssessed && round.rating?.score != null).map(round => Number(round.rating.score));
    const assessedAverage = assessedScores.length ? Math.round(assessedScores.reduce((sum, score) => sum + score, 0) / assessedScores.length) : null;
    const videoScore = notAssessedCount ? assessedAverage : report.video_average_score;
    const mcqCorrect = mcqResults.filter(r => r.isCorrect).length;
    const mcqTotal = mcqResults.length;
    const proctoringSnapshots = Array.isArray(interview.proctoringSnapshots) ? interview.proctoringSnapshots : [];

    return (
        <div className="max-w-5xl mx-auto px-5 py-8">
            {/* Header */}
            <PageHeader
                icon={FileText}
                eyebrow={isAdminReview ? 'Review Workspace' : 'Final Report'}
                title={isAdminReview ? 'Interview Assessment Report' : 'Interview Performance Report'}
                subtitle={isAdminReview
                    ? 'Check the AI summary, transcript, and score before opening the decision form.'
                    : isStaff
                        ? 'The AI summary, answers and scores from this interview.'
                        : 'Use this feedback to refine your storytelling and technical depth.'}
                actions={
                    <div className="flex gap-2 flex-wrap">
                        {isAdminReview && (
                            <button
                                onClick={() => navigate(`/admin/candidate/${location.state.applicationId}`, { state: { reviewFocus: true, reviewStage } })}
                                className="flex items-center gap-2 h-9 px-4 bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-semibold rounded-xl text-sm shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5 transition-all"
                            >
                                <FontAwesomeIcon icon={faArrowUpRightFromSquare} className="text-xs" />
                                Open Review Form
                            </button>
                        )}
                        <button
                            onClick={() => navigate(isAdminReview ? '/admin/my-reviews' : isMock && !isStaff ? '/mock-interview/history' : dashboardPath())}
                            className="flex items-center gap-2 h-9 px-4 bg-white border border-slate-200 hover:border-slate-300 text-slate-700 font-semibold rounded-xl text-sm transition-colors shadow-sm"
                        >
                            <FontAwesomeIcon icon={faArrowLeft} className="text-xs" />
                            {isAdminReview ? 'Back to My Reviews' : isMock && !isStaff ? 'Back to Mock Interviews' : 'Back to Dashboard'}
                        </button>
                    </div>
                }
            />

            {/* Admin reviewer summary banner */}
            {isAdminReview && (
                <div className="bg-white border border-slate-100 rounded-2xl px-5 py-4 shadow-[0_1px_4px_rgba(15,23,42,0.06)] mb-5 flex items-center justify-between gap-4 flex-wrap">
                    <div>
                        <div className="text-sm font-semibold text-slate-800 mb-0.5">Reviewer Summary</div>
                        <p className="text-xs text-slate-500">
                            {reviewStage === 'chat_review'
                                ? 'This is the chat-round review package. Review the AI summary and score before opening the decision form.'
                                : 'This is the interview review package. Review the AI summary and score before opening the decision form.'}
                        </p>
                    </div>
                    {overallRank && (
                        <span className={`text-xs font-bold px-3 py-1.5 rounded-full border ${overallRank.cls}`}>
                            AI Rank: {overallRank.label}
                        </span>
                    )}
                </div>
            )}

            {/* Scores + Summary + Integrity row */}
            <div className="grid grid-cols-[200px_1fr_220px] max-xl:grid-cols-1 gap-5 mb-5">
                {/* Scores */}
                <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                    <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 mb-4">
                        <div className="w-7 h-7 rounded-lg bg-indigo-50 flex items-center justify-center text-indigo-600 text-xs">
                            <FontAwesomeIcon icon={faChartBar} />
                        </div>
                        Performance
                    </div>
                    <div className="flex flex-col items-center gap-4">
                        <ScoreCircle score={report.score} label="Overall" size="lg" />
                        <RoundScore label="MCQ Round" score={report.mcq_score ?? interview.mcqScore} held={hasMcq}
                            note={mcqTotal > 0 && `${mcqCorrect}/${mcqTotal} correct`} />
                        <RoundScore label="Chat Round" score={report.chat_score} held={hasChat} />
                        <RoundScore label="Video Round" score={videoScore} held={hasVideo}
                            unscored={notAssessedCount && notAssessedCount === displayRounds.length ? 'Not assessed' : undefined}
                            note={notAssessedCount ? `${notAssessedCount} of ${displayRounds.length} answers not assessed` : null} />
                    </div>
                </div>

                {/* AI Summary */}
                <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                    <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 mb-4">
                        <div className="w-7 h-7 rounded-lg bg-violet-50 flex items-center justify-center text-violet-600 text-xs">
                            <FontAwesomeIcon icon={faStar} />
                        </div>
                        AI Summary
                    </div>
                    <p className="text-sm text-slate-600 leading-relaxed mb-4">
                        <FormattedText text={report.summary} />
                    </p>
                    {report.generation_failed && (
                        <button
                            onClick={retryReport}
                            disabled={retrying}
                            className="mb-4 h-9 px-4 bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white font-semibold rounded-xl text-sm transition-colors"
                        >
                            {retrying ? 'Generating the report...' : 'Retry report generation'}
                        </button>
                    )}
                    <div className="space-y-3">
                        <div>
                            <div className="text-xs font-semibold text-emerald-600 uppercase tracking-wider mb-1.5">Strengths</div>
                            <div className="space-y-1">
                                {(report.strengths || []).map((item, i) => (
                                    <div key={i} className="flex items-start gap-2 text-sm text-slate-600">
                                        <span className="text-emerald-500 mt-0.5 text-xs">✓</span>
                                        <FormattedText text={item} />
                                    </div>
                                ))}
                            </div>
                        </div>
                        <div>
                            <div className="text-xs font-semibold text-amber-600 uppercase tracking-wider mb-1.5">Areas for Improvement</div>
                            <div className="space-y-1">
                                {(report.areas_for_improvement || []).map((item, i) => (
                                    <div key={i} className="flex items-start gap-2 text-sm text-slate-600">
                                        <span className="text-amber-500 mt-0.5 text-xs">→</span>
                                        <FormattedText text={item} />
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>
                </div>

                {/* Integrity check */}
                <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                    <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 mb-4">
                        <div className="w-7 h-7 rounded-lg bg-amber-50 flex items-center justify-center text-amber-600 text-xs">
                            <FontAwesomeIcon icon={faShieldHalved} />
                        </div>
                        Integrity Check
                    </div>
                    <div className={`text-center py-4 rounded-xl mb-3 ${interview.cheatWarnings > 0 ? 'bg-red-50 border border-red-200' : 'bg-emerald-50 border border-emerald-200'}`}>
                        <div className={`text-3xl font-black ${interview.cheatWarnings > 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                            {interview.cheatWarnings}
                        </div>
                        <div className={`text-xs font-semibold mt-0.5 ${interview.cheatWarnings > 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                            Focus Warning{interview.cheatWarnings !== 1 ? 's' : ''}
                        </div>
                    </div>
                    {interview.cheatWarnings > 0 && (
                        <div className="space-y-1 max-h-40 overflow-y-auto">
                            {(interview.chatTranscript?.filter(msg => msg.type === 'warning') || []).map((msg, i) => (
                                <div key={i} className="text-xs text-red-600 bg-red-50 px-2.5 py-1.5 rounded-lg">
                                    {msg.timestamp ? formatISTTime(msg.timestamp) : 'Time unknown'}: {msg.text}
                                </div>
                            ))}
                            {(interview.chatTranscript?.filter(msg => msg.type === 'warning') || []).length === 0 && (
                                <div className="text-xs text-red-600 bg-red-50 px-2.5 py-1.5 rounded-lg">
                                    Candidate moved away from tab or face not detected.
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>

            {proctoringSnapshots.length > 0 && (() => {
                // ── Group by round ───────────────────────────────────────────────
                const ROUND_ORDER = ['mcq', 'chat', 'video'];
                const byRound = {};
                proctoringSnapshots.forEach(snap => {
                    const r = snap.round || 'unknown';
                    (byRound[r] = byRound[r] || []).push(snap);
                });
                const sortedRounds = [
                    ...ROUND_ORDER.filter(r => byRound[r]),
                    ...Object.keys(byRound).filter(r => !ROUND_ORDER.includes(r)),
                ];

                // ── Within a round: split into start + per-question buckets ─────
                const groupRound = (snaps) => {
                    const start = [];
                    const qs = {};
                    snaps.forEach(s => {
                        const r = s.reason || '';
                        if (r === 'interview_start' || !r) { start.push(s); return; }
                        const m = r.match(/^question_(\d+)(_delay)?$/);
                        if (!m) { start.push(s); return; }
                        const qi = m[1];
                        if (!qs[qi]) qs[qi] = { initial: null, delays: [] };
                        if (m[2]) qs[qi].delays.push(s);
                        else qs[qi].initial = s;
                    });
                    return { start, qs };
                };

                return (
                    <>
                        <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)] mb-5">
                            {/* Header */}
                            <div className="flex items-center justify-between mb-1">
                                <div className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                                    <div className="w-7 h-7 rounded-lg bg-slate-100 flex items-center justify-center text-slate-600 text-xs">
                                        <FontAwesomeIcon icon={faShieldHalved} />
                                    </div>
                                    Proctoring Snapshots
                                </div>
                                <span className="text-xs text-slate-400 font-medium">{proctoringSnapshots.length} capture{proctoringSnapshots.length !== 1 ? 's' : ''}</span>
                            </div>
                            <p className="text-xs text-slate-400 mb-5 ml-9">
                                Snapshots are taken at session start, on each question, and every 30 s while a response is delayed. Click any thumbnail to enlarge.
                            </p>

                            <div className="space-y-7">
                                {sortedRounds.map(round => {
                                    const meta = ROUND_META[round] || { label: round.toUpperCase(), bg: 'bg-slate-50', border: 'border-slate-200', text: 'text-slate-600', dot: 'bg-slate-400' };
                                    const { start, qs } = groupRound(byRound[round]);
                                    const sortedQs = Object.keys(qs).sort((a, b) => Number(a) - Number(b));

                                    return (
                                        <div key={round}>
                                            {/* Round pill */}
                                            <div className={`inline-flex items-center gap-1.5 text-[0.7rem] font-bold px-3 py-1 rounded-full mb-3 border ${meta.bg} ${meta.border} ${meta.text}`}>
                                                <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${meta.dot}`} />
                                                {meta.label}
                                            </div>

                                            <div className="space-y-4 pl-1">
                                                {/* Session-start captures */}
                                                {start.length > 0 && (
                                                    <div>
                                                        <div className="flex items-center gap-1.5 text-[0.68rem] font-semibold text-slate-500 uppercase tracking-wider mb-2">
                                                            <svg className="w-3 h-3 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                                                                <circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>
                                                            </svg>
                                                            Session Start
                                                        </div>
                                                        <div className="flex flex-wrap gap-2">
                                                            {start.map((s, i) => <SnapThumb key={s.id || i} snap={s} label="Session start" onOpen={setLightbox} />)}
                                                        </div>
                                                    </div>
                                                )}

                                                {/* Per-question captures */}
                                                {sortedQs.map(qi => {
                                                    const g = qs[qi];
                                                    const qNum = Number(qi) + 1;
                                                    return (
                                                        <div key={qi}>
                                                            <div className="flex items-center gap-1.5 text-[0.68rem] font-semibold text-slate-500 uppercase tracking-wider mb-2">
                                                                <svg className="w-3 h-3 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                                                                    <circle cx="12" cy="12" r="10"/>
                                                                    <line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
                                                                </svg>
                                                                Question {qNum}
                                                                <span className="text-slate-300 font-normal normal-case tracking-normal">
                                                                    — {(g.initial ? 1 : 0) + g.delays.length} snapshot{((g.initial ? 1 : 0) + g.delays.length) !== 1 ? 's' : ''}
                                                                </span>
                                                            </div>
                                                            <div className="flex flex-wrap gap-2">
                                                                {g.initial && (
                                                                    <SnapThumb snap={g.initial} label={`Q${qNum} — start`} onOpen={setLightbox} />
                                                                )}
                                                                {g.delays.map((s, di) => (
                                                                    <SnapThumb key={s.id || di} snap={s} label={`Q${qNum} — +${(di + 1) * 30}s`} onOpen={setLightbox} />
                                                                ))}
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Lightbox */}
                        {lightbox && (
                            <div
                                className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
                                onClick={() => setLightbox(null)}
                            >
                                <div className="relative max-w-md w-full" onClick={e => e.stopPropagation()}>
                                    <img
                                        src={lightbox.imageData}
                                        alt="Proctoring snapshot"
                                        className="w-full rounded-2xl shadow-2xl border border-white/10"
                                    />
                                    <button
                                        onClick={() => setLightbox(null)}
                                        aria-label="Close"
                                        className="absolute top-2 right-2 w-8 h-8 flex items-center justify-center rounded-full bg-black/50 text-white text-lg hover:bg-black/70 transition-colors leading-none"
                                    >
                                        ×
                                    </button>
                                    <div className="mt-3 flex items-center justify-between px-1">
                                        <div className="flex items-center gap-2">
                                            {(() => {
                                                const m = ROUND_META[lightbox.round];
                                                return m ? (
                                                    <span className={`inline-flex items-center gap-1 text-[0.65rem] font-bold px-2 py-0.5 rounded-full border ${m.bg} ${m.border} ${m.text}`}>
                                                        <span className={`w-1 h-1 rounded-full ${m.dot}`} />{m.label}
                                                    </span>
                                                ) : null;
                                            })()}
                                            <span className="text-xs text-slate-300 capitalize">
                                                {(lightbox.reason || '').replace(/_/g, ' ')}
                                            </span>
                                        </div>
                                        <span className="text-xs text-slate-400">
                                            {lightbox.capturedAt ? formatISTDateTime(lightbox.capturedAt) : ''}
                                        </span>
                                    </div>
                                </div>
                            </div>
                        )}
                    </>
                );
            })()}

            {/* MCQ Results */}
            {hasMcq && mcqResults.length > 0 && (
                <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)] mb-5">
                    <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 mb-4">
                        <div className="w-7 h-7 rounded-lg bg-blue-50 flex items-center justify-center text-blue-600 text-xs">
                            <FontAwesomeIcon icon={faListCheck} />
                        </div>
                        MCQ Round — {mcqCorrect}/{mcqTotal} Correct{(report.mcq_score ?? interview.mcqScore) != null && ` (${report.mcq_score ?? interview.mcqScore}/100)`}
                    </div>
                    <div className="space-y-3">
                        {mcqResults.map((result, i) => {
                            const q = mcqQuestions[i];
                            const options = q?.options || q?.choices || [];
                            return (
                                <div key={i} className={`p-4 rounded-xl border ${result.isCorrect ? 'bg-emerald-50 border-emerald-200' : 'bg-red-50 border-red-200'}`}>
                                    <div className="flex justify-between items-start gap-3 mb-2">
                                        <div className="font-semibold text-sm text-slate-800">Q{i + 1}. {result.question}</div>
                                        <span className={`flex-shrink-0 text-xs font-bold px-2.5 py-1 rounded-full ${result.isCorrect ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}`}>
                                            <FontAwesomeIcon icon={result.isCorrect ? faCheck : faTimes} className="mr-1" />
                                            {result.isCorrect ? 'Correct' : 'Wrong'}
                                        </span>
                                    </div>
                                    {options.length > 0 && (
                                        <div className="flex flex-wrap gap-2 mb-2">
                                            {options.map((opt, oi) => {
                                                const isSelected = result.selectedOption === oi || result.selectedOption === opt;
                                                // correctOption is only present for staff views — the candidate's own
                                                // report never receives the answer key, so fall back to highlighting
                                                // their own selection green/red from the already-graded isCorrect flag.
                                                const isCorrectOpt = result.correctOption !== undefined
                                                    && (result.correctOption === oi || result.correctOption === opt);
                                                return (
                                                    <span key={oi} className={`text-xs font-medium px-2.5 py-1 rounded-lg border ${
                                                        isCorrectOpt || (isSelected && result.isCorrect) ? 'bg-emerald-100 border-emerald-300 text-emerald-800 font-bold' :
                                                        isSelected && !result.isCorrect ? 'bg-red-100 border-red-300 text-red-800 font-bold' :
                                                        'bg-white border-slate-200 text-slate-600'
                                                    }`}>
                                                        {opt}
                                                    </span>
                                                );
                                            })}
                                        </div>
                                    )}
                                    {!options.length && (
                                        <div className="text-xs text-slate-500">
                                            Your answer: <strong>{result.selectedOption ?? 'N/A'}</strong>
                                            {result.correctOption !== undefined && (
                                                <> · Correct: <strong>{result.correctOption}</strong></>
                                            )}
                                        </div>
                                    )}
                                    {q?.explanation && (
                                        <p className="text-xs text-slate-500 mt-2 italic">{q.explanation}</p>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}

            {/* Chat Transcript */}
            {hasChat && (
                <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)] mb-5">
                    <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 mb-4">
                        <div className="w-7 h-7 rounded-lg bg-indigo-50 flex items-center justify-center text-indigo-600 text-xs">
                            <FontAwesomeIcon icon={faComments} />
                        </div>
                        Chat Interview Transcript
                    </div>
                    <div className="space-y-3 max-h-96 overflow-y-auto pr-1">
                        {interview.chatTranscript.filter(msg => msg.type !== 'warning').map((msg, i) => (
                            <div key={i} className={`flex gap-3 ${msg.sender === 'user' ? 'flex-row-reverse' : ''}`}>
                                <div className={`w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-bold flex-shrink-0 mt-0.5 ${
                                    msg.sender === 'ai' ? 'bg-indigo-100 text-indigo-700' : 'bg-emerald-100 text-emerald-700'
                                }`}>
                                    {msg.sender === 'ai' ? 'AI' : 'C'}
                                </div>
                                <div className={`max-w-[80%] px-3.5 py-2.5 rounded-2xl text-sm leading-relaxed ${
                                    msg.sender === 'ai' ? 'bg-slate-50 border border-slate-100 text-slate-700' : 'bg-indigo-50 border border-indigo-100 text-indigo-900'
                                }`}>
                                    <div className="text-[0.65rem] font-semibold uppercase tracking-wider mb-1 opacity-60">
                                        {msg.sender === 'ai' ? 'AI Interviewer' : 'Candidate'}
                                    </div>
                                    <FormattedText text={msg.text} />
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* Video Responses */}
            {hasVideo && (
                <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                    <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 mb-4">
                        <div className="w-7 h-7 rounded-lg bg-red-50 flex items-center justify-center text-red-500 text-xs">
                            <FontAwesomeIcon icon={faVideo} />
                        </div>
                        Video Responses
                    </div>
                    {displayRounds.length === 0 ? (
                        <p className="text-sm text-slate-400">No video rounds recorded.</p>
                    ) : (
                        <div className="space-y-5">
                            {displayRounds.map((round, idx) => {
                                const { rating, notAssessed } = round;
                                return (
                                    <div key={idx} className="border border-slate-100 rounded-xl p-4">
                                        <div className="flex items-center gap-2 mb-3">
                                            <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700">
                                                Round {round.round || idx + 1}
                                            </span>
                                            {notAssessed && (
                                                <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-slate-50 border border-slate-200 text-slate-500">
                                                    Not assessed
                                                </span>
                                            )}
                                            {!notAssessed && rating?.score != null && (
                                                <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700">
                                                    Score: {rating.score}/100
                                                </span>
                                            )}
                                        </div>
                                        <div className="text-sm font-semibold text-slate-800 mb-2">
                                            <FormattedText text={round.question || rating?.question || 'Question unavailable'} />
                                        </div>
                                        <div className="text-sm text-slate-600 mb-2 leading-relaxed">
                                            <span className="font-semibold text-slate-500">Answer: </span>
                                            <FormattedText text={round.transcript || rating?.answer || (notAssessed ? 'The transcript is not available.' : 'No transcript')} />
                                        </div>
                                        {rating?.feedback && (
                                            <div className="text-sm text-slate-500 mb-3">
                                                <span className="font-semibold">Feedback: </span>
                                                <FormattedText text={rating.feedback} />
                                            </div>
                                        )}
                                        {round.videoPath ? (
                                            <video controls preload="metadata" aria-label={`Recorded answer ${round.round || idx + 1}`} className="w-full max-w-lg rounded-xl mt-2" src={
                                                round.videoPath.startsWith('http')
                                                    ? round.videoPath
                                                    : `${API_ORIGIN}/uploads/${round.videoPath}`
                                            } />
                                        ) : (
                                            <p className="text-xs text-slate-400">There is no recording for this round.</p>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

export default ReportPage;
