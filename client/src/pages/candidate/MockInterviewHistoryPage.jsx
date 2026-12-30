import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CandidateLayout } from '../../components/candidate/CandidateLayout';
import apiClient from '../../api/apiClient';
import { formatISTDate } from '../../utils/dateUtils';
import UnlockMockInterviewsModal from '../../components/candidate/UnlockMockInterviewsModal';
import AiQuotaLimitAlert from '../../components/candidate/AiQuotaLimitAlert';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
    faMicrophone, faPlay, faPlus, faFileLines, faArrowRight,
    faKey, faGift, faShieldHalved, faWandMagicSparkles
} from '@fortawesome/free-solid-svg-icons';
import { Video } from 'lucide-react';
import useDemoConfig from '../../hooks/useDemoConfig';
import { useToast } from '../../hooks/useToast';
import PageHeader from '../../components/common/PageHeader';

const STATUS_META = {
    pending_payment: { label: 'Pending Setup', cls: 'bg-amber-50 border-amber-200 text-amber-700' },
    active:          { label: 'In Progress',    cls: 'bg-blue-50 border-blue-200 text-blue-700' },
    completed:       { label: 'Completed',      cls: 'bg-emerald-50 border-emerald-200 text-emerald-700' },
};

const ROUND_META = {
    mcq:   { label: 'MCQ',   cls: 'bg-violet-50 text-violet-700' },
    chat:  { label: 'Chat',  cls: 'bg-amber-50 text-amber-700' },
    video: { label: 'Video', cls: 'bg-blue-50 text-blue-700' },
};

function safeParseJSON(v, fallback) {
    try { return JSON.parse(v) || fallback; } catch { return fallback; }
}

export default function MockInterviewHistoryPage() {
    const navigate = useNavigate();
    const [mocks, setMocks]                 = useState([]);
    const [aiStatus, setAiStatus]           = useState(null);
    const [loading, setLoading]             = useState(true);
    const [continuing, setContinuing]       = useState(null);
    const [loadError, setLoadError]         = useState('');
    const { toast } = useToast();
    const { loaded: demoKnown, demoMode } = useDemoConfig();
    const [unlockModalOpen, setUnlockModalOpen] = useState(false);

    const loadData = async () => {
        setLoading(true);
        setLoadError('');
        try {
            const [mocksRes, aiRes] = await Promise.all([
                apiClient.get('/mock-interviews/my'),
                apiClient.get('/candidate-ai/status').catch(() => ({ data: null })),
            ]);
            setMocks(mocksRes.data || []);
            setAiStatus(aiRes.data || null);
        } catch (err) {
            console.error(err);
            setLoadError(err.response?.data?.error || 'The server could not be reached. Check your connection and try again.');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        loadData();
    }, []);

    const handleContinue = async (mockId) => {
        setContinuing(mockId);
        try {
            const res = await apiClient.get(`/mock-interviews/${mockId}/continue`);
            const { nextRoute, mcqQuestions } = res.data;
            navigate(nextRoute, { state: { mcqQuestions, fromMock: true, mockInterviewId: mockId } });
        } catch (err) {
            toast(err.response?.data?.error || 'Failed to continue interview', 'error');
        } finally {
            setContinuing(null);
        }
    };

    const hasUsedFreeMock = mocks.some(m => m.status === 'completed' || m.status === 'active');
    const isUnlocked = Boolean(aiStatus?.isUnlocked);

    return (
        <CandidateLayout>
            {/* ── Page Header ── */}
            <PageHeader
                icon={Video}
                eyebrow="Interview Preparation"
                title="Mock Interviews"
                subtitle="Practice sessions and AI interview performance reports"
                actions={
                    <div className="flex items-center gap-2.5 flex-wrap">
                        {demoKnown && (!demoMode || isUnlocked) && <button
                            onClick={() => setUnlockModalOpen(true)}
                            className={`flex items-center gap-2 h-9 px-3.5 rounded-xl text-xs font-bold transition-all border cursor-pointer ${
                                isUnlocked
                                    ? 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 shadow-sm'
                                    : 'bg-gradient-to-r from-amber-500 to-orange-500 text-white border-transparent hover:from-amber-600 hover:to-orange-600 shadow-[0_2px_8px_rgba(245,158,11,0.35)]'
                            }`}
                        >
                            <FontAwesomeIcon icon={faKey} />
                            {isUnlocked ? `AI Key: ${aiStatus?.activeCredential?.provider}` : 'Unlock More Mock Interviews'}
                        </button>}

                        <button
                            onClick={() => navigate('/mock-interview/setup')}
                            className="flex items-center gap-2 h-9 px-4 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl text-xs transition-all shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5 cursor-pointer"
                        >
                            <FontAwesomeIcon icon={faPlus} />
                            New Mock Interview
                        </button>
                    </div>
                }
            />

            {/* ── Status Banner (Free Trial vs BYOK Unlocked vs Action Required vs Invalid Key) ── */}
            {!loading && !loadError && demoKnown && (
                <div className="mb-6 space-y-4">
                    {/* If key is saved but currently invalid/expired/revoked or has credit/quota issues */}
                    {aiStatus?.activeCredential && (!aiStatus?.activeCredential?.isValid || aiStatus?.activeCredential?.warningMessage) && (
                        <AiQuotaLimitAlert
                            isKeyInvalid={aiStatus.activeCredential.isKeyInvalid}
                            provider={aiStatus.activeCredential.provider}
                            customMessage={aiStatus.activeCredential.warningMessage || aiStatus.activeCredential.keyErrorMessage}
                            onOpenUnlockModal={() => setUnlockModalOpen(true)}
                        />
                    )}

                    {demoMode && !isUnlocked ? (
                        <div className="bg-indigo-50 border border-indigo-200 rounded-2xl p-4 flex items-center gap-3 text-indigo-900">
                            <FontAwesomeIcon icon={faGift} className="text-indigo-600" />
                            <p className="text-xs"><strong>Mock interviews are free in this demo.</strong> You do not need your own AI key. Everyone who tries the demo as a candidate shares this account, so sessions of other visitors can be listed here too.</p>
                        </div>
                    ) : !hasUsedFreeMock && !isUnlocked && !aiStatus?.activeCredential ? (
                        <div className="bg-gradient-to-r from-indigo-900 via-indigo-800 to-slate-900 text-white rounded-2xl p-5 shadow-[0_4px_20px_rgba(99,102,241,0.18)] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                            <div className="flex items-center gap-3.5">
                                <div className="w-10 h-10 rounded-2xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center text-indigo-300 text-lg flex-shrink-0">
                                    <FontAwesomeIcon icon={faGift} />
                                </div>
                                <div>
                                    <div className="flex items-center gap-2">
                                        <span className="font-bold text-sm text-white">1 Free Mock Interview Available</span>
                                        <span className="text-[10px] uppercase font-extrabold tracking-wider bg-emerald-500/20 border border-emerald-400/30 text-emerald-300 px-2 py-0.5 rounded-full">
                                            Free Trial
                                        </span>
                                    </div>
                                    <p className="text-xs text-indigo-200 mt-0.5">
                                        You can attend 1 mock interview for free on your account to experience the AI interface before adding your own API key.
                                    </p>
                                </div>
                            </div>
                            <button
                                onClick={() => navigate('/mock-interview/setup')}
                                className="px-4 py-2 bg-white text-indigo-900 hover:bg-indigo-50 text-xs font-bold rounded-xl transition-all shadow-sm flex-shrink-0"
                            >
                                Start Free Trial
                            </button>
                        </div>
                    ) : isUnlocked ? (
                        <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-emerald-900">
                            <div className="flex items-center gap-3">
                                <div className="w-8 h-8 rounded-xl bg-emerald-600 text-white flex items-center justify-center text-xs flex-shrink-0">
                                    <FontAwesomeIcon icon={faShieldHalved} />
                                </div>
                                <div>
                                    <div className="font-bold text-xs flex items-center gap-2">
                                        <span>Mock Interviews Active Engine: <strong>{aiStatus?.activeCredential?.provider}</strong> ({aiStatus?.activeCredential?.provider === 'OPENAI' ? 'GPT-4o' : aiStatus?.activeCredential?.provider === 'GOOGLE_GEMINI' ? 'Gemini 2.5 Flash' : aiStatus?.activeCredential?.provider === 'GROQ' ? 'Llama 3.3 70B' : 'Claude 3.5 Haiku'})</span>
                                        <span className="text-[9px] bg-emerald-200 text-emerald-900 font-bold px-1.5 py-0.5 rounded-md uppercase">Active</span>
                                    </div>
                                    <div className="text-[11px] text-emerald-700 mt-0.5">
                                        Key: {aiStatus?.activeCredential?.maskedKey} · Terms: {aiStatus?.activeCredential?.termsVersion} · Privacy: {aiStatus?.activeCredential?.privacyVersion}
                                    </div>
                                </div>
                            </div>
                            <button
                                onClick={() => setUnlockModalOpen(true)}
                                className="text-xs font-bold text-emerald-800 hover:text-emerald-950 underline flex items-center gap-1.5"
                            >
                                Manage / Change AI Model
                            </button>
                        </div>
                    ) : (
                        <div className="bg-gradient-to-r from-amber-500/10 via-orange-500/10 to-amber-500/10 border-2 border-amber-300/80 rounded-2xl p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-slate-800 shadow-sm">
                            <div className="flex items-start gap-3.5">
                                <div className="w-10 h-10 rounded-2xl bg-amber-500 text-white flex items-center justify-center text-base flex-shrink-0 shadow-sm">
                                    <FontAwesomeIcon icon={faWandMagicSparkles} />
                                </div>
                                <div>
                                    <div className="flex items-center gap-2">
                                        <span className="font-bold text-sm text-slate-900">Unlock More Mock Interviews</span>
                                        <span className="text-[10px] font-bold uppercase bg-amber-200 text-amber-900 px-2 py-0.5 rounded-full">
                                            Action Required
                                        </span>
                                    </div>
                                    <p className="text-xs text-slate-600 mt-1 max-w-xl leading-relaxed">
                                        You have used your 1 free mock interview. For more practice sessions, add your own AI provider API token (Google Gemini, OpenAI, Groq, or Anthropic).
                                    </p>
                                </div>
                            </div>
                            <button
                                onClick={() => setUnlockModalOpen(true)}
                                className="px-4 py-2.5 bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-500 hover:to-orange-500 text-white text-xs font-bold rounded-xl transition-all shadow-[0_2px_8px_rgba(245,158,11,0.35)] flex-shrink-0 flex items-center gap-2"
                            >
                                <FontAwesomeIcon icon={faKey} />
                                Unlock More Mock Interviews
                            </button>
                        </div>
                    )}
                </div>
            )}

            {/* ── Mock Interviews List / Empty State ── */}
            {loading ? (
                <div className="flex items-center justify-center h-60 text-slate-400 text-sm">Loading...</div>
            ) : loadError ? (
                <div role="alert" className="py-12 px-5 text-center bg-white rounded-2xl border border-slate-100">
                    <p className="text-sm text-red-600 mb-4">Your mock interviews could not be loaded. {loadError}</p>
                    <button onClick={loadData} className="h-9 px-5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl text-sm transition-colors">Try again</button>
                </div>
            ) : mocks.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-20 bg-white rounded-2xl border border-slate-100 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                    <div className="w-16 h-16 rounded-2xl bg-indigo-50 flex items-center justify-center text-indigo-500 text-2xl mb-4">
                        <FontAwesomeIcon icon={faMicrophone} />
                    </div>
                    <div className="font-bold text-slate-700 text-base mb-2">No mock interviews yet</div>
                    <p className="text-sm text-slate-400 text-center max-w-sm mb-6">
                        Practice with AI-powered interviews on real JDs or upload your own. {demoMode ? 'They are free in this demo.' : 'Your 1st mock interview is completely free!'}
                    </p>
                    <div className="flex gap-3">
                        <button
                            onClick={() => navigate('/mock-interview/setup')}
                            className="flex items-center gap-2 h-9 px-5 bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-semibold rounded-xl text-sm transition-all shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5"
                        >
                            <FontAwesomeIcon icon={faPlay} className="text-[10px]" />
                            {demoMode ? 'Start a mock interview' : 'Start Free Trial'}
                        </button>
                    </div>
                </div>
            ) : (
                <div className="flex flex-col gap-3 max-w-2xl">
                    {mocks.map(mock => {
                        const rounds     = safeParseJSON(mock.rounds, []);
                        const meta       = STATUS_META[mock.status] || STATUS_META.pending_payment;
                        const isActive   = mock.status === 'active';
                        const isComplete = mock.status === 'completed';
                        const isPending  = mock.status === 'pending_payment';

                        return (
                            <div key={mock.id} className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)] hover:shadow-[0_4px_12px_rgba(15,23,42,0.08)] transition-all">
                                <div className="flex justify-between items-start gap-3">
                                    <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                                            <span className="font-semibold text-slate-800 text-sm">{mock.jobTitle || 'Mock Interview'}</span>
                                            {mock.isFreeTrial && (
                                                <span className="text-[10px] font-bold bg-indigo-50 text-indigo-700 px-2 py-0.5 rounded-full border border-indigo-200">
                                                    1st Free Trial
                                                </span>
                                            )}
                                        </div>
                                        <div className="flex flex-wrap gap-2 mb-2">
                                            {rounds.map(r => (
                                                <span key={r} className={`text-[0.68rem] font-semibold px-2.5 py-0.5 rounded-full ${ROUND_META[r]?.cls || 'bg-slate-100 text-slate-600'}`}>
                                                    {ROUND_META[r]?.label || r}
                                                </span>
                                            ))}
                                        </div>
                                        <div className="text-xs text-slate-400">
                                            {formatISTDate(mock.createdAt, { day: 'numeric', month: 'short', year: 'numeric' })}
                                            {mock.isFreeTrial ? ' · Free' : ' · Own AI key'}
                                        </div>
                                    </div>
                                    <span className={`flex-shrink-0 text-[0.68rem] font-bold px-2.5 py-1 rounded-full border ${meta.cls}`}>
                                        {meta.label}
                                    </span>
                                </div>

                                <div className="flex gap-2 mt-4 flex-wrap">
                                    {isPending && (
                                        <button
                                            onClick={() => navigate('/mock-interview/setup')}
                                            className="flex items-center gap-1.5 text-xs font-semibold text-white bg-gradient-to-r from-indigo-600 to-violet-600 px-3 py-2 rounded-xl transition-all"
                                        >
                                            Resume Setup
                                            <FontAwesomeIcon icon={faArrowRight} className="text-[10px]" />
                                        </button>
                                    )}
                                    {isActive && (
                                        <button
                                            onClick={() => handleContinue(mock.id)}
                                            disabled={continuing === mock.id}
                                            className="flex items-center gap-1.5 text-xs font-semibold text-white bg-gradient-to-r from-indigo-600 to-violet-600 px-3 py-2 rounded-xl transition-all disabled:opacity-60"
                                        >
                                            <FontAwesomeIcon icon={faPlay} className="text-[10px]" />
                                            {continuing === mock.id ? 'Loading...' : 'Continue Interview'}
                                        </button>
                                    )}
                                    {(isActive || isComplete) && mock.interviewId && (
                                        <button
                                            onClick={() => navigate(`/report/${mock.interviewId}`)}
                                            className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 px-3 py-2 rounded-xl transition-colors"
                                        >
                                            <FontAwesomeIcon icon={faFileLines} className="text-[10px]" />
                                            {isComplete ? 'View Report' : 'View Progress'}
                                        </button>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {/* ── Unlock / BYOK Modal ── */}
            <UnlockMockInterviewsModal
                isOpen={unlockModalOpen}
                onClose={() => setUnlockModalOpen(false)}
                onSuccess={() => loadData()}
                initialStatusData={aiStatus}
            />
        </CandidateLayout>
    );
}
