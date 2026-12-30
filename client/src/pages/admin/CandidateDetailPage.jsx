import { useState, useEffect, useRef, useMemo } from 'react';
import { useParams, useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import { AdminLayout } from './AdminDashboardPage';
import PdfViewer from '../../components/PdfViewer';
import InterviewReportModal from '../../components/ats/InterviewReportModal';
import CandidateChatBox from '../../components/ats/CandidateChatBox';
import AdminCandidateNotesBox from '../../components/ats/AdminCandidateNotesBox';
import CompanyInterviewSchedulerBox from '../../components/company/CompanyInterviewSchedulerBox';
import { useRecordingOff } from '../../hooks/useDemoConfig';
import { formatLabel } from '../../utils/formatLabel';
import { visibleStageKeysOf } from '../../components/ats/pipelineStages';
import { useToast } from '../../hooks/useToast';
import { MAX_UPLOAD_LABEL, fileTooLargeMessage } from '../../utils/uploadLimits';
import LoadError from '../../components/common/LoadError';
import apiClient from '../../api/apiClient';
import useAuthedFileUrl from '../../hooks/useAuthedFileUrl';
import { getClientFeedback } from '../../api/apiClient';
import { aiRoundStateOf } from '../../components/ats/aiRoundState';
import { startPolling } from '../../utils/polling';
import { formatISTDate, formatISTDateTime, istToUTC, toISTDateTimeLocalInput } from '../../utils/dateUtils';
import { Section, ATSFirstRoundScoresSection, RecruiterReadSection, ScoreAuditSection } from '../../components/ats/AtsAssessment';
import ShortReason from '../../components/ats/ShortReason';
import HeadlineScore from '../../components/ats/HeadlineScore';
import { parseStoredJSON, asArray, asObject, buildATSReviewDisplay, atsTabBadge } from '../../components/ats/atsDisplay';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowLeft, faCheck, faXmark, faPause, faClipboard, faDownload, faFileLines, faVideo, faEnvelope, faPhone } from '@fortawesome/free-solid-svg-icons';
import { rescoreApplication } from '../../utils/rescore';
import ReviewDecisionPanel from '../../components/ats/ReviewDecisionPanel';
import { useApplicationChanges } from '../../utils/applicationSync';
import { canActOnPipeline, decisionNotice } from '../../utils/applicationDecision';
import { usePermissions } from '../../hooks/usePermissions';
import { reportScore } from '../../utils/interviewScore';
import { isNotAssessed, videoRoundSummary } from '../../components/ats/reportScores';
import { ChevronUp, User, Sparkles, Bot, GitBranch, Building2, IndianRupee, Layers, Lock } from 'lucide-react';

// Button utilities
const btnBase = 'inline-flex items-center justify-center gap-1.5 font-semibold rounded-xl transition-all cursor-pointer disabled:opacity-60';
const btnPrimary = `${btnBase} h-8 px-3.5 text-xs bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white shadow-[0_2px_6px_rgba(99,102,241,0.3)] hover:-translate-y-0.5`;
const btnSecondary = `${btnBase} h-8 px-3.5 text-xs bg-white border border-slate-200 hover:border-slate-300 text-slate-700`;
const btnSuccess = `${btnBase} h-8 px-3.5 text-xs bg-emerald-500 hover:bg-emerald-400 text-white`;
const btnDanger = `${btnBase} h-8 px-3.5 text-xs bg-red-50 border border-red-200 hover:bg-red-100 text-red-700`;
const btnLg = 'h-10 px-5 text-sm';

const skillTag = 'inline-block px-2 py-0.5 rounded-full text-[0.72rem] font-semibold bg-slate-100 text-slate-600 border border-slate-200';
const skillTagMatched = 'inline-block px-2 py-0.5 rounded-full text-[0.72rem] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200';
const skillTagMissing = 'inline-block px-2 py-0.5 rounded-full text-[0.72rem] font-semibold bg-red-50 text-red-700 border border-red-200';

const inputCls = 'w-full h-10 px-3.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400';
const textareaCls = 'w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400 resize-vertical';
const labelCls = 'block text-[0.8rem] font-semibold text-slate-600 mb-1.5';
const stageAliases = { applied: 'shortlist', ats_review: 'shortlist', mcq_round: 'ai_round', chat_round: 'ai_round', video_round: 'ai_round', chat_review: 'ai_review', video_review: 'ai_review' };
const stageOverrides = {
    ai_round: { key: 'ai_round', label: 'AI Round', description: 'One AI assessment with the parts chosen for the job', skippable: true, statusLabel: 'AI Round' },
    ai_review: { key: 'ai_review', label: 'AI Review', description: 'Review the combined AI round report', skippable: true, statusLabel: 'AI Review' }
};
const normalizePipelineStages = (stages = []) => {
    const byKey = new Map();
    for (const stage of stages) {
        const key = stageAliases[stage.key] || stage.key;
        const normalized = stageOverrides[key] || { ...stage, key };
        if (!byKey.has(key)) byKey.set(key, normalized);
    }
    return [...byKey.values()];
};

// A recruiter may not read the stage list, so the job's own stage keys are named here instead.
const stagesFor = (available, keys) => (available.length
    ? available.filter(s => keys.includes(s.key))
    : keys.map(key => stageOverrides[key] || { key, label: formatLabel(key) }));

const toApiDateTime = (value) => {
    if (!value) return '';
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
};

const TABS = [
    { id: 'profile', label: 'Candidate Profile', icon: User, description: 'Work history, skills, education, and job application' },
    { id: 'ats_screening', label: 'ATS & Screening', icon: Sparkles, description: 'ATS score, rubric match, and recruiter voice screening' },
    { id: 'ai_interview', label: 'AI Interview', icon: Bot, description: 'AI assessment report, questions, attempts, and routing' },
    { id: 'pipeline_actions', label: 'Pipeline & Reviews', icon: GitBranch, description: 'Stage actions, reviewer feedback, and scheduling' },
    { id: 'client_rounds', label: 'Client Tracker', icon: Building2, description: 'Client submission, company rounds, and feedback' },
    { id: 'offer_notes', label: 'Offer & Notes', icon: IndianRupee, description: 'Team notes, bill rate (C2H), PO, and follow-up log' },
    { id: 'all', label: 'All Details', icon: Layers, description: 'Comprehensive view of all application details' }
];

const getTabForPipelineStage = (stageKey) => {
    const key = stageAliases[stageKey] || stageKey;
    switch (key) {
        case 'applied':
        case 'shortlist':
        case 'ats_review':
            return 'ats_screening';
        case 'ai_round':
        case 'ai_review':
        case 'chat_round':
        case 'video_round':
        case 'chat_review':
        case 'video_review':
            return 'ai_interview';
        case 'tech_team_review':
        case 'recruiter_screen':
        case 'manager_approval':
        case 'bdm_submission':
        case 'client_review':
        case 'pm_approval':
        case 'real_interview':
        case 'management_round':
        case 'document_check':
            return 'pipeline_actions';
        case 'client_submission':
        case 'company_round':
            return 'client_rounds';
        case 'closing':
        case 'offer':
        case 'hired':
            return 'offer_notes';
        default:
            return 'pipeline_actions';
    }
};

export default function CandidateDetailPage() {
    const { id } = useParams();
    const navigate = useNavigate();
    const { hasPermission } = usePermissions();
    const location = useLocation();
    const [searchParams, setSearchParams] = useSearchParams();
    const paramTab = searchParams.get('tab');
    const [activeTab, setActiveTab] = useState(() => {
        if (paramTab && TABS.some(t => t.id === paramTab)) return paramTab;
        if (location.state?.reviewFocus) {
            return ['ai_round', 'ai_review', 'chat_round', 'video_round', 'chat_review', 'video_review'].includes(location.state?.reviewStage)
                ? 'ai_interview'
                : 'pipeline_actions';
        }
        return 'profile';
    });

    useEffect(() => {
        if (paramTab && TABS.some(t => t.id === paramTab)) {
            setActiveTab(paramTab);
        }
    }, [paramTab]);

    const { toast } = useToast();
    const [app, setApp] = useState(null);
    const [loading, setLoading] = useState(true);
    // Recruiter-supplied cohort for adverse-impact monitoring (never inferred).
    const [cohortDraft, setCohortDraft] = useState('');
    const [cohortSaving, setCohortSaving] = useState(false);
    const [error, setError] = useState(null);
    const [assigning, setAssigning] = useState(false);
    const [reassigningInterview, setReassigningInterview] = useState(false);
    const [resendingEmail, setResendingEmail] = useState(false);
    const [showReassignModal, setShowReassignModal] = useState(false);
    const [reassignReason, setReassignReason] = useState('');
    const [showAssignModal, setShowAssignModal] = useState(false);
    // The one decision window shared with My Reviews: { decision } when open.
    const [decisionPanel, setDecisionPanel] = useState(null);
const getStoredAdminUser = () => {
    try {
        const raw = localStorage.getItem('user') || localStorage.getItem('adminUser');
        if (raw) return JSON.parse(raw);
        const token = localStorage.getItem('token');
        if (token) {
            const parts = token.split('.');
            if (parts[1]) {
                const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
                return JSON.parse(decodeURIComponent(atob(b64).split('').map(c => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join('')));
            }
        }
    } catch {
        return null;
    }
    return null;
};

    const [showActivityModal, setShowActivityModal] = useState(false);
    const [showResumeModal, setShowResumeModal] = useState(false);
    const [showSelfieModal, setShowSelfieModal] = useState(false);
    const [assignForm, setAssignForm] = useState({ questionCount: 10, completeBy: '' });
    const recordingOff = useRecordingOff();
    const videoQuestionCount = recordingOff ? 0 : assignForm.videoQuestionCount ?? 5;
    const [availableStages, setAvailableStages] = useState([]);
    const [staffUsers, setStaffUsers] = useState([]);
    const [adminUser, setAdminUser] = useState(getStoredAdminUser);
    const [showReportModal, setShowReportModal] = useState(false);
    const [archivedReportAssignment, setArchivedReportAssignment] = useState(null);
    const [aiInterviewTab, setAiInterviewTab] = useState('report');
    const [inlineReportLoading, setInlineReportLoading] = useState(false);
    const [inlineReportError, setInlineReportError] = useState('');
    const [downloadingAiReport, setDownloadingAiReport] = useState(false);
    const [voiceCalling, setVoiceCalling] = useState(false);

    const [advancing, setAdvancing] = useState(false);
    // A re-score is a real model call (10-25s). The button has to say so, and the
    // result has to be announced — a re-score that lands on the same number is
    // otherwise indistinguishable from a click that did nothing.
    const [rescoring, setRescoring] = useState(false);
    const [managedById, setManagedById] = useState('');
    const [reviewerForm, setReviewerForm] = useState({ stage: '', reviewerId: '' });
    const [meetingLink, setMeetingLink] = useState('');
    const [uploadingDoc, setUploadingDoc] = useState(false);
    const [creatingRoom, setCreatingRoom] = useState(false);
    const [videoRoomLinks, setVideoRoomLinks] = useState(null);
    const [roomDate, setRoomDate] = useState('');
    const [roomStartTime, setRoomStartTime] = useState('10:00');
    const [roomEndTime, setRoomEndTime] = useState('11:00');

    const [offerBillRate, setOfferBillRate] = useState('');
    const [offerSaving, setOfferSaving] = useState(false);
    const [poForm, setPoForm] = useState({ purchaseOrderNo: '', dateOfJoining: '' });
    const [poSaving, setPoSaving] = useState(false);
    const [emailSending, setEmailSending] = useState(false);
    const [showSelectionEmailConfirm, setShowSelectionEmailConfirm] = useState(false);
    const [applicantEmailDecision, setApplicantEmailDecision] = useState(null);

    const [followUpForm, setFollowUpForm] = useState({ note: '', nextFollowUpDate: '' });
    const [followUpSaving, setFollowUpSaving] = useState(false);

    const [clientFeedback, setClientFeedback] = useState(null);
    const [copiedLink, setCopiedLink] = useState(false);
    const [sentToClientBanner, setSentToClientBanner] = useState(false);
    const closingSectionRef = useRef(null);

    // Called unconditionally (before this component's own early returns below) —
    // see hooks/useAuthedFileUrl.js. `app` is null on first render; the hook
    // handles a null url fine, so this is safe before `app` has loaded.
    const { url: resolvedResumeUrl } = useAuthedFileUrl(
        app?.resumeViewerUrl || app?.candidate?.resumeViewerUrl || app?.resumeUrl || app?.candidate?.resumeUrl || null
    );

    // Floating compact header and scroll to top button visible on scroll down
    const [showStickyHeader, setShowStickyHeader] = useState(false);
    const [showScrollTop, setShowScrollTop] = useState(false);
    const headerSentinelRef = useRef(null);

    useEffect(() => {
        const checkScroll = () => {
            const scrollY = window.scrollY || document.documentElement.scrollTop || 0;
            setShowScrollTop(scrollY > 300);

            if (headerSentinelRef.current) {
                const rect = headerSentinelRef.current.getBoundingClientRect();
                // Topbar is 64px high. When the pipeline stepper scrolls above it, show compact bar.
                setShowStickyHeader(rect.top <= 75);
            } else {
                setShowStickyHeader(scrollY > 220);
            }
        };

        window.addEventListener('scroll', checkScroll, { passive: true });
        checkScroll();
        return () => window.removeEventListener('scroll', checkScroll);
    }, []);

    const pipelineStagesInfo = useMemo(() => {
        if (!app) return { stages: [], currentIndex: -1, currentStageKey: '' };
        const pConfig = parseStoredJSON(app.job?.pipelineConfig, { stages: [] });
        const enabledKeys = asArray(pConfig?.stages).map(s => stageAliases[s] || s).filter((s, idx, arr) => arr.indexOf(s) === idx);
        const currentStageKey = stageAliases[app.pipelineStage] || app.pipelineStage;
        const stages = stagesFor(availableStages, visibleStageKeysOf(enabledKeys, currentStageKey));
        const currentIndex = stages.findIndex(s => s.key === currentStageKey);
        return { stages, currentIndex, currentStageKey };
    }, [app, availableStages]);

    // `silent` re-reads without the page spinner: a decision taken in My Reviews (or another tab) refreshes this page in place.
    const fetchDetail = (silent = false) => {
        if (!silent) { setLoading(true); setError(null); }
        apiClient.get(`/applications/${id}`)
            .then(res => setApp(res.data))
            .catch(err => {
                const msg = err.response?.data?.error || err.message || 'Failed to load application';
                setError(`${err.response?.status || ''} ${msg}`.trim());
            })
            .finally(() => setLoading(false));
    };

    useApplicationChanges(() => fetchDetail(true), { applicationId: id });

    useEffect(() => {
        fetchDetail();
        // These two answer 403 for a recruiter, so they are not asked for.
        if (JSON.parse(localStorage.getItem('user') || '{}').role !== 'recruiter') {
            apiClient.get('/jobs/pipeline-stages').then(res => setAvailableStages(normalizePipelineStages(res.data.stages || []))).catch(() => {});
            apiClient.get('/users?role=staff').then(res => setStaffUsers(res.data || [])).catch(() => {});
        }
        apiClient.get('/user').then(res => setAdminUser(res.data)).catch(console.error);
        getClientFeedback(id).then(res => setClientFeedback(res.data)).catch(() => {});
    }, [id]);

    useEffect(() => {
        if (!app?.job?.interviewSettings) return;
        const settings = parseStoredJSON(app.job.interviewSettings, {});
        setAssignForm(f => ({
            ...f,
            questionCount: Math.max(0, parseInt(settings.chatQuestions ?? 10, 10) || 0),
            videoQuestionCount: settings.videoQuestions == null ? undefined : Math.max(0, parseInt(settings.videoQuestions, 10) || 0)
        }));
    }, [app?.job?.interviewSettings]);

    useEffect(() => {
        const interviewId = app?.interviewAssignment?.interview?.id;
        const canAccess = app?.interviewAssignment?.canAccessAiReport;
        if (app?.pipelineStage !== 'ai_review' || !interviewId || !canAccess || app.interviewAssignment.interview.aiReport) return;

        let active = true;
        setInlineReportLoading(true);
        setInlineReportError('');
        apiClient.get(`/report/${interviewId}`)
            .then(res => {
                if (!active) return;
                setApp(current => {
                    if (!current?.interviewAssignment?.interview) return current;
                    return {
                        ...current,
                        interviewAssignment: {
                            ...current.interviewAssignment,
                            interview: {
                                ...current.interviewAssignment.interview,
                                aiReport: JSON.stringify(res.data.report),
                                chatTranscript: JSON.stringify(res.data.interview.chatTranscript || []),
                                videoRounds: JSON.stringify(res.data.interview.videoRounds || [])
                            }
                        }
                    };
                });
            })
            .catch(err => {
                if (active) setInlineReportError(err.response?.data?.error || 'Failed to generate the AI interview report.');
            })
            .finally(() => {
                if (active) setInlineReportLoading(false);
            });

        return () => { active = false; };
    }, [
        app?.pipelineStage,
        app?.interviewAssignment?.canAccessAiReport,
        app?.interviewAssignment?.interview?.id,
        app?.interviewAssignment?.interview?.aiReport
    ]);

    useEffect(() => {
        if (sentToClientBanner) {
            const t = setTimeout(() => setSentToClientBanner(false), 4000);
            return () => clearTimeout(t);
        }
    }, [sentToClientBanner]);

    useEffect(() => {
        const currentStatus = app?.voiceScreenings?.[0]?.status;
        const savedAnswers = asArray(parseStoredJSON(app?.questionnaireAnswers, []));
        const waitingForStaffAts = app?.submissionSource === 'staff_submission'
            && app?.atsScore == null
            && !app?.atsFailureReason // a failed job is settled: nothing left to wait for
            && savedAnswers.some((answer) => Boolean(String(answer?.answer || '').trim()));
        if (!['APPROVED', 'QUEUED', 'INITIATED', 'RINGING', 'IN_PROGRESS'].includes(currentStatus) && !waitingForStaffAts) return undefined;
        let left = false;
        const stop = startPolling(async () => {
            const { data } = await apiClient.get(`/applications/${id}`);
            if (!left) setApp(data);
        }, 5000);
        return () => { left = true; stop(); };
    }, [id, app?.voiceScreenings?.[0]?.status, app?.atsScore, app?.atsFailureReason, app?.questionnaireAnswers, app?.submissionSource]);

    const handleStatusChange = async (status) => {
        try {
            await apiClient.patch(`/applications/${id}/status`, { status });
            fetchDetail();
        } catch (err) { toast(err.response?.data?.error || 'Failed to update status', 'error', 6000); }
    };

    useEffect(() => { setCohortDraft(app?.cohort || ''); }, [app?.cohort]);

    useEffect(() => {
        if (!app) return;
        const sent = Boolean(
            app.clientSubmission ||
            app.dateSentToClient ||
            ['client_submission', 'real_interview', 'management_round', 'company_round', 'client_review', 'offer', 'hired', 'closing'].includes(app.pipelineStage) ||
            (app.companyRounds && parseStoredJSON(app.companyRounds, []).length > 0) ||
            (app.companySelectionStatus && app.companySelectionStatus !== 'pending')
        );
        if (!sent && activeTab === 'client_rounds') {
            setActiveTab('pipeline_actions');
            setSearchParams(prev => {
                const next = new URLSearchParams(prev);
                next.set('tab', 'pipeline_actions');
                return next;
            }, { replace: true });
        }
    }, [app, activeTab, setSearchParams]);

    const handleCohortSave = async () => {
        if ((app?.cohort || '') === cohortDraft.trim()) return;
        setCohortSaving(true);
        try {
            const { data } = await apiClient.patch(`/screening/applications/${id}/cohort`, { cohort: cohortDraft });
            setApp((current) => (current ? { ...current, cohort: data.cohort } : current));
        } catch (err) { toast(err.response?.data?.error || 'Failed to save cohort', 'error', 6000); }
        finally { setCohortSaving(false); }
    };


    const handleApproveVoiceScreening = async () => {
        setVoiceCalling(true);
        try {
            const res = await apiClient.post(`/applications/${id}/voice-screening/approve-and-call`);
            toast(res.data.message || 'AI screening call queued.', 'success', 7000);
            fetchDetail();
        } catch (err) {
            toast(err.response?.data?.error || 'Failed to start the AI screening call.', 'error', 7000);
        } finally {
            setVoiceCalling(false);
        }
    };

    const handleAssignInterview = async (sendApplicantEmail) => {
        setAssigning(true);
        try {
            const payload = {
                ...assignForm,
                videoQuestionCount,
                completeBy: toApiDateTime(assignForm.completeBy)
            };
            if (typeof sendApplicantEmail === 'boolean') payload.sendApplicantEmail = sendApplicantEmail;

            const res = await apiClient.post(`/applications/${id}/assign-interview`, payload);
            toast(`Interview assigned. Link: ${res.data.interviewLink}${res.data.applicantEmailSent === false ? ' Email was not sent to applicant.' : ''}`, 'success', 7000);
            if (res.data.notice) toast(res.data.notice, 'warn', 8000);
            setShowAssignModal(false);
            setApplicantEmailDecision(null);
            fetchDetail();
        } catch (err) {
            if (err.response?.status === 409 && err.response?.data?.requiresApplicantEmailDecision) {
                setApplicantEmailDecision({
                    type: 'assign',
                    title: 'Send interview link email?',
                    message: err.response.data.message || 'Email testing mode is enabled. Do you want to send the interview link email to the applicant?'
                });
            } else {
                toast(err.response?.data?.error || 'Failed to assign interview', 'error', 6000);
            }
        } finally {
            setAssigning(false);
        }
    };

    const handleReassignInterview = async (sendApplicantEmail) => {
        const reason = reassignReason.trim();
        if (!reason) {
            toast('Enter the genuine reason before granting a second chance.', 'warn', 5000);
            return;
        }

        const deadline = new Date(Date.now() + (24 * 60 * 60 * 1000));
        setReassigningInterview(true);
        try {
            const payload = {
                reason,
                completeBy: deadline.toISOString()
            };
            if (typeof sendApplicantEmail === 'boolean') payload.sendApplicantEmail = sendApplicantEmail;

            const res = await apiClient.post(`/applications/${id}/reassign-interview`, payload);
            toast(`Second interview attempt granted. New link: ${res.data.interviewLink}${res.data.applicantEmailSent === false ? ' Email was not sent to applicant.' : ''}`, 'success', 8000);
            if (res.data.notice) toast(res.data.notice, 'warn', 8000);
            setShowReassignModal(false);
            setApplicantEmailDecision(null);
            setReassignReason('');
            fetchDetail();
        } catch (err) {
            if (err.response?.status === 409 && err.response?.data?.requiresApplicantEmailDecision) {
                setApplicantEmailDecision({
                    type: 'reassign',
                    title: 'Send new interview link email?',
                    message: err.response.data.message || 'Email testing mode is enabled. Do you want to send the new interview link email to the applicant?'
                });
            } else {
                toast(err.response?.data?.error || 'Failed to reassign interview', 'error', 6000);
            }
        } finally {
            setReassigningInterview(false);
        }
    };

    const handleResendInterviewEmail = async (sendEmail) => {
        setResendingEmail(true);
        try {
            const payload = typeof sendEmail === 'boolean' ? { sendEmail } : {};
            const res = await apiClient.post(`/applications/${id}/resend-interview-email`, payload);
            toast(res.data.message || 'Interview invitation email resent.', 'success', 6000);
        } catch (err) {
            if (err.response?.status === 409 && err.response?.data?.requiresEmailDecision) {
                setApplicantEmailDecision({
                    type: 'resend',
                    title: 'Send interview invitation email?',
                    message: err.response.data.message || 'Email testing mode is enabled. Send the interview link to the applicant?'
                });
            } else {
                toast(err.response?.data?.error || 'Failed to resend email.', 'error', 5000);
            }
        } finally {
            setResendingEmail(false);
        }
    };

    const resolveApplicantEmailDecision = (sendEmail) => {
        const decisionType = applicantEmailDecision?.type;
        setApplicantEmailDecision(null);
        if (decisionType === 'assign') {
            handleAssignInterview(sendEmail);
        } else if (decisionType === 'reassign') {
            handleReassignInterview(sendEmail);
        } else if (decisionType === 'resend') {
            handleResendInterviewEmail(sendEmail);
        }
    };

    const handleDownloadAiReport = async () => {
        const interviewId = app?.interviewAssignment?.interview?.id;
        if (!interviewId) {
            toast('No completed AI interview report is available.', 'warn', 5000);
            return;
        }

        setDownloadingAiReport(true);
        try {
            const res = await apiClient.get(`/report/${interviewId}`);
            const reportData = res.data || {};
            const interview = reportData.interview || {};
            const report = reportData.report || {};
            const mcqResults = asArray(interview.mcqResults);
            const transcript = asArray(interview.chatTranscript).filter(message => message?.type !== 'warning');
            const videoRounds = asArray(interview.videoRounds);
            const proctoringSnapshots = asArray(interview.proctoringSnapshots);
            const strengths = asArray(report.strengths);
            const improvements = asArray(report.areas_for_improvement);
            const lines = [
                'COMPLETE AI INTERVIEW REPORT',
                '',
                `Candidate: ${app.candidate?.name || '-'}`,
                `Role: ${app.job?.title || '-'}`,
                'Stage: Closing / Sent to Client',
                `Downloaded: ${formatISTDateTime(new Date())}`,
                '',
                'SCORES AND RECOMMENDATION',
                `Overall Score: ${scoreText(reportScore(report))}`,
                `MCQ Score: ${mcqResults.length ? scoreText(report.mcq_score) : 'Not held'}`,
                `Chat Score: ${transcript.length ? scoreText(report.chat_score) : 'Not held'}`,
                `Video Score: ${videoRoundSummary(videoRounds, report).text}`,
                `Recommendation: ${report.recommendation || 'Pending'}`,
                '',
                'AI SUMMARY',
                report.summary || 'No summary available.',
                '',
                'STRENGTHS',
                ...toReportLines(strengths, 'No strengths captured.'),
                '',
                'AREAS FOR IMPROVEMENT',
                ...toReportLines(improvements, 'No improvement notes captured.'),
                '',
                'MCQ RESULTS',
                ...(mcqResults.length
                    ? mcqResults.flatMap((result, index) => [
                        `Q${index + 1}: ${result.question || ''}`,
                        `Result: ${result.isCorrect ? 'Correct' : 'Incorrect'} | Selected: ${String(result.selectedOption ?? '-')} | Correct: ${String(result.correctOption ?? '-')}`,
                        ''
                    ])
                    : ['No MCQ round configured.']),
                '',
                'CHAT TRANSCRIPT',
                ...(transcript.length
                    ? transcript.flatMap(message => [
                        `${message.sender === 'ai' ? 'AI Interviewer' : 'Candidate'}: ${message.text || ''}`,
                        ''
                    ])
                    : ['No chat round configured.']),
                '',
                'VIDEO RESPONSES',
                ...(videoRounds.length
                    ? videoRounds.flatMap((round, index) => [
                        `Round ${index + 1}: ${round.question || round.topic || '-'}`,
                        `Response: ${round.transcript || (isNotAssessed(round) ? 'Not assessed: this answer could not be transcribed.' : 'No transcript available.')}`,
                        ...(round.videoPath ? [`Video URL: ${round.videoPath}`] : []),
                        ''
                    ])
                    : ['No video round configured.']),
                '',
                'PROCTORING SNAPSHOTS',
                ...(proctoringSnapshots.length
                    ? proctoringSnapshots.map((snapshot, index) =>
                        `Snapshot ${index + 1}: ${(snapshot.round || 'round').toUpperCase()} at ${snapshot.capturedAt ? formatISTDateTime(snapshot.capturedAt) : 'time unavailable'}`
                    )
                    : ['No MCQ/chat camera snapshots captured.'])
            ];
            const blob = new Blob([buildTextPdf(lines, proctoringSnapshots)], { type: 'application/pdf' });
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = `${fileSafeName(app.candidate?.name || 'candidate')}-complete-ai-report.pdf`;
            anchor.click();
            URL.revokeObjectURL(url);
        } catch (err) {
            toast(err.response?.data?.error || 'Failed to download AI report.', 'error', 6000);
        } finally {
            setDownloadingAiReport(false);
        }
    };

    const handleRouteAfterAi = async (destination) => {
        if (destination === 'tech_team' && !reviewerForm.reviewerId) {
            toast('Select a technical reviewer first.', 'warn', 5000);
            return;
        }
        // Self-applied candidates must have an owner assigned before sending to client
        if (destination === 'client' && app?.submissionSource === 'candidate_self' && !managedById) {
            toast('Assign a recruiter or manager to own this candidate before sending to client.', 'warn', 6000);
            return;
        }
        setAdvancing(true);
        try {
            await apiClient.post(`/applications/${id}/route-after-ai`, {
                destination,
                reviewerId:  destination === 'tech_team' ? reviewerForm.reviewerId : undefined,
                managedById: destination === 'client'    ? managedById || undefined  : undefined
            });
            if (destination === 'client') {
                toast('Candidate successfully sent to client and moved to Closing stage.', 'success', 6000);
                fetchDetail();
            } else {
                toast('Candidate forwarded for technical team review.', 'success', 5000);
                fetchDetail();
            }
        } catch (err) { toast(err.response?.data?.error || 'Failed to route candidate', 'error', 6000); }
        setAdvancing(false);
    };

    const handleRescore = async () => {
        if (rescoring) return;
        setRescoring(true);
        try {
            // An unchanged candidate gets the stored score back; only
            // an explicit "score again anyway" sends force: true.
            const { tone, message } = await rescoreApplication({ apiClient, id, confirm: (q) => window.confirm(q) });
            toast(message, tone, 6000);
            await fetchDetail();
        } catch (err) {
            const body = err.response?.data || {};
            if (body.code === 'RUBRIC_NOT_FROZEN') {
                // Nothing was scored, and the server said why. Send them to the fix.
                toast(
                    `${body.error} Open the rubric to ${body.hasDraft ? 'finalise the draft' : 'set one up'}.`,
                    'error',
                    9000
                );
                if (app?.jobId) navigate(`/admin/jobs/${app.jobId}/rubric`);
                return;
            }
            toast(body.error || 'Failed to rescore candidate', 'error', 6000);
        } finally {
            setRescoring(false);
        }
    };


    const handleAdvanceStage = async () => {
        setAdvancing(true);
        try {
            await apiClient.post(`/applications/${id}/advance`);
            fetchDetail();
        } catch (err) { toast(err.response?.data?.error || 'Failed to advance stage', 'error', 6000); }
        setAdvancing(false);
    };

    const handleAssignReviewer = async (stageKey) => {
        if (!reviewerForm.reviewerId) {
            toast('Select a reviewer.', 'warn', 5000);
            return;
        }
        try {
            await apiClient.post(`/applications/${id}/assign-reviewer`, { stage: stageKey, reviewerId: reviewerForm.reviewerId });
            toast('Reviewer assigned.', 'success', 5000);
            setReviewerForm({ stage: '', reviewerId: '' });
            fetchDetail();
        } catch (err) { toast(err.response?.data?.error || 'Failed to assign reviewer', 'error', 6000); }
    };

    const handleSetMeetingLink = async () => {
        if (!meetingLink) {
            toast('Enter meeting link.', 'warn', 5000);
            return;
        }
        try {
            await apiClient.post(`/applications/${id}/meeting-link`, { meetingLink });
            toast('Link saved.', 'success', 5000);
            setMeetingLink('');
            fetchDetail();
        } catch (err) { toast(err.response?.data?.error || 'Failed to save link', 'error', 6000); }
    };

    const handleCreateVideoRoom = async () => {
        if (!roomDate || !roomStartTime) { toast('Please pick a date and start time for the interview.', 'warn', 5000); return; }
        const [year, month, day] = roomDate.split('-').map(Number);
        const [hours, minutes] = roomStartTime.split(':').map(Number);
        const scheduledDt = new Date(year, month - 1, day, hours, minutes, 0, 0);
        if (scheduledDt <= new Date()) { toast('Scheduled time must be in the future.', 'warn', 5000); return; }
        setCreatingRoom(true);
        try {
            const scheduledAtIso = scheduledDt.toISOString();
            const res = await apiClient.post('/video-rooms', {
                title: `Interview – ${app.candidate?.name || 'Candidate'} – ${app.job?.title || ''}`,
                applicationId: id,
                scheduledAt: scheduledAtIso,
            });
            setVideoRoomLinks({
                host: res.data.hostLink,
                guest: res.data.guestLink,
                scheduledAt: scheduledAtIso,
                date: roomDate,
                startTime: roomStartTime,
                endTime: roomEndTime
            });
            if (Notification?.permission === 'default') Notification.requestPermission().catch(() => {});
            const msUntil = scheduledDt.getTime() - Date.now();
            if (msUntil > 0 && msUntil <= 4 * 60 * 60 * 1000) {
                setTimeout(() => {
                    if (Notification?.permission === 'granted') {
                        new Notification('Interview Starting Now', {
                            body: `Time to join: Interview – ${app.candidate?.name || 'Candidate'}`,
                            icon: '/favicon-32.png',
                        });
                    }
                }, msUntil);
            }
        } catch (err) { toast(err.response?.data?.error || 'Failed to create video room', 'error', 6000); }
        setCreatingRoom(false);
    };

    const handleDocumentUpload = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
        const problem = isPdf ? fileTooLargeMessage(file) : 'Only PDF files (.pdf) are allowed for document uploads.';
        e.target.value = '';
        if (problem) {
            toast(problem, 'error', 6000);
            return;
        }
        setUploadingDoc(true);
        const f = new FormData();
        f.append('document', file);
        try {
            await apiClient.post(`/applications/${id}/documents`, f);
            toast('Document uploaded.', 'success', 5000);
            fetchDetail();
        } catch (err) { toast(err.response?.data?.error || 'Failed to upload document', 'error', 6000); }
        setUploadingDoc(false);
    };

    const handleSetOffer = async () => {
        if (!offerBillRate.trim()) {
            toast('Enter a bill rate.', 'warn', 5000);
            return;
        }
        setOfferSaving(true);
        try {
            await apiClient.post(`/applications/${id}/offer`, { billRate: offerBillRate });
            setOfferBillRate('');
            fetchDetail();
        } catch (err) { toast(err.response?.data?.error || 'Failed to save offer', 'error', 6000); }
        setOfferSaving(false);
    };

    const handleBillRateStatus = async (billRateStatus, updatedBillRate) => {
        setOfferSaving(true);
        try {
            await apiClient.patch(`/applications/${id}/offer/status`, { billRateStatus, billRate: updatedBillRate });
            fetchDetail();
        } catch (err) { toast(err.response?.data?.error || 'Failed to update bill rate status', 'error', 6000); }
        setOfferSaving(false);
    };

    const handleSetPO = async () => {
        if (!poForm.purchaseOrderNo && !poForm.dateOfJoining) {
            toast('Enter PO number or Date of Joining.', 'warn', 5000);
            return;
        }
        setPoSaving(true);
        try {
            const payload = {
                ...poForm,
                dateOfJoining: poForm.dateOfJoining ? istToUTC(poForm.dateOfJoining) : null
            };
            await apiClient.post(`/applications/${id}/purchase-order`, payload);
            fetchDetail();
        } catch (err) { toast(err.response?.data?.error || 'Failed to save purchase order', 'error', 6000); }
        setPoSaving(false);
    };

    const handleAddFollowUp = async () => {
        if (!followUpForm.note.trim()) {
            toast('Enter a follow-up note.', 'warn', 5000);
            return;
        }
        setFollowUpSaving(true);
        try {
            const payload = {
                ...followUpForm,
                nextFollowUpDate: followUpForm.nextFollowUpDate ? istToUTC(followUpForm.nextFollowUpDate) : null
            };
            await apiClient.post(`/applications/${id}/follow-up`, payload);
            setFollowUpForm({ note: '', nextFollowUpDate: '' });
            fetchDetail();
        } catch (err) { toast(err.response?.data?.error || 'Failed to add follow-up', 'error', 6000); }
        setFollowUpSaving(false);
    };

    const handleSendSelectionEmail = async () => {
        setEmailSending(true);
        try {
            await apiClient.post(`/applications/${id}/selection-email`);
            toast('Selection confirmation email sent.', 'success', 5000);
            setShowSelectionEmailConfirm(false);
            fetchDetail();
        } catch (err) { toast(err.response?.data?.error || 'Failed to send email', 'error', 6000); }
        setEmailSending(false);
    };

    if (loading) return (
        <AdminLayout>
            <div className="flex items-center justify-center h-60 text-slate-400 text-sm">
                <div className="w-6 h-6 rounded-full border-[2.5px] border-slate-200 border-t-indigo-500 animate-spin mr-2" />
                Loading...
            </div>
        </AdminLayout>
    );
    if (error) return (
        <AdminLayout>
            <LoadError message={error} onRetry={() => fetchDetail()} />
        </AdminLayout>
    );
    if (!app) return (
        <AdminLayout>
            <div className="m-10 text-center text-slate-400 text-sm">Application not found</div>
        </AdminLayout>
    );

    const parsedResume = asObject(parseStoredJSON(app.parsedResume, {}));
    const atsBreakdown = asObject(parseStoredJSON(app.atsBreakdown, {}));
    const matchedSkills = asArray(parseStoredJSON(app.matchedSkills, []));
    const missingSkills = asArray(parseStoredJSON(app.missingSkills, []));
    const answers = asArray(parseStoredJSON(app.questionnaireAnswers, []));
    const configuredScreeningQuestions = asArray(parseStoredJSON(app.job?.screeningQuestions, []));
    const requiredScreeningIndexes = configuredScreeningQuestions
        .map((question, index) => (typeof question === 'object' && question?.required === false ? -1 : index))
        .filter((index) => index >= 0);
    const hasAnyScreeningAnswer = answers.some((answer) => Boolean(String(answer?.answer || '').trim()));
    const screeningAnswersComplete = configuredScreeningQuestions.length === 0
        || (hasAnyScreeningAnswer && requiredScreeningIndexes.every((index) => Boolean(String(answers[index]?.answer || '').trim())));
    const staffScreeningPending = app.submissionSource === 'staff_submission'
        && configuredScreeningQuestions.length > 0
        && !screeningAnswersComplete;
    const interviewResults = parseStoredJSON(app.interviewResults, null);
    const previousAiInterviews = asArray(app.previousAiInterviews || interviewResults?.aiInterviewHistory);
    const resumeViewerUrl = app.resumeViewerUrl || app.candidate?.resumeViewerUrl || app.resumeUrl || app.candidate?.resumeUrl || null;
    const assignment = app.interviewAssignment || null;
    const experienceEntries = asArray(parseStoredJSON(app.experienceDetails, parsedResume.experience || []));
    const educationEntries = asArray(parseStoredJSON(app.educationDetails, parsedResume.education || []));
    const projectEntries = asArray(parseStoredJSON(app.projectDetails, parsedResume.projects || []));
    const atsReviewDisplay = buildATSReviewDisplay(atsBreakdown, matchedSkills, missingSkills, answers, app.atsScore);
    // The last scoring job failed and nothing scored since, so
    // there is no analysis to show — one card with the reason replaces it.
    const scoringBlocked = Boolean(app.atsFailureReason) && app.atsScore == null;
    const voiceScreenings = asArray(app.voiceScreenings);
    const latestVoiceScreening = voiceScreenings[0] || null;
    const voiceAnswers = asArray(parseStoredJSON(latestVoiceScreening?.answers, []));
    const voiceProcessed = asObject(parseStoredJSON(latestVoiceScreening?.processedData, {}));
    const voiceActive = ['APPROVED', 'QUEUED', 'INITIATED', 'RINGING', 'IN_PROGRESS'].includes(latestVoiceScreening?.status);
    const manualScreeningComplete = app.submissionSource === 'staff_submission'
        && screeningAnswersComplete
        && answers.some((answer) => Boolean(String(answer?.answer || '').trim()))
        && !latestVoiceScreening;
    // Answers never change the score of an application with a resume
    // file (server/utils/screeningAnswers.js applicationHasResumeFile, same markers).
    const hasResumeFile = Boolean(app.resumeFileName || app.resumeUrl);

    const activeStaffUser = adminUser || getStoredAdminUser();
    const userRoleList = Array.isArray(activeStaffUser?.roles)
        ? activeStaffUser.roles
        : (activeStaffUser?.role ? [activeStaffUser.role] : []);
    const isSuperOrHr = userRoleList.some(r => ['super_admin', 'hr_admin'].includes(r));
    const isRecruitmentManager = userRoleList.includes('recruitment_manager');
    const isInternalStaff = userRoleList.length === 0 || userRoleList.some(r =>
        ['super_admin', 'hr_admin', 'recruitment_manager', 'recruiter', 'bdm', 'hiring_manager', 'employee'].includes(r)
    );
    const canApproveVoiceScreening = isInternalStaff;

    const canAdvanceCurrentStage = isInternalStaff;
    const canManageAiFlow = isInternalStaff;
    // Who may shortlist/hold/reject and move the candidate on: the server's pipeline roles (an employee reviewer only recommends).
    const canDecide = canActOnPipeline(userRoleList);

    const LEGACY_APPROVAL_STAGES = ['recruiter_screen', 'manager_approval', 'bdm_submission', 'client_review', 'pm_approval'];

    const allReviewerAssignments = asArray(parseStoredJSON(app.reviewerAssignments, []));
    const isAssigned = allReviewerAssignments.some(r => r.reviewerId === adminUser?.id);
    const currentStageAssignment = allReviewerAssignments.find(a => a.stage === app.pipelineStage);
    const isCurrentStageReviewer = currentStageAssignment?.reviewerId === adminUser?.id;
    const canViewReport = Boolean(assignment?.canAccessAiReport);
    const reviewFocus = Boolean(location.state?.reviewFocus);
    const pipelineConfig = parseStoredJSON(app.job?.pipelineConfig, { stages: [] });
    const enabledStageKeys = asArray(pipelineConfig?.stages).map(s => stageAliases[s] || s).filter((s, idx, arr) => arr.indexOf(s) === idx);
    const currentStageKey = stageAliases[app.pipelineStage] || app.pipelineStage;
    const enabledStages = stagesFor(availableStages, visibleStageKeysOf(enabledStageKeys, currentStageKey));
    const isInitialStage = enabledStages.findIndex(s => s.key === currentStageKey) <= 0;
    // The server lets these roles score again and refuses the others.
    const canRescoreAts = (isSuperOrHr || isRecruitmentManager) && isInitialStage && !staffScreeningPending;
    const showAiInterviewPanel = canViewReport
        && Boolean(assignment?.interview?.id)
        && (assignment?.status === 'COMPLETED' || currentStageKey === 'ai_review' || Boolean(assignment?.interview?.aiReport));
    const showInlineAiReport = showAiInterviewPanel;
    const aiRoundState = aiRoundStateOf(assignment);
    const aiAttemptCount = previousAiInterviews.length + (assignment?.interview?.id ? 1 : 0);
    const isSentToClient = Boolean(
        app.clientSubmission ||
        app.dateSentToClient ||
        ['client_submission', 'real_interview', 'management_round', 'company_round', 'client_review', 'offer', 'hired', 'closing'].includes(app.pipelineStage) ||
        (app.companyRounds && parseStoredJSON(app.companyRounds, []).length > 0) ||
        (app.companySelectionStatus && app.companySelectionStatus !== 'pending')
    );

    const isCandidateSelected = Boolean(
        app.companySelectionStatus === 'selected_by_company' ||
        app.companySelectionStatus === 'admin_confirmed' ||
        app.offerStatus === 'selected_by_company' ||
        app.offerStatus === 'admin_confirmed' ||
        app.offerStatus === 'sent' ||
        app.offerStatus === 'accepted' ||
        app.status === 'hired' ||
        app.pipelineStage === 'closing' ||
        app.selectionEmailSentAt
    );

    const candidatePhoto = app.photoUrl || app.candidate?.photoUrl || null;

    const companyRoundsList = asArray(parseStoredJSON(app?.companyRounds, []));
    const internalNotesList = asArray(parseStoredJSON(app?.notes, []));

    const getTabBadge = (tabId) => {
        switch (tabId) {
            case 'profile':
                return app.totalExperience ? `${app.totalExperience}y exp` : 'Resume';
            case 'ats_screening':
                return atsTabBadge(atsBreakdown, app.atsScore, staffScreeningPending);
            case 'ai_interview':
                if (assignment?.status === 'COMPLETED') return 'Completed';
                if (assignment?.status === 'EXPIRED') return 'Expired';
                if (assignment?.status === 'IN_PROGRESS') return 'Active';
                if (assignment?.status === 'PENDING' || assignment?.status === 'ASSIGNED') return 'Assigned';
                if (aiAttemptCount > 0) return `${aiAttemptCount} att`;
                return 'Round';
            case 'pipeline_actions':
                return formatLabel(currentStageKey || app.pipelineStage);
            case 'client_rounds':
                if (!isSentToClient) return 'Locked';
                if (companyRoundsList.length > 0) return `${companyRoundsList.length} Rds`;
                return 'Sent';
            case 'offer_notes':
                if (isCandidateSelected) return 'Selected';
                if (app.billRateStatus) return formatLabel(app.billRateStatus);
                if (internalNotesList.length > 0) return `${internalNotesList.length} Notes`;
                return '';
            case 'all':
                return 'All';
            default:
                return '';
        }
    };

    const handleSelectTab = (tabId) => {
        if (tabId === 'client_rounds' && !isSentToClient) {
            toast('Candidate has not been sent to client yet. Send candidate to client first to enable Client Tracker.', 'info', 5000);
            return;
        }
        setActiveTab(tabId);
        setSearchParams(prev => {
            const next = new URLSearchParams(prev);
            next.set('tab', tabId);
            return next;
        }, { replace: true });
    };

    // One card with the failure reason replaces the analysis.
    // The analysis (and its Re-score button) is hidden, and most reasons say
    // "Retry", so the retry lives here.
    const scoringBlockedCard = scoringBlocked ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <div className="font-bold">Not scored</div>
            <ShortReason text={app.atsFailureReason} className="block mt-1" />
            {canRescoreAts && (
                <button type="button" className={`${btnSecondary} mt-2`} onClick={handleRescore} disabled={rescoring} aria-busy={rescoring}>
                    {rescoring ? 'Re-scoring…' : 'Re-score'}
                </button>
            )}
        </div>
    ) : null;

    const renderProfileDetails = (showJobDetails = true) => (
        <div className="space-y-5">
            {/* Professional Details Overview Card */}
            <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                <div className="flex items-center justify-between mb-4 flex-wrap gap-3">
                    <div>
                        <h3 className="text-base font-bold text-slate-900">Professional Overview</h3>
                        <p className="text-xs text-slate-500 mt-0.5">Key professional metrics and credentials</p>
                    </div>
                    <div className="flex gap-2 flex-wrap">
                        {app.candidate?.linkedIn && <a href={app.candidate.linkedIn} target="_blank" rel="noreferrer" className={btnSecondary}>LinkedIn</a>}
                        {app.candidate?.github && <a href={app.candidate.github} target="_blank" rel="noreferrer" className={btnSecondary}>GitHub</a>}
                        {resumeViewerUrl && (
                            <button className={btnPrimary} onClick={() => setShowResumeModal(true)}>
                                <FontAwesomeIcon icon={faFileLines} className="text-[0.65rem] mr-1" /> View Full Resume
                            </button>
                        )}
                    </div>
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-5">
                    <InfoTile label="Experience" value={app.totalExperience ? `${app.totalExperience} years` : '—'} />
                    <InfoTile label="Current CTC" value={app.currentCTC ? `${app.currentCTC} LPA` : '—'} />
                    <InfoTile label="Expected CTC" value={app.expectedCTC ? `${app.expectedCTC} LPA` : '—'} />
                    <InfoTile label="Notice Period" value={app.noticePeriod || '—'} />
                    <InfoTile label="Work Auth" value={app.workAuthorization || '—'} />
                </div>
            </div>

            {activeTab === 'profile' && scoringBlockedCard}

            {!scoringBlocked && (<>
            {app.aiSummary && (
                <Section title="AI Recruiter Summary">
                    <p className="text-sm text-slate-600 leading-relaxed whitespace-pre-line">{app.aiSummary}</p>
                </Section>
            )}

            {/* Professional Experience */}
            {experienceEntries.length > 0 && (
                <Section title={`Professional Experience (${experienceEntries.length})`}>
                    {experienceEntries.map((entry, index) => (
                        <div key={`${entry.company || 'company'}-${index}`} className={`py-3.5 ${index < experienceEntries.length - 1 ? 'border-b border-slate-50' : ''}`}>
                            <div className="flex items-center justify-between flex-wrap gap-2">
                                <div className="font-bold text-slate-900 text-sm">{entry.role || 'Role not provided'}</div>
                                {entry.duration && (
                                    <div className="text-xs font-semibold text-indigo-600 bg-indigo-50 border border-indigo-100 px-2.5 py-0.5 rounded-md">
                                        {entry.duration}
                                    </div>
                                )}
                            </div>
                            <div className="text-xs text-slate-500 mt-1 font-medium">
                                {[entry.company, entry.location].filter(Boolean).join(' · ')}
                            </div>
                            {entry.description && <p className="mt-2 text-sm text-slate-600 leading-relaxed whitespace-pre-line">{entry.description}</p>}
                        </div>
                    ))}
                </Section>
            )}

            {/* Education */}
            {educationEntries.length > 0 && (
                <Section title={`Education (${educationEntries.length})`}>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {educationEntries.map((entry, index) => (
                            <div key={`${entry.institution || 'institution'}-${index}`} className="p-3.5 bg-slate-50 border border-slate-100 rounded-xl">
                                <div className="font-bold text-slate-900 text-sm">{entry.degree || 'Education entry'}</div>
                                <div className="text-xs text-slate-500 mt-1">
                                    {[entry.institution, entry.fieldOfStudy].filter(Boolean).join(' · ')}
                                </div>
                                <div className="flex items-center gap-3 mt-1.5 text-xs text-slate-400">
                                    {entry.year && <span>Year: <strong className="text-slate-600">{entry.year}</strong></span>}
                                    {entry.grade && <span>Grade: <strong className="text-slate-600">{entry.grade}</strong></span>}
                                </div>
                            </div>
                        ))}
                    </div>
                </Section>
            )}

            {/* Projects */}
            {projectEntries.length > 0 && (
                <Section title={`Projects (${projectEntries.length})`}>
                    {projectEntries.map((entry, index) => (
                        <div key={`${entry.name || 'project'}-${index}`} className={`py-3.5 ${index < projectEntries.length - 1 ? 'border-b border-slate-50' : ''}`}>
                            <div className="font-bold text-slate-900 text-sm">{entry.name || 'Project'}</div>
                            {entry.technologies?.length > 0 && (
                                <div className="flex flex-wrap gap-1 mt-1.5">
                                    {entry.technologies.map((tech, ti) => <span key={`${tech}-${ti}`} className={skillTag}>{tech}</span>)}
                                </div>
                            )}
                            {entry.description && <p className="mt-2 text-sm text-slate-600 leading-relaxed">{entry.description}</p>}
                        </div>
                    ))}
                </Section>
            )}

            {/* Skills Analysis */}
            <Section title="Skills Analysis">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="p-3.5 rounded-xl bg-emerald-50/60 border border-emerald-100">
                        <div className="text-xs font-bold text-emerald-700 mb-2 flex items-center justify-between">
                            <span>Matched Skills</span>
                            <span className="bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full text-[0.68rem]">{matchedSkills.length}</span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                            {matchedSkills.map((s, i) => <span key={i} className={skillTagMatched}>{s}</span>)}
                            {matchedSkills.length === 0 && <span className="text-xs text-slate-400">None detected</span>}
                        </div>
                    </div>
                    <div className="p-3.5 rounded-xl bg-red-50/60 border border-red-100">
                        <div className="text-xs font-bold text-red-700 mb-2 flex items-center justify-between">
                            <span>Missing Skills</span>
                            <span className="bg-red-100 text-red-800 px-2 py-0.5 rounded-full text-[0.68rem]">{missingSkills.length}</span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                            {missingSkills.map((s, i) => <span key={i} className={skillTagMissing}>{s}</span>)}
                            {missingSkills.length === 0 && <span className="text-xs text-slate-400">None</span>}
                        </div>
                    </div>
                </div>
            </Section>
            </>)}

            {/* Application for This Job */}
            {showJobDetails && (
                <Section title="Application for This Job">
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 mb-4">
                        <InfoTile label="Role" value={app.job?.title || '—'} />
                        <InfoTile label="Department" value={app.job?.department || '—'} />
                        <InfoTile label="Location" value={app.job?.location || '—'} />
                        <InfoTile label="Job Type" value={formatLabel(app.job?.jobType)} />
                        <InfoTile label="Applied On" value={formatISTDateTime(app.createdAt)} />
                        <InfoTile label="Status" value={formatLabel(app.status)} />
                        <InfoTile label="Submission Source" value={app.submissionSource === 'staff_submission' ? 'Staff Submitted' : 'Candidate Self Submitted'} />
                        {app.submissionSource === 'staff_submission' && (
                            <InfoTile label="Submitted By" value={`${app.submittedByName || 'Staff member'}${app.submittedByRole ? ` (${formatLabel(app.submittedByRole)})` : ''}`} />
                        )}
                    </div>
                    {app.job?.description && (
                        <div>
                            <div className="text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider mb-2">Job Description</div>
                            <p className="text-sm text-slate-600 leading-relaxed whitespace-pre-wrap">{app.job.description}</p>
                        </div>
                    )}
                </Section>
            )}
        </div>
    );

    const renderAtsScreening = () => (
        <div className="space-y-5">
            {scoringBlockedCard}
            {!scoringBlocked && (<>
            <ATSFirstRoundScoresSection
                app={app}
                atsBreakdown={atsBreakdown}
                atsReviewDisplay={atsReviewDisplay}
                canRescoreAts={canRescoreAts}
                onRescore={handleRescore}
                rescoring={rescoring}
                screeningPending={staffScreeningPending}
                answeredScreeningCount={answers.filter((answer) => Boolean(String(answer?.answer || '').trim())).length}
                screeningQuestionCount={configuredScreeningQuestions.length}
            />

            <RecruiterReadSection atsBreakdown={atsBreakdown} />
            {atsBreakdown?.engine === 'advanced' && (atsBreakdown?.scoreId || app.latestScoreId) && (
                <ScoreAuditSection scoreId={atsBreakdown.scoreId || app.latestScoreId} />
            )}
            </>)}

            {app.submissionSource === 'staff_submission' && (
                <Section title={manualScreeningComplete ? 'Staff-Entered Screening Answers' : 'AI Phone Screening'}>
                    <div className="rounded-xl border border-indigo-100 bg-indigo-50/60 p-4 mb-4">
                        <div className="flex items-start justify-between gap-4 flex-wrap">
                            <div>
                                <div className="text-sm font-bold text-slate-900">{manualScreeningComplete ? 'Screening completed by staff' : 'Recruiter-approved candidate call'}</div>
                                <p className="text-xs text-slate-500 mt-1 max-w-2xl">
                                    {manualScreeningComplete
                                        ? `The candidate responses were entered during resume submission${hasResumeFile ? '.' : ' and are included in the ATS score.'}`
                                        : 'Ats introduces itself, confirms availability, asks this job’s screening questions, saves the useful answers, and then starts ATS scoring.'}
                                </p>
                                {!manualScreeningComplete && <div className="text-xs text-slate-600 mt-2">Phone: <strong>{app.candidate?.phone || 'Missing'}</strong></div>}
                            </div>
                            {canApproveVoiceScreening && !manualScreeningComplete && (
                                <button
                                    type="button"
                                    className={`${btnPrimary} ${btnLg}`}
                                    onClick={handleApproveVoiceScreening}
                                    disabled={voiceCalling || voiceActive || !app.candidate?.phone}
                                >
                                    <FontAwesomeIcon icon={faPhone} />
                                    {voiceCalling ? 'Starting Call...' : voiceActive ? 'Call In Progress' : latestVoiceScreening ? 'Approve Retry & Call' : 'Approve & Call Candidate'}
                                </button>
                            )}
                        </div>
                        {!manualScreeningComplete && !app.candidate?.phone && <div className="text-xs text-red-600 mt-3">Add or correct the candidate phone number before calling.</div>}
                    </div>
                    {hasResumeFile && (manualScreeningComplete || latestVoiceScreening) && (
                        <p className="text-xs text-slate-500 mb-3">Screening answers are shown for context; they do not change the resume score.</p>
                    )}

                    {manualScreeningComplete ? (
                        <div className="space-y-3">
                            {answers.filter((answer) => answer.answer).map((answer, index) => (
                                <div key={`${answer.question || 'manual'}-${index}`} className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                                    <div className="text-sm font-semibold text-slate-800">{answer.question}</div>
                                    <div className="text-sm text-slate-600 mt-2">{answer.answer}</div>
                                </div>
                            ))}
                        </div>
                    ) : latestVoiceScreening ? (
                        <div>
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mb-4">
                                <InfoTile label="Call Status" value={formatLabel(latestVoiceScreening.status)} />
                                <InfoTile label="Approved By" value={latestVoiceScreening.approvedByName || 'Recruiter'} />
                                <InfoTile label="Score" value={latestVoiceScreening.score == null ? 'Pending' : `${Math.round(latestVoiceScreening.score)}/100`} />
                                <InfoTile label="Recommendation" value={formatLabel(voiceProcessed.recommendation || 'pending')} />
                            </div>
                            {latestVoiceScreening.failureReason && (
                                <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-700">{latestVoiceScreening.failureReason}</div>
                            )}
                            {latestVoiceScreening.summary && <p className="text-sm text-slate-600 leading-relaxed mb-4">{latestVoiceScreening.summary}</p>}
                            {voiceAnswers.length > 0 && (
                                <div className="space-y-3">
                                    {voiceAnswers.map((answer, index) => (
                                        <div key={`${answer.questionId || 'voice'}-${index}`} className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                                            <div className="text-xs font-bold text-indigo-600 mb-1">Question {index + 1}</div>
                                            <div className="text-sm font-semibold text-slate-800">{answer.question}</div>
                                            <div className="text-sm text-slate-600 mt-2">{answer.answer || 'No answer captured'}</div>
                                            {answer.followUpQuestion && (
                                                <div className="mt-2 border-t border-slate-200 pt-2 text-xs text-slate-500">
                                                    <strong>Follow-up:</strong> {answer.followUpQuestion}<br />
                                                    <strong>Answer:</strong> {answer.followUpAnswer || 'No answer captured'}
                                                </div>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    ) : (
                        <div className="text-xs text-slate-400">No AI phone screening has been approved yet.</div>
                    )}
                </Section>
            )}
        </div>
    );

    const renderAiInterviewWorkspace = () => (
        <div className="space-y-5">
            {!showAiInterviewPanel && (
                <div className="bg-white border border-slate-100 rounded-2xl p-6 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                    <div className="flex items-start justify-between gap-4 flex-wrap">
                        <div>
                            <div className="text-[0.72rem] font-bold text-indigo-500 uppercase tracking-wider mb-1">AI Round Assignment</div>
                            <h3 className="text-base font-bold text-slate-900">{aiRoundState.title}</h3>
                            <p className="text-xs text-slate-500 mt-1 max-w-xl">{aiRoundState.text}</p>
                        </div>
                        {!assignment && canManageAiFlow && (
                            <button className={`${btnPrimary} ${btnLg}`} onClick={() => setShowAssignModal(true)}>
                                Assign AI Round
                            </button>
                        )}
                    </div>
                </div>
            )}

            {showAiInterviewPanel && (
                <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] overflow-hidden">
                    <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3 flex-wrap">
                        <div>
                            <div className="text-[0.72rem] font-bold text-indigo-500 uppercase tracking-wider mb-1">AI Interview</div>
                            <h2 className="text-base font-bold text-slate-900">Assessment Workspace</h2>
                            <p className="text-xs text-slate-500 mt-0.5">Review the active AI round report and saved reassignment attempts here.</p>
                        </div>
                        <div className="flex items-center gap-2 flex-wrap">
                            {assignment?.interview?.id && (
                                <button
                                    className={`${btnSecondary} text-xs`}
                                    onClick={handleDownloadAiReport}
                                    disabled={downloadingAiReport}
                                >
                                    <FontAwesomeIcon icon={faDownload} className="text-xs mr-1.5" />
                                    {downloadingAiReport ? 'Preparing PDF...' : 'Download Complete PDF Report'}
                                </button>
                            )}
                            <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1">
                                <button
                                    type="button"
                                    onClick={() => setAiInterviewTab('report')}
                                    className={`h-8 px-3 rounded-lg text-xs font-bold transition-colors ${aiInterviewTab === 'report' ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
                                >
                                    Current AI Report
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setAiInterviewTab('attempts')}
                                    className={`h-8 px-3 rounded-lg text-xs font-bold transition-colors ${aiInterviewTab === 'attempts' ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
                                >
                                    Attempts ({aiAttemptCount})
                                </button>
                            </div>
                        </div>
                    </div>

                    {aiInterviewTab === 'report' && (
                        <div>
                            {!assignment?.interview?.aiReport && !inlineReportError && (
                                <div className="px-6 py-10 text-sm text-slate-500 text-center">
                                    {inlineReportLoading ? 'Generating AI interview report...' : 'Loading AI interview report...'}
                                </div>
                            )}
                            {inlineReportError && (
                                <div className="m-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                                    {inlineReportError}
                                </div>
                            )}
                            {(assignment?.interview?.aiReport || inlineReportError) && (
                                <InterviewReportModal
                                    assignment={assignment}
                                    embedded
                                    title="Current AI Round Report"
                                    subtitle="This is the active AI interview report for the current attempt."
                                />
                            )}
                            {canManageAiFlow && currentStageKey === 'ai_review' && assignment?.status === 'COMPLETED' && (
                                <div className="mx-6 mb-6 rounded-2xl border border-emerald-200 bg-emerald-50 p-5">
                                    <div className="text-[0.7rem] font-bold uppercase tracking-wider text-emerald-700 mb-1">AI Review Action</div>
                                    <div className="text-sm font-semibold text-slate-800 mb-3">Route this candidate after reviewing the AI summary and assessment report:</div>
                                    <div className="max-w-xl">
                                        <label className={labelCls}>Technical Reviewer</label>
                                        <select aria-label="Technical Reviewer"
                                            value={reviewerForm.reviewerId}
                                            onChange={e => setReviewerForm({ ...reviewerForm, reviewerId: e.target.value })}
                                            className={`${inputCls} mb-3`}
                                        >
                                            <option value="">Select reviewer for technical review...</option>
                                            {staffUsers.filter(u => u.role === 'employee' && u.id !== adminUser?.id).map(u => <option key={u.id} value={u.id}>{u.name || u.email} - {formatLabel(u.role)}</option>)}
                                        </select>
                                        {app?.submissionSource === 'candidate_self' && (
                                            <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
                                                <p className="text-xs font-semibold text-amber-700 mb-1.5">
                                                    Self-applied candidate — assign an owner before sending to client
                                                </p>
                                                <select
                                                    value={managedById}
                                                    onChange={e => setManagedById(e.target.value)}
                                                    className={inputCls}
                                                >
                                                    <option value="">Select recruiter / manager…</option>
                                                    {staffUsers
                                                        .filter(u => ['recruiter','recruitment_manager','hr_admin','super_admin'].includes(u.role))
                                                        .map(u => <option key={u.id} value={u.id}>{u.name || u.email} — {formatLabel(u.role)}</option>)}
                                                </select>
                                            </div>
                                        )}
                                        <div className="grid grid-cols-2 gap-2 mt-2">
                                            <button className={`${btnPrimary} ${btnLg}`} onClick={() => handleRouteAfterAi('tech_team')} disabled={advancing || !reviewerForm.reviewerId}>Assign Tech Review</button>
                                            <button className={`${btnSuccess} ${btnLg}`} onClick={() => handleRouteAfterAi('client')} disabled={advancing || (app?.submissionSource === 'candidate_self' && !managedById)}>Send to Client</button>
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {aiInterviewTab === 'attempts' && (
                        <div className="divide-y divide-slate-100">
                            {previousAiInterviews.map((attempt, idx) => {
                                const date = attempt.interview?.createdAt || attempt.reassignedAt;
                                const canViewSavedAttempt = Boolean(attempt.archived && attempt.interview);
                                return (
                                    <div key={`inline-prev-${attempt.assignmentId || idx}`} className="flex items-start justify-between gap-3 px-5 py-4">
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-1.5 flex-wrap">
                                                <span className="text-sm font-semibold text-slate-800">Attempt {idx + 1}</span>
                                                <span className="text-[0.65rem] font-semibold px-1.5 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-slate-500">Superseded</span>
                                            </div>
                                            {date && <div className="text-xs text-slate-400 mt-1">{formatISTDateTime(date)}</div>}
                                            {attempt.reason && <div className="text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded px-2 py-1 mt-2 inline-block">Reason: {attempt.reason}</div>}
                                        </div>
                                        {canViewSavedAttempt ? (
                                            <button type="button" className={btnSecondary} onClick={() => setArchivedReportAssignment({ interview: attempt.interview })}>
                                                View Saved Attempt
                                            </button>
                                        ) : (
                                            <span className="text-xs text-slate-400 italic">No saved report</span>
                                        )}
                                    </div>
                                );
                            })}
                            {assignment?.interview?.id && (
                                <div className="flex items-start justify-between gap-3 px-5 py-4 bg-indigo-50/40">
                                    <div className="min-w-0">
                                        <div className="flex items-center gap-1.5 flex-wrap">
                                            <span className="text-sm font-semibold text-slate-900">Attempt {previousAiInterviews.length + 1}</span>
                                            <span className={`text-[0.65rem] font-bold px-1.5 py-0.5 rounded-full border ${
                                                assignment.status === 'COMPLETED'
                                                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                                    : assignment.status === 'EXPIRED'
                                                        ? 'bg-red-50 border-red-200 text-red-600'
                                                        : 'bg-blue-50 border-blue-200 text-blue-600'
                                            }`}>
                                                {assignment.status === 'COMPLETED' ? 'Completed' : assignment.status === 'EXPIRED' ? 'Expired' : 'In Progress'}
                                            </span>
                                            <span className="text-[0.65rem] font-semibold px-1.5 py-0.5 rounded-full bg-indigo-100 border border-indigo-200 text-indigo-600">Current</span>
                                        </div>
                                        {assignment?.completeBy && <div className="text-xs text-slate-400 mt-1">Deadline: {formatISTDateTime(assignment.completeBy)}</div>}
                                    </div>
                                    <button type="button" className={btnPrimary} onClick={() => setAiInterviewTab('report')}>
                                        View Current Report
                                    </button>
                                </div>
                            )}
                        </div>
                    )}
                </div>
            )}

            {/* AI Fast Actions & Second Chance Card */}
            {assignment?.interview?.id && canManageAiFlow && (
                <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                    <div className="flex items-center justify-between flex-wrap gap-3">
                        <div>
                            <h4 className="text-sm font-bold text-slate-900">AI Assessment Management</h4>
                            <p className="text-xs text-slate-500 mt-0.5">Resend invitation or grant an additional attempt if required.</p>
                        </div>
                        <div className="flex gap-2">
                            <button className={btnSecondary} onClick={handleResendInterviewEmail} disabled={resendingEmail || reassigningInterview}>
                                <FontAwesomeIcon icon={faEnvelope} className="mr-1" />
                                {resendingEmail ? 'Sending...' : 'Resend Email'}
                            </button>
                            <button className={btnSecondary} onClick={() => setShowReassignModal(true)} disabled={reassigningInterview || resendingEmail}>
                                {reassigningInterview ? 'Granting...' : 'Grant Second Chance'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );

    const renderPipelineActions = () => (
        <div className="space-y-4">
            {/* Review Focus Banner */}
            {reviewFocus && isCurrentStageReviewer && (
                <div className="bg-blue-50 border border-blue-200 rounded-2xl px-5 py-4 flex items-center justify-between gap-4 flex-wrap">
                    <div>
                        <div className="text-[0.72rem] font-bold text-blue-600 uppercase tracking-wider mb-1">Review Focus</div>
                        <div className="text-sm font-semibold text-blue-900">You are reviewing the {formatLabel(app.pipelineStage)} stage for this candidate.</div>
                        <div className="text-xs text-slate-500 mt-1">Submit your decision and evaluation notes below.</div>
                    </div>
                    {['ai_review', 'chat_review', 'video_review'].includes(app.pipelineStage) && assignment?.interview?.id && (
                        <button className={btnPrimary} onClick={() => { handleSelectTab('ai_interview'); setAiInterviewTab('report'); }}>Open AI Report</button>
                    )}
                </div>
            )}

            {/* Terminal status cards */}
            {app.status === 'rejected' && (
                <Section title="Application Status">
                    <div className="bg-red-50 border border-red-200 rounded-xl p-4 flex items-center gap-3">
                        <div className="w-8 h-8 rounded-full bg-red-100 flex items-center justify-center text-red-500">
                            <FontAwesomeIcon icon={faXmark} />
                        </div>
                        <div>
                            <div className="font-bold text-red-700 text-sm">Candidate Rejected</div>
                            <div className="text-xs text-slate-500 mt-0.5">This application has been closed.</div>
                        </div>
                    </div>
                </Section>
            )}
            {app.status === 'hired' && (
                <Section title="Application Status">
                    <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 flex items-center gap-3">
                        <div className="w-8 h-8 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-600">
                            <FontAwesomeIcon icon={faCheck} />
                        </div>
                        <div>
                            <div className="font-bold text-emerald-700 text-sm">Candidate Hired</div>
                            <div className="text-xs text-slate-500 mt-0.5">Successfully hired. Use Follow-up Log for post-joining check-ins.</div>
                        </div>
                    </div>
                </Section>
            )}

            {/* Pipeline Actions Section */}
            {(!['rejected', 'hired'].includes(app.status) || app.pipelineStage === 'closing') && (isSuperOrHr ||
                canAdvanceCurrentStage ||
                (isRecruitmentManager && ['shortlist', 'ats_review', 'ai_round', 'ai_review', 'tech_team_review', 'client_submission', 'closing'].includes(app.pipelineStage)) ||
                (isAssigned && ['shortlist', 'ats_review', 'ai_review', 'tech_team_review', 'chat_review', 'video_review', 'management_round', 'real_interview'].includes(app.pipelineStage))) && (
                <Section title="Pipeline Actions">
                    <div className="space-y-3">
                        <div className="flex items-center justify-between pb-2 border-b border-slate-100 flex-wrap gap-2">
                            <div className="text-sm font-semibold text-slate-800">
                                Current Stage: {formatLabel(currentStageKey || app.pipelineStage)}
                            </div>
                            <StatusBadge status={app.status} />
                        </div>

                        {/* Approval stages retained for applications created under older pipeline configurations */}
                        {LEGACY_APPROVAL_STAGES.includes(app.pipelineStage) && (() => {
                            const stageInfo = {
                                recruiter_screen: { label: 'Recruiter Screen', description: 'Review the candidate profile and approve for Recruitment Manager review.', actor: 'Recruiter', cls: 'bg-indigo-50 border-indigo-200 text-indigo-700' },
                                manager_approval: { label: 'Manager Approval', description: 'Approve this profile to allow the BDM to submit it to the client.', actor: 'Recruitment Manager', cls: 'bg-cyan-50 border-cyan-200 text-cyan-700' },
                                bdm_submission: { label: 'Client Submission', description: 'Submit this approved profile to the client for review.', actor: 'Recruitment Manager', cls: 'bg-violet-50 border-violet-200 text-violet-700' },
                                client_review: { label: 'Client Review', description: 'Review the submitted profile against the job requirements.', actor: 'Client TA Team', cls: 'bg-amber-50 border-amber-200 text-amber-700' },
                                pm_approval: { label: 'PM Approval', description: 'Approve this candidate for interview scheduling.', actor: 'Project Manager', cls: 'bg-emerald-50 border-emerald-200 text-emerald-700' },
                            };
                            const info = stageInfo[app.pipelineStage];
                            return (
                                <div className={`border rounded-xl p-3.5 ${info.cls}`}>
                                    <div className="text-[0.7rem] font-bold uppercase tracking-wider mb-1">{info.actor} Action Required</div>
                                    <div className="text-sm text-slate-700 mb-3">{info.description}</div>
                                    {canAdvanceCurrentStage ? (
                                        <div className="grid grid-cols-3 gap-2">
                                            <button className={`${btnSuccess} flex-col h-auto py-2.5 gap-1`} onClick={handleAdvanceStage} disabled={advancing}>
                                                <FontAwesomeIcon icon={faCheck} /><span>Approve</span>
                                            </button>
                                            <button className={`${btnBase} flex-col h-auto py-2.5 gap-1 bg-amber-50 border border-amber-200 text-amber-700 hover:bg-amber-100 text-xs`} onClick={() => handleStatusChange('on_hold')}>
                                                <FontAwesomeIcon icon={faPause} /><span>Hold</span>
                                            </button>
                                            <button className={`${btnDanger} flex-col h-auto py-2.5 gap-1`} onClick={() => handleStatusChange('rejected')}>
                                                <FontAwesomeIcon icon={faXmark} /><span>Reject</span>
                                            </button>
                                        </div>
                                    ) : (
                                        <div className="text-xs text-slate-400 italic">Waiting for {info.actor} to review...</div>
                                    )}
                                </div>
                            );
                        })()}

                        {/* AI round assignment */}
                        {canManageAiFlow && ['ai_round', 'chat_round', 'video_round'].includes(app.pipelineStage) && (
                            <>
                                {!app.interviewAssignmentId ? (
                                    <button className={`${btnPrimary} ${btnLg} w-full`} onClick={() => setShowAssignModal(true)}>Assign AI Round</button>
                                ) : (
                                    <>
                                        <div className="text-xs bg-indigo-50 border border-indigo-200 text-indigo-700 rounded-lg px-3 py-2.5">
                                            AI interview assigned. Candidate deadline: {assignment?.completeBy ? formatISTDateTime(assignment.completeBy) : 'Not available'}.
                                        </div>
                                        <div className="flex gap-2 mt-2">
                                            <button className={`${btnSecondary} ${btnLg} flex-1`} onClick={handleResendInterviewEmail} disabled={resendingEmail || reassigningInterview}>
                                                <FontAwesomeIcon icon={faEnvelope} className="mr-1" />
                                                {resendingEmail ? 'Sending...' : 'Resend Email'}
                                            </button>
                                            <button className={`${btnSecondary} ${btnLg} flex-1`} onClick={() => setShowReassignModal(true)} disabled={reassigningInterview || resendingEmail}>
                                                {reassigningInterview ? 'Granting...' : 'Grant Second Chance'}
                                            </button>
                                        </div>
                                    </>
                                )}
                            </>
                        )}

                        {/* AI Review completed card */}
                        {canManageAiFlow && app.pipelineStage === 'ai_review' && assignment?.status === 'COMPLETED' && (
                            <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5 space-y-3">
                                <div>
                                    <div className="text-[0.7rem] font-bold uppercase tracking-wider text-emerald-700 mb-1">AI Interview Completed</div>
                                    <div className="text-sm text-slate-700">Only Recruitment Manager, Admin, or Super Admin can review and pass this completed AI round.</div>
                                </div>
                                {assignment?.interview?.id && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            handleSelectTab('ai_interview');
                                            setAiInterviewTab('report');
                                        }}
                                        className={`${btnPrimary} ${btnLg} w-full`}
                                    >
                                        Review AI Report
                                    </button>
                                )}
                                <div className="text-xs text-emerald-700 bg-white/60 border border-emerald-200 rounded-lg px-3 py-2">
                                    Send to Client and technical review controls are below the current AI report summary.
                                </div>
                                <button className={`${btnSecondary} ${btnLg} w-full`} onClick={() => setShowReassignModal(true)} disabled={reassigningInterview}>
                                    {reassigningInterview ? 'Granting second chance...' : 'Grant Second Chance'}
                                </button>
                            </div>
                        )}

                        {/* AI Interview History */}
                        {canManageAiFlow && (previousAiInterviews.length > 0 || assignment?.interview?.id) && (() => {
                            const currentAttemptNumber = previousAiInterviews.length + 1;
                            return (
                                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                                    <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                                        <div className="text-[0.7rem] font-bold uppercase tracking-wider text-slate-500">AI Interview History</div>
                                        <span className="text-[0.68rem] font-semibold bg-indigo-50 text-indigo-600 border border-indigo-100 rounded-full px-2 py-0.5">
                                            {currentAttemptNumber} attempt{currentAttemptNumber !== 1 ? 's' : ''}
                                        </span>
                                    </div>
                                    <div className="divide-y divide-slate-100">
                                        {previousAiInterviews.map((attempt, idx) => {
                                            const interviewId = attempt.interview?.id || attempt.interviewId;
                                            const date = attempt.interview?.createdAt || attempt.reassignedAt;
                                            return (
                                                <div key={attempt.assignmentId || idx} className="px-3.5 py-2.5 text-xs flex items-center justify-between">
                                                    <div>
                                                        <div className="font-semibold text-slate-700">Attempt {idx + 1} (Superseded)</div>
                                                        {date && <div className="text-[0.68rem] text-slate-400 mt-0.5">{formatISTDateTime(date)}</div>}
                                                    </div>
                                                    {attempt.archived && interviewId ? (
                                                        <button type="button" className={`${btnSecondary} text-xs py-1 px-2.5`} onClick={() => setArchivedReportAssignment({ interview: attempt.interview })}>
                                                            View Report
                                                        </button>
                                                    ) : (
                                                        <span className="text-[0.68rem] text-slate-400 italic">No report</span>
                                                    )}
                                                </div>
                                            );
                                        })}
                                        {assignment?.interview?.id && (
                                            <div className="px-3.5 py-2.5 text-xs flex items-center justify-between bg-indigo-50/50">
                                                <div>
                                                    <div className="font-semibold text-indigo-900">Attempt {currentAttemptNumber} (Current)</div>
                                                    {assignment.completeBy && <div className="text-[0.68rem] text-slate-400 mt-0.5">Deadline: {formatISTDateTime(assignment.completeBy)}</div>}
                                                </div>
                                                <button type="button" className={`${btnPrimary} text-xs py-1 px-2.5`} onClick={() => { handleSelectTab('ai_interview'); setAiInterviewTab('report'); }}>
                                                    View Report
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            );
                        })()}

                        {/* Shortlist decision: the same window My Reviews opens, so both screens do and show the same thing */}
                        {canDecide && (['shortlist', 'ats_review', 'applied'].includes(app.pipelineStage) || currentStageKey === 'shortlist') && (
                            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                                <div className="text-[0.72rem] font-bold text-slate-500 uppercase tracking-wider mb-1">Shortlist Decision</div>
                                <div className="text-xs text-slate-500 mb-3">
                                    Review the profile and ATS score. Shortlist this candidate to configure and forward the AI assessment.
                                </div>
                                <div className="grid grid-cols-3 gap-2">
                                    <button className={`${btnSuccess} flex-col h-auto py-2.5 gap-1`} onClick={() => setDecisionPanel({ decision: 'shortlist' })}>
                                        <FontAwesomeIcon icon={faCheck} /><span>Shortlist & Assign AI</span>
                                    </button>
                                    <button className={`${btnBase} flex-col h-auto py-2.5 gap-1 bg-amber-50 border border-amber-200 text-amber-700 hover:bg-amber-100 text-xs`} onClick={() => setDecisionPanel({ decision: 'hold' })}>
                                        <FontAwesomeIcon icon={faPause} /><span>Hold</span>
                                    </button>
                                    <button className={`${btnDanger} flex-col h-auto py-2.5 gap-1`} onClick={() => setDecisionPanel({ decision: 'reject' })}>
                                        <FontAwesomeIcon icon={faXmark} /><span>Reject</span>
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* Review stages (Shortlist, Tech Team Review, etc.) */}
                        {(['shortlist', 'ats_review', 'applied', 'tech_team_review', 'chat_review', 'video_review', 'management_round'].includes(app.pipelineStage) || currentStageKey === 'shortlist') && (() => {
                            const reviewSubmitted = !!(currentStageAssignment?.submittedAt);
                            const assignedReviewerUser = currentStageAssignment ? staffUsers.find(u => u.id === currentStageAssignment.reviewerId) : null;
                            const recMeta = {
                                hire: { cls: 'bg-emerald-50 border-emerald-200 text-emerald-700', label: 'Hire / Advance' },
                                reject: { cls: 'bg-red-50 border-red-200 text-red-700', label: 'Reject' },
                                hold: { cls: 'bg-amber-50 border-amber-200 text-amber-700', label: 'On Hold' },
                            };
                            const rec = currentStageAssignment?.recommendation ? recMeta[currentStageAssignment.recommendation] : null;

                            return (
                                <div className="space-y-3">
                                    {currentStageAssignment ? (
                                        <div className={`border rounded-xl p-3.5 ${rec ? rec.cls : 'bg-slate-50 border-slate-200'}`}>
                                            <div className="flex items-center justify-between">
                                                <div className="min-w-0">
                                                    <div className="text-[0.68rem] font-bold uppercase tracking-wider text-slate-400 mb-0.5">
                                                        {reviewSubmitted ? 'Review Received' : 'Review Requested'}
                                                    </div>
                                                    <div className="text-sm font-semibold text-slate-800 truncate">{assignedReviewerUser?.name || 'Staff Member'}</div>
                                                    {assignedReviewerUser?.email && <div className="text-[0.7rem] text-slate-400">{assignedReviewerUser.email}</div>}
                                                </div>
                                                <div className="flex-shrink-0 ml-2">
                                                    {reviewSubmitted ? (
                                                        <span className={`text-[0.68rem] font-bold px-2 py-0.5 rounded-full border ${rec ? rec.cls : 'bg-slate-100 border-slate-200 text-slate-600'}`}>
                                                            {rec ? rec.label : 'Reviewed'}
                                                        </span>
                                                    ) : (
                                                        <span className="text-[0.68rem] font-bold px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-700">Awaiting</span>
                                                    )}
                                                </div>
                                            </div>
                                            {reviewSubmitted && currentStageAssignment.feedback && (
                                                <p className="mt-2 pt-2 border-t text-xs text-slate-600 italic">"{currentStageAssignment.feedback}"</p>
                                            )}
                                            {reviewSubmitted && currentStageAssignment.submittedAt && (
                                                <div className="text-[0.65rem] text-slate-400 mt-1">Submitted {formatISTDate(currentStageAssignment.submittedAt)}</div>
                                            )}
                                            {!reviewSubmitted && <div className="text-[0.7rem] text-slate-400 mt-1">Waiting for feedback...</div>}
                                        </div>
                                    ) : (
                                        <div className="text-xs text-slate-400 italic py-1">No reviewer assigned for this stage yet.</div>
                                    )}

                                    {isCurrentStageReviewer && !reviewSubmitted && (
                                        <div className="bg-blue-50 border border-blue-200 rounded-xl p-3.5">
                                            <div className="text-xs font-bold text-blue-700 mb-2">Review Requested — Share your feedback</div>
                                            <button className={`${btnPrimary} ${btnLg} w-full`} onClick={() => setDecisionPanel({ decision: 'shortlist' })}>Review Now</button>
                                        </div>
                                    )}

                                    {isCurrentStageReviewer && reviewSubmitted && (
                                        <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 text-xs font-semibold text-emerald-700">
                                            Your review has been submitted.
                                        </div>
                                    )}

                                    {canManageAiFlow && (['shortlist', 'ats_review', 'applied', 'tech_team_review'].includes(app.pipelineStage) || currentStageKey === 'shortlist') && (
                                        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5">
                                            <div className="text-[0.72rem] font-bold text-slate-500 uppercase tracking-wider mb-2">
                                                {currentStageAssignment ? 'Change Reviewer' : 'Request Peer / Technical Review'}
                                            </div>
                                            <select
                                                value={reviewerForm.reviewerId}
                                                onChange={e => setReviewerForm({ ...reviewerForm, reviewerId: e.target.value })}
                                                className="w-full h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-700 outline-none mb-2"
                                            >
                                                <option value="">Select Staff Member...</option>
                                                {staffUsers.filter(u => u.role === 'employee').map(u => <option key={u.id} value={u.id}>{u.name} — {u.email}</option>)}
                                            </select>
                                            <button className={`${btnSecondary} ${btnLg} w-full`} onClick={() => handleAssignReviewer(app.pipelineStage)}>
                                                {currentStageAssignment ? 'Reassign Reviewer' : 'Send Review Request'}
                                            </button>
                                        </div>
                                    )}
                                </div>
                            );
                        })()}

                        {/* Real Interview / Management Round */}
                        {['real_interview', 'management_round'].includes(app.pipelineStage) && (
                            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-3">
                                {(isInternalStaff || isAssigned) && (
                                    <>
                                        <div>
                                            <label className={labelCls}>Meeting Link</label>
                                            <div className="flex gap-2">
                                                <input
                                                    value={meetingLink || app.meetingLink || ''}
                                                    onChange={e => setMeetingLink(e.target.value)}
                                                    placeholder="Teams / Zoom URL"
                                                    className={`${inputCls} flex-1`}
                                                />
                                                <button className={btnSecondary} onClick={handleSetMeetingLink}>Save</button>
                                            </div>
                                        </div>
                                        {!recordingOff && (
                                        <div className="border-t border-slate-200 pt-3">
                                            <div className="text-xs font-bold text-slate-600 mb-2">Or use built-in video interview room</div>
                                            {!videoRoomLinks ? (
                                                <div className="space-y-2">
                                                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                                        <div>
                                                            <label className={labelCls}>Date <span className="text-red-500">*</span></label>
                                                            <input aria-label="Date"
                                                                type="date"
                                                                value={roomDate}
                                                                onChange={e => setRoomDate(e.target.value)}
                                                                className={inputCls}
                                                                required
                                                            />
                                                        </div>
                                                        <div>
                                                            <label className={labelCls}>Start Time <span className="text-red-500">*</span></label>
                                                            <input aria-label="Start Time"
                                                                type="time"
                                                                value={roomStartTime}
                                                                onChange={e => setRoomStartTime(e.target.value)}
                                                                className={inputCls}
                                                                required
                                                            />
                                                        </div>
                                                        <div>
                                                            <label className={labelCls}>End Time <span className="text-red-500">*</span></label>
                                                            <input aria-label="End Time"
                                                                type="time"
                                                                value={roomEndTime}
                                                                onChange={e => setRoomEndTime(e.target.value)}
                                                                className={inputCls}
                                                                required
                                                            />
                                                        </div>
                                                    </div>
                                                    <button className={`${btnPrimary} w-full`} onClick={handleCreateVideoRoom} disabled={creatingRoom || !roomDate || !roomStartTime}>
                                                        <FontAwesomeIcon icon={faVideo} className="text-[0.65rem]" />
                                                        {creatingRoom ? 'Scheduling…' : 'Schedule Video Room'}
                                                    </button>
                                                </div>
                                            ) : (
                                                <div className="space-y-2">
                                                    <div className="text-xs font-semibold text-emerald-700">Room scheduled! Share these links:</div>
                                                    {videoRoomLinks.scheduledAt && (
                                                        <div className="text-xs text-slate-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-1.5 font-bold">
                                                            {videoRoomLinks.date && videoRoomLinks.startTime ? `${videoRoomLinks.date} · ${videoRoomLinks.startTime} – ${videoRoomLinks.endTime || ''}` : formatISTDateTime(videoRoomLinks.scheduledAt)}
                                                        </div>
                                                    )}
                                                    <div className="flex gap-2">
                                                        <a href={videoRoomLinks.host} target="_blank" rel="noreferrer" className={`${btnPrimary} flex-1`}>Join as Host</a>
                                                        <button className={`${btnSecondary} flex-1`} onClick={() => { navigator.clipboard.writeText(videoRoomLinks.guest); toast('Candidate link copied.', 'success', 4000); }}>
                                                            Copy Candidate Link
                                                        </button>
                                                    </div>
                                                    <button className="text-xs text-slate-400 hover:text-slate-600 cursor-pointer" onClick={() => { setVideoRoomLinks(null); setRoomDate(''); }}>
                                                        Schedule another room
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                        )}
                                    </>
                                )}
                                {app.meetingLink && (
                                    <a href={app.meetingLink} target="_blank" rel="noreferrer" className={`${btnSecondary} w-full`}>Join Meeting</a>
                                )}
                                {isInternalStaff && (
                                    <button className={`${btnSuccess} ${btnLg} w-full`} onClick={handleAdvanceStage} disabled={advancing}>Interview Complete → Advance Stage</button>
                                )}
                            </div>
                        )}

                        {/* Document Check */}
                        {isInternalStaff && app.pipelineStage === 'document_check' && (
                            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-3">
                                <div>
                                    <label className={labelCls}>Upload Background Docs (PDF, up to {MAX_UPLOAD_LABEL})</label>
                                    <input type="file" aria-label="Upload background documents" accept=".pdf,application/pdf" onChange={handleDocumentUpload} className="w-full text-sm text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-slate-100 file:text-slate-700 cursor-pointer" />
                                    {uploadingDoc && <div className="text-xs text-slate-400 mt-1">Uploading...</div>}
                                </div>
                                <div className="space-y-1">
                                    {parseStoredJSON(app.documentUrls, []).map((doc, i) => (
                                        <a key={i} href={doc.url} target="_blank" rel="noreferrer" className="block text-xs text-indigo-600 underline">{doc.fileName}</a>
                                    ))}
                                </div>
                                <button className={`${btnSuccess} ${btnLg} w-full`} onClick={handleAdvanceStage} disabled={advancing}>Verify & Advance →</button>
                            </div>
                        )}

                        {/* Closing / Terminal Buttons */}
                        {canManageAiFlow && app.pipelineStage === 'closing' && app.status !== 'hired' && (
                            <div className="flex gap-2 pt-2 border-t border-slate-100">
                                <button className={`${btnSuccess} ${btnLg} flex-1`} onClick={() => handleStatusChange('hired')}>Mark as Hired</button>
                                <button className={`${btnDanger} ${btnLg} flex-1`} onClick={() => handleStatusChange('rejected')}>Reject</button>
                            </div>
                        )}
                    </div>
                </Section>
            )}
        </div>
    );

    const renderLockedClientTracker = () => (
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center shadow-xs">
            <div className="w-12 h-12 bg-amber-50 border border-amber-200 text-amber-600 rounded-full flex items-center justify-center mx-auto mb-3">
                <Lock className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-slate-900 mb-1">Client Tracker is Locked</h3>
            <p className="text-sm text-slate-500 max-w-md mx-auto mb-4">
                This candidate has not been forwarded to the client yet. Forward the candidate to the client via the Pipeline & Reviews tab to unlock interview scheduling, chat, and client feedback.
            </p>
            <button
                type="button"
                onClick={() => handleSelectTab('pipeline_actions')}
                className={btnPrimary}
            >
                Go to Pipeline & Reviews
            </button>
        </div>
    );

    const renderClientFeedbackSummaryCard = () => (
        <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
            <div className="flex items-center justify-between mb-3">
                <h4 className="text-sm font-bold text-slate-900">Client Feedback Summary</h4>
                <button
                    className="text-xs text-indigo-600 hover:text-indigo-500 font-semibold cursor-pointer"
                    onClick={() => navigate(`/admin/applications/${id}/client-feedback`)}
                >
                    {clientFeedback ? 'Edit' : 'Add'}
                </button>
            </div>
            {clientFeedback ? (
                <div className="space-y-2">
                    {clientFeedback.decision && (
                        <span className={`inline-block text-[0.72rem] font-bold px-2.5 py-0.5 rounded-full border ${clientFeedback.decision === 'selected' ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-red-50 border-red-200 text-red-600'}`}>
                            Decision: {clientFeedback.decision.toUpperCase()}
                        </span>
                    )}
                    {clientFeedback.overallRating > 0 && (
                        <div className="text-xs text-slate-700">
                            Overall Rating: <strong>{clientFeedback.overallRating}/10</strong>
                        </div>
                    )}
                    {clientFeedback.feedback && (
                        <p className="text-xs text-slate-600 italic bg-slate-50 p-2.5 rounded-lg border border-slate-100">
                            "{clientFeedback.feedback}"
                        </p>
                    )}
                </div>
            ) : (
                <div className="text-xs text-slate-400 py-3 text-center">
                    No client feedback recorded yet.
                </div>
            )}
        </div>
    );

    const renderSubmissionPackageCard = () => (
        <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
            <div className="flex items-center justify-between mb-3">
                <div className="text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider">Submission Package</div>
                <button
                    className={btnSecondary}
                    onClick={() => {
                        const url = `${window.location.origin}/admin/candidate/${id}`;
                        navigator.clipboard.writeText(url).then(() => {
                            setCopiedLink(true);
                            setTimeout(() => setCopiedLink(false), 2000);
                        });
                    }}
                >
                    <FontAwesomeIcon icon={faClipboard} className="text-[0.65rem] mr-1" />
                    {copiedLink ? 'Copied!' : 'Copy Summary Link'}
                </button>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
                <PackageTile title="Resume">
                    {resumeViewerUrl
                        ? <a href={resolvedResumeUrl || resumeViewerUrl} target="_blank" rel="noreferrer" className={btnSecondary}>View Resume</a>
                        : <span className="text-xs text-slate-400">Not available</span>}
                </PackageTile>
                <PackageTile title="AI Report">
                    {assignment?.interview?.id ? (
                        <button className={btnSecondary} onClick={() => { handleSelectTab('ai_interview'); setAiInterviewTab('report'); }}>View Report</button>
                    ) : <span className="text-xs text-slate-400">No interview</span>}
                </PackageTile>
                {hasPermission('work_orders', 'edit') && (
                    <PackageTile title="Work Order">
                        <button className={btnSecondary} onClick={() => navigate(`/admin/applications/${id}/work-order`)}>Manage</button>
                    </PackageTile>
                )}
                <PackageTile title="Client Feedback">
                    <button className={btnSecondary} onClick={() => navigate(`/admin/applications/${id}/client-feedback`)}>Feedback</button>
                </PackageTile>
            </div>
        </div>
    );

    const renderClientTracker = () => {
        if (!isSentToClient) {
            return renderLockedClientTracker();
        }

        return (
            <div className="space-y-6">
                {/* Sent to Client / Closing Banner */}
                <div ref={closingSectionRef} className="bg-indigo-50 border border-indigo-200 rounded-2xl p-5 shadow-xs">
                    <div className="flex items-start justify-between gap-4 flex-wrap">
                        <div>
                            <div className="text-[0.7rem] font-bold uppercase tracking-wider text-indigo-700 mb-1">
                                Candidate Sent to Client
                            </div>
                            <div className="text-base font-bold text-slate-900">
                                Profile shared with client organization
                            </div>
                            <p className="text-xs text-slate-500 mt-1 max-w-xl">
                                The candidate dossier and AI assessment report have been submitted. Download the comprehensive report and record client decision below.
                            </p>
                        </div>
                        <div className="flex gap-2 flex-wrap">
                            <button
                                className={btnPrimary}
                                onClick={handleDownloadAiReport}
                                disabled={downloadingAiReport || !assignment?.interview?.id}
                            >
                                <FontAwesomeIcon icon={faDownload} className="text-xs mr-1.5" />
                                {downloadingAiReport ? 'Preparing PDF...' : 'Download Complete Report PDF'}
                            </button>
                            <button
                                className={btnSecondary}
                                onClick={() => navigate(`/admin/applications/${id}/client-feedback`)}
                            >
                                Record Client Decision
                            </button>
                        </div>
                    </div>
                </div>

                {/* 3 Columns Parallel: Interview Round Manager | Candidate Notes & Discussion | Client Feedback Summary */}
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
                    {/* Column 1: Interview Round Manager */}
                    <div className="min-w-0">
                        <CompanyInterviewSchedulerBox
                            application={app}
                            onUpdate={() => {
                                apiClient.get(`/applications/${id}`).then(res => setApp(res.data)).catch(() => {});
                            }}
                        />
                    </div>

                    {/* Column 2: Candidate Notes & Discussion (Shared chat between Company & Staff) */}
                    <div className="min-w-0">
                        <CandidateChatBox applicationId={id} initialNotes={app.notes || []} />
                    </div>

                    {/* Column 3: Client Feedback Summary & Submission Package */}
                    <div className="min-w-0 space-y-6">
                        {renderClientFeedbackSummaryCard()}
                        {renderSubmissionPackageCard()}
                    </div>
                </div>
            </div>
        );
    };

    const renderOfferAndFinancialsSection = () => {
        const brStatus = app.billRateStatus;
        const brCls = {
            accepted: { bg: 'bg-emerald-50', border: 'border-emerald-200', text: 'text-emerald-700', badge: 'bg-emerald-50 border-emerald-200 text-emerald-700' },
            negotiating: { bg: 'bg-amber-50', border: 'border-amber-200', text: 'text-amber-700', badge: 'bg-amber-50 border-amber-200 text-amber-700' },
            rejected: { bg: 'bg-red-50', border: 'border-red-200', text: 'text-red-700', badge: 'bg-red-50 border-red-200 text-red-700' },
            pending: { bg: 'bg-indigo-50', border: 'border-indigo-200', text: 'text-indigo-700', badge: 'bg-indigo-50 border-indigo-200 text-indigo-700' },
        }[brStatus] || { bg: 'bg-slate-50', border: 'border-slate-200', text: 'text-slate-700', badge: 'bg-slate-100 border-slate-200 text-slate-600' };

        return (
            <Section title="Offer & Financials">
                {/* Selection Email */}
                <div className="mb-4 pb-4 border-b border-slate-100">
                    <div className="text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider mb-2">Selection Email</div>
                    {app.selectionEmailSentAt ? (
                        <div className="px-3 py-2 bg-emerald-50 border border-emerald-200 rounded-lg text-xs font-semibold text-emerald-700">
                            Sent on {formatISTDate(app.selectionEmailSentAt)}
                        </div>
                    ) : (
                        <button className={`${btnPrimary} ${btnLg} w-full`} onClick={() => setShowSelectionEmailConfirm(true)} disabled={emailSending}>
                            <FontAwesomeIcon icon={faEnvelope} className="text-[0.65rem] mr-1" />
                            {emailSending ? 'Sending...' : 'Send Selection Email'}
                        </button>
                    )}
                </div>

                {/* Bill Rate */}
                <div className="mb-4 pb-4 border-b border-slate-100">
                    <div className="text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider mb-2 flex items-center gap-2">
                        Bill Rate (C2H)
                        {brStatus && (
                            <span className={`text-[0.68rem] font-bold px-2 py-0.5 rounded-full border capitalize ${brCls.badge}`}>{brStatus}</span>
                        )}
                    </div>
                    {app.billRate ? (
                        <div className="mb-2">
                            <div className={`px-3 py-2 rounded-lg border font-bold text-sm mb-2 ${brCls.bg} ${brCls.border} ${brCls.text}`}>{app.billRate}</div>
                            {brStatus !== 'accepted' && (
                                <div className="grid grid-cols-3 gap-1.5">
                                    <button className={`${btnSuccess} text-xs`} disabled={offerSaving} onClick={() => handleBillRateStatus('accepted')}>Accept</button>
                                    <button className={btnSecondary} disabled={offerSaving} onClick={() => handleBillRateStatus('negotiating')}>Negotiate</button>
                                    <button className={`${btnDanger} text-xs`} disabled={offerSaving} onClick={() => handleBillRateStatus('rejected')}>Reject</button>
                                </div>
                            )}
                        </div>
                    ) : (
                        <div className="flex gap-2">
                            <input value={offerBillRate} onChange={e => setOfferBillRate(e.target.value)} placeholder="e.g. ₹45 LPA or ₹6,000/day" className={`${inputCls} flex-1`} />
                            <button className={btnPrimary} onClick={handleSetOffer} disabled={offerSaving}>Set</button>
                        </div>
                    )}
                </div>

                {/* PO & DOJ */}
                <div>
                    <div className="text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider mb-2">PO & Date of Joining</div>
                    {(app.purchaseOrderNo || app.dateOfJoining) && (
                        <div className="grid grid-cols-2 gap-2 mb-3">
                            {app.purchaseOrderNo && (
                                <div className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg">
                                    <div className="text-[0.65rem] text-slate-400 font-bold uppercase mb-0.5">PO No.</div>
                                    <div className="text-sm font-bold text-slate-900">{app.purchaseOrderNo}</div>
                                </div>
                            )}
                            {app.dateOfJoining && (
                                <div className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg">
                                    <div className="text-[0.65rem] text-slate-400 font-bold uppercase mb-0.5">Date of Joining</div>
                                    <div className="text-sm font-bold text-slate-900">{formatISTDate(app.dateOfJoining)}</div>
                                </div>
                            )}
                        </div>
                    )}
                    <div className="space-y-2">
                        <input value={poForm.purchaseOrderNo} onChange={e => setPoForm(f => ({ ...f, purchaseOrderNo: e.target.value }))} placeholder="Purchase Order No." className={inputCls} />
                        <input aria-label="Date of joining" type="date" value={poForm.dateOfJoining} onChange={e => setPoForm(f => ({ ...f, dateOfJoining: e.target.value }))} className={inputCls} />
                        <button className={`${btnPrimary} ${btnLg} w-full`} onClick={handleSetPO} disabled={poSaving}>
                            {poSaving ? 'Saving...' : 'Save PO & DOJ'}
                        </button>
                    </div>
                </div>
            </Section>
        );
    };

    const renderFollowUpLogSection = () => (
        <Section title="Follow-up Log">
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 mb-4">
                <textarea
                    value={followUpForm.note}
                    onChange={e => setFollowUpForm(f => ({ ...f, note: e.target.value }))}
                    placeholder="How is the candidate settling in? Any updates..."
                    rows={2}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm text-slate-700 resize-vertical outline-none focus:ring-2 focus:ring-indigo-400 mb-2 placeholder:text-slate-400"
                />
                <div className="flex gap-2 items-end">
                    <div className="flex-1">
                        <label className={labelCls}>Next Follow-up Date</label>
                        <input aria-label="Next Follow-up Date" type="date" value={followUpForm.nextFollowUpDate} onChange={e => setFollowUpForm(f => ({ ...f, nextFollowUpDate: e.target.value }))} className={inputCls} />
                    </div>
                    <button className={`${btnPrimary} h-10 px-4 text-xs self-end`} onClick={handleAddFollowUp} disabled={followUpSaving}>
                        {followUpSaving ? 'Saving...' : 'Log Follow-up'}
                    </button>
                </div>
            </div>

            {app.nextFollowUpDate && (() => {
                const d = new Date(app.nextFollowUpDate);
                const now = new Date();
                const isOverdue = d < now;
                const isToday = d.toDateString() === now.toDateString();
                const cls = isOverdue ? 'bg-red-50 border-red-200 text-red-600' : isToday ? 'bg-amber-50 border-amber-200 text-amber-700' : 'bg-blue-50 border-blue-200 text-blue-700';
                const label = isOverdue ? 'Overdue' : isToday ? 'Due Today' : 'Upcoming';
                return (
                    <div className={`flex items-center justify-between border rounded-lg px-3 py-2 mb-3 ${cls}`}>
                        <span className="text-xs font-semibold">Next follow-up: {formatISTDate(d)}</span>
                        <span className="text-[0.68rem] font-bold">{label}</span>
                    </div>
                );
            })()}

            {(() => {
                const entries = asArray(parseStoredJSON(app.followUpNotes, []));
                if (entries.length === 0) return (
                    <div className="text-xs text-slate-400 text-center py-3">No follow-ups logged yet.</div>
                );
                return entries.map((entry, i) => (
                    <div key={entry.id || i} className="px-3 py-2.5 bg-white border border-slate-100 rounded-lg mb-2">
                        <div className="text-sm text-slate-700 leading-relaxed">{entry.note}</div>
                        <div className="flex justify-between mt-1.5 text-[0.68rem] text-slate-400">
                            <span>{entry.addedByName || 'Staff'} · {formatISTDate(entry.createdAt)}</span>
                            {entry.nextFollowUpDate && (
                                <span className="text-indigo-600 font-semibold">Next: {formatISTDate(entry.nextFollowUpDate)}</span>
                            )}
                        </div>
                    </div>
                ));
            })()}
        </Section>
    );

    const renderOfferAndNotes = (isFullView = false) => {
        if (isFullView) {
            return (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
                    <div className="space-y-6">
                        <AdminCandidateNotesBox applicationId={id} />
                    </div>
                    <div className="space-y-6">
                        {renderOfferAndFinancialsSection()}
                        {renderFollowUpLogSection()}
                    </div>
                </div>
            );
        }

        return (
            <div className="space-y-4">
                {/* Interview Assessment */}
                {canViewReport && !showInlineAiReport && (assignment?.interview?.aiReport || assignment?.chatCompleted) && (
                    <Section title="Interview Assessment">
                        {assignment?.interview?.aiReport ? (
                            <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl">
                                <div className="text-sm text-slate-700 mb-2.5"><strong>Report Available:</strong> An AI assessment is ready for review.</div>
                                <button className={`${btnPrimary} ${btnLg}`} onClick={() => { handleSelectTab('ai_interview'); setAiInterviewTab('report'); }}>View Assessment & Transcript</button>
                            </div>
                        ) : assignment?.chatCompleted ? (
                            <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl">
                                <div className="text-sm text-slate-700 mb-2.5"><strong>Status:</strong> Chat Round Completed. Transcript ready but no final aggregated report yet.</div>
                                <button className={btnSecondary} onClick={() => { handleSelectTab('ai_interview'); setAiInterviewTab('report'); }}>View Transcript</button>
                            </div>
                        ) : null}
                    </Section>
                )}

                {/* Offer & Financials */}
                {(isCandidateSelected || app.pipelineStage === 'closing' || app.status === 'hired') && renderOfferAndFinancialsSection()}

                {/* Follow-up Log */}
                {renderFollowUpLogSection()}

                {/* Candidate Notes Box */}
                <AdminCandidateNotesBox applicationId={id} />
            </div>
        );
    };

    return (
        <AdminLayout>
            {/* ── Compact Floating Frozen Header (Visible when Scrolled Down) ── */}
            <div
                className={`fixed top-16 left-0 md:left-[240px] right-0 z-30 bg-white/95 backdrop-blur-md border-b border-slate-200 shadow-md transition-all duration-200 ease-in-out ${
                    showStickyHeader
                        ? 'translate-y-0 opacity-100 pointer-events-auto'
                        : '-translate-y-full opacity-0 pointer-events-none'
                }`}
            >
                <div className="px-6 py-2 flex items-center justify-between gap-3 border-b border-slate-100/80">
                    {/* Left: Candidate Info Snapshot */}
                    <div className="flex items-center gap-2.5 min-w-0">
                        {candidatePhoto ? (
                            <img
                                src={candidatePhoto}
                                alt={app.candidate?.name || 'Candidate'}
                                className="w-8 h-8 rounded-lg object-cover border border-slate-200 shrink-0 shadow-xs"
                            />
                        ) : (
                            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-white font-bold text-xs shrink-0 shadow-xs">
                                {(app.candidate?.name || app.candidate?.email || '?').charAt(0).toUpperCase()}
                            </div>
                        )}
                        <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                                <h2 className="text-sm font-bold text-slate-900 truncate">
                                    {app.candidate?.name || 'Candidate'}
                                </h2>
                                {app.job?.title && (
                                    <span className="text-xs text-slate-500 truncate hidden sm:inline">
                                        · Applying for: <strong className="text-slate-700">{app.job.title}</strong>
                                    </span>
                                )}
                            </div>
                            <div className="text-[0.7rem] text-slate-400 truncate hidden md:block">
                                {app.candidate?.email}
                                {app.candidate?.phone && ` · ${app.candidate.phone}`}
                                {app.candidate?.location && ` · ${app.candidate.location}`}
                            </div>
                        </div>
                    </div>

                    {/* Right: Badges & Back to Top button */}
                    <div className="flex items-center gap-2 shrink-0">
                        <StatusBadge status={app.status} />
                        {/* The detailed score and its band, not the banded atsScore. */}
                        {!staffScreeningPending && <HeadlineScore source={atsBreakdown} legacyScore={app.atsScore} />}
                        <button
                            type="button"
                            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
                            className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 hover:text-indigo-600 transition-colors"
                            title="Scroll back to top of candidate page"
                        >
                            <span>↑ Top</span>
                        </button>
                    </div>
                </div>

                {/* Compact Pipeline Stages Strip */}
                <div className="px-6 py-1.5 bg-slate-50/90 border-t border-slate-100 flex flex-wrap items-center gap-1 text-xs">
                    <span className="text-[0.65rem] font-bold text-slate-400 uppercase tracking-wider shrink-0 mr-1">
                        Stage:
                    </span>
                    <div className="flex flex-wrap items-center gap-1">
                        {pipelineStagesInfo.stages.map((stage, idx) => {
                            const isPast = idx < pipelineStagesInfo.currentIndex;
                            const isCurrent = idx === pipelineStagesInfo.currentIndex || (pipelineStagesInfo.currentIndex === -1 && idx === pipelineStagesInfo.stages.length - 1 && app.pipelineStage === 'closing');
                            const mappedTab = (stage.key === 'client_submission' || stage.key === 'company_round') && !isSentToClient
                                ? 'pipeline_actions'
                                : getTabForPipelineStage(stage.key);
                            return (
                                <button
                                    key={stage.key}
                                    type="button"
                                    onClick={() => handleSelectTab(mappedTab)}
                                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[0.68rem] font-semibold transition-all cursor-pointer ${
                                        isCurrent
                                            ? 'bg-indigo-600 text-white shadow-xs font-bold ring-2 ring-indigo-200'
                                            : isPast
                                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100'
                                            : 'bg-white text-slate-500 border border-slate-200/80 hover:bg-slate-50'
                                    }`}
                                    title={`${stage.label} (${isCurrent ? 'Current Stage' : isPast ? 'Completed' : 'Upcoming'}) — Click to view`}
                                >
                                    <span className={`w-3.5 h-3.5 rounded-full flex items-center justify-center text-[0.52rem] font-bold ${
                                        isCurrent
                                            ? 'bg-white text-indigo-700'
                                            : isPast
                                            ? 'bg-emerald-500 text-white'
                                            : 'bg-slate-200 text-slate-500'
                                    }`}>
                                        {isPast ? <FontAwesomeIcon icon={faCheck} className="text-[0.45rem]" /> : idx + 1}
                                    </span>
                                    <span className="truncate max-w-[120px]">{stage.label}</span>
                                </button>
                            );
                        })}
                    </div>
                </div>

                {/* Compact Category Navigation Strip in Sticky Header */}
                <div className="px-6 py-1 bg-white border-t border-slate-100 flex flex-wrap items-center gap-1 text-xs">
                    <span className="text-[0.65rem] font-bold text-slate-400 uppercase tracking-wider shrink-0 mr-1">
                        Category:
                    </span>
                    <div className="flex flex-wrap items-center gap-1">
                        {TABS.map((cat) => {
                            const Icon = cat.icon;
                            const isDisabled = cat.id === 'client_rounds' && !isSentToClient;
                            const isActive = activeTab === cat.id;
                            const badge = getTabBadge(cat.id);
                            return (
                                <button
                                    key={`sticky-${cat.id}`}
                                    type="button"
                                    onClick={() => handleSelectTab(cat.id)}
                                    disabled={isDisabled}
                                    className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[0.67rem] font-semibold transition-all ${
                                        isDisabled
                                            ? 'bg-slate-100 text-slate-400 cursor-not-allowed opacity-50'
                                            : isActive
                                            ? 'bg-indigo-600 text-white shadow-xs font-bold cursor-pointer'
                                            : 'text-slate-600 hover:text-indigo-600 hover:bg-slate-100 bg-slate-50 cursor-pointer'
                                    }`}
                                    title={isDisabled ? 'Disabled: Candidate has not been sent to client yet' : cat.label}
                                >
                                    {isDisabled ? (
                                        <Lock className="w-3 h-3 text-slate-400" />
                                    ) : (
                                        <Icon className={`w-3 h-3 ${isActive ? 'text-white' : 'text-slate-400'}`} />
                                    )}
                                    <span>{cat.label}</span>
                                    {badge && (
                                        <span className={`text-[0.6rem] px-1 py-0.2 rounded-full font-bold ${
                                            isDisabled
                                                ? 'bg-slate-200 text-slate-500'
                                                : isActive
                                                ? 'bg-white/20 text-white'
                                                : 'text-slate-400'
                                        }`}>
                                            {badge}
                                        </span>
                                    )}
                                </button>
                            );
                        })}
                    </div>
                </div>
            </div>

            {/* Page Header */}
            <div className="flex items-start justify-between mb-5 flex-wrap gap-4">
                <div className="flex items-start gap-4">
                    {/* Fixed Pre-Defined Size Candidate Live Selfie Photo */}
                    {candidatePhoto ? (
                        <div className="relative shrink-0">
                            <div 
                                onClick={() => setShowSelfieModal(true)}
                                className="w-24 h-24 sm:w-28 sm:h-28 rounded-2xl overflow-hidden border-2 border-slate-200 shadow-sm bg-slate-100 cursor-pointer group hover:border-indigo-400 transition-all hover:shadow-md"
                                title="Click to view full selfie photo"
                            >
                                <img
                                    src={candidatePhoto}
                                    alt={app.candidate?.name || 'Candidate selfie'}
                                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                                    />
                                <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white text-xs font-semibold rounded-2xl">
                                    View
                                </div>
                            </div>
                            <span className="absolute -bottom-2 -right-1 bg-emerald-500 text-white text-[0.62rem] font-bold px-2 py-0.5 rounded-full shadow-xs uppercase tracking-tight flex items-center gap-1 border-2 border-white">
                                <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                                Live Selfie
                            </span>
                        </div>
                    ) : (
                        <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-white font-bold text-2xl shadow-sm shrink-0">
                            {(app.candidate?.name || app.candidate?.email || '?').charAt(0).toUpperCase()}
                        </div>
                    )}

                    <div>
                        <button onClick={() => navigate(-1)} className={`${btnSecondary} mb-2`}>
                            <FontAwesomeIcon icon={faArrowLeft} className="text-[0.65rem]" />
                            Back
                        </button>
                        <h1 className="text-[1.6rem] font-bold text-slate-900 tracking-tight">{app.candidate?.name || 'Candidate'}</h1>
                        <div className="text-sm text-slate-500 mt-1">
                            {app.candidate?.email}{app.candidate?.phone && ` · ${app.candidate.phone}`}
                            {app.candidate?.location && ` · ${app.candidate.location}`}
                        </div>
                        <div className="text-xs text-slate-400 mt-1">
                            Applying for: <strong className="text-slate-700">{app.job?.title || '—'}</strong>
                            {app.job?.id && <span className="font-mono ml-1.5 bg-slate-100 px-1.5 py-0.5 rounded text-[0.7rem]">#{app.job.id.slice(-6).toUpperCase()}</span>}
                        </div>
                    </div>
                </div>

                <div className="flex gap-2 items-center flex-wrap">
                    <button onClick={() => setShowActivityModal(true)} className={btnSecondary}>Activity Log</button>
                    <button onClick={() => navigate(`/admin/candidate-profile/${app.candidate?.id}`)} className={btnSecondary}>History & Profile</button>
                    <StatusBadge status={app.status} />
                    {!staffScreeningPending && <HeadlineScore source={atsBreakdown} legacyScore={app.atsScore} />}
                    {/* Cohort: what the recruiter recorded, for the job's adverse-impact
                        check. Free text, saved on blur; blank removes it. */}
                    <label className="flex items-center gap-1.5 text-xs text-slate-500" title="Cohort for adverse-impact monitoring — e.g. sourcing channel. Never inferred from the resume.">
                        <span className="font-semibold">Cohort</span>
                        <input
                            value={cohortDraft}
                            onChange={(e) => setCohortDraft(e.target.value)}
                            onBlur={handleCohortSave}
                            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                            maxLength={60}
                            placeholder="e.g. referral"
                            disabled={cohortSaving}
                            className="h-8 w-36 px-2.5 rounded-lg border border-slate-200 bg-white text-slate-800 text-xs outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent placeholder:text-slate-400"
                        />
                    </label>
                </div>
            </div>

            {/* Review Focus Banner */}
            {reviewFocus && isCurrentStageReviewer && (
                <div className="bg-blue-50 border border-blue-200 rounded-2xl px-5 py-4 mb-5 flex items-center justify-between gap-4 flex-wrap">
                    <div>
                        <div className="text-[0.72rem] font-bold text-blue-600 uppercase tracking-wider mb-1">Review Focus</div>
                        <div className="text-sm font-semibold text-blue-900">You are reviewing the {formatLabel(app.pipelineStage)} stage for this candidate.</div>
                        <div className="text-xs text-slate-500 mt-1">The decision form is in the right panel. Start with the AI assessment when it is available.</div>
                    </div>
                    {['ai_review', 'chat_review', 'video_review'].includes(app.pipelineStage) && assignment?.interview?.id && !showInlineAiReport && (
                        <button className={btnPrimary} onClick={() => setShowReportModal(true)}>Open AI Report</button>
                    )}
                </div>
            )}

            {/* Sent to Client Banner */}
            {sentToClientBanner && (
                <div className="bg-emerald-50 border border-emerald-300 rounded-2xl px-5 py-4 mb-5 flex items-center gap-3">
                    <div className="w-8 h-8 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-600 flex-shrink-0">
                        <FontAwesomeIcon icon={faCheck} />
                    </div>
                    <div>
                        <div className="text-sm font-bold text-emerald-800">Application moved to Closing stage</div>
                        <div className="text-xs text-emerald-600 mt-0.5">Download the complete report and record the client decision below.</div>
                    </div>
                </div>
            )}

            {/* Pipeline Stepper (Interactive — click any stage to open its details) */}
            <div className="bg-white border border-slate-200/90 rounded-2xl p-3.5 mb-4 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                <div className="flex items-center justify-between mb-2.5 pb-2 border-b border-slate-100 text-xs">
                    <span className="font-bold text-slate-500 uppercase tracking-wider text-[0.68rem]">
                        Candidate Pipeline Journey
                    </span>
                    <span className="text-slate-400 text-[0.72rem] hidden sm:inline">
                        Click any stage below to jump directly to its stage actions & details
                    </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
                    {pipelineStagesInfo.stages.map((stage, idx) => {
                        const isPast = idx < pipelineStagesInfo.currentIndex;
                        const isCurrent = idx === pipelineStagesInfo.currentIndex || (pipelineStagesInfo.currentIndex === -1 && idx === pipelineStagesInfo.stages.length - 1 && app.pipelineStage === 'closing');
                        const mappedTab = (stage.key === 'client_submission' || stage.key === 'company_round') && !isSentToClient
                            ? 'pipeline_actions'
                            : getTabForPipelineStage(stage.key);
                        const isTabActive = activeTab === mappedTab;
                        return (
                            <button
                                key={stage.key}
                                type="button"
                                onClick={() => handleSelectTab(mappedTab)}
                                className={`flex flex-col items-center justify-between p-2.5 rounded-xl border text-center transition-all cursor-pointer group min-w-0 ${
                                    isCurrent
                                        ? 'bg-indigo-50/90 border-indigo-400 ring-2 ring-indigo-500/20 shadow-xs'
                                        : isTabActive
                                        ? 'bg-indigo-50/40 border-indigo-200'
                                        : isPast
                                        ? 'bg-emerald-50/40 border-emerald-200/80 hover:bg-emerald-50'
                                        : 'bg-slate-50/70 border-slate-200/70 hover:bg-slate-100/80'
                                }`}
                                title={`Stage ${idx + 1}: ${stage.label} — Click to view details`}
                            >
                                <div className="flex items-center justify-between w-full mb-1">
                                    <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[0.62rem] font-bold border ${
                                        isPast
                                            ? 'bg-emerald-500 border-emerald-500 text-white'
                                            : isCurrent
                                            ? 'bg-indigo-600 border-indigo-600 text-white shadow-xs'
                                            : 'bg-white border-slate-300 text-slate-400'
                                    }`}>
                                        {isPast ? <FontAwesomeIcon icon={faCheck} className="text-[0.5rem]" /> : idx + 1}
                                    </span>
                                    <span className={`text-[0.6rem] font-bold px-1.5 py-0.2 rounded-full ${
                                        isCurrent
                                            ? 'bg-indigo-100 text-indigo-700'
                                            : isPast
                                            ? 'bg-emerald-100 text-emerald-700'
                                            : 'bg-slate-200/70 text-slate-500'
                                    }`}>
                                        {isCurrent ? 'Current' : isPast ? 'Passed' : 'Upcoming'}
                                    </span>
                                </div>
                                <div className={`text-[0.73rem] font-bold leading-tight my-1 line-clamp-2 w-full break-words ${
                                    isCurrent
                                        ? 'text-indigo-950 font-extrabold'
                                        : isPast
                                        ? 'text-emerald-950 font-bold'
                                        : 'text-slate-600 group-hover:text-slate-800'
                                }`}>
                                    {stage.label}
                                </div>
                            </button>
                        );
                    })}
                </div>
            </div>

            {/* ── Category Navigation Bar (Top Menu Bar for Candidate Details) ── */}
            <div className="bg-white border border-slate-200/90 rounded-2xl p-2 mb-6 shadow-sm">
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
                    {TABS.map((cat) => {
                        const Icon = cat.icon;
                        const isDisabled = cat.id === 'client_rounds' && !isSentToClient;
                        const isActive = activeTab === cat.id;
                        const badge = getTabBadge(cat.id);
                        return (
                            <button
                                key={cat.id}
                                type="button"
                                onClick={() => handleSelectTab(cat.id)}
                                disabled={isDisabled}
                                className={`flex flex-col items-center justify-center py-2 px-1.5 rounded-xl transition-all text-center min-w-0 ${
                                    isDisabled
                                        ? 'bg-slate-100/70 text-slate-400 border border-slate-200/60 cursor-not-allowed opacity-50'
                                        : isActive
                                        ? 'bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-md shadow-indigo-200/60 -translate-y-0.5 cursor-pointer'
                                        : 'bg-slate-50/70 hover:bg-slate-100/90 text-slate-700 hover:text-indigo-600 border border-slate-200/60 cursor-pointer'
                                }`}
                                title={isDisabled ? 'Disabled: Candidate has not been sent to client yet' : cat.description}
                            >
                                <div className="flex items-center gap-1.5 justify-center w-full min-w-0 mb-1">
                                    {isDisabled ? (
                                        <Lock className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                                    ) : (
                                        <Icon className={`w-3.5 h-3.5 shrink-0 ${isActive ? 'text-white' : 'text-slate-400 group-hover:text-indigo-500'}`} />
                                    )}
                                    <span className="text-[0.74rem] font-bold truncate leading-tight">{cat.label}</span>
                                </div>
                                {badge ? (
                                    <span className={`px-2 py-0.5 rounded-full text-[0.68rem] font-bold tracking-tight transition-colors truncate max-w-full ${
                                        isDisabled
                                            ? 'bg-slate-200/80 text-slate-500 border border-slate-300/60'
                                            : isActive
                                            ? 'bg-white/20 text-white'
                                            : 'bg-white text-slate-600 border border-slate-200/90 shadow-2xs'
                                    }`}>
                                        {badge}
                                    </span>
                                ) : (
                                    <span className="text-[0.68rem] opacity-0 pointer-events-none select-none">
                                        -
                                    </span>
                                )}
                            </button>
                        );
                    })}
                </div>
            </div>

            {/* Sentinel for detecting when header & stepper scroll out of view */}
            <div ref={headerSentinelRef} className="h-0 w-full -mt-4 mb-4" />

            {/* ── Content View: All Details (previous 2-column layout) or Categorized Single Tab ── */}
            {activeTab === 'all' ? (
                <div className="space-y-6">
                    {/* Top: AI Interview Workspace (if active) */}
                    {showAiInterviewPanel && renderAiInterviewWorkspace()}

                    {/* Multi-column layout: Left (Details & Summaries) | Right (Interview & Actions) */}
                    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1fr)_420px] gap-6 items-start">
                        {/* Left Column: Candidate Details, AI Summary, Experience, ATS Scores & Job Details */}
                        <div className="space-y-5 min-w-0">
                            {renderProfileDetails(true)}
                            {renderAtsScreening()}
                        </div>

                        {/* Right Column: Pipeline Actions & Options */}
                        <div className="w-full space-y-4 min-w-0">
                            {/* Pipeline Actions & Decision Controls */}
                            {renderPipelineActions()}

                            {/* Interview Assessment, Offer & Financials, Follow-up, Notes */}
                            {renderOfferAndNotes(false)}
                        </div>
                    </div>

                    {/* 3 Columns Parallel: Interview Round Manager | Candidate Notes & Discussion | Client Feedback Summary */}
                    {isSentToClient && (
                        <div className="mt-6 pt-6 border-t border-slate-200/90">
                            <div className="mb-4">
                                <h3 className="text-base font-bold text-slate-900">Client Engagement & Interview Management</h3>
                                <p className="text-xs text-slate-500">Track interview rounds, participate in candidate discussion, and review client feedback summary.</p>
                            </div>
                            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
                                {/* Column 1: Interview Round Manager */}
                                <div className="min-w-0">
                                    <CompanyInterviewSchedulerBox
                                        application={app}
                                        onUpdate={() => {
                                            apiClient.get(`/applications/${id}`).then(res => setApp(res.data)).catch(() => {});
                                        }}
                                    />
                                </div>

                                {/* Column 2: Candidate Notes & Discussion (Shared chat between Company & Staff) */}
                                <div className="min-w-0">
                                    <CandidateChatBox applicationId={id} initialNotes={app.notes || []} />
                                </div>

                                {/* Column 3: Client Feedback Summary & Submission Package */}
                                <div className="min-w-0 space-y-6">
                                    {renderClientFeedbackSummaryCard()}
                                    {renderSubmissionPackageCard()}
                                </div>
                            </div>
                        </div>
                    )}
                </div>
            ) : (
                <div className="space-y-6">
                    {activeTab === 'profile' && renderProfileDetails(true)}
                    {activeTab === 'ats_screening' && renderAtsScreening()}
                    {activeTab === 'ai_interview' && renderAiInterviewWorkspace()}
                    {activeTab === 'pipeline_actions' && renderPipelineActions()}
                    {activeTab === 'client_rounds' && renderClientTracker()}
                    {activeTab === 'offer_notes' && renderOfferAndNotes(true)}
                </div>
            )}

            {/* Activity Log Drawer */}
            {showActivityModal && (
                <>
                    <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-40" onClick={() => setShowActivityModal(false)} />
                    <div className="fixed right-0 top-0 bottom-0 z-50 w-[420px] bg-white border-l border-slate-200 shadow-xl flex flex-col">
                        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
                            <h2 className="text-base font-bold text-slate-900">Activity Log</h2>
                            <button onClick={() => setShowActivityModal(false)} className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors">
                                <FontAwesomeIcon icon={faXmark} />
                            </button>
                        </div>
                        <div className="flex-1 overflow-y-auto p-5">
                            <div className="space-y-3">
                                {app.activities?.map(act => (
                                    <div key={act.id} className="flex gap-3 items-start">
                                        <div className="w-2 h-2 rounded-full bg-indigo-400 mt-1.5 flex-shrink-0" />
                                        <div>
                                            <div className="text-sm text-slate-700 capitalize">{act.action.replace(/_/g, ' ')}</div>
                                            <div className="text-xs text-slate-400 mt-0.5">{formatISTDateTime(act.createdAt)}</div>
                                        </div>
                                    </div>
                                ))}
                                {(!app.activities || app.activities.length === 0) && (
                                    <div className="text-sm text-slate-400 text-center py-8">No recent activity.</div>
                                )}
                            </div>
                        </div>
                    </div>
                </>
            )}

            {/* Resume Drawer */}
            {showResumeModal && (
                <>
                    <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-40" onClick={() => setShowResumeModal(false)} />
                    <div className="fixed right-0 top-0 bottom-0 z-50 w-[80vw] min-w-[600px] max-w-[1000px] bg-white border-l border-slate-200 shadow-xl flex flex-col">
                        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
                            <h2 className="text-base font-bold text-slate-900">Candidate Resume</h2>
                            <div className="flex gap-2 items-center">
                                {resumeViewerUrl && <a href={resolvedResumeUrl || resumeViewerUrl} target="_blank" rel="noreferrer" className={`${btnPrimary} ${btnLg}`}>Open in New Tab</a>}
                                <button onClick={() => setShowResumeModal(false)} className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors">
                                    <FontAwesomeIcon icon={faXmark} />
                                </button>
                            </div>
                        </div>
                        <div className="flex-1 overflow-y-auto p-5">
                            <div className="grid grid-cols-2 gap-2.5 mb-5">
                                <InfoTile label="Resume File" value={app.resumeFileName || app.candidate?.resumeFileName || 'Not available'} />
                                <InfoTile label="Resume Source" value={app.resumeUrl ? 'Application Resume' : app.candidate?.resumeUrl ? 'Candidate Profile Resume' : app.submissionSource === 'staff_submission' ? 'Entered Details (No File)' : 'Missing'} />
                            </div>
                            {resumeViewerUrl
                                ? <PdfViewer url={resumeViewerUrl} title="Candidate Resume" height={700} />
                                : <div className="text-sm text-slate-400">No resume PDF URL available.</div>}
                        </div>
                    </div>
                </>
            )}

            {/* Assign Interview Drawer */}
            {decisionPanel && (
                <ReviewDecisionPanel
                    app={app}
                    stage={currentStageAssignment?.stage || app.pipelineStage}
                    roles={userRoleList}
                    initialDecision={decisionPanel.decision}
                    onClose={() => setDecisionPanel(null)}
                    onDone={(result) => {
                        const text = decisionNotice(result);
                        if (text) toast(text, result.ok === false ? 'warn' : 'success', 6000);
                        fetchDetail(true);
                    }}
                />
            )}

            {showAssignModal && (
                <>
                    <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-40" onClick={() => setShowAssignModal(false)} />
                    <div className="fixed right-0 top-0 bottom-0 z-50 w-[400px] bg-white border-l border-slate-200 shadow-xl flex flex-col">
                        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
                            <h2 className="text-base font-bold text-slate-900">Assign AI Round</h2>
                            <button onClick={() => setShowAssignModal(false)} className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors">
                                <FontAwesomeIcon icon={faXmark} />
                            </button>
                        </div>
                        <div className="flex-1 overflow-y-auto p-5 space-y-4">
                            <div className="rounded-xl border border-indigo-100 bg-indigo-50 px-3.5 py-3 text-sm text-indigo-900">
                                The candidate must complete this AI interview within 24 hours of forwarding. {recordingOff ? 'MCQ and chat' : 'MCQ, chat, and video'} run together based on the job settings.
                            </div>
                            <div>
                                <label className={labelCls}>MCQ Questions</label>
                                <input aria-label="MCQ Questions" type="number" min="0" className={inputCls} value={parseStoredJSON(app.job?.interviewSettings, {}).mcqQuestions ?? 0} disabled />
                            </div>
                            <div>
                                <label className={labelCls}>Chat Questions</label>
                                <input aria-label="Chat Questions" type="number" min="0" className={inputCls} value={assignForm.questionCount} onChange={e => setAssignForm(f => ({ ...f, questionCount: Math.max(0, parseInt(e.target.value) || 0) }))} />
                            </div>
                            {!recordingOff && (
                            <div>
                                <label className={labelCls}>Video Questions</label>
                                <input aria-label="Video Questions" type="number" min="0" className={inputCls} value={videoQuestionCount} onChange={e => setAssignForm(f => ({ ...f, videoQuestionCount: Math.max(0, parseInt(e.target.value) || 0) }))} />
                            </div>
                            )}
                            <div>
                                <div className="flex items-center justify-between mb-1.5">
                                    <label className={labelCls}>Complete By</label>
                                    <div className="flex gap-1.5">
                                        {[{ label: '+24h', hours: 24 }, { label: '+48h', hours: 48 }, { label: '+7d', hours: 168 }].map(({ label, hours }) => (
                                            <button key={label} type="button"
                                                className="text-xs text-indigo-600 font-semibold hover:text-indigo-500 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-md px-2 py-0.5 transition-colors"
                                                onClick={() => {
                                                    const d = new Date(Date.now() + hours * 60 * 60 * 1000);
                                                    setAssignForm(f => ({ ...f, completeBy: toISTDateTimeLocalInput(d) }));
                                                }}>
                                                {label}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                                <input type="datetime-local" className={inputCls} value={assignForm.completeBy} onChange={e => setAssignForm(f => ({ ...f, completeBy: e.target.value }))} />
                            </div>
                            <button className={`${btnPrimary} ${btnLg} w-full mt-2`} onClick={handleAssignInterview} disabled={assigning || !assignForm.completeBy}>
                                {assigning ? 'Forwarding...' : 'Forward to AI Interview'}
                            </button>
                        </div>
                    </div>
                </>
            )}

            {showReassignModal && (
                <>
                    <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-40" onClick={() => !reassigningInterview && setShowReassignModal(false)} />
                    <div className="fixed inset-0 z-50 flex items-center justify-center px-4 pointer-events-none">
                        <div className="w-full max-w-lg bg-white border border-slate-100 rounded-2xl shadow-xl p-5 pointer-events-auto">
                            <div className="flex items-start justify-between gap-3 mb-4">
                                <div>
                                    <h2 className="text-base font-bold text-slate-900">Grant Second Chance</h2>
                                    <p className="text-sm text-slate-500 mt-1">Provide the genuine reason. A fresh interview link with a 24-hour deadline will be sent.</p>
                                </div>
                                <button onClick={() => setShowReassignModal(false)} disabled={reassigningInterview} className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors disabled:opacity-50">
                                    <FontAwesomeIcon icon={faXmark} />
                                </button>
                            </div>
                            <label className={labelCls}>Reason</label>
                            <textarea aria-label="Reason"
                                className={textareaCls}
                                rows={4}
                                value={reassignReason}
                                onChange={e => setReassignReason(e.target.value)}
                                placeholder="Example: Candidate reported a network outage during the assigned attempt."
                            />
                            <div className="flex justify-end gap-2 mt-5">
                                <button type="button" className={btnSecondary} onClick={() => setShowReassignModal(false)} disabled={reassigningInterview}>Cancel</button>
                                <button type="button" className={btnPrimary} onClick={handleReassignInterview} disabled={reassigningInterview || !reassignReason.trim()}>
                                    {reassigningInterview ? 'Granting...' : 'Grant Second Chance'}
                                </button>
                            </div>
                        </div>
                    </div>
                </>
            )}

            {showSelectionEmailConfirm && (
                <>
                    <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-40" onClick={() => !emailSending && setShowSelectionEmailConfirm(false)} />
                    <div className="fixed inset-0 z-50 flex items-center justify-center px-4 pointer-events-none">
                        <div className="w-full max-w-md bg-white border border-slate-100 rounded-2xl shadow-xl p-5 pointer-events-auto">
                            <h2 className="text-base font-bold text-slate-900 mb-2">Send Selection Email?</h2>
                            <p className="text-sm text-slate-500 leading-relaxed mb-5">
                                This will send the candidate a selection confirmation email for this application.
                            </p>
                            <div className="flex justify-end gap-2">
                                <button type="button" className={btnSecondary} onClick={() => setShowSelectionEmailConfirm(false)} disabled={emailSending}>Cancel</button>
                                <button type="button" className={btnPrimary} onClick={handleSendSelectionEmail} disabled={emailSending}>
                                    {emailSending ? 'Sending...' : 'Send Email'}
                                </button>
                            </div>
                        </div>
                    </div>
                </>
            )}

            {applicantEmailDecision && (
                <>
                    <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-40" onClick={() => setApplicantEmailDecision(null)} />
                    <div className="fixed inset-0 z-50 flex items-center justify-center px-4 pointer-events-none">
                        <div className="w-full max-w-md bg-white border border-slate-100 rounded-2xl shadow-xl p-5 pointer-events-auto">
                            <div className="w-11 h-11 rounded-xl bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center mb-4">
                                <FontAwesomeIcon icon={faEnvelope} />
                            </div>
                            <h2 className="text-base font-bold text-slate-900 mb-2">{applicantEmailDecision.title}</h2>
                            <p className="text-sm text-slate-500 leading-relaxed mb-3">
                                {applicantEmailDecision.message}
                            </p>
                            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-amber-800 mb-5">
                                Testing mode is enabled. If you send it, the applicant will receive a clearly marked testing email. If you skip it, the interview link is still created and shown here.
                            </div>
                            <div className="flex flex-col sm:flex-row justify-end gap-2">
                                <button type="button" className={btnSecondary} onClick={() => resolveApplicantEmailDecision(false)} disabled={assigning || reassigningInterview}>
                                    Do Not Send Email
                                </button>
                                <button type="button" className={btnPrimary} onClick={() => resolveApplicantEmailDecision(true)} disabled={assigning || reassigningInterview}>
                                    Send Testing Email
                                </button>
                            </div>
                        </div>
                    </div>
                </>
            )}

            {showReportModal && (
                <InterviewReportModal assignment={assignment} onClose={() => setShowReportModal(false)} />
            )}

            {/* Selfie Photo Preview Modal */}
            {showSelfieModal && candidatePhoto && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-xs" onClick={() => setShowSelfieModal(false)}>
                    <div className="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl border border-slate-100" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
                            <div>
                                <h3 className="text-sm font-bold text-slate-900">Live Captured Selfie</h3>
                                <p className="text-xs text-slate-400">{app.candidate?.name} · Verified Identity</p>
                            </div>
                            <button
                                onClick={() => setShowSelfieModal(false)}
                                className="w-8 h-8 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 flex items-center justify-center text-lg transition-colors cursor-pointer"
                            >
                                <FontAwesomeIcon icon={faXmark} />
                            </button>
                        </div>
                        <div className="p-5 flex justify-center bg-slate-900">
                            <img
                                src={candidatePhoto}
                                alt="Candidate full selfie"
                                className="max-h-[60vh] max-w-full rounded-xl object-contain shadow-md"
                            />
                        </div>
                        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-100 flex justify-end">
                            <button onClick={() => setShowSelfieModal(false)} className={btnSecondary}>Close</button>
                        </div>
                    </div>
                </div>
            )}

            {archivedReportAssignment && (
                <InterviewReportModal
                    assignment={archivedReportAssignment}
                    onClose={() => setArchivedReportAssignment(null)}
                    title="Saved AI Interview Report"
                    subtitle="Archived from an earlier reassigned attempt."
                />
            )}

            {/* Floating Scroll to Top Button */}
            {showScrollTop && (
                <button
                    type="button"
                    onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
                    className="fixed bottom-6 right-6 z-40 w-11 h-11 flex items-center justify-center rounded-full bg-slate-900/90 hover:bg-indigo-600 text-white shadow-xl hover:shadow-2xl hover:-translate-y-1 transition-all cursor-pointer backdrop-blur-sm border border-white/20 animate-in fade-in duration-200"
                    title="Scroll to top"
                    aria-label="Scroll to top"
                >
                    <ChevronUp size={20} className="stroke-[2.5]" />
                </button>
            )}
        </AdminLayout>
    );
}


function toReportLines(items, fallback) {
    return items.length ? items.map(item => `- ${item}`) : [fallback];
}

function scoreText(value) {
    // null is "no score" (a failed report generation stores none), not 0.
    if (value === null || value === undefined || value === '') return 'Not available';
    return Number.isFinite(Number(value)) ? `${Number(value)}/100` : 'Not available';
}

function fileSafeName(value) {
    return String(value || 'candidate')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'candidate';
}

function buildTextPdf(lines, snapshots = []) {
    const normalized = lines.flatMap(line => wrapPdfText(line, 92));
    const pages = [];
    for (let index = 0; index < normalized.length; index += 48) {
        pages.push(normalized.slice(index, index + 48));
    }
    if (pages.length === 0) pages.push(['No report data available.']);

    const objects = [];
    const addObject = value => {
        objects.push(value);
        return objects.length;
    };
    const catalogId = addObject('');
    const pagesId = addObject('');
    const fontId = addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
    const pageIds = pages.map(pageLines => {
        const stream = [
            'BT',
            '/F1 10 Tf',
            '44 800 Td',
            ...pageLines.flatMap((line, index) => [
                ...(index > 0 ? ['0 -15 Td'] : []),
                `(${escapePdfText(line)}) Tj`
            ]),
            'ET'
        ].join('\n');
        const contentId = addObject(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
        return addObject(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Contents ${contentId} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>`);
    });

    snapshots
        .filter(snapshot => typeof snapshot?.imageData === 'string' && snapshot.imageData.startsWith('data:image/jpeg;base64,'))
        .forEach((snapshot, index) => {
            const hexImage = dataUrlToHex(snapshot.imageData);
            if (!hexImage) return;
            const imageName = `Im${index + 1}`;
            const title = `Proctoring Snapshot ${index + 1} - ${(snapshot.round || 'round').toUpperCase()} - ${snapshot.capturedAt ? formatISTDateTime(snapshot.capturedAt) : 'time unavailable'}`;
            const imageId = addObject(`<< /Type /XObject /Subtype /Image /Width 320 /Height 240 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter [/ASCIIHexDecode /DCTDecode] /Length ${hexImage.length + 1} >>\nstream\n${hexImage}>\nendstream`);
            const stream = [
                'BT',
                '/F1 12 Tf',
                '44 790 Td',
                `(${escapePdfText(title)}) Tj`,
                'ET',
                'q',
                '384 0 0 288 105 420 cm',
                `/${imageName} Do`,
                'Q'
            ].join('\n');
            const contentId = addObject(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
            pageIds.push(addObject(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Contents ${contentId} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> /XObject << /${imageName} ${imageId} 0 R >> >> >>`));
        });

    objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
    objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

    let pdf = '%PDF-1.4\n';
    const offsets = [0];
    objects.forEach((object, index) => {
        offsets.push(pdf.length);
        pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    });
    const xrefOffset = pdf.length;
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    offsets.slice(1).forEach(offset => {
        pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
    });
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
    return pdf;
}

function dataUrlToHex(dataUrl) {
    try {
        const base64 = dataUrl.split(',')[1];
        if (!base64) return '';
        const binary = atob(base64);
        let hex = '';
        for (let i = 0; i < binary.length; i += 1) {
            hex += binary.charCodeAt(i).toString(16).padStart(2, '0').toUpperCase();
        }
        return hex;
    } catch {
        return '';
    }
}

function wrapPdfText(value, maxLength) {
    const sanitized = String(value ?? '')
        .normalize('NFKD')
        .replace(/[^\x20-\x7E]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!sanitized) return [''];
    const result = [];
    let remaining = sanitized;
    while (remaining.length > maxLength) {
        let splitAt = remaining.lastIndexOf(' ', maxLength);
        if (splitAt <= 0) splitAt = maxLength;
        result.push(remaining.slice(0, splitAt));
        remaining = remaining.slice(splitAt).trim();
    }
    result.push(remaining);
    return result;
}

function escapePdfText(value) {
    return String(value).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function InfoTile({ label, value }) {
    return (
        <div className="px-3.5 py-3 bg-slate-50 border border-slate-100 rounded-xl">
            <div className="text-[0.68rem] font-bold text-slate-400 uppercase tracking-wider mb-1">{label}</div>
            <div className="text-sm font-semibold text-slate-900 break-words">{value || '—'}</div>
        </div>
    );
}

function PackageTile({ title, children }) {
    return (
        <div className="px-4 py-3.5 bg-slate-50 border border-slate-100 rounded-xl">
            <div className="text-[0.68rem] font-bold text-slate-400 uppercase tracking-wider mb-2.5">{title}</div>
            {children}
        </div>
    );
}

function StatusBadge({ status }) {
    const map = {
        active: 'bg-blue-50 border-blue-200 text-blue-700',
        shortlisted: 'bg-indigo-50 border-indigo-200 text-indigo-700',
        hired: 'bg-emerald-50 border-emerald-200 text-emerald-700',
        rejected: 'bg-red-50 border-red-200 text-red-700',
        on_hold: 'bg-amber-50 border-amber-200 text-amber-700',
    };
    return (
        <span className={`inline-block text-[0.72rem] font-bold px-2.5 py-0.5 rounded-full border capitalize ${map[status] || 'bg-slate-100 border-slate-200 text-slate-600'}`}>
            {formatLabel(status)}
        </span>
    );
}
