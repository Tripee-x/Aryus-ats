import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CandidateLayout } from '../../components/candidate/CandidateLayout';
import useDemoConfig, { useRecordingOff } from '../../hooks/useDemoConfig';
import apiClient from '../../api/apiClient';
import UnlockMockInterviewsModal from '../../components/candidate/UnlockMockInterviewsModal';
import AiQuotaLimitAlert from '../../components/candidate/AiQuotaLimitAlert';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
    faCheck, faArrowRight, faArrowLeft, faMinus, faPlus,
    faFileLines, faComments, faVideo, faKey, faGift, faShieldHalved
} from '@fortawesome/free-solid-svg-icons';
import { Loader2, Sparkles } from 'lucide-react';
import LoadError from '../../components/common/LoadError';
import PageHeader from '../../components/common/PageHeader';

const ROUND_INFO = {
    mcq:   { label: 'MCQ Round',       desc: 'Multiple-choice questions testing technical knowledge',          icon: faFileLines, colorCls: 'bg-violet-50 border-violet-300 text-violet-700', activeCls: 'bg-violet-600', dotCls: 'bg-violet-600' },
    chat:  { label: 'Chat Interview',  desc: 'AI-powered conversational interview on role-specific topics',   icon: faComments,  colorCls: 'bg-cyan-50 border-cyan-300 text-cyan-700',         activeCls: 'bg-cyan-600',   dotCls: 'bg-cyan-600' },
    video: { label: 'Video Interview', desc: 'Record video responses to spoken interview questions',          icon: faVideo,     colorCls: 'bg-violet-50 border-purple-300 text-purple-700',   activeCls: 'bg-purple-600', dotCls: 'bg-purple-600' },
};

const STEPS = [
    { n: 1, label: 'Job Description' },
    { n: 2, label: 'Configure Rounds' },
    { n: 3, label: 'Review & Start' },
];

export default function MockInterviewSetupPage() {
    const navigate = useNavigate();
    const [step, setStep]           = useState(1);
    const [jdSource, setJdSource]   = useState('existing');
    const [jobs, setJobs]           = useState([]);
    const [jobsError, setJobsError] = useState('');
    const [jobsLoading, setJobsLoading] = useState(false);
    const [selectedJobId, setSelectedJobId] = useState(null);
    const [customJdText, setCustomJdText]   = useState('');

    const recordingOff = useRecordingOff();
    const { demoMode } = useDemoConfig();
    const [rounds, setRounds]       = useState({ mcq: true, chat: true, video: false });
    const [mcqCount, setMcqCount]   = useState(10);
    const [chatCount, setChatCount] = useState(5);
    const [videoCount, setVideoCount] = useState(3);

    const [mockId, setMockId]       = useState(null);
    const [isFreeTrialMock, setIsFreeTrialMock] = useState(false);
    const [isQuotaError, setIsQuotaError] = useState(false);
    const [isKeyInvalid, setIsKeyInvalid] = useState(false);
    const [keyErrorMsg, setKeyErrorMsg]   = useState('');

    const [creating, setCreating]   = useState(false);
    const [starting, setStarting]   = useState(false);
    const startRequested = useRef(false); // a second click can come before the button is disabled
    const [error, setError]         = useState('');

    const [aiStatus, setAiStatus]   = useState(null);
    const [unlockModalOpen, setUnlockModalOpen] = useState(false);

    const loadAiStatus = () => {
        apiClient.get('/candidate-ai/status')
            .then(res => {
                setAiStatus(res.data);
                if (res.data?.activeCredential?.isKeyInvalid) {
                    setIsKeyInvalid(true);
                    setKeyErrorMsg(res.data.activeCredential.keyErrorMessage || '');
                } else {
                    setIsKeyInvalid(false);
                    setIsQuotaError(false);
                }
            })
            .catch(() => {});
    };

    useEffect(() => {
        loadAiStatus();
    }, []);

    const loadJobs = () => {
        setJobsLoading(true);
        apiClient.get('/jobs/public')
            .then(res => { setJobs(res.data || []); setJobsError(''); })
            .catch(err => setJobsError(err.response?.data?.error || 'The jobs could not be loaded.'))
            .finally(() => setJobsLoading(false));
    };

    useEffect(() => {
        if (jdSource === 'existing') loadJobs();
    }, [jdSource]);

    const selectedRounds  = Object.entries(rounds).filter(([key, on]) => on && !(key === 'video' && recordingOff)).map(([k]) => k);
    const canProceedStep1 = jdSource === 'custom' ? customJdText.trim().length > 50 : Boolean(selectedJobId);
    const canProceedStep2 = selectedRounds.length > 0;
    const selectedJob     = jobs.find(j => j.id === selectedJobId);

    const isUnlocked = Boolean(aiStatus?.isUnlocked);
    const hasFreeTrial = Boolean(aiStatus?.freeTrialAvailable);

    const handleCreateAndReview = async () => {
        setCreating(true);
        setError('');
        setIsQuotaError(false);
        setIsKeyInvalid(false);
        try {
            const payload = {
                rounds: selectedRounds, mcqCount, chatCount, videoCount,
                ...(jdSource === 'custom' ? { customJdText } : { jobId: selectedJobId })
            };
            const res = await apiClient.post('/mock-interviews', payload);
            setMockId(res.data.id);
            setIsFreeTrialMock(Boolean(res.data.isFreeTrial));
            setStep(3);
        } catch (err) {
            const data = err.response?.data;
            if (data?.isKeyInvalid) {
                setIsKeyInvalid(true);
                setKeyErrorMsg(data?.error || '');
            }
            if (data?.requireUnlock) {
                setUnlockModalOpen(true);
            }
            setError(data?.error || 'Failed to create mock interview');
        } finally {
            setCreating(false);
        }
    };

    const handleStartInterview = async () => {
        if (!mockId || startRequested.current) return;
        startRequested.current = true;
        setStarting(true);
        setError('');
        setIsQuotaError(false);
        setIsKeyInvalid(false);
        try {
            const res = await apiClient.post(`/mock-interviews/${mockId}/pay`);
            navigate(res.data.nextRoute, { state: { mcqQuestions: res.data.mcqQuestions, fromMock: true, mockInterviewId: mockId } });
        } catch (err) {
            const data = err.response?.data;
            if (data?.isQuotaLimit || data?.quotaError) {
                setIsQuotaError(true);
            }
            if (data?.isKeyInvalid) {
                setIsKeyInvalid(true);
                setKeyErrorMsg(data?.error || '');
            }
            if (data?.requireUnlock) {
                setUnlockModalOpen(true);
            }
            setError(data?.error || 'Failed to start interview');
        } finally {
            startRequested.current = false;
            setStarting(false);
        }
    };

    return (
        <CandidateLayout>
            <div className="max-w-2xl mx-auto">
                <PageHeader
                    icon={Sparkles}
                    eyebrow="Interview Preparation"
                    title="Mock Interview Setup"
                    subtitle="Practice with AI-powered rounds. Get instant feedback and improve before the real thing."
                    actions={
                        hasFreeTrial || (demoMode && !isUnlocked) ? (
                            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 text-xs font-semibold">
                                <FontAwesomeIcon icon={faGift} />
                                {demoMode ? 'Free in this demo' : '1 Free Mock Interview Included'}
                            </div>
                        ) : isUnlocked ? (
                            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-semibold">
                                <FontAwesomeIcon icon={faShieldHalved} />
                                AI Unlocked ({aiStatus?.activeCredential?.provider})
                            </div>
                        ) : (
                            <button
                                onClick={() => setUnlockModalOpen(true)}
                                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-700 text-xs font-semibold hover:bg-amber-100 transition-colors cursor-pointer"
                            >
                                <FontAwesomeIcon icon={faKey} />
                                Unlock with Your AI Key
                            </button>
                        )
                    }
                />

                {/* Step progress */}
                <div className="flex items-center mb-8">
                    {STEPS.map((s, i) => (
                        <div key={s.n} className={`flex items-center ${i < 2 ? 'flex-1' : ''}`}>
                            <div className="flex items-center gap-2">
                                <div className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0 ${
                                    step > s.n ? 'bg-emerald-500 text-white' : step === s.n ? 'bg-indigo-600 text-white' : 'bg-slate-200 text-slate-400'
                                }`}>
                                    {step > s.n ? <FontAwesomeIcon icon={faCheck} /> : s.n}
                                </div>
                                <span className={`text-xs font-semibold whitespace-nowrap ${step === s.n ? 'text-slate-800' : 'text-slate-400 max-sm:sr-only'}`}>{s.label}</span>
                            </div>
                            {i < 2 && <div className={`flex-1 h-0.5 mx-3 ${step > s.n ? 'bg-emerald-400' : 'bg-slate-200'}`} />}
                        </div>
                    ))}
                </div>

                {isKeyInvalid ? (
                    <AiQuotaLimitAlert
                        isKeyInvalid={true}
                        provider={aiStatus?.activeCredential?.provider || 'AI Provider'}
                        customMessage={keyErrorMsg}
                        onOpenUnlockModal={() => setUnlockModalOpen(true)}
                    />
                ) : isQuotaError ? (
                    <AiQuotaLimitAlert
                        provider={aiStatus?.activeCredential?.provider || 'AI Provider'}
                        onOpenUnlockModal={() => setUnlockModalOpen(true)}
                        onRetry={handleStartInterview}
                    />
                ) : error ? (
                    <div className="mb-4 px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm whitespace-pre-line">
                        {error}
                    </div>
                ) : null}

                {/* Step 1 */}
                {step === 1 && (
                    <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] p-6">
                        <h2 className="font-bold text-slate-900 mb-4">Choose your Job Description</h2>

                        <div className="flex gap-3 mb-6">
                            {[{ key: 'existing', label: 'Pick from Platform Jobs' }, { key: 'custom', label: 'Paste Custom JD' }].map(opt => (
                                <button
                                    key={opt.key}
                                    onClick={() => { setJdSource(opt.key); setSelectedJobId(null); }}
                                    className={`flex-1 py-2.5 px-4 rounded-xl font-semibold text-sm transition-all border-2 ${
                                        jdSource === opt.key
                                            ? 'bg-indigo-600 border-indigo-600 text-white'
                                             : 'bg-slate-50 border-slate-200 text-slate-700 hover:border-slate-300'
                                    }`}
                                >
                                    {opt.label}
                                </button>
                            ))}
                        </div>

                        {jdSource === 'existing' && (
                            jobsLoading ? (
                                <div className="text-center py-8 text-slate-400 text-sm">Loading jobs...</div>
                            ) : jobsError ? (
                                <LoadError message={jobsError} onRetry={loadJobs} />
                            ) : jobs.length === 0 ? (
                                <div className="text-center py-8 text-slate-400 text-sm">No published jobs found.</div>
                            ) : (
                                <div className="flex flex-col gap-2.5 max-h-96 overflow-y-auto pr-1">
                                    {jobs.map(job => (
                                        <button
                                            type="button"
                                            key={job.id}
                                            aria-pressed={selectedJobId === job.id}
                                            onClick={() => setSelectedJobId(job.id)}
                                            className={`w-full text-left px-4 py-3.5 rounded-xl cursor-pointer border-2 transition-all ${
                                                selectedJobId === job.id
                                                    ? 'border-indigo-500 bg-indigo-50'
                                                    : 'border-slate-100 bg-slate-50 hover:border-slate-200'
                                            }`}
                                        >
                                            <div className="flex justify-between items-center">
                                                <div>
                                                    <div className="font-semibold text-slate-800 text-sm">{job.title}</div>
                                                    <div className="text-xs text-slate-400 mt-0.5">
                                                        {[job.department, job.location, job.jobType?.replace('_', ' ')].filter(Boolean).join(' · ')}
                                                    </div>
                                                </div>
                                                {selectedJobId === job.id && (
                                                    <div className="w-5 h-5 rounded-full bg-indigo-600 flex items-center justify-center text-white text-[10px] flex-shrink-0">
                                                        <FontAwesomeIcon icon={faCheck} />
                                                    </div>
                                                )}
                                            </div>
                                        </button>
                                    ))}
                                </div>
                            )
                        )}

                        {jdSource === 'custom' && (
                            <div>
                                <textarea
                                    value={customJdText}
                                    onChange={e => setCustomJdText(e.target.value)}
                                    aria-label="Job description"
                                    placeholder="Paste the full job description here... (minimum 50 characters)"
                                    rows={10}
                                    className="w-full px-4 py-3 border border-slate-200 rounded-xl text-sm text-slate-700 outline-none focus:ring-2 focus:ring-indigo-400 resize-y font-[inherit] placeholder:text-slate-400"
                                />
                                <div className="text-xs text-slate-400 mt-1.5">{customJdText.length} characters · minimum 50 required</div>
                            </div>
                        )}

                        <div className="flex justify-end mt-6">
                            <button
                                onClick={() => setStep(2)}
                                disabled={!canProceedStep1}
                                className="flex items-center gap-2 h-10 px-6 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl text-sm transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                                Continue
                                <FontAwesomeIcon icon={faArrowRight} className="text-xs" />
                            </button>
                        </div>
                    </div>
                )}

                {/* Step 2 */}
                {step === 2 && (
                    <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] p-6">
                        <h2 className="font-bold text-slate-900 mb-1">Select Interview Rounds</h2>
                        <p className="text-sm text-slate-500 mb-5">Customize your assessment with the rounds you want to practice.{recordingOff && ' This is a demo: there is no video round, your camera and microphone are not used, and no picture or sound is recorded.'}</p>

                        <div className="flex flex-col gap-3 mb-6">
                            {Object.entries(ROUND_INFO).filter(([key]) => !(key === 'video' && recordingOff)).map(([key, info]) => (
                                <div
                                    key={key}
                                    onClick={() => setRounds(r => ({ ...r, [key]: !r[key] }))}
                                    className={`flex items-start gap-4 p-4 rounded-2xl cursor-pointer border-2 transition-all ${
                                        rounds[key]
                                            ? `${info.colorCls} shadow-sm`
                                            : 'border-slate-100 bg-slate-50 hover:border-slate-200'
                                    }`}
                                >
                                    <div className={`w-10 h-10 rounded-xl flex items-center justify-center text-sm flex-shrink-0 ${rounds[key] ? `${info.activeCls} text-white shadow-sm` : 'bg-slate-200 text-slate-500'}`}>
                                        <FontAwesomeIcon icon={info.icon} />
                                    </div>
                                    <div className="flex-1">
                                        <div className="flex justify-between items-center">
                                            <span className="font-semibold text-sm text-slate-800">{info.label}</span>
                                            <button
                                                type="button"
                                                role="checkbox"
                                                aria-checked={rounds[key]}
                                                aria-label={info.label}
                                                onClick={e => { e.stopPropagation(); setRounds(r => ({ ...r, [key]: !r[key] })); }}
                                                className="flex items-center gap-3 rounded-md"
                                            >
                                                <div className={`w-5 h-5 rounded-md border-2 flex items-center justify-center text-[10px] ${rounds[key] ? `${info.activeCls} border-transparent text-white` : 'border-slate-300 bg-white'}`}>
                                                    {rounds[key] && <FontAwesomeIcon icon={faCheck} />}
                                                </div>
                                            </button>
                                        </div>
                                        <p className="text-xs text-slate-500 mt-0.5">{info.desc}</p>

                                        {rounds[key] && (
                                            <div className="flex items-center gap-2 mt-3" onClick={e => e.stopPropagation()}>
                                                <span className="text-xs font-semibold text-slate-600">Questions:</span>
                                                <CountPicker
                                                    value={key === 'mcq' ? mcqCount : key === 'chat' ? chatCount : videoCount}
                                                    onChange={key === 'mcq' ? setMcqCount : key === 'chat' ? setChatCount : setVideoCount}
                                                    min={key === 'video' ? 1 : key === 'chat' ? 3 : 5}
                                                    max={key === 'video' ? 8 : key === 'chat' ? 15 : 20}
                                                />
                                            </div>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>

                        <div className="flex gap-3">
                            <button onClick={() => setStep(1)} className="flex-1 flex items-center justify-center gap-2 h-10 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl text-sm transition-colors">
                                <FontAwesomeIcon icon={faArrowLeft} className="text-xs" />
                                Back
                            </button>
                            <button
                                onClick={handleCreateAndReview}
                                disabled={!canProceedStep2 || creating}
                                className="flex-[2] flex items-center justify-center gap-2 h-10 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl text-sm transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                                {creating ? 'Preparing...' : <>Review & Start <FontAwesomeIcon icon={faArrowRight} className="text-xs" /></>}
                            </button>
                        </div>
                    </div>
                )}

                {/* Step 3 */}
                {step === 3 && (
                    <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] p-6">
                        <h2 className="font-bold text-slate-900 mb-1">Review & Start Session</h2>
                        <p className="text-sm text-slate-500 mb-5">Review your mock interview setup before launching.</p>

                        <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 mb-5">
                            <div className="font-semibold text-slate-800 text-sm mb-0.5">
                                {jdSource === 'existing' ? (selectedJob?.title || 'Selected Job') : 'Custom JD'}
                            </div>
                            {jdSource === 'existing' && selectedJob && (
                                <div className="text-xs text-slate-400 mb-4">{[selectedJob.department, selectedJob.location].filter(Boolean).join(' · ')}</div>
                            )}

                            <div className="flex flex-col gap-2 mt-3">
                                {selectedRounds.map(r => (
                                    <div key={r} className={`flex justify-between items-center px-3.5 py-3 bg-white border-2 rounded-xl ${ROUND_INFO[r].colorCls}`}>
                                        <div className="flex items-center gap-3">
                                            <div className={`w-8 h-8 rounded-lg ${ROUND_INFO[r].activeCls} text-white flex items-center justify-center text-sm`}>
                                                <FontAwesomeIcon icon={ROUND_INFO[r].icon} />
                                            </div>
                                            <div>
                                                <div className="font-semibold text-slate-800 text-sm">{ROUND_INFO[r].label}</div>
                                                <div className="text-xs text-slate-400">
                                                    {r === 'mcq' ? `${mcqCount} questions` : r === 'chat' ? `${chatCount} questions` : `${videoCount} video responses`}
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                ))}
                            </div>

                            <div className="flex justify-between items-center pt-4 mt-3 border-t border-dashed border-slate-200">
                                <span className="font-semibold text-slate-700 text-sm">Session Access</span>
                                <span className="text-sm font-bold text-indigo-600">
                                    {isFreeTrialMock ? demoMode ? 'Free in this demo' : '🎁 1st Free Practice Session' : `🔓 Own AI key (${aiStatus?.activeCredential?.provider || 'AI Provider'})`}
                                </span>
                            </div>
                        </div>

                        {/* Banner for Account Eligibility */}
                        {isFreeTrialMock ? (
                            <div className="px-4 py-3 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs mb-5 flex items-center gap-2.5">
                                <FontAwesomeIcon icon={faGift} className="text-indigo-600 text-sm" />
                                <div>
                                    {demoMode ? <><strong>Free in this demo:</strong> you do not need your own AI key.</> : <><strong>Free Trial Session:</strong> This mock interview is completely free so you can explore the full interview interface!</>}
                                </div>
                            </div>
                        ) : isUnlocked ? (
                            <div className="px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs mb-5 flex items-center gap-2.5">
                                <FontAwesomeIcon icon={faShieldHalved} className="text-emerald-600 text-sm" />
                                <div>
                                    <strong>Account Unlocked:</strong> Using your encrypted <strong>{aiStatus?.activeCredential?.provider}</strong> API key strictly on your account.
                                </div>
                            </div>
                        ) : (
                            <div className="px-4 py-3.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs mb-5 flex items-center justify-between gap-3">
                                <div>
                                    <strong>Unlock Required:</strong> You have used your 1 free mock interview. Please add your AI provider API key.
                                </div>
                                <button
                                    onClick={() => setUnlockModalOpen(true)}
                                    className="px-3 py-1.5 bg-amber-600 text-white rounded-lg font-bold text-xs hover:bg-amber-700 transition-colors flex-shrink-0"
                                >
                                    Unlock Now
                                </button>
                            </div>
                        )}

                        <div role="status">
                            {starting && (
                                <div className="flex items-start gap-3 px-4 py-3.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs mb-5">
                                    <Loader2 size={18} aria-hidden="true" className="animate-spin text-indigo-600 flex-shrink-0" />
                                    <div>
                                        <strong className="block text-sm">Preparing your interview</strong>
                                        The AI is writing your questions. This can take about half a minute. Please keep this page open: the interview starts by itself.
                                    </div>
                                </div>
                            )}
                        </div>

                        <div className="flex gap-3">
                            <button onClick={() => setStep(2)} disabled={starting} className="flex-1 flex items-center justify-center gap-2 h-10 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl text-sm transition-colors disabled:opacity-60">
                                <FontAwesomeIcon icon={faArrowLeft} className="text-xs" />
                                Back
                            </button>
                            <button
                                onClick={handleStartInterview}
                                disabled={starting || (!isFreeTrialMock && !isUnlocked)}
                                className="flex-[2] h-11 flex items-center justify-center font-bold text-base text-white rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 transition-all shadow-[0_4px_16px_rgba(99,102,241,0.4)] disabled:opacity-60"
                            >
                                {starting ? 'Preparing...' : isFreeTrialMock ? 'Start Free Mock Interview' : 'Start Mock Interview'}
                            </button>
                        </div>
                    </div>
                )}
            </div>

            {/* ── Unlock / BYOK Modal ── */}
            <UnlockMockInterviewsModal
                isOpen={unlockModalOpen}
                onClose={() => setUnlockModalOpen(false)}
                onSuccess={() => loadAiStatus()}
                initialStatusData={aiStatus}
            />
        </CandidateLayout>
    );
}

function CountPicker({ value, onChange, min, max }) {
    return (
        <div className="flex items-center gap-1.5">
            <button
                type="button"
                aria-label="Fewer questions"
                onClick={() => onChange(v => Math.max(min, v - 1))}
                className="w-6 h-6 rounded-lg border border-slate-300 bg-white flex items-center justify-center text-slate-600 hover:bg-slate-50 transition-colors"
            >
                <FontAwesomeIcon icon={faMinus} className="text-[10px]" />
            </button>
            <span className="w-7 text-center font-bold text-sm text-slate-800">{value}</span>
            <button
                type="button"
                aria-label="More questions"
                onClick={() => onChange(v => Math.min(max, v + 1))}
                className="w-6 h-6 rounded-lg border border-slate-300 bg-white flex items-center justify-center text-slate-600 hover:bg-slate-50 transition-colors"
            >
                <FontAwesomeIcon icon={faPlus} className="text-[10px]" />
            </button>
        </div>
    );
}
