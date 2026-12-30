import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import PipelineStatusTag from '../../components/ats/PipelineStatusTag';
import { useToast } from '../../hooks/useToast';
import { openMedia } from '../../utils/recording';
import useDemoConfig from '../../hooks/useDemoConfig';
import apiClient from '../../api/apiClient';
import { formatISTDateTime } from '../../utils/dateUtils';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faPlay, faCheck, faLock, faHourglass, faArrowLeft, faCircleInfo, faCamera, faShieldHalved, faFileContract, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons';
import { Video } from 'lucide-react';
import LoadError from '../../components/common/LoadError';
import PageHeader from '../../components/common/PageHeader';

const STAGE_STATUS = {
    Completed:              'bg-emerald-50 border-emerald-200 text-emerald-700',
    Reviewed:               'bg-emerald-50 border-emerald-200 text-emerald-700',
    Unlocked:               'bg-indigo-50 border-indigo-200 text-indigo-700',
    'In progress':          'bg-blue-50 border-blue-200 text-blue-700',
    'Pending review':       'bg-amber-50 border-amber-200 text-amber-700',
    Pending:                'bg-slate-100 border-slate-200 text-slate-500',
    Locked:                 'bg-slate-100 border-slate-200 text-slate-400',
    'Waiting for chat round': 'bg-slate-100 border-slate-200 text-slate-400',
};

function StatusPill({ status }) {
    const cls = STAGE_STATUS[status] || 'bg-slate-100 border-slate-200 text-slate-500';
    const icon = status === 'Completed' || status === 'Reviewed' ? faCheck : status === 'Locked' ? faLock : status.includes('progress') ? faPlay : faHourglass;
    return (
        <span className={`inline-flex items-center gap-1 text-[0.68rem] font-bold px-2.5 py-1 rounded-full border whitespace-nowrap ${cls}`}>
            <FontAwesomeIcon icon={icon} className="text-[9px]" />
            {status}
        </span>
    );
}

function formatDate(value) {
    if (!value) return '—';
    return formatISTDateTime(value) || '—';
}

export default function CandidateInterviewInvitePage() {
    const { id } = useParams();
    const navigate = useNavigate();
    const { toast } = useToast();
    const { loaded: demoKnown, recordingOff } = useDemoConfig();
    const [data, setData]       = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [starting, setStarting] = useState(false);
    const [showStartConfirm, setShowStartConfirm] = useState(false);
    const [consentChecked, setConsentChecked] = useState(false);
    const [timeLeft, setTimeLeft] = useState(null);
    const [cameraStatus, setCameraStatus] = useState('idle'); // idle | requesting | granted | denied

    useEffect(() => {
        setLoading(true);
        apiClient.get(`/applications/my/${id}/interview`)
            .then(res => setData(res.data))
            .then(() => setLoadError(''))
            .catch(err => setLoadError(err.response?.data?.error || 'The interview could not be loaded.'))
            .finally(() => setLoading(false));
    }, [id]);

    useEffect(() => {
        const deadline = data?.assignment?.completeBy;
        if (!deadline) return;

        const calc = () => {
            const diff = new Date(deadline) - Date.now();
            if (diff <= 0) { setTimeLeft({ expired: true }); return; }
            const totalSecs = Math.floor(diff / 1000);
            setTimeLeft({
                expired: false,
                hours: Math.floor(totalSecs / 3600),
                minutes: Math.floor((totalSecs % 3600) / 60),
                seconds: totalSecs % 60,
                urgent: diff < 30 * 60 * 1000
            });
        };

        calc();
        const intervalId = setInterval(calc, 1000);
        return () => clearInterval(intervalId);
    }, [data?.assignment?.completeBy]);

    // Cancel while the browser still asks for the camera: a late answer must not start the interview.
    const cameraRequest = useRef(0);
    const handleAcceptAndStart = async () => {
        if (!consentChecked) return;
        if (recordingOff) { handleStartOrResume({ confirmed: true }); return; }
        const request = ++cameraRequest.current;
        setCameraStatus('requesting');
        try {
            const stream = await openMedia({ video: true, audio: false });
            // Permission granted — stop the stream immediately (proctoring hook will open its own)
            stream.getTracks().forEach(t => t.stop());
            if (request !== cameraRequest.current) return;
            setCameraStatus('granted');
        } catch {
            if (request !== cameraRequest.current) return;
            setCameraStatus('denied');
        }
        handleStartOrResume({ confirmed: true });
    };

    const handleStartOrResume = async ({ confirmed = false } = {}) => {
        if (!data?.assignment) return;
        const { assignment } = data;

        if (assignment.interviewId) {
            // Route to the first CONFIGURED round that hasn't been completed.
            // Don't use videoCompleted as a stop-gate — it's true even when video isn't configured.
            if (!assignment.mcqCompleted && assignment.mcqQuestions?.length > 0) { navigate(`/mcq/${assignment.interviewId}`); return; }
            if (assignment.questionCount > 0 && !assignment.chatCompleted)       { navigate(`/chat/${assignment.interviewId}`); return; }
            if (assignment.videoQuestionCount > 0 && assignment.videoRoundEnabled && !assignment.videoCompleted) { navigate(`/record/${assignment.interviewId}`); return; }
            // All configured rounds done — stay on this page.
            return;
        }

        if (!confirmed) {
            setShowStartConfirm(true);
            return;
        }

        setShowStartConfirm(false);
        setStarting(true);
        try {
            // Pass the assignment ID explicitly so the backend uses the correct (possibly reassigned) assignment
            const res = await apiClient.post(`/applications/my/${id}/interview/start`,
                assignment.id ? { assignmentId: assignment.id } : {}
            );
            const mcqQs = res.data.mcqQuestions ? JSON.parse(res.data.mcqQuestions) : [];
            if (mcqQs.length > 0) navigate(`/mcq/${res.data.interviewId}`);
            else navigate(res.data.nextRoute || `/chat/${res.data.interviewId}`);
        } catch (err) {
            toast(err.response?.data?.error || 'Failed to start interview', 'error');
        } finally {
            setStarting(false);
        }
    };

    if (loading) {
        return (
            <div className="max-w-4xl mx-auto px-5 py-12 text-slate-400 text-sm text-center">Loading interview invite...</div>
        );
    }

    if (loadError) return <div className="max-w-4xl mx-auto px-5 py-12"><LoadError message={loadError} /></div>;

    if (!data?.assignment) {
        return (
            <div className="max-w-4xl mx-auto px-5 py-12 text-red-500 text-sm text-center">Interview invite not found.</div>
        );
    }

    const { application, assignment } = data;
    const hasMcq   = (assignment.mcqQuestionCount ?? assignment.mcqQuestions?.length ?? 0) > 0;
    const hasChat  = (assignment.questionCount ?? 0) > 0;
    const hasVideo = (assignment.videoQuestionCount ?? 0) > 0;

    // Use the real DB status — don't derive "done" from per-round flags, which are
    // true for N/A (0-question) rounds and would falsely signal completion.
    const allAiComplete = assignment.status === 'COMPLETED';

    const mcqPending   = hasMcq   && !assignment.mcqCompleted;
    const chatPending  = hasChat  && !assignment.chatCompleted;
    const videoPending = hasVideo && assignment.videoRoundEnabled && !assignment.videoCompleted;

    const statusTone = allAiComplete
        ? { title: 'AI round submitted',        copy: 'Your responses have been submitted to the hiring team for review.' }
        : assignment.expired
            ? { title: 'Interview window expired', copy: 'The completion deadline has passed. Contact the recruiter if this needs to be reopened.' }
        : !assignment.interviewId
            ? { title: 'AI round ready to start', copy: 'Begin the configured AI assessment for this job application.' }
        : mcqPending
            ? { title: 'MCQ assessment in progress', copy: 'Resume the technical MCQ assessment.' }
        : chatPending
            ? { title: 'Chat assessment in progress', copy: 'Resume the AI chat interview.' }
        : videoPending
            ? { title: 'Video assessment ready', copy: 'Continue with the AI video interview.' }
            : { title: 'AI round submitted', copy: 'All configured assessment parts are complete and under review.' };

    const actionLabel = allAiComplete ? null
        : !assignment.interviewId ? 'Start AI Round'
        : mcqPending   ? 'Resume MCQ Assessment'
        : chatPending  ? 'Resume Chat Assessment'
        : videoPending ? 'Start Video Assessment'
        : null;

    const stages = [
        hasMcq && { title: 'MCQ assessment', status: assignment.mcqCompleted ? 'Completed' : assignment.interviewId ? 'In progress' : 'Pending', copy: 'Technical multiple choice questions.' },
        assignment.questionCount > 0 && { title: 'Chat assessment', status: assignment.chatCompleted ? 'Completed' : assignment.interviewId ? 'In progress' : 'Pending', copy: 'AI-driven technical and project screening.' },
        assignment.videoQuestionCount > 0 && { title: 'Video assessment', status: assignment.videoCompleted ? 'Completed' : assignment.chatCompleted ? 'Unlocked' : 'Pending', copy: 'AI video responses.' },
    ].filter(Boolean);

    return (
        <div className="max-w-5xl mx-auto px-5 py-8 pb-16">
            <PageHeader
                icon={Video}
                eyebrow="Interview Portal"
                title={application.job?.title || 'Assigned interview'}
                subtitle="This interview is linked to your application. Complete the configured AI assessment parts in sequence."
                backButton={
                    <button
                        onClick={() => navigate('/candidate/dashboard')}
                        className="flex items-center gap-2 h-9 px-4 bg-white border border-slate-200 hover:border-slate-300 text-slate-700 font-semibold rounded-xl text-sm transition-colors shadow-sm cursor-pointer"
                    >
                        <FontAwesomeIcon icon={faArrowLeft} className="text-xs" />
                        Back to Applications
                    </button>
                }
            />

            <div className="grid grid-cols-[1.55fr_0.95fr] max-xl:grid-cols-1 gap-5 items-start">
                {/* Main panel */}
                <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] overflow-hidden">
                    <div className="flex items-start justify-between gap-3 px-6 py-5 border-b border-slate-50">
                        <div>
                            <div className="font-bold text-slate-900 text-base">{statusTone.title}</div>
                            <p className="text-sm text-slate-500 mt-0.5">{statusTone.copy}</p>
                        </div>
                        <PipelineStatusTag status={application.status} />
                    </div>

                    <div className="px-6 py-5">
                        <div className="grid grid-cols-[repeat(auto-fit,minmax(160px,1fr))] gap-3 mb-5">
                            {[
                                ['Department',      application.job?.department || '—'],
                                ['Location',        application.job?.location || '—'],
                                ['Assigned on',     formatDate(assignment.scheduledAt || application.createdAt)],
                                ['Complete by',     assignment.completeBy ? formatDate(assignment.completeBy) : 'No deadline'],
                                ['MCQ questions',   assignment.mcqQuestionCount ?? assignment.mcqQuestions?.length ?? 0],
                                ['Chat questions',  assignment.questionCount ?? 0],
                                ['Video questions', assignment.videoQuestionCount ?? 0],
                            ].map(([label, value]) => (
                                <div key={label} className="bg-slate-50 rounded-xl px-4 py-3 border border-slate-100">
                                    <div className="text-[0.68rem] font-semibold text-slate-400 uppercase tracking-wider mb-1">{label}</div>
                                    <div className="text-sm font-semibold text-slate-800">{value}</div>
                                </div>
                            ))}
                        </div>

                        <div className="space-y-2.5">
                            {stages.map(stage => (
                                <div key={stage.title} className="flex items-start gap-3 p-4 bg-slate-50/60 border border-slate-100 rounded-xl">
                                    <div className="flex-1 min-w-0">
                                        <div className="font-semibold text-slate-800 text-sm mb-0.5">{stage.title}</div>
                                        <div className="text-xs text-slate-500">{stage.copy}</div>
                                    </div>
                                    <StatusPill status={stage.status} />
                                </div>
                            ))}
                        </div>
                    </div>
                </div>

                {/* Aside */}
                <div className="space-y-4">
                    {/* Countdown timer */}
                    {timeLeft && !allAiComplete && (
                        <div className={`rounded-2xl border p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)] ${timeLeft.expired ? 'bg-red-50 border-red-200' : timeLeft.urgent ? 'bg-amber-50 border-amber-200' : 'bg-white border-slate-100'}`}>
                            <div className={`text-[0.68rem] font-bold uppercase tracking-wider mb-3 ${timeLeft.expired ? 'text-red-500' : timeLeft.urgent ? 'text-amber-600' : 'text-indigo-500'}`}>
                                {timeLeft.expired ? 'Deadline Passed' : 'Time Remaining'}
                            </div>
                            {timeLeft.expired ? (
                                <p className="text-sm font-semibold text-red-600">The completion window has expired. Contact the recruiter to reopen.</p>
                            ) : (
                                <div className="flex items-end gap-2">
                                    {[
                                        { value: timeLeft.hours,   label: 'hrs' },
                                        { value: timeLeft.minutes, label: 'min' },
                                        { value: timeLeft.seconds, label: 'sec' },
                                    ].map(({ value, label }) => (
                                        <div key={label} className="flex-1 text-center">
                                            <div className={`text-2xl font-black tabular-nums leading-none ${timeLeft.urgent ? 'text-amber-700' : 'text-slate-900'}`}>
                                                {String(value).padStart(2, '0')}
                                            </div>
                                            <div className={`text-[0.65rem] font-semibold mt-1 ${timeLeft.urgent ? 'text-amber-500' : 'text-slate-400'}`}>{label}</div>
                                        </div>
                                    ))}
                                </div>
                            )}
                            {!timeLeft.expired && (
                                <p className={`text-xs mt-3 ${timeLeft.urgent ? 'text-amber-600 font-semibold' : 'text-slate-400'}`}>
                                    {timeLeft.urgent ? 'Less than 30 minutes left — start now.' : `Complete by ${formatISTDateTime(data.assignment.completeBy)}`}
                                </p>
                            )}
                        </div>
                    )}

                    <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] p-5">
                        <div className="font-semibold text-slate-800 text-sm mb-4">Interview Actions</div>
                        <div className="space-y-3">
                            {actionLabel ? (
                                <button
                                    onClick={() => handleStartOrResume()}
                                    disabled={starting || assignment.expired}
                                    className="w-full flex items-center justify-center gap-2 h-11 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl text-sm transition-all shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5 disabled:opacity-60 disabled:cursor-not-allowed disabled:translate-y-0"
                                >
                                    <FontAwesomeIcon icon={faPlay} className="text-xs" />
                                    {starting ? 'Preparing interview...' : actionLabel}
                                </button>
                            ) : (
                                <div className="px-4 py-3.5 rounded-xl bg-slate-50 border border-slate-100 text-sm text-slate-600 leading-relaxed">
                                    {assignment.expired
                                        ? 'This invite is closed because the deadline has passed.'
                                        : 'Your AI interview has been submitted. The hiring team will review your results.'}
                                </div>
                            )}
                        </div>
                    </div>

                    <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] p-5">
                        <div className="flex items-center gap-2 font-semibold text-slate-800 text-sm mb-3">
                            <FontAwesomeIcon icon={faCircleInfo} className="text-indigo-400" />
                            Instructions
                        </div>
                        <ul className="space-y-2 text-sm text-slate-500">
                            {[
                                'Use this page for this job\'s interview only.',
                                'Once you start, this is your only attempt. You cannot restart, retake, or change setup later.',
                                recordingOff ? 'MCQ and chat may appear depending on the job setup. The demo has no video round.' : 'MCQ, chat, and video may appear depending on the job setup.',
                                'A count of 0 means that part is skipped.',
                                'Stay in full-screen mode during the assessment.',
                            ].map((item, i) => (
                                <li key={i} className="flex items-start gap-2">
                                    <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 flex-shrink-0 mt-1.5" />
                                    {item}
                                </li>
                            ))}
                        </ul>
                    </div>
                </div>
            </div>
            {showStartConfirm && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm px-4 py-6">
                    <div role="dialog" aria-modal="true" aria-label="Before you begin" className="w-full max-w-xl rounded-2xl bg-white border border-slate-100 shadow-2xl flex flex-col max-h-[90vh]">
                        {/* Header */}
                        <div className="px-6 pt-6 pb-4 border-b border-slate-100 flex-shrink-0">
                            <div className="flex items-center gap-2.5 mb-1">
                                <span className="w-8 h-8 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center flex-shrink-0">
                                    <FontAwesomeIcon icon={faFileContract} className="text-indigo-500 text-sm" />
                                </span>
                                <h3 className="text-lg font-black text-slate-900">Before you begin</h3>
                            </div>
                            <p className="text-sm text-slate-500 mt-1 ml-[2.6rem]">
                                Read and accept the following terms before starting your AI interview assessment.
                            </p>
                        </div>

                        {/* Scrollable body */}
                        <div className="overflow-y-auto px-6 py-5 space-y-4 flex-1">
                            {/* Proctoring notice */}
                            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
                                <div className="flex items-start gap-3">
                                    <FontAwesomeIcon icon={faCamera} className="text-amber-500 mt-0.5 flex-shrink-0" />
                                    <div>
                                        <div className="text-sm font-bold text-amber-800 mb-1">{recordingOff ? 'Camera and microphone are off' : 'Proctoring & Camera Snapshots'}</div>
                                        <ul className="text-sm text-amber-700 space-y-1 list-disc list-inside">
                                            {recordingOff ? <>
                                                <li>This is a demo: your camera, microphone and screen are not used, and no picture or sound is recorded.</li>
                                                <li>In a real interview the camera takes pictures for the hiring team to review.</li>
                                            </> : <>
                                            <li>Your camera takes a picture when a round starts, on each question and every 30 seconds, in the MCQ, chat and video rounds. Your screen is not captured.</li>
                                            <li>These images are stored securely and reviewed by the hiring team solely to verify the integrity of your attempt.</li>
                                            <li>Snapshots are never shared publicly and are only accessible to authorised recruitment staff.</li>
                                            </>}
                                        </ul>
                                    </div>
                                </div>
                            </div>

                            {/* Interview rules */}
                            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
                                <div className="flex items-start gap-3">
                                    <FontAwesomeIcon icon={faShieldHalved} className="text-indigo-500 mt-0.5 flex-shrink-0" />
                                    <div>
                                        <div className="text-sm font-bold text-slate-800 mb-1">Interview Rules &amp; Conduct</div>
                                        <ul className="text-sm text-slate-600 space-y-1 list-disc list-inside">
                                            <li>This is your <strong>one active attempt</strong>. Once started, you cannot restart or retake unless the hiring team grants a second chance.</li>
                                            <li>Remain in full-screen mode for the entire duration.</li>
                                            <li>Do not switch tabs, open other applications, or use external assistance.</li>
                                            <li>Any detected anomaly {recordingOff ? '(tab switch, focus loss)' : '(tab switch, focus loss, multiple faces)'} will be flagged and recorded as a warning.</li>
                                            <li>Complete all assessment parts {recordingOff ? '(MCQ, chat)' : '(MCQ, chat, video)'} without interruption where possible.</li>
                                        </ul>
                                    </div>
                                </div>
                            </div>

                            {/* Data & privacy */}
                            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
                                <div className="flex items-start gap-3">
                                    <FontAwesomeIcon icon={faCircleInfo} className="text-slate-400 mt-0.5 flex-shrink-0" />
                                    <div>
                                        <div className="text-sm font-bold text-slate-800 mb-1">Data Collection &amp; Privacy</div>
                                        <ul className="text-sm text-slate-600 space-y-1 list-disc list-inside">
                                            {recordingOff ? <>
                                                <li>Your answers are stored, and an AI service may read them to ask and score the questions.</li>
                                                <li>Any visitor to this demo can open the staff pages and read them until the demo data is reset, which happens every day. Please do not write anything personal.</li>
                                            </> : <>
                                            <li>Your audio (for video rounds), video, chat responses, and proctoring snapshots are collected and stored for evaluation.</li>
                                            <li>Data is processed in accordance with applicable data protection regulations and used solely for recruitment purposes.</li>
                                            <li>Your answers are transcribed and assessed by AI services, and recordings are kept with a media storage service, both used by the hiring organisation.</li>
                                            </>}
                                        </ul>
                                    </div>
                                </div>
                            </div>

                            {/* Warning */}
                            <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 flex items-start gap-3">
                                <FontAwesomeIcon icon={faTriangleExclamation} className="text-red-400 mt-0.5 flex-shrink-0 text-sm" />
                                <p className="text-sm text-red-700">
                                    Cheating, impersonation, or misrepresentation will result in immediate disqualification and may be reported to the hiring organisation.
                                </p>
                            </div>
                        </div>

                        {/* Consent checkbox + actions */}
                        <div className="px-6 pb-6 pt-4 border-t border-slate-100 flex-shrink-0 space-y-4">
                            <label className="flex items-start gap-3 cursor-pointer group">
                                <input
                                    type="checkbox"
                                    checked={consentChecked}
                                    onChange={e => setConsentChecked(e.target.checked)}
                                    className="mt-0.5 w-4 h-4 rounded border-slate-300 accent-indigo-600 cursor-pointer flex-shrink-0"
                                />
                                <span className="text-sm text-slate-700 leading-relaxed group-hover:text-slate-900 transition-colors">
                                    {recordingOff
                                        ? 'I have read the above. I agree that my answers are stored and visible to other demo visitors until the daily reset.'
                                        : 'I have read and understood the above terms. I consent to proctoring, camera snapshots, and data collection as described, and agree to conduct this interview with integrity.'}
                                </span>
                            </label>

                            {/* Camera status feedback */}
                            {cameraStatus === 'requesting' && (
                                <div className="flex items-center gap-2.5 bg-indigo-50 border border-indigo-200 rounded-xl px-3.5 py-2.5">
                                    <div className="w-3.5 h-3.5 rounded-full border-2 border-indigo-400 border-t-transparent animate-spin flex-shrink-0" />
                                    <p className="text-sm text-indigo-700 font-medium">Requesting camera access — please allow when prompted…</p>
                                </div>
                            )}
                            {cameraStatus === 'granted' && (
                                <div className="flex items-center gap-2.5 bg-emerald-50 border border-emerald-200 rounded-xl px-3.5 py-2.5">
                                    <svg viewBox="0 0 16 16" fill="currentColor" className="w-4 h-4 text-emerald-500 flex-shrink-0"><path fillRule="evenodd" d="M12.416 3.376a.75.75 0 0 1 .208 1.04l-5 7.5a.75.75 0 0 1-1.154.114l-3-3a.75.75 0 0 1 1.06-1.06l2.353 2.353 4.493-6.74a.75.75 0 0 1 1.04-.207Z" clipRule="evenodd"/></svg>
                                    <p className="text-sm text-emerald-700 font-medium">Camera access granted. Starting your interview…</p>
                                </div>
                            )}
                            {cameraStatus === 'denied' && (
                                <div className="flex items-center gap-2.5 bg-amber-50 border border-amber-200 rounded-xl px-3.5 py-2.5">
                                    <svg viewBox="0 0 16 16" fill="currentColor" className="w-4 h-4 text-amber-500 flex-shrink-0"><path fillRule="evenodd" d="M6.701 2.25c.577-1 2.02-1 2.598 0l5.196 9a1.5 1.5 0 0 1-1.299 2.25H2.804a1.5 1.5 0 0 1-1.3-2.25l5.197-9ZM8 4a.75.75 0 0 1 .75.75v3a.75.75 0 1 1-1.5 0v-3A.75.75 0 0 1 8 4Zm0 8a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z" clipRule="evenodd"/></svg>
                                    <p className="text-sm text-amber-700 font-medium">Camera access denied. Proctoring snapshots will not be captured — proceeding anyway.</p>
                                </div>
                            )}

                            <div className="flex gap-2">
                                <button
                                    type="button"
                                    onClick={() => { cameraRequest.current += 1; setShowStartConfirm(false); setConsentChecked(false); setCameraStatus('idle'); }}
                                    disabled={starting}
                                    className="flex-1 h-10 rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50 transition-colors disabled:opacity-50"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    onClick={handleAcceptAndStart}
                                    disabled={!demoKnown || !consentChecked || cameraStatus === 'requesting' || starting}
                                    className="flex-1 h-10 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-sm font-semibold text-white shadow-[0_2px_8px_rgba(99,102,241,0.35)] disabled:opacity-50 disabled:cursor-not-allowed transition-all hover:from-indigo-500 hover:to-violet-500"
                                >
                                    {cameraStatus === 'requesting' ? 'Requesting camera…' : starting ? 'Starting…' : 'I Accept — Start Interview'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
