import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { CandidateLayout } from '../../components/candidate/CandidateLayout';
import CandidateInterviewProgressTab from '../../components/candidate/CandidateInterviewProgressTab';
import apiClient from '../../api/apiClient';
import useCountdown from '../../hooks/useCountdown';
import { formatISTDateTime } from '../../utils/dateUtils';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowLeft, faVideo, faMicrophone, faPlay, faFileLines, faCalendarDays, faClock, faCheckCircle } from '@fortawesome/free-solid-svg-icons';
import { Briefcase } from 'lucide-react';
import PageHeader from '../../components/common/PageHeader';
import LoadError from '../../components/common/LoadError';

function safeJSON(val, fb = null) {
    if (!val) return fb;
    try { return JSON.parse(val); } catch { return fb; }
}

function VideoRoomCard({ appId, jobTitle }) {
    const [room, setRoom]     = useState(null);
    const [loading, setLoading] = useState(true);
    const { text: cd, now, soon } = useCountdown(room?.scheduledAt);
    const notified = useRef(false);

    useEffect(() => {
        apiClient.get(`/video-rooms/my-room/${appId}`)
            .then(r => setRoom(r.data)).catch(() => setRoom(null)).finally(() => setLoading(false));
    }, [appId]);

    useEffect(() => {
        if (!room?.scheduledAt || notified.current) return;
        const ms = new Date(room.scheduledAt) - Date.now();
        if (ms <= 0 || ms > 4 * 3600000) return;
        if (window.Notification?.permission === 'default') Notification.requestPermission().catch(() => {});
        const t1 = ms - 300000 > 0 ? setTimeout(() => {
            if (window.Notification?.permission === 'granted') new Notification('Interview in 5 minutes', { body: room.title || jobTitle, icon: '/favicon-32.png' });
        }, ms - 300000) : null;
        const t2 = setTimeout(() => {
            notified.current = true;
            if (window.Notification?.permission === 'granted') new Notification('Interview Starting Now!', { body: `Join: ${room.title || jobTitle}`, icon: '/favicon-32.png' });
        }, ms);
        return () => { clearTimeout(t1); clearTimeout(t2); };
    }, [room, jobTitle]);

    if (loading) return <p className="text-sm text-slate-400">Checking for scheduled interview...</p>;
    if (!room)   return <p className="text-sm text-slate-400">No video interview scheduled yet. Check back later.</p>;

    const isPast  = room.scheduledAt && new Date(room.scheduledAt) < new Date();
    const canJoin = !room.scheduledAt || isPast || soon;
    const isLive  = room.status === 'active';
    const isCompleted = room.status === 'completed' || room.status === 'ended';

    if (isCompleted) {
        return (
            <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 flex items-center justify-between">
                <div className="flex items-center gap-2">
                    <FontAwesomeIcon icon={faCheckCircle} className="text-emerald-600" />
                    <span className="font-bold text-emerald-950 text-sm">{room.title || 'Video Interview'}</span>
                </div>
                <span className="text-xs font-bold text-emerald-700 bg-emerald-100 px-2.5 py-0.5 rounded-full border border-emerald-200">
                    ✓ Completed
                </span>
            </div>
        );
    }

    return (
        <div className="bg-blue-50 border-2 border-blue-300 rounded-xl p-4">
            <div className="flex items-center gap-2 mb-2">
                <FontAwesomeIcon icon={faVideo} className="text-blue-600" />
                <span className="font-bold text-blue-900 text-sm">{room.title || 'Video Interview'}</span>
                <span className={`ml-auto text-[0.65rem] font-bold px-2.5 py-0.5 rounded-full ${isLive ? 'bg-emerald-100 text-emerald-700' : 'bg-blue-100 text-blue-700'}`}>
                    {isLive ? 'Live Now' : 'Scheduled'}
                </span>
            </div>
            {room.scheduledAt && (
                <div className="flex items-center gap-1.5 text-xs text-blue-700 mb-2">
                    <FontAwesomeIcon icon={faCalendarDays} className="text-[10px]" />
                    {formatISTDateTime(room.scheduledAt, { weekday: 'long', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                </div>
            )}
            {cd && !now && !isPast && (
                <div className="inline-flex items-center gap-1.5 text-xs bg-white border border-blue-200 px-3 py-1.5 rounded-lg text-slate-600 mb-3">
                    <FontAwesomeIcon icon={faClock} className="text-blue-500 text-[10px]" />
                    Starts in <strong className="text-blue-600 ml-1">{cd}</strong>
                </div>
            )}
            {(now || isPast || isLive) && (
                <div className="text-xs text-emerald-700 font-semibold mb-3 flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                    Interview is ready — join now!
                </div>
            )}
            <a
                href={room.guestLink}
                target="_blank"
                rel="noreferrer"
                style={{ pointerEvents: canJoin ? 'auto' : 'none' }}
                className={`inline-flex items-center gap-2 px-5 py-2.5 rounded-xl font-semibold text-sm text-white transition-all ${
                    canJoin
                        ? 'bg-blue-600 hover:bg-blue-700 shadow-sm'
                        : 'bg-blue-300 cursor-not-allowed'
                }`}
            >
                <FontAwesomeIcon icon={faVideo} className="text-xs" />
                {canJoin ? 'Join Interview' : 'Opens 30 min before scheduled time'}
            </a>
        </div>
    );
}

function Section({ title, children }) {
    return (
        <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
            <div className="text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider mb-4">{title}</div>
            {children}
        </div>
    );
}

export default function CandidateApplicationDetailPage() {
    const { id }   = useParams();
    const navigate = useNavigate();
    const [app,     setApp]     = useState(null);
    const [loading, setLoading] = useState(true);
    const [error,   setError]   = useState(null);

    const fetchAppData = () => {
        apiClient.get(`/applications/my/${id}`)
            .then(res  => { setApp(res.data); setError(null); })
            .catch(err => setError(err.response?.data?.error || 'Failed to load application details'))
            .finally(() => setLoading(false));
    };

    useEffect(() => {
        fetchAppData();
    }, [id]);

    if (loading) return <CandidateLayout><div className="flex items-center justify-center h-60 text-slate-400 text-sm font-semibold">Loading application details...</div></CandidateLayout>;
    if (error)   return (
        <CandidateLayout>
            <LoadError message={error} />
            <button onClick={() => navigate('/candidate/applications')} className="mt-4 h-9 px-4 bg-white border border-slate-200 rounded-xl text-sm font-semibold text-slate-700 cursor-pointer">Back to Applications</button>
        </CandidateLayout>
    );
    if (!app)    return null;

    const job            = app.job || {};
    const requiredSkills  = safeJSON(job.requiredSkills, []);
    const preferredSkills = safeJSON(job.preferredSkills, []);
    const isVideoStage    = ['real_interview', 'management_round'].includes(app.pipelineStage);
    const isAiCompleted   = app.interviewAssignment?.status === 'COMPLETED' || app.interviewAssignment?.interview?.status === 'COMPLETED';
    const isInterviewStage = ['ai_round', 'chat_round', 'video_round'].includes(app.pipelineStage) && !isAiCompleted;

    return (
        <CandidateLayout>
            <div className="max-w-7xl mx-auto space-y-4">
                <PageHeader
                    icon={Briefcase}
                    eyebrow="Application Details"
                    title={job.title || 'Unknown Role'}
                    subtitle={[job.company?.name || job.createdBy?.companyName, job.location, job.jobType?.replace('_', ' '), job.workMode].filter(Boolean).join(' · ')}
                    backButton={
                        <button
                            onClick={() => navigate('/candidate/applications')}
                            className="flex items-center gap-2 h-9 px-4 bg-white border border-slate-200 hover:border-slate-300 text-slate-700 font-semibold rounded-xl text-sm transition-colors shadow-sm"
                        >
                            <FontAwesomeIcon icon={faArrowLeft} className="text-xs" />
                            Back to Applications
                        </button>
                    }
                    actions={
                        (job.salaryMin || job.salaryMax) && (
                            <span className="text-sm font-semibold text-slate-700 bg-slate-50 border border-slate-200 px-3 py-1.5 rounded-xl">
                                {job.salaryMin && job.salaryMax
                                    ? `₹${job.salaryMin}–${job.salaryMax} LPA`
                                    : job.salaryMin ? `From ₹${job.salaryMin} LPA` : `Up to ₹${job.salaryMax} LPA`}
                            </span>
                        )
                    }
                />

                {/* Main 2-Column Grid Layout — Matching exact ratio of company user side */}
                <div className="grid grid-cols-1 lg:grid-cols-[1fr_380px] xl:grid-cols-[1fr_420px] gap-6 items-start">
                    
                    {/* LEFT COLUMN: Candidate Application Details & Job Info */}
                    <div className="space-y-4">

                        {/* Video interview room */}
                        {isVideoStage && (
                            <Section title="Your Upcoming Interview">
                                <VideoRoomCard appId={id} jobTitle={job.title || ''} />
                            </Section>
                        )}

                        {/* AI Assessment Interview task */}
                        {isInterviewStage && (
                            <Section title="AI Assessment Task">
                                <p className="text-sm text-slate-600 mb-3 leading-relaxed">
                                    You have an <strong>AI round</strong> assigned. Complete all its parts to proceed.
                                </p>
                                <button
                                    onClick={() => navigate(`/candidate/interview-invite/${id}`)}
                                    className="flex items-center gap-2 h-10 px-5 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl text-sm transition-all shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5 cursor-pointer"
                                >
                                    <FontAwesomeIcon icon={app.interviewAssignment?.interviewId ? faPlay : faMicrophone} className="text-xs" />
                                    {app.interviewAssignment?.interviewId ? 'Continue Assessment' : 'Start Assessment'}
                                </button>
                            </Section>
                        )}

                        {/* AI Assessment Completed Notice */}
                        {isAiCompleted && (
                            <Section title="AI Assessment">
                                <div className="flex items-center justify-between gap-3 bg-emerald-50 border border-emerald-200 p-3.5 rounded-xl text-xs">
                                    <div className="flex items-center gap-2.5">
                                        <div className="w-7 h-7 rounded-lg bg-emerald-600 text-white flex items-center justify-center text-xs font-bold shrink-0">
                                            ✓
                                        </div>
                                        <div>
                                            <span className="font-bold text-emerald-950 block">AI Evaluation Completed</span>
                                            <span className="text-slate-500 font-medium">Your assessment has been submitted and evaluated.</span>
                                        </div>
                                    </div>
                                    <span className="font-bold text-emerald-800 bg-emerald-100/80 px-2.5 py-1 rounded-full border border-emerald-200 shrink-0">
                                        Completed
                                    </span>
                                </div>
                            </Section>
                        )}

                        {/* Job description */}
                        {job.description && (
                            <Section title="Job Description">
                                <div className="text-sm text-slate-600 leading-relaxed whitespace-pre-wrap">{job.description}</div>
                            </Section>
                        )}

                        {/* Skills */}
                        {(requiredSkills.length > 0 || preferredSkills.length > 0) && (
                            <Section title="Skills & Competencies">
                                {requiredSkills.length > 0 && (
                                    <div className="mb-3">
                                        <div className="text-[0.7rem] font-bold text-slate-400 uppercase tracking-wider mb-2">Required</div>
                                        <div className="flex flex-wrap gap-2">
                                            {requiredSkills.map(s => (
                                                <span key={s} className="text-xs font-semibold px-3 py-1.5 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700">{s}</span>
                                            ))}
                                        </div>
                                    </div>
                                )}
                                {preferredSkills.length > 0 && (
                                    <div>
                                        <div className="text-[0.7rem] font-bold text-slate-400 uppercase tracking-wider mb-2">Preferred</div>
                                        <div className="flex flex-wrap gap-2">
                                            {preferredSkills.map(s => (
                                                <span key={s} className="text-xs font-semibold px-3 py-1.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700">{s}</span>
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </Section>
                        )}

                        {/* Application details */}
                        <Section title="Your Application Details">
                            <div className="grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-4">
                                {[
                                    ['Experience',   app.totalExperience ? `${app.totalExperience} yrs` : null],
                                    ['Current CTC',  app.currentCTC ? `${app.currentCTC} LPA` : null],
                                    ['Expected CTC', app.expectedCTC ? `${app.expectedCTC} LPA` : null],
                                    ['Notice Period', app.noticePeriod],
                                    ['Work Auth',    app.workAuthorization],
                                ].filter(([, v]) => v).map(([label, value]) => (
                                    <div key={label} className="bg-slate-50 rounded-xl px-3 py-2.5 border border-slate-100">
                                        <div className="text-[0.65rem] font-semibold text-slate-400 uppercase tracking-wider mb-1">{label}</div>
                                        <div className="text-sm font-semibold text-slate-800">{value}</div>
                                    </div>
                                ))}
                            </div>
                            {app.resumeUrl && (
                                <div className="mt-4">
                                    <a
                                        href={app.resumeUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="inline-flex items-center gap-2 text-xs font-semibold text-indigo-600 bg-indigo-50 hover:bg-indigo-100 px-3 py-2 rounded-xl transition-colors"
                                    >
                                        <FontAwesomeIcon icon={faFileLines} className="text-[10px]" />
                                        View Submitted Resume
                                    </a>
                                </div>
                            )}
                        </Section>
                    </div>

                    {/* RIGHT COLUMN: Interview Rounds & Progress Data Tab (Exact company sidebar width & ratio) */}
                    <div className="w-full space-y-4">
                        <CandidateInterviewProgressTab
                            application={app}
                            onUpdate={fetchAppData}
                        />
                    </div>

                </div>
            </div>
        </CandidateLayout>
    );
}
