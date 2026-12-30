import { useState, useEffect } from 'react';
import apiClient from '../../api/apiClient';
import useDemoConfig from '../../hooks/useDemoConfig';
import {
    combineDateAndTime, parseMeetingSlot, formatInterviewScheduleDisplay,
    addMinutesToTime, formatDatePretty
} from '../../utils/interviewTimeUtils';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
    faCalendarCheck, faClock, faListCheck, faCheckCircle, faStar, faPlus,
    faSpinner, faVideo, faRotate, faChevronRight, faPenToSquare, faXmark,
    faEnvelope, faCopy, faCheck, faPause, faPlay, faLocationDot, faCalendarDays,
    faBan, faExclamationTriangle, faInfoCircle, faCommentDots, faTag
} from '@fortawesome/free-solid-svg-icons';

const PREDEFINED_REJECTION_REASONS = [
    { label: 'Technical Skill Mismatch', description: 'Candidate lacks required technical depth and core hands-on skills for this role.' },
    { label: 'Communication & Articulation', description: 'Candidate communication, articulation, or client-facing readiness did not meet the required bar.' },
    { label: 'Experience & Seniority Gap', description: 'Relevant domain experience is insufficient for the seniority level required.' },
    { label: 'Compensation / CTC Mismatch', description: 'Candidate salary expectations exceed the approved budget for this opening.' },
    { label: 'Notice Period Too Long', description: 'Notice period is too long to meet project timeline and immediate joining requirements.' },
    { label: 'Cultural & Team Fit', description: 'Candidate work style and expectations do not align with team requirements.' },
    { label: 'Profile / Screening Criteria', description: 'Profile does not meet client mandatory qualification criteria.' },
    { label: 'Candidate Declined / Dropped Out', description: 'Candidate decided not to proceed with the hiring process.' }
];

const PREDEFINED_HOLD_REASONS = [
    { label: 'Evaluating Other Pipeline Candidates', description: 'Evaluating other scheduled pipeline candidates before making the final decision.' },
    { label: 'Budget / Headcount Under Review', description: 'Internal hiring budget or project headcount is currently under management review.' },
    { label: 'Project Kickoff Delayed', description: 'Client project start date is delayed; awaiting revised project timeline confirmation.' },
    { label: 'Candidate Requested Extra Time', description: 'Candidate requested additional time to consider offer / notice period / relocation.' },
    { label: 'Pending Senior / Panel Feedback', description: 'Awaiting final feedback and sign-off from the senior interview panel.' },
    { label: 'Location / Work Mode Alignment', description: 'Waiting for confirmation regarding candidate relocation or hybrid work mode.' }
];

const PREDEFINED_SELECTION_REASONS = [
    { label: 'Cleared All Evaluation Rounds', description: 'Candidate demonstrated strong technical competence and cleared all required evaluation rounds.' },
    { label: 'Strong Technical & Domain Fit', description: 'Exceptional hands-on technical depth, problem-solving capability, and relevant domain expertise.' },
    { label: 'Excellent Communication & Culture Fit', description: 'Strong communication skills, clear articulation, and excellent alignment with team culture.' },
    { label: 'Immediate Joiner / Priority Hire', description: 'Short notice period / immediate joiner with strong alignment to project delivery timelines.' },
    { label: 'Recommended for Seniority / Lead Role', description: 'Strong leadership and technical maturity, highly recommended for offer rollout.' },
    { label: 'Best Suited for Client Requirements', description: 'Candidate profile perfectly matches client project tech stack and deliverables.' }
];

// 4 Evaluation Parameters for Company Interview Round Feedback
const EVALUATION_PARAMETERS = [
    { key: 'technicalSkills', label: 'Technical Skills', subtitle: 'Core stack proficiency, depth & coding standards' },
    { key: 'problemSolving', label: 'Problem Solving & Architecture', subtitle: 'Algorithmic approach, debugging & system design' },
    { key: 'communication', label: 'Communication & Articulation', subtitle: 'Clarity, listening skills & concept explanation' },
    { key: 'cultureFit', label: 'Culture Fit & Execution', subtitle: 'Team collaboration, learning mindset & ownership' }
];

// Selectable Pros (+) and Cons (-) Presets
const PROS_PRESETS = [
    'Strong domain & core stack expertise',
    'Fast & structured problem-solving approach',
    'Clean, modular & maintainable code quality',
    'Clear, articulate & proactive communication',
    'High learning agility & curiosity',
    'Solid system design & architectural thinking'
];

const CONS_PRESETS = [
    'Needs deeper hands-on debugging experience',
    'Could improve system architecture & scalability depth',
    'Hesitant in explaining edge cases & failure modes',
    'Took longer on core problem-solving & algorithm optimization',
    'Communication could be more structured & concise',
    'Limited exposure to production CI/CD or testing practices'
];

// Helper to construct dynamic evaluation text based on selected ratings, pros, and cons
const composeFeedbackMessage = (ratings, pros = [], cons = [], customNote = '') => {
    const p1 = ratings?.technicalSkills || 0;
    const p2 = ratings?.problemSolving || 0;
    const p3 = ratings?.communication || 0;
    const p4 = ratings?.cultureFit || 0;

    const values = [p1, p2, p3, p4].filter(v => v > 0);
    const avg = values.length > 0 ? (values.reduce((a, b) => a + b, 0) / values.length).toFixed(1) : '0.0';
    const starsStr = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);

    const lines = [];
    lines.push(`CANDIDATE INTERVIEW EVALUATION & RATINGS (Overall: ${avg} / 5.0)`);
    lines.push(`• Technical Skills: ${p1}/5 [${starsStr(p1)}]`);
    lines.push(`• Problem Solving & Architecture: ${p2}/5 [${starsStr(p2)}]`);
    lines.push(`• Communication & Articulation: ${p3}/5 [${starsStr(p3)}]`);
    lines.push(`• Culture Fit & Execution: ${p4}/5 [${starsStr(p4)}]`);

    if (pros && pros.length > 0) {
        lines.push(`\nKEY STRENGTHS & PLUS POINTS (+):`);
        pros.forEach(item => lines.push(`+ ${item}`));
    }

    if (cons && cons.length > 0) {
        lines.push(`\nAREAS FOR IMPROVEMENT & CAUTIONS (-):`);
        cons.forEach(item => lines.push(`- ${item}`));
    }

    if (customNote && customNote.trim()) {
        lines.push(`\nINTERVIEWER OBSERVATIONS & RECOMMENDATION:`);
        lines.push(customNote.trim());
    } else {
        const numAvg = parseFloat(avg);
        let rec = '';
        if (numAvg >= 4.0) {
            rec = 'Strong candidate. Demonstrated high competency across evaluated parameters; recommended to proceed.';
        } else if (numAvg >= 3.0) {
            rec = 'Satisfactory overall interview performance with solid foundational knowledge.';
        } else if (numAvg > 0) {
            rec = 'Candidate demonstrated specific areas requiring improvement before moving forward.';
        }
        if (rec) {
            lines.push(`\nRECOMMENDATION:`);
            lines.push(rec);
        }
    }

    return lines.join('\n');
};

export default function CompanyInterviewSchedulerBox({ application, onUpdate }) {
    const { demoMode } = useDemoConfig();
    const rawRounds = parseRounds(application?.companyRounds, application?.interviewResults);
    const selectionStatus = application?.companySelectionStatus || 'pending';
    const isOnHold = application?.status === 'on_hold';
    const isCandidateSelected = Boolean(
        selectionStatus === 'selected_by_company' ||
        selectionStatus === 'admin_confirmed' ||
        application?.offerStatus === 'selected_by_company' ||
        application?.offerStatus === 'admin_confirmed' ||
        application?.offerStatus === 'sent' ||
        application?.offerStatus === 'accepted' ||
        application?.status === 'hired' ||
        application?.pipelineStage === 'closing' ||
        application?.selectionEmailSentAt
    );

    // Status Modal State (Mandatory Reason Dialog for Reject & Hold)
    const [statusModalType, setStatusModalType] = useState(null); // 'reject' | 'hold' | null
    const [selectedPredefinedReason, setSelectedPredefinedReason] = useState('');
    const [customReasonText, setCustomReasonText] = useState('');
    const [statusModalError, setStatusModalError] = useState('');
    const [actionToast, setActionToast] = useState(null); // { message, type }

    // Complete Round Modal State (4 Ratings out of 5, Pros (+), Cons (-), and Dynamic Feedback)
    const [showCompleteModal, setShowCompleteModal] = useState(false);
    const [completeTargetRound, setCompleteTargetRound] = useState(null);
    const [roundFeedbackText, setRoundFeedbackText] = useState('');
    const [completeModalError, setCompleteModalError] = useState('');
    const [evalRatings, setEvalRatings] = useState({
        technicalSkills: 0,
        problemSolving: 0,
        communication: 0,
        cultureFit: 0
    });
    const [evalPros, setEvalPros] = useState([]);
    const [evalCons, setEvalCons] = useState([]);
    const [evalCustomNote, setEvalCustomNote] = useState('');

    // Only actual company/client rounds are tracked here. Internal AI assessment belongs to the prior screening stage.
    const rounds = rawRounds;

    // Derived End-Status Reasons & Feedback
    const rejectionReason = getRejectionReason(application, rounds);
    const holdReason = getHoldReason(application, rounds);
    const selectionRemarks = getSelectionRemarks(application, rounds);

    // Find active round or default to Round 1
    const activeRound = rounds.find(r => r.status === 'scheduled' || r.status === 'pending_candidate_response' || r.status === 'pending_schedule') 
        || (rounds.length > 0 ? rounds[rounds.length - 1] : { roundNumber: 1, roundName: 'Round 1 - Technical Interview', roundType: 'Technical', status: 'pending_schedule' });

    const currentRoundNum = activeRound.roundNumber || 1;
    const currentRoundName = activeRound.roundName || `Round ${currentRoundNum}`;

    const [schedulingMethod, setSchedulingMethod] = useState('direct'); // 'direct', 'candidate_availability', 'proposed_slots', 'face_to_face'
    const [roundType, setRoundType] = useState(activeRound.roundType || 'Technical');
    
    // Separate Date, Start Time, End Time for Direct & Face to Face
    const [interviewDate, setInterviewDate] = useState('');
    const [interviewStartTime, setInterviewStartTime] = useState('10:00');
    const [interviewEndTime, setInterviewEndTime] = useState('11:00');

    const [meetingLink, setMeetingLink] = useState('');
    const [location, setLocation] = useState('');

    // Separate Date, Start Time, End Time for 2-3 Proposed Slots
    const [slot1, setSlot1] = useState({ date: '', startTime: '10:00', endTime: '11:00' });
    const [slot2, setSlot2] = useState({ date: '', startTime: '14:00', endTime: '15:00' });
    const [slot3, setSlot3] = useState({ date: '', startTime: '16:00', endTime: '17:00' });

    const [notes, setNotes] = useState('');
    const [loading, setLoading] = useState(false);
    const [copiedLink, setCopiedLink] = useState(false);

    // Reschedule form toggle state
    const [showRescheduleForm, setShowRescheduleForm] = useState(false);

    // Inline Meeting Link State
    const [editingMeetingLink, setEditingMeetingLink] = useState(false);
    const [meetingLinkInput, setMeetingLinkInput] = useState('');

    // Advance Round Modal State
    const [showAdvanceModal, setShowAdvanceModal] = useState(false);
    const [nextRoundName, setNextRoundName] = useState('');
    const [nextRoundType, setNextRoundType] = useState('');

    const hasCompanySchedule = Boolean(
        rawRounds.length > 0 && activeRound && (
            activeRound.scheduledAt ||
            activeRound.candidateSelectedSlot ||
            (activeRound.proposedSlots && activeRound.proposedSlots.length > 0) ||
            activeRound.status === 'scheduled' ||
            activeRound.status === 'pending_candidate_response' ||
            activeRound.status === 'completed'
        )
    );

    const hasScheduleInfo = hasCompanySchedule;

    const activeMeetingUrl = hasCompanySchedule ? (activeRound.meetingLink || '') : '';
    const activeNotes = hasCompanySchedule ? (activeRound.notes || '') : '';

    const handleCopy = async (text) => {
        if (!text) return;
        try {
            await navigator.clipboard.writeText(text);
        } catch {
            showInlineToast('The link could not be copied. Please select it and copy it yourself.', 'error');
            return;
        }
        setCopiedLink(true);
        setTimeout(() => setCopiedLink(false), 2000);
    };

    const showInlineToast = (msg, type = 'success') => {
        setActionToast({ message: msg, type });
        setTimeout(() => setActionToast(null), 4000);
    };

    // Pre-fill form state when activeRound updates, resetting cleanly when a round is new/unscheduled
    useEffect(() => {
        if (activeRound) {
            setRoundType(activeRound.roundType || 'Technical');
            if (activeRound.schedulingMethod) {
                setSchedulingMethod(activeRound.schedulingMethod === 'fixed_date' ? 'face_to_face' : activeRound.schedulingMethod);
            } else {
                setSchedulingMethod('direct');
            }
            if (activeRound.scheduledAt || activeRound.interviewDate) {
                const parsed = parseMeetingSlot(activeRound);
                if (parsed.date) setInterviewDate(parsed.date);
                if (parsed.startTime) setInterviewStartTime(parsed.startTime);
                if (parsed.endTime) setInterviewEndTime(parsed.endTime);
            } else {
                // Reset schedule date and time to starting state for new/unconfirmed rounds
                setInterviewDate('');
                setInterviewStartTime('10:00');
                setInterviewEndTime('11:00');
            }
            setMeetingLink(activeRound.meetingLink || '');
            setLocation(activeRound.location || '');
            setNotes(activeRound.notes || '');
            if (activeRound.proposedSlots && activeRound.proposedSlots.length > 0) {
                if (activeRound.proposedSlots[0]) setSlot1(parseMeetingSlot(activeRound.proposedSlots[0]));
                if (activeRound.proposedSlots[1]) setSlot2(parseMeetingSlot(activeRound.proposedSlots[1]));
                if (activeRound.proposedSlots[2]) setSlot3(parseMeetingSlot(activeRound.proposedSlots[2]));
            } else {
                setSlot1({ date: '', startTime: '10:00', endTime: '11:00' });
                setSlot2({ date: '', startTime: '14:00', endTime: '15:00' });
                setSlot3({ date: '', startTime: '16:00', endTime: '17:00' });
            }
        }
    }, [activeRound?.roundNumber, activeRound?.scheduledAt, activeRound?.interviewDate, activeRound?.interviewStartTime, activeRound?.interviewEndTime, activeRound?.status]);

    const handleScheduleRound = async (e) => {
        if (e) e.preventDefault();
        setLoading(true);

        let scheduledAtIso = null;
        let scheduledEndTimeIso = null;

        if (schedulingMethod === 'direct' || schedulingMethod === 'face_to_face' || schedulingMethod === 'fixed_date') {
            if (!interviewDate || !interviewStartTime) {
                showInlineToast('Please select both the Interview Date and Start Time.', 'warning');
                setLoading(false);
                return;
            }
            scheduledAtIso = combineDateAndTime(interviewDate, interviewStartTime);
            scheduledEndTimeIso = combineDateAndTime(interviewDate, interviewEndTime || addMinutesToTime(interviewStartTime, 60));
        }

        const validSlots = [slot1, slot2, slot3]
            .filter(s => s.date && s.startTime)
            .map((s, idx) => ({
                slotIndex: idx + 1,
                date: s.date,
                startTime: s.startTime,
                endTime: s.endTime || addMinutesToTime(s.startTime, 60),
                startIso: combineDateAndTime(s.date, s.startTime),
                endIso: combineDateAndTime(s.date, s.endTime || addMinutesToTime(s.startTime, 60))
            }));

        if (schedulingMethod === 'proposed_slots' && validSlots.length < 2) {
            showInlineToast('Please provide at least 2 valid proposed time slots (Date, Start Time, and End Time).', 'warning');
            setLoading(false);
            return;
        }

        try {
            await apiClient.post(`/applications/${application.id}/company-schedule-round`, {
                roundNumber: currentRoundNum,
                roundName: currentRoundName,
                roundType,
                schedulingMethod,
                interviewDate,
                interviewStartTime,
                interviewEndTime,
                scheduledAt: scheduledAtIso,
                scheduledEndTime: scheduledEndTimeIso,
                meetingLink: schedulingMethod === 'direct' ? meetingLink : null,
                location: (schedulingMethod === 'face_to_face' || schedulingMethod === 'fixed_date') ? location.trim() : null,
                proposedSlots: validSlots,
                notes
            });
            showInlineToast('Interview round scheduled successfully! Details posted in chat.', 'success');
            setShowRescheduleForm(false);
            if (onUpdate) onUpdate();
        } catch (err) {
            showInlineToast(err.response?.data?.error || 'Failed to schedule interview round', 'error');
        } finally {
            setLoading(false);
        }
    };

    const handleSaveMeetingLink = async (e) => {
        if (e) e.preventDefault();
        if (!meetingLinkInput.trim()) {
            showInlineToast('Please enter a valid meeting URL (Teams, Zoom, or Google Meet).', 'warning');
            return;
        }
        setLoading(true);
        try {
            await apiClient.post(`/applications/${application.id}/company-update-meeting-link`, {
                roundNumber: currentRoundNum,
                meetingLink: meetingLinkInput.trim()
            });
            showInlineToast('Meeting link saved and shared with candidate!', 'success');
            setEditingMeetingLink(false);
            if (onUpdate) onUpdate();
        } catch (err) {
            showInlineToast(err.response?.data?.error || 'Failed to update meeting link', 'error');
        } finally {
            setLoading(false);
        }
    };

    const handleAdvanceRound = async () => {
        const roundNameInput = nextRoundName.trim() || `Round ${currentRoundNum + 1}`;
        setLoading(true);
        try {
            await apiClient.post(`/applications/${application.id}/advance-company-round`, {
                completedRoundNumber: currentRoundNum,
                nextRoundName: roundNameInput,
                nextRoundType: nextRoundType.trim() || 'Technical'
            });
            setShowAdvanceModal(false);
            setShowRescheduleForm(false);
            setNextRoundName('');
            setNextRoundType('');

            // Cleanly reset all scheduling fields so the new round starts completely fresh
            setInterviewDate('');
            setInterviewStartTime('10:00');
            setInterviewEndTime('11:00');
            setMeetingLink('');
            setLocation('');
            setNotes('');
            setSlot1({ date: '', startTime: '10:00', endTime: '11:00' });
            setSlot2({ date: '', startTime: '14:00', endTime: '15:00' });
            setSlot3({ date: '', startTime: '16:00', endTime: '17:00' });
            setSchedulingMethod('direct');

            showInlineToast(`Advanced to ${roundNameInput}!`, 'success');
            if (onUpdate) onUpdate();
        } catch (err) {
            showInlineToast(err.response?.data?.error || 'Failed to advance round', 'error');
        } finally {
            setLoading(false);
        }
    };

    const handleOpenSelectModal = () => {
        setStatusModalType('select');
        setSelectedPredefinedReason('');
        setCustomReasonText('');
        setStatusModalError('');
    };

    const handleConfirmSelection = async () => {
        setLoading(true);
        try {
            await apiClient.post(`/applications/${application.id}/admin-confirm-selection`);
            showInlineToast(demoMode ? 'Selection accepted. The public demo does not send emails.' : 'Selection accepted! Official selection email issued to candidate.', 'success');
            if (onUpdate) onUpdate();
        } catch (err) {
            showInlineToast(err.response?.data?.error || 'Failed to confirm selection', 'error');
        } finally {
            setLoading(false);
        }
    };

    const isRejected = selectionStatus === 'rejected' || application?.status === 'rejected';
    const activeRoundObj = rounds.find(r => r.roundNumber === currentRoundNum);
    const isCurrentRoundCompleted = Boolean(activeRoundObj && activeRoundObj.status === 'completed');

    // Open Complete Round Modal with 4-parameter 1-5 ratings, Pros (+), Cons (-), and feedback sync
    const handleOpenCompleteModal = (targetRound = null) => {
        const roundToTarget = targetRound || activeRoundObj || activeRound;
        setCompleteTargetRound(roundToTarget);

        const initialRatings = roundToTarget?.ratings || {
            technicalSkills: 0,
            problemSolving: 0,
            communication: 0,
            cultureFit: 0
        };
        const initialPros = Array.isArray(roundToTarget?.pros) ? roundToTarget.pros : [];
        const initialCons = Array.isArray(roundToTarget?.cons) ? roundToTarget.cons : [];
        setEvalRatings(initialRatings);
        setEvalPros(initialPros);
        setEvalCons(initialCons);
        setEvalCustomNote('');

        if (roundToTarget?.feedback && roundToTarget.feedback.trim()) {
            setRoundFeedbackText(roundToTarget.feedback);
        } else {
            setRoundFeedbackText(composeFeedbackMessage(initialRatings, initialPros, initialCons, ''));
        }
        setCompleteModalError('');
        setShowCompleteModal(true);
    };

    const handleOpenFeedbackModalForRound = (round) => {
        handleOpenCompleteModal(round);
    };

    // Update specific rating parameter (1 to 5) and auto-sync textarea message
    const handleRatingChange = (paramKey, newScore) => {
        const updatedRatings = { ...evalRatings, [paramKey]: newScore };
        setEvalRatings(updatedRatings);
        setRoundFeedbackText(composeFeedbackMessage(updatedRatings, evalPros, evalCons, evalCustomNote));
        if (completeModalError) setCompleteModalError('');
    };

    // Toggle Pro (+) chip and auto-sync textarea message
    const handleTogglePro = (item) => {
        const updatedPros = evalPros.includes(item)
            ? evalPros.filter(p => p !== item)
            : [...evalPros, item];
        setEvalPros(updatedPros);
        setRoundFeedbackText(composeFeedbackMessage(evalRatings, updatedPros, evalCons, evalCustomNote));
        if (completeModalError) setCompleteModalError('');
    };

    // Toggle Con (-) chip and auto-sync textarea message
    const handleToggleCon = (item) => {
        const updatedCons = evalCons.includes(item)
            ? evalCons.filter(c => c !== item)
            : [...evalCons, item];
        setEvalCons(updatedCons);
        setRoundFeedbackText(composeFeedbackMessage(evalRatings, evalPros, updatedCons, evalCustomNote));
        if (completeModalError) setCompleteModalError('');
    };

    const handleConfirmCompleteRound = async (e) => {
        if (e) e.preventDefault();
        const trimmedFeedback = roundFeedbackText.trim();
        if (!trimmedFeedback) {
            setCompleteModalError('Candidate interview feedback is mandatory to complete this round.');
            return;
        }
        // Scores start empty, so a rating nobody gave is never saved.
        if (EVALUATION_PARAMETERS.some(param => !evalRatings[param.key])) {
            setCompleteModalError('Please rate all four parameters from 1 to 5.');
            return;
        }
        setLoading(true);
        setCompleteModalError('');
        try {
            const roundNum = completeTargetRound?.roundNumber || currentRoundNum;
            const roundName = completeTargetRound?.roundName || currentRoundName;
            const vals = Object.values(evalRatings).map(Number).filter(v => v > 0);
            const overallScore = vals.length > 0 ? parseFloat((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1)) : null;

            await apiClient.post(`/applications/${application.id}/complete-company-round`, {
                roundNumber: roundNum,
                feedback: trimmedFeedback,
                ratings: evalRatings,
                pros: evalPros,
                cons: evalCons,
                overallScore
            });
            setShowCompleteModal(false);
            setRoundFeedbackText('');
            showInlineToast(`${roundName} evaluation feedback recorded successfully!`, 'success');
            setShowRescheduleForm(false);
            if (onUpdate) onUpdate();
        } catch (err) {
            setCompleteModalError(err.response?.data?.error || 'Failed to complete round');
        } finally {
            setLoading(false);
        }
    };

    const handleOpenRejectModal = () => {
        setStatusModalType('reject');
        setSelectedPredefinedReason('');
        setCustomReasonText('');
        setStatusModalError('');
    };

    const handleOpenHoldModal = () => {
        if (isOnHold) {
            handleResumeFromHold();
            return;
        }
        setStatusModalType('hold');
        setSelectedPredefinedReason('');
        setCustomReasonText('');
        setStatusModalError('');
    };

    const handleResumeFromHold = async () => {
        setLoading(true);
        try {
            const res = await apiClient.post(`/applications/${application.id}/company-hold-candidate`, { reason: 'Resumed from on hold' });
            showInlineToast(res.data?.message || 'Candidate application resumed from ON HOLD', 'success');
            if (onUpdate) onUpdate();
        } catch (err) {
            showInlineToast(err.response?.data?.error || 'Failed to resume candidate', 'error');
        } finally {
            setLoading(false);
        }
    };

    const handleConfirmStatusAction = async (e) => {
        if (e) e.preventDefault();
        const finalReason = customReasonText.trim();
        if (statusModalType !== 'select' && !finalReason) {
            setStatusModalError('Please provide a mandatory reason before confirming.');
            return;
        }

        setLoading(true);
        setStatusModalError('');
        try {
            if (statusModalType === 'reject') {
                await apiClient.post(`/applications/${application.id}/company-reject-candidate`, { reason: finalReason });
                setStatusModalType(null);
                showInlineToast('Candidate marked as Rejected. Interview scheduling is now closed.', 'success');
                if (onUpdate) onUpdate();
            } else if (statusModalType === 'hold') {
                await apiClient.post(`/applications/${application.id}/company-hold-candidate`, { reason: finalReason });
                setStatusModalType(null);
                showInlineToast('Candidate application placed ON HOLD.', 'success');
                if (onUpdate) onUpdate();
            } else if (statusModalType === 'select') {
                await apiClient.post(`/applications/${application.id}/company-select-candidate`, {
                    remarks: finalReason || 'Candidate cleared all evaluation rounds and selected by company.'
                });
                setStatusModalType(null);
                showInlineToast('Candidate marked as Selected by Company! Sent to Admin for final offer verification.', 'success');
                if (onUpdate) onUpdate();
            }
        } catch (err) {
            setStatusModalError(err.response?.data?.error || 'Failed to update candidate status');
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="bg-white border border-slate-200/90 rounded-2xl shadow-md overflow-hidden p-4 space-y-4">
            {/* Box Header */}
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div>
                    <div className="flex items-center gap-2">
                        <span className={`w-2 h-2 rounded-full ${
                            isRejected 
                                ? 'bg-red-500' 
                                : isOnHold
                                ? 'bg-amber-500'
                                : isCurrentRoundCompleted 
                                ? 'bg-emerald-500' 
                                : 'bg-indigo-500 animate-pulse'
                        }`} />
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                            Interview Round Manager
                        </h3>
                    </div>
                    <p className="text-[0.68rem] text-slate-500 font-medium mt-0.5">
                        Schedule rounds, request candidate dates, & notify Admin (CC)
                    </p>
                </div>
                <span className={`text-[0.68rem] font-bold px-2.5 py-1 rounded-full border ${
                    isRejected 
                        ? 'bg-red-50 border-red-200 text-red-700' 
                        : isOnHold
                        ? 'bg-amber-50 border-amber-200 text-amber-800'
                        : isCurrentRoundCompleted
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                        : hasCompanySchedule
                        ? `bg-indigo-50 border-indigo-200 text-indigo-700`
                        : 'bg-indigo-50 border-indigo-200 text-indigo-700'
                }`}>
                    {isRejected 
                        ? 'Rejected' 
                        : isOnHold
                        ? 'On Hold'
                        : isCurrentRoundCompleted 
                        ? `${currentRoundName} (Completed)` 
                        : hasCompanySchedule
                        ? `Active: ${currentRoundName}`
                        : `Ready to Schedule: ${currentRoundName}`}
                </span>
            </div>

            {/* Temporary Action Toast Notification (Disappears automatically) */}
            {actionToast && (
                <div className={`p-3 rounded-xl border flex items-center justify-between gap-3 shadow-xs animate-in fade-in slide-in-from-top-2 duration-200 ${
                    actionToast.type === 'error'
                        ? 'bg-red-50 border-red-300 text-red-800'
                        : actionToast.type === 'warning'
                        ? 'bg-amber-50 border-amber-300 text-amber-800'
                        : 'bg-emerald-50 border-emerald-300 text-emerald-800'
                }`}>
                    <div className="flex items-center gap-2.5 text-xs font-bold">
                        <FontAwesomeIcon
                            icon={
                                actionToast.type === 'error'
                                    ? faBan
                                    : actionToast.type === 'warning'
                                    ? faExclamationTriangle
                                    : faCheckCircle
                            }
                            className="text-sm shrink-0"
                        />
                        <span className="leading-snug">{actionToast.message}</span>
                    </div>
                    <button
                        type="button"
                        onClick={() => setActionToast(null)}
                        className="text-slate-400 hover:text-slate-700 text-xs p-1 cursor-pointer transition-colors"
                        title="Dismiss"
                    >
                        <FontAwesomeIcon icon={faXmark} />
                    </button>
                </div>
            )}

            {/* Rejection Banner */}
            {isRejected && (
                <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs font-semibold space-y-2.5">
                    <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-full bg-red-100 flex items-center justify-center text-red-600 shrink-0 font-bold">
                            ✕
                        </div>
                        <div>
                            <div className="font-bold text-red-900 text-xs">Candidate Rejected by Company</div>
                            <p className="text-[0.68rem] text-red-700 font-medium mt-0.5">
                                Interview scheduling, round progression, and candidate selection options are closed for this application.
                            </p>
                        </div>
                    </div>
                    {rejectionReason && (
                        <div className="p-3 rounded-xl bg-white/90 border border-red-200 text-xs shadow-2xs space-y-1">
                            <span className="text-[0.65rem] font-bold uppercase tracking-wider text-red-800 flex items-center gap-1.5">
                                <FontAwesomeIcon icon={faCommentDots} className="text-red-600" />
                                Rejection Feedback & Reason:
                            </span>
                            <p className="text-slate-800 font-medium whitespace-pre-wrap leading-relaxed">
                                {rejectionReason}
                            </p>
                        </div>
                    )}
                </div>
            )}

            {/* On Hold Banner */}
            {isOnHold && !isRejected && (
                <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-semibold space-y-2.5">
                    <div className="flex items-center justify-between gap-2.5">
                        <div className="flex items-center gap-2.5">
                            <div className="w-8 h-8 rounded-full bg-amber-100 flex items-center justify-center text-amber-700 shrink-0 font-bold">
                                <FontAwesomeIcon icon={faPause} className="text-xs" />
                            </div>
                            <div>
                                <div className="font-bold text-amber-900 text-xs">Candidate Application is ON HOLD</div>
                                <p className="text-[0.68rem] text-amber-700 font-medium mt-0.5">
                                    Interview progression is on hold. Click "Resume" to continue processing.
                                </p>
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={handleResumeFromHold}
                            disabled={loading}
                            className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-bold text-xs shrink-0 cursor-pointer shadow-xs"
                        >
                            <FontAwesomeIcon icon={faPlay} className="mr-1 text-[0.65rem]" />
                            Resume
                        </button>
                    </div>
                    {holdReason && (
                        <div className="p-3 rounded-xl bg-white/90 border border-amber-200 text-xs shadow-2xs space-y-1">
                            <span className="text-[0.65rem] font-bold uppercase tracking-wider text-amber-800 flex items-center gap-1.5">
                                <FontAwesomeIcon icon={faCommentDots} className="text-amber-600" />
                                Hold Reason & Feedback:
                            </span>
                            <p className="text-slate-800 font-medium whitespace-pre-wrap leading-relaxed">
                                {holdReason}
                            </p>
                        </div>
                    )}
                </div>
            )}

            {/* Selection Status Banner */}
            {selectionStatus === 'selected_by_company' && !isRejected && (
                <div className="p-3.5 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 text-white shadow-sm space-y-2.5">
                    <div className="flex items-center gap-2 text-xs font-bold">
                        <FontAwesomeIcon icon={faStar} className="text-amber-200 text-sm" />
                        <span>Candidate Selected — Pending Confirmation</span>
                    </div>
                    <p className="text-[0.72rem] text-amber-100 font-medium">
                        The candidate has been selected for this role. Click below to accept the selection{demoMode ? '. The public demo does not send emails.' : ' & send the official email.'}
                    </p>
                    {selectionRemarks && (
                        <div className="p-3 rounded-xl bg-white/15 border border-white/25 text-white text-xs shadow-2xs space-y-1">
                            <span className="text-[0.65rem] font-bold uppercase tracking-wider text-amber-100 flex items-center gap-1.5">
                                <FontAwesomeIcon icon={faCommentDots} className="text-amber-200" />
                                Selection Feedback & Remarks:
                            </span>
                            <p className="text-white font-medium whitespace-pre-wrap leading-relaxed">
                                {selectionRemarks}
                            </p>
                        </div>
                    )}
                    <button
                        type="button"
                        onClick={handleConfirmSelection}
                        disabled={loading}
                        className="w-full h-8.5 rounded-xl bg-white text-amber-900 font-bold text-xs hover:bg-amber-50 transition-all flex items-center justify-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-50"
                    >
                        {loading ? (
                            <FontAwesomeIcon icon={faSpinner} className="animate-spin text-xs" />
                        ) : (
                            <>
                                <FontAwesomeIcon icon={faEnvelope} className="text-xs" />
                                <span>{demoMode ? 'Accept Selection' : 'Accept Selection & Send Selection Email'}</span>
                            </>
                        )}
                    </button>
                </div>
            )}
            {selectionStatus === 'admin_confirmed' && !isRejected && (
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold flex items-center gap-1.5">
                    <FontAwesomeIcon icon={faCheckCircle} className="text-emerald-600" />
                    Candidate Selection Confirmed by Admin!{application?.selectionEmailSentAt && !demoMode ? ' Official Selection Email Issued.' : ''}
                </div>
            )}

            {/* Multi-Round Progress List */}
            {rounds.length > 0 && (
                <div className="flex flex-col gap-2">
                    {rounds.map((r) => {
                        const isCompleted = r.status === 'completed';
                        const isActive = r.roundNumber === currentRoundNum && !isCompleted;
                        const hasRoundFeedback = Boolean(r.feedback && r.feedback.trim());
                        const hasSchedule = Boolean(r.scheduledAt || r.candidateSelectedSlot || r.interviewDate);

                        return (
                            <div
                                key={r.roundNumber}
                                className={`rounded-xl border overflow-hidden transition-all shadow-2xs ${
                                    isCompleted
                                        ? 'bg-slate-50/50 border-emerald-200/90'
                                        : isActive
                                        ? 'bg-indigo-50/40 border-indigo-300 ring-1 ring-indigo-200'
                                        : 'bg-slate-50/40 border-slate-200'
                                }`}
                            >
                                {/* Round Header Row */}
                                <div
                                    className={`px-3 py-2 flex items-center justify-between ${
                                        isActive
                                            ? 'bg-indigo-600 text-white'
                                            : isCompleted
                                            ? 'bg-emerald-50 text-emerald-900 border-b border-emerald-100'
                                            : 'bg-slate-100 text-slate-700'
                                    }`}
                                >
                                    <div className="flex items-center gap-2">
                                        {isCompleted ? (
                                            <FontAwesomeIcon icon={faCheckCircle} className="text-xs text-emerald-600" />
                                        ) : isActive ? (
                                            <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                                        ) : (
                                            <span className="w-2 h-2 rounded-full bg-slate-400" />
                                        )}
                                        <span className="text-[0.72rem] font-bold">
                                            Round {r.roundNumber}: {r.roundName}
                                        </span>
                                        {r.roundType && (
                                            <span className={`text-[0.6rem] font-semibold px-2 py-0.5 rounded-full ${
                                                isActive
                                                    ? 'bg-white/20 text-white'
                                                    : 'bg-slate-200 text-slate-700'
                                            }`}>
                                                {r.roundType}
                                            </span>
                                        )}
                                    </div>
                                    <span className={`text-[0.62rem] font-bold px-2 py-0.5 rounded-full ${
                                        isCompleted
                                            ? 'bg-emerald-100 text-emerald-800'
                                            : isActive
                                            ? 'bg-white/25 text-white'
                                            : 'bg-slate-200 text-slate-600'
                                    }`}>
                                        {isCompleted ? 'Completed' : isActive ? 'Active' : 'Pending'}
                                    </span>
                                </div>

                                {/* Round Details Row */}
                                <div className="p-3 space-y-2">
                                    {/* Schedule Summary (if exists) */}
                                    {hasSchedule && (
                                        <div className="text-[0.68rem] text-slate-600 flex items-center gap-1.5 font-medium">
                                            <FontAwesomeIcon icon={faCalendarDays} className="text-indigo-600 text-xs" />
                                            <span>Schedule: <strong className="text-slate-800 font-semibold">{formatInterviewScheduleDisplay(r)}</strong></span>
                                        </div>
                                    )}

                                    {/* Round Feedback Display */}
                                    {hasRoundFeedback ? (
                                        <div className="p-3 rounded-xl bg-white border border-emerald-200 text-xs space-y-2 shadow-2xs">
                                            <div className="flex items-center justify-between">
                                                <span className="text-[0.65rem] font-bold uppercase tracking-wider text-emerald-800 flex items-center gap-1.5">
                                                    <FontAwesomeIcon icon={faCommentDots} className="text-emerald-600" />
                                                    Round Feedback & Evaluation
                                                </span>
                                                <button
                                                    type="button"
                                                    onClick={() => handleOpenFeedbackModalForRound(r)}
                                                    className="text-[0.65rem] text-indigo-600 hover:text-indigo-800 font-bold underline flex items-center gap-1 cursor-pointer"
                                                    title="Edit Round Feedback"
                                                >
                                                    <FontAwesomeIcon icon={faPenToSquare} className="text-[0.6rem]" />
                                                    Edit Feedback
                                                </button>
                                            </div>

                                            {/* Ratings Badges if present */}
                                            {r.ratings && (
                                                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                                    {r.ratings.technicalSkills !== undefined && (
                                                        <span className="text-[0.62rem] font-bold px-2 py-0.5 rounded-md bg-amber-50 text-amber-900 border border-amber-200">
                                                            Tech: {r.ratings.technicalSkills}/5 ★
                                                        </span>
                                                    )}
                                                    {r.ratings.problemSolving !== undefined && (
                                                        <span className="text-[0.62rem] font-bold px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-900 border border-indigo-200">
                                                            Problem Solving: {r.ratings.problemSolving}/5 ★
                                                        </span>
                                                    )}
                                                    {r.ratings.communication !== undefined && (
                                                        <span className="text-[0.62rem] font-bold px-2 py-0.5 rounded-md bg-sky-50 text-sky-900 border border-sky-200">
                                                            Comm: {r.ratings.communication}/5 ★
                                                        </span>
                                                    )}
                                                    {r.ratings.cultureFit !== undefined && (
                                                        <span className="text-[0.62rem] font-bold px-2 py-0.5 rounded-md bg-purple-50 text-purple-900 border border-purple-200">
                                                            Fit: {r.ratings.cultureFit}/5 ★
                                                        </span>
                                                    )}
                                                    {r.overallScore && (
                                                        <span className="text-[0.62rem] font-black px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-900 border border-emerald-300">
                                                            Score: {r.overallScore}/5
                                                        </span>
                                                    )}
                                                </div>
                                            )}

                                            {/* Pros Badges */}
                                            {Array.isArray(r.pros) && r.pros.length > 0 && (
                                                <div className="flex flex-wrap gap-1">
                                                    {r.pros.map((p, pIdx) => (
                                                        <span key={pIdx} className="text-[0.6rem] font-medium px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 flex items-center gap-1">
                                                            <span className="font-bold text-emerald-600">+</span>
                                                            <span>{p}</span>
                                                        </span>
                                                    ))}
                                                </div>
                                            )}

                                            {/* Cons Badges */}
                                            {Array.isArray(r.cons) && r.cons.length > 0 && (
                                                <div className="flex flex-wrap gap-1">
                                                    {r.cons.map((c, cIdx) => (
                                                        <span key={cIdx} className="text-[0.6rem] font-medium px-2 py-0.5 rounded-md bg-rose-50 text-rose-800 border border-rose-200 flex items-center gap-1">
                                                            <span className="font-bold text-rose-600">-</span>
                                                            <span>{c}</span>
                                                        </span>
                                                    ))}
                                                </div>
                                            )}

                                            <p className="text-slate-800 font-medium whitespace-pre-wrap leading-relaxed text-xs pt-1 border-t border-slate-100">
                                                {r.feedback}
                                            </p>
                                            {r.completedAt && (
                                                <span className="text-[0.62rem] text-slate-400 block pt-0.5">
                                                    Recorded on {formatDatePretty(r.completedAt)}
                                                </span>
                                            )}
                                        </div>
                                    ) : isCompleted ? (
                                        <div className="flex items-center justify-between p-2 rounded-xl bg-slate-100/70 border border-dashed border-slate-300 text-xs">
                                            <span className="text-slate-500 italic text-[0.68rem] flex items-center gap-1">
                                                <FontAwesomeIcon icon={faInfoCircle} className="text-slate-400 text-xs" />
                                                No feedback recorded yet for this round
                                            </span>
                                            <button
                                                type="button"
                                                onClick={() => handleOpenFeedbackModalForRound(r)}
                                                className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-bold flex items-center gap-1 cursor-pointer shadow-2xs"
                                            >
                                                <FontAwesomeIcon icon={faPlus} className="text-[0.65rem]" />
                                                Add Feedback
                                            </button>
                                        </div>
                                    ) : null}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {/* Round Completion & Move to Next Round Card (Shown when active round is completed) */}
            {isCurrentRoundCompleted && !isRejected && !isCandidateSelected && (
                <div className="p-5 rounded-2xl bg-gradient-to-br from-emerald-500/10 via-slate-50 to-indigo-50/40 border border-emerald-200/90 shadow-sm space-y-4 text-center">
                    <div className="w-12 h-12 rounded-2xl bg-emerald-600 text-white mx-auto flex items-center justify-center text-lg shadow-sm">
                        <FontAwesomeIcon icon={faCheckCircle} />
                    </div>
                    <div>
                        <span className="text-[0.65rem] font-bold text-emerald-700 uppercase tracking-wider bg-emerald-100/90 px-2.5 py-0.5 rounded-full border border-emerald-200">
                            Status: Completed
                        </span>
                        <h4 className="text-sm font-bold text-slate-900 mt-2">
                            {currentRoundName} Completed
                        </h4>
                        <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto leading-relaxed">
                            This interview round has been marked as complete. You can now move the candidate to the next round to schedule further evaluation, or proceed with candidate selection.
                        </p>
                    </div>

                    <div className="pt-2 flex flex-col sm:flex-row gap-2 justify-center">
                        <button
                            type="button"
                            onClick={() => {
                                setNextRoundName(`Round ${currentRoundNum + 1} - Final Interview`);
                                setShowAdvanceModal(true);
                            }}
                            className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-all flex items-center justify-center gap-2 shadow-xs cursor-pointer"
                        >
                            <FontAwesomeIcon icon={faChevronRight} className="text-xs" />
                            <span>Move to Next Round (Round {currentRoundNum + 1})</span>
                        </button>

                        {!isCandidateSelected && (
                            <button
                                type="button"
                                onClick={handleOpenSelectModal}
                                disabled={loading}
                                className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-white text-xs font-bold transition-all flex items-center justify-center gap-1.5 shadow-xs cursor-pointer"
                            >
                                <FontAwesomeIcon icon={faStar} className="text-xs" />
                                <span>Select Candidate</span>
                            </button>
                        )}
                    </div>
                </div>
            )}

            {/* SCHEDULED DATE & TIME SUMMARY CARD (Shown BEFORE options when schedule exists and round is NOT completed) */}
            {hasScheduleInfo && !isCurrentRoundCompleted && !showRescheduleForm && !isRejected && (
                <div className="bg-gradient-to-br from-slate-50 to-indigo-50/40 border border-indigo-100/90 rounded-2xl p-4 space-y-3 shadow-xs">
                    <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                            <div className="w-8 h-8 rounded-xl bg-indigo-600 text-white flex items-center justify-center text-xs font-bold shadow-xs">
                                <FontAwesomeIcon icon={faCalendarCheck} />
                            </div>
                            <div>
                                <h4 className="text-xs font-bold text-slate-900">
                                    {currentRoundName}
                                </h4>
                                <span className="text-[0.65rem] font-semibold text-indigo-600">
                                    {formatSchedulingMethod(activeRound.schedulingMethod)}
                                </span>
                            </div>
                        </div>
                        <span className={`text-[0.62rem] font-bold px-2.5 py-0.5 rounded-full border ${
                            activeRound.status === 'scheduled'
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200' 
                                : 'bg-amber-50 text-amber-800 border-amber-200'
                        }`}>
                            {activeRound.status === 'scheduled' ? '✓ Scheduled & Confirmed' : '⏳ Awaiting Candidate'}
                        </span>
                    </div>

                    {/* Confirmed Date & Time (Direct, Fixed Date, or Candidate Confirmed Slot/Availability) */}
                    {hasCompanySchedule && (activeRound.scheduledAt || activeRound.candidateSelectedSlot || activeRound.interviewDate) && (
                        <div className="bg-gradient-to-r from-emerald-50/90 via-teal-50/40 to-slate-50 border border-emerald-200/90 rounded-2xl p-3.5 flex items-center justify-between gap-3 shadow-xs">
                            <div className="flex items-center gap-3 min-w-0">
                                <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-emerald-600 to-teal-500 text-white flex items-center justify-center shadow-xs shrink-0">
                                    <FontAwesomeIcon icon={faCalendarCheck} className="text-lg" />
                                </div>
                                <div className="min-w-0">
                                    <span className="text-[0.65rem] font-black text-emerald-800 uppercase tracking-wider block">
                                        {activeRound.candidateSelectedSlot 
                                            ? 'Confirmed Slot Selected by Candidate' 
                                            : activeRound.schedulingMethod === 'candidate_availability'
                                            ? 'Candidate Confirmed Date & Time'
                                            : 'Confirmed Interview Date & Time Window'}
                                    </span>
                                    <span className="text-sm font-black text-slate-900 block mt-0.5 tracking-tight font-mono">
                                        {formatInterviewScheduleDisplay(activeRound)}
                                    </span>
                                </div>
                            </div>
                            <span className="text-[0.65rem] font-bold px-2.5 py-1 rounded-full bg-emerald-100/90 text-emerald-800 border border-emerald-300/80 shrink-0">
                                ✓ Confirmed
                            </span>
                        </div>
                    )}

                    {/* Candidate Availability Pending Notice */}
                    {hasCompanySchedule && activeRound.schedulingMethod === 'candidate_availability' && !activeRound.scheduledAt && !activeRound.candidateSelectedSlot && (
                        <div className="bg-white border border-slate-200/90 rounded-xl p-3 flex items-center gap-3">
                            <div className="w-9 h-9 rounded-lg bg-amber-50 border border-amber-100 flex items-center justify-center text-amber-600 shrink-0">
                                <FontAwesomeIcon icon={faClock} className="text-base" />
                            </div>
                            <div className="min-w-0 flex-1">
                                <span className="text-[0.62rem] font-bold text-amber-700 uppercase tracking-wider block">Candidate Availability Request Sent</span>
                                <span className="text-xs font-semibold text-slate-700">
                                    Awaiting candidate to select preferred date & time within the next 7 days.
                                </span>
                            </div>
                        </div>
                    )}

                    {/* Proposed Slots Display (Always shows all 2-3 offered slots with separate Date, Start Time, and End Time) */}
                    {hasCompanySchedule && activeRound.schedulingMethod === 'proposed_slots' && activeRound.proposedSlots?.length > 0 && (
                        <div className="bg-white border border-slate-200/90 rounded-xl p-3 text-xs space-y-2">
                            <div className="flex items-center justify-between">
                                <span className="text-[0.62rem] font-bold text-slate-500 uppercase tracking-wider block">
                                    Offered Time Slots ({activeRound.proposedSlots.length} Options)
                                </span>
                                {!activeRound.candidateSelectedSlot && (
                                    <span className="text-[0.6rem] font-bold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200">
                                        Candidate to pick 1
                                    </span>
                                )}
                            </div>
                            <div className="space-y-1.5">
                                {activeRound.proposedSlots.map((slot, idx) => {
                                    const parsed = parseMeetingSlot(slot);
                                    const isSelected = Boolean(
                                        activeRound.candidateSelectedSlot && (
                                            activeRound.candidateSelectedSlot === slot ||
                                            (typeof activeRound.candidateSelectedSlot === 'object' && activeRound.candidateSelectedSlot.date === parsed.date && activeRound.candidateSelectedSlot.startTime === parsed.startTime)
                                        )
                                    );
                                    return (
                                        <div
                                            key={idx}
                                            className={`p-2.5 rounded-lg border text-[0.72rem] flex items-center justify-between transition-all ${
                                                isSelected
                                                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900 font-bold'
                                                    : 'bg-slate-50 border-slate-200 text-slate-700 font-semibold'
                                            }`}
                                        >
                                            <div className="flex items-center gap-2">
                                                <span className={`w-2 h-2 rounded-full ${isSelected ? 'bg-emerald-600' : 'bg-indigo-500'}`} />
                                                <span className="font-bold text-indigo-700">Option {idx + 1}:</span>
                                                <span>{formatInterviewScheduleDisplay(slot)}</span>
                                            </div>
                                            {isSelected && (
                                                <span className="text-[0.62rem] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 flex items-center gap-1">
                                                    <FontAwesomeIcon icon={faCheck} className="text-[0.6rem]" />
                                                    Selected by Candidate
                                                </span>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}



                    {/* Location Display for Face to Face / In-Person Rounds */}
                    {hasCompanySchedule && (activeRound.schedulingMethod === 'face_to_face' || activeRound.schedulingMethod === 'fixed_date' || activeRound.location) && (
                        <div className="bg-white border border-slate-200/90 rounded-xl p-3 flex items-start gap-3 shadow-2xs">
                            <div className="w-8 h-8 rounded-lg bg-emerald-50 border border-emerald-100 flex items-center justify-center text-emerald-600 shrink-0 mt-0.5">
                                <FontAwesomeIcon icon={faLocationDot} className="text-sm" />
                            </div>
                            <div className="min-w-0 flex-1">
                                <span className="text-[0.62rem] font-bold text-slate-400 uppercase tracking-wider block">
                                    Office Location / Interview Address (Face to Face)
                                </span>
                                <p className="text-xs font-bold text-slate-900 leading-relaxed whitespace-pre-wrap mt-0.5">
                                    {activeRound.location || 'Office Address to be confirmed by Company HR'}
                                </p>
                            </div>
                        </div>
                    )}

                    {/* Meeting Link Section for Online Rounds (Interactive: View, Copy, Edit, Add) */}
                    {activeRound.schedulingMethod !== 'face_to_face' && activeRound.schedulingMethod !== 'fixed_date' && (
                        <div className="space-y-1.5">
                            {activeMeetingUrl && !editingMeetingLink ? (
                                <div className="bg-white border border-slate-200/90 rounded-xl p-2.5 text-xs flex items-center justify-between gap-2 shadow-2xs">
                                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                        <div className="w-7 h-7 rounded-lg bg-indigo-50 flex items-center justify-center text-indigo-600 shrink-0">
                                            <FontAwesomeIcon icon={faVideo} className="text-xs" />
                                        </div>
                                        <div className="min-w-0 flex-1">
                                            <span className="text-[0.62rem] font-bold text-slate-400 uppercase tracking-wider block">Meeting Link</span>
                                            <a
                                                href={activeMeetingUrl}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="text-indigo-600 font-bold underline hover:text-indigo-800 text-[0.72rem] truncate block"
                                            >
                                                {activeMeetingUrl}
                                            </a>
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                        <button
                                            type="button"
                                            onClick={() => handleCopy(activeMeetingUrl)}
                                            className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[0.68rem] font-semibold flex items-center gap-1 cursor-pointer"
                                            title="Copy link"
                                        >
                                            <FontAwesomeIcon icon={copiedLink ? faCheck : faCopy} className={copiedLink ? 'text-emerald-600' : ''} />
                                            <span>{copiedLink ? 'Copied' : 'Copy'}</span>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setMeetingLinkInput(activeMeetingUrl);
                                                setEditingMeetingLink(true);
                                            }}
                                            className="px-2 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[0.68rem] font-semibold flex items-center gap-1 cursor-pointer"
                                            title="Edit meeting link"
                                        >
                                            <FontAwesomeIcon icon={faPenToSquare} className="text-[0.65rem]" />
                                            <span>Edit</span>
                                        </button>
                                    </div>
                                </div>
                            ) : (!activeMeetingUrl && !editingMeetingLink) ? (
                                <div className="bg-white border-2 border-dashed border-indigo-200 rounded-xl p-3 text-xs flex items-center justify-between gap-3 shadow-2xs">
                                    <div className="flex items-center gap-2.5">
                                        <div className="w-7 h-7 rounded-lg bg-indigo-50 flex items-center justify-center text-indigo-600 shrink-0">
                                            <FontAwesomeIcon icon={faVideo} className="text-xs" />
                                        </div>
                                        <div>
                                            <span className="font-bold text-slate-800 text-xs block">Meeting Link Not Added Yet</span>
                                            <span className="text-[0.68rem] text-slate-500 font-medium">Add Teams/Zoom link for candidate to join</span>
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setMeetingLinkInput('');
                                            setEditingMeetingLink(true);
                                        }}
                                        className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer shadow-xs"
                                    >
                                        <FontAwesomeIcon icon={faPlus} className="text-[0.65rem]" />
                                        <span>Add Meeting Link</span>
                                    </button>
                                </div>
                            ) : (
                                <form onSubmit={handleSaveMeetingLink} className="bg-white border border-indigo-200 rounded-xl p-3 space-y-2 shadow-xs">
                                    <div className="flex items-center justify-between">
                                        <label className="text-[0.68rem] font-bold text-indigo-950 flex items-center gap-1.5">
                                            <FontAwesomeIcon icon={faVideo} className="text-indigo-600" />
                                            Enter Meeting Link (Teams / Zoom / Google Meet)
                                        </label>
                                        <button
                                            type="button"
                                            aria-label="Close"
                                            onClick={() => setEditingMeetingLink(false)}
                                            className="text-slate-400 hover:text-slate-600 text-xs cursor-pointer"
                                        >
                                            <FontAwesomeIcon icon={faXmark} />
                                        </button>
                                    </div>
                                    <input
                                        type="url"
                                        aria-label="Meeting link"
                                        value={meetingLinkInput}
                                        onChange={e => setMeetingLinkInput(e.target.value)}
                                        placeholder="https://teams.microsoft.com/l/meetup-join/... or https://zoom.us/j/..."
                                        className="w-full p-2 text-xs rounded-xl border border-slate-300 outline-none focus:ring-2 focus:ring-indigo-400 bg-slate-50 font-medium text-slate-900"
                                        required
                                        autoFocus
                                    />
                                    <div className="flex justify-end gap-2 pt-1">
                                        <button
                                            type="button"
                                            onClick={() => setEditingMeetingLink(false)}
                                            className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold cursor-pointer"
                                        >
                                            Cancel
                                        </button>
                                        <button
                                            type="submit"
                                            disabled={loading}
                                            className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-all shadow-xs flex items-center gap-1 cursor-pointer disabled:opacity-60"
                                        >
                                            {loading ? <FontAwesomeIcon icon={faSpinner} className="animate-spin text-xs" /> : <FontAwesomeIcon icon={faCheck} className="text-xs" />}
                                            <span>Save & Share Link</span>
                                        </button>
                                    </div>
                                </form>
                            )}
                        </div>
                    )}

                    {/* Notes */}
                    {activeNotes && (
                        <p className="text-[0.68rem] text-slate-600 bg-white/70 p-2.5 rounded-xl border border-slate-200/60 italic">
                            Note: "{activeNotes}"
                        </p>
                    )}

                    {/* Reschedule Button */}
                    {!isCurrentRoundCompleted && selectionStatus !== 'selected_by_company' && (
                        <div className="pt-1">
                            <button
                                type="button"
                                onClick={() => {
                                    setShowRescheduleForm(true);
                                }}
                                className="w-full py-2 px-3 rounded-xl border border-indigo-300 bg-white hover:bg-indigo-50 text-indigo-700 text-xs font-bold transition-all flex items-center justify-center gap-2 cursor-pointer shadow-xs"
                            >
                                <FontAwesomeIcon icon={faPenToSquare} className="text-xs" />
                                <span>Reschedule / Change Options & Date</span>
                            </button>
                        </div>
                    )}
                </div>
            )}

            {/* Scheduling Controls (Only available if not rejected, not selected, and current round is not completed) */}
            {!isRejected && !isCurrentRoundCompleted && selectionStatus !== 'selected_by_company' && (!hasScheduleInfo || showRescheduleForm) && (
                <>
                    {/* Header when rescheduling */}
                    {showRescheduleForm && hasScheduleInfo && (
                        <div className="flex items-center justify-between bg-indigo-50 p-2.5 rounded-xl border border-indigo-200 text-xs font-bold text-indigo-900">
                            <span className="flex items-center gap-1.5">
                                <FontAwesomeIcon icon={faPenToSquare} className="text-indigo-600" />
                                Rescheduling / Setting Schedule for {currentRoundName}
                            </span>
                            <button 
                                type="button" 
                                onClick={() => setShowRescheduleForm(false)}
                                className="text-[0.68rem] text-indigo-600 hover:text-indigo-800 font-bold flex items-center gap-1 cursor-pointer"
                            >
                                <FontAwesomeIcon icon={faXmark} />
                                Cancel
                            </button>
                        </div>
                    )}

                    {/* Scheduling Method Selectors (The 4 Options) */}
                    <div>
                        <label className="block text-[0.68rem] font-bold uppercase tracking-wider text-slate-500 mb-2">
                            Choose Scheduling Option
                        </label>
                        <div className="grid grid-cols-2 gap-2">
                            <button
                                type="button"
                                onClick={() => setSchedulingMethod('direct')}
                                className={`p-2.5 rounded-xl border text-left text-xs font-semibold transition-all cursor-pointer ${
                                    schedulingMethod === 'direct'
                                        ? 'bg-indigo-50 border-indigo-400 text-indigo-900 shadow-xs'
                                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                                }`}
                            >
                                <FontAwesomeIcon icon={faCalendarCheck} className="mr-1.5 text-indigo-600" />
                                Direct Invite
                                <p className="text-[0.62rem] font-normal text-slate-500 mt-0.5">Set date & link directly</p>
                            </button>

                            <button
                                type="button"
                                onClick={() => setSchedulingMethod('candidate_availability')}
                                className={`p-2.5 rounded-xl border text-left text-xs font-semibold transition-all cursor-pointer ${
                                    schedulingMethod === 'candidate_availability'
                                        ? 'bg-indigo-50 border-indigo-400 text-indigo-900 shadow-xs'
                                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                                }`}
                            >
                                <FontAwesomeIcon icon={faClock} className="mr-1.5 text-indigo-600" />
                                Ask Candidate Dates
                                <p className="text-[0.62rem] font-normal text-slate-500 mt-0.5">Request candidate availability</p>
                            </button>

                            <button
                                type="button"
                                onClick={() => setSchedulingMethod('proposed_slots')}
                                className={`p-2.5 rounded-xl border text-left text-xs font-semibold transition-all cursor-pointer ${
                                    schedulingMethod === 'proposed_slots'
                                        ? 'bg-indigo-50 border-indigo-400 text-indigo-900 shadow-xs'
                                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                                }`}
                            >
                                <FontAwesomeIcon icon={faListCheck} className="mr-1.5 text-indigo-600" />
                                Propose Time Slots
                                <p className="text-[0.62rem] font-normal text-slate-500 mt-0.5">Give 2-3 slots to pick</p>
                            </button>

                            <button
                                type="button"
                                onClick={() => setSchedulingMethod('face_to_face')}
                                className={`p-2.5 rounded-xl border text-left text-xs font-semibold transition-all cursor-pointer ${
                                    schedulingMethod === 'face_to_face' || schedulingMethod === 'fixed_date'
                                        ? 'bg-indigo-50 border-indigo-400 text-indigo-900 shadow-xs'
                                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                                }`}
                            >
                                <FontAwesomeIcon icon={faLocationDot} className="mr-1.5 text-indigo-600" />
                                Face to Face Interview
                                <p className="text-[0.62rem] font-normal text-slate-500 mt-0.5">In-person office address & date</p>
                            </button>
                        </div>
                    </div>

                    {/* Dynamic Form Inputs based on Option */}
                    <form onSubmit={handleScheduleRound} className="space-y-3 pt-1 border-t border-slate-100">
                        <div className="grid grid-cols-2 gap-2">
                            <label className="block">
                                <span className="block text-[0.65rem] font-bold text-slate-500 mb-1">Round Type</span>
                                <input
                                    type="text"
                                    list="roundTypeOptions"
                                    value={roundType}
                                    onChange={e => setRoundType(e.target.value)}
                                    placeholder="Select or type custom round type..."
                                    className="w-full p-2 text-xs rounded-xl border border-slate-200 bg-slate-50 outline-none focus:bg-white focus:ring-2 focus:ring-indigo-400 transition-all font-medium text-slate-800"
                                />
                                <datalist id="roundTypeOptions">
                                    <option value="Technical Round" />
                                    <option value="System Design" />
                                    <option value="Managerial Round" />
                                    <option value="Coding Test" />
                                    <option value="HR Interview" />
                                    <option value="Cultural Fit" />
                                    <option value="Director Round" />
                                    <option value="Client Assessment" />
                                    <option value="In-Person Discussion" />
                                </datalist>
                            </label>

                        </div>

                        {/* Separate Date, Start Time, and End Time for Direct & Face to Face */}
                        {(schedulingMethod === 'direct' || schedulingMethod === 'face_to_face' || schedulingMethod === 'fixed_date') && (
                            <div className="bg-slate-50/80 p-3 rounded-xl border border-slate-200/80 space-y-2">
                                <span className="text-[0.68rem] font-bold text-slate-700 flex items-center gap-1.5">
                                    <FontAwesomeIcon icon={faCalendarDays} className="text-indigo-600" />
                                    Interview Schedule Time Window
                                </span>
                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                    <label className="block">
                                        <span className="block text-[0.62rem] font-bold text-slate-500 mb-1">Interview Date *</span>
                                        <input
                                            type="date"
                                            value={interviewDate}
                                            onChange={e => setInterviewDate(e.target.value)}
                                            className="w-full p-2 text-xs rounded-xl border border-slate-200 bg-white outline-none focus:ring-2 focus:ring-indigo-400 text-slate-900 font-semibold"
                                            required
                                        />
                                    </label>
                                    <label className="block">
                                        <span className="block text-[0.62rem] font-bold text-slate-500 mb-1">Start Time *</span>
                                        <input
                                            type="time"
                                            value={interviewStartTime}
                                            onChange={e => {
                                                const val = e.target.value;
                                                setInterviewStartTime(val);
                                                if (val && (!interviewEndTime || interviewEndTime <= val)) {
                                                    setInterviewEndTime(addMinutesToTime(val, 60));
                                                }
                                            }}
                                            className="w-full p-2 text-xs rounded-xl border border-slate-200 bg-white outline-none focus:ring-2 focus:ring-indigo-400 text-slate-900 font-semibold"
                                            required
                                        />
                                    </label>
                                    <label className="block">
                                        <span className="block text-[0.62rem] font-bold text-slate-500 mb-1">End Time *</span>
                                        <input
                                            type="time"
                                            value={interviewEndTime}
                                            onChange={e => setInterviewEndTime(e.target.value)}
                                            className="w-full p-2 text-xs rounded-xl border border-slate-200 bg-white outline-none focus:ring-2 focus:ring-indigo-400 text-slate-900 font-semibold"
                                            required
                                        />
                                    </label>
                                </div>
                            </div>
                        )}

                        {/* Location / Address for Face to Face */}
                        {(schedulingMethod === 'face_to_face' || schedulingMethod === 'fixed_date') && (
                            <label className="block">
                                <span className="block text-[0.65rem] font-bold text-slate-500 mb-1 flex items-center gap-1">
                                    <FontAwesomeIcon icon={faLocationDot} className="text-indigo-600" />
                                    Office Location / In-Person Interview Address *
                                </span>
                                <textarea
                                    rows={2}
                                    value={location}
                                    onChange={e => setLocation(e.target.value)}
                                    placeholder="e.g. Building 4, 3rd Floor, Tech Hub Park, Outer Ring Road, Bangalore - 560103"
                                    className="w-full p-2 text-xs rounded-xl border border-slate-200 bg-slate-50 outline-none focus:bg-white focus:ring-2 focus:ring-indigo-400 font-medium text-slate-800"
                                    required
                                />
                            </label>
                        )}

                        {schedulingMethod === 'direct' && (
                            <label className="block">
                                <span className="block text-[0.65rem] font-bold text-slate-500 mb-1">Meeting Link (Teams / Zoom / GMeet)</span>
                                <input
                                    type="url"
                                    value={meetingLink}
                                    onChange={e => setMeetingLink(e.target.value)}
                                    placeholder="https://teams.microsoft.com/l/meetup-join/..."
                                    className="w-full p-2 text-xs rounded-xl border border-slate-200 bg-slate-50 outline-none focus:bg-white focus:ring-2 focus:ring-indigo-400 font-medium text-slate-800"
                                />
                            </label>
                        )}

                        {/* Separate Date, Start Time, and End Time for 2-3 Proposed Time Slots */}
                        {schedulingMethod === 'proposed_slots' && (
                            <div className="space-y-2.5">
                                <div className="flex items-center justify-between">
                                    <label className="block text-[0.68rem] font-bold text-slate-700 flex items-center gap-1.5">
                                        <FontAwesomeIcon icon={faCalendarDays} className="text-indigo-600" />
                                        Provide 2-3 Proposed Time Slots (Date & Time Window)
                                    </label>
                                    <span className="text-[0.6rem] font-semibold text-slate-400">Min 2 slots required</span>
                                </div>

                                {[
                                    { state: slot1, set: setSlot1, label: 'Proposed Slot 1 (Required)', required: true },
                                    { state: slot2, set: setSlot2, label: 'Proposed Slot 2 (Required)', required: true },
                                    { state: slot3, set: setSlot3, label: 'Proposed Slot 3 (Optional)', required: false }
                                ].map((s, idx) => (
                                    <div key={idx} className="bg-slate-50/80 p-2.5 rounded-xl border border-slate-200/80 space-y-1.5">
                                        <span className="text-[0.62rem] font-bold text-indigo-700 uppercase tracking-wider block">
                                            {s.label}
                                        </span>
                                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                            <label className="block">
                                                <span className="block text-[0.6rem] font-medium text-slate-500 mb-0.5">Date</span>
                                                <input
                                                    type="date"
                                                    value={s.state.date}
                                                    onChange={e => s.set(prev => ({ ...prev, date: e.target.value }))}
                                                    className="w-full p-1.5 text-xs rounded-lg border border-slate-200 bg-white outline-none focus:ring-2 focus:ring-indigo-400 text-slate-900 font-semibold"
                                                    required={s.required}
                                                />
                                            </label>
                                            <label className="block">
                                                <span className="block text-[0.6rem] font-medium text-slate-500 mb-0.5">Start Time</span>
                                                <input
                                                    type="time"
                                                    value={s.state.startTime}
                                                    onChange={e => {
                                                        const val = e.target.value;
                                                        s.set(prev => ({
                                                            ...prev,
                                                            startTime: val,
                                                            endTime: val && (!prev.endTime || prev.endTime <= val) ? addMinutesToTime(val, 60) : prev.endTime
                                                        }));
                                                    }}
                                                    className="w-full p-1.5 text-xs rounded-lg border border-slate-200 bg-white outline-none focus:ring-2 focus:ring-indigo-400 text-slate-900 font-semibold"
                                                    required={s.required}
                                                />
                                            </label>
                                            <label className="block">
                                                <span className="block text-[0.6rem] font-medium text-slate-500 mb-0.5">End Time</span>
                                                <input
                                                    type="time"
                                                    value={s.state.endTime}
                                                    onChange={e => s.set(prev => ({ ...prev, endTime: e.target.value }))}
                                                    className="w-full p-1.5 text-xs rounded-lg border border-slate-200 bg-white outline-none focus:ring-2 focus:ring-indigo-400 text-slate-900 font-semibold"
                                                    required={s.required}
                                                />
                                            </label>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}

                        <label className="block">
                            <span className="block text-[0.65rem] font-bold text-slate-500 mb-1">Schedule Notes / Instructions</span>
                            <input
                                type="text"
                                value={notes}
                                onChange={e => setNotes(e.target.value)}
                                placeholder="e.g. Please bring your system prepared for coding demo or carry original ID proof"
                                className="w-full p-2 text-xs rounded-xl border border-slate-200 bg-slate-50 outline-none focus:bg-white focus:ring-2 focus:ring-indigo-400 font-medium text-slate-800"
                            />
                        </label>

                        <div className="text-[0.65rem] text-slate-400 font-medium italic">
                            {demoMode ? 'The public demo does not send emails. The schedule appears in the chat and in the candidate’s account.' : (schedulingMethod === 'face_to_face' || schedulingMethod === 'fixed_date') 
                                ? 'ℹ️ In-person interview invite with office address will be delivered to Candidate and Admin CC.'
                                : 'ℹ️ Email invite will be delivered to Candidate and Admin will be placed in CC.'}
                        </div>

                        {/* Primary Action Button */}
                        <button
                            type="submit"
                            disabled={loading}
                            className="w-full h-9 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-bold text-xs transition-all flex items-center justify-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-60"
                        >
                            {loading ? (
                                <FontAwesomeIcon icon={faSpinner} className="animate-spin text-xs" />
                            ) : (
                                <>
                                    <FontAwesomeIcon icon={faCalendarCheck} className="text-xs" />
                                    <span>{hasScheduleInfo ? 'Update Schedule' : `Schedule ${currentRoundName}`}</span>
                                </>
                            )}
                        </button>
                    </form>
                </>
            )}

            {/* Decision Action Buttons (Advance, Complete, Select, Reject, Hold) */}
            {!isRejected && !isCandidateSelected && (
                <div className="pt-2 border-t border-slate-100">
                    {isCurrentRoundCompleted ? (
                        /* POST-COMPLETION ACTIONS: Advance, Select, Reject, Hold */
                        <div className="grid grid-cols-4 gap-1.5">
                            <button
                                type="button"
                                onClick={() => setShowAdvanceModal(true)}
                                className="h-8.5 rounded-xl bg-white border border-slate-200 hover:border-slate-300 text-slate-700 text-xs font-semibold flex items-center justify-center gap-1 cursor-pointer"
                                title="Advance candidate to next round"
                            >
                                <FontAwesomeIcon icon={faPlus} className="text-[0.65rem] text-indigo-600" />
                                <span>Advance</span>
                            </button>

                            <button
                                type="button"
                                onClick={handleOpenSelectModal}
                                disabled={loading || selectionStatus !== 'pending'}
                                className="h-8.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-white text-xs font-bold flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50 shadow-xs"
                                title="Mark candidate as selected by company"
                            >
                                <FontAwesomeIcon icon={faStar} className="text-[0.65rem]" />
                                <span>Select</span>
                            </button>

                            <button
                                type="button"
                                onClick={handleOpenRejectModal}
                                disabled={loading}
                                className="h-8.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-bold flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50 shadow-xs"
                                title="Reject candidate"
                            >
                                <FontAwesomeIcon icon={faBan} className="text-[0.65rem]" />
                                <span>Reject</span>
                            </button>

                            <button
                                type="button"
                                onClick={handleOpenHoldModal}
                                disabled={loading}
                                className={`h-8.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1 cursor-pointer border ${
                                    isOnHold 
                                        ? 'bg-amber-100 border-amber-300 text-amber-900 font-bold' 
                                        : 'bg-white border-slate-200 hover:bg-slate-50 text-slate-700'
                                }`}
                                title={isOnHold ? 'Resume candidate from hold' : 'Put candidate on hold'}
                            >
                                <FontAwesomeIcon icon={isOnHold ? faPlay : faPause} className="text-[0.65rem] text-amber-600" />
                                <span>{isOnHold ? 'Resume' : 'On Hold'}</span>
                            </button>
                        </div>
                    ) : (
                        /* IN-PROGRESS / SCHEDULED ACTIONS: Complete, Hold, Reject */
                        <div className={`grid ${hasScheduleInfo ? 'grid-cols-3' : 'grid-cols-2'} gap-2`}>
                            {hasScheduleInfo && (
                                <button
                                    type="button"
                                    onClick={() => handleOpenCompleteModal(activeRoundObj || activeRound)}
                                    disabled={loading}
                                    className="h-9 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
                                    title="Mark current round as completed"
                                >
                                    <FontAwesomeIcon icon={faCheckCircle} className="text-xs" />
                                    <span>Complete Round</span>
                                </button>
                            )}

                            <button
                                type="button"
                                onClick={handleOpenHoldModal}
                                disabled={loading}
                                className={`h-9 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer border transition-all ${
                                    isOnHold 
                                        ? 'bg-amber-100 border-amber-300 text-amber-900' 
                                        : 'bg-white border-slate-200 hover:bg-amber-50 hover:border-amber-300 text-slate-700'
                                }`}
                                title={isOnHold ? 'Resume candidate from hold' : 'Put candidate on hold'}
                            >
                                <FontAwesomeIcon icon={isOnHold ? faPlay : faPause} className="text-xs text-amber-600" />
                                <span>{isOnHold ? 'Resume from Hold' : 'Put On Hold'}</span>
                            </button>

                            <button
                                type="button"
                                onClick={handleOpenRejectModal}
                                disabled={loading}
                                className="h-9 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                                title="Reject candidate"
                            >
                                <FontAwesomeIcon icon={faBan} className="text-xs text-red-500" />
                                <span>Reject</span>
                            </button>
                        </div>
                    )}
                </div>
            )}

            {/* Advance Round Modal */}
            {showAdvanceModal && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs">
                    <div role="dialog" aria-modal="true" aria-label="Advance candidate to next round" className="bg-white rounded-2xl p-5 w-full max-w-sm border border-slate-100 shadow-2xl space-y-4">
                        <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                            Advance Candidate to Next Round
                        </h4>
                        <label className="block">
                            <span className="block text-[0.65rem] font-bold text-slate-500 mb-1">Next Round Name</span>
                            <input
                                type="text"
                                value={nextRoundName}
                                onChange={e => setNextRoundName(e.target.value)}
                                placeholder="Enter custom round name (e.g. Round 2 - System Design)..."
                                className="w-full p-2 text-xs rounded-xl border border-slate-200 outline-none focus:ring-2 focus:ring-indigo-400 font-medium text-slate-800"
                            />
                        </label>
                        <label className="block">
                            <span className="block text-[0.65rem] font-bold text-slate-500 mb-1">Next Round Type</span>
                            <input
                                type="text"
                                list="roundTypeOptions"
                                value={nextRoundType}
                                onChange={e => setNextRoundType(e.target.value)}
                                placeholder="Select or type custom round type..."
                                className="w-full p-2 text-xs rounded-xl border border-slate-200 outline-none focus:ring-2 focus:ring-indigo-400 font-medium text-slate-800"
                            />
                        </label>
                        <div className="flex justify-end gap-2 pt-2">
                            <button
                                type="button"
                                onClick={() => setShowAdvanceModal(false)}
                                className="h-8 px-3 rounded-xl bg-slate-100 text-slate-600 font-semibold text-xs cursor-pointer"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={handleAdvanceRound}
                                className="h-8 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs cursor-pointer"
                            >
                                Advance Round
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Complete Round & Feedback Modal (4 Parameters out of 5, Pros +, Cons -, and Dynamic Feedback) */}
            {showCompleteModal && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
                    <div role="dialog" aria-modal="true" aria-label="Round feedback" className="bg-white rounded-2xl w-full max-w-2xl max-h-[92vh] border border-slate-100 shadow-2xl overflow-hidden flex flex-col animate-in zoom-in-95 duration-150">
                        {/* Modal Header */}
                        <div className="p-4 bg-gradient-to-r from-emerald-600 via-teal-600 to-emerald-700 text-white flex items-center justify-between shrink-0">
                            <div className="flex items-center gap-2.5">
                                <div className="w-8 h-8 rounded-xl bg-white/20 flex items-center justify-center text-white text-sm shrink-0">
                                    <FontAwesomeIcon icon={faCheckCircle} />
                                </div>
                                <div>
                                    <h4 className="text-sm font-bold tracking-tight">
                                        {completeTargetRound?.feedback ? 'Update Round Feedback & Evaluation' : 'Complete Round & Submit Feedback'}
                                    </h4>
                                    <p className="text-[0.68rem] text-white/85 font-medium">
                                        {completeTargetRound?.roundName || currentRoundName} ({completeTargetRound?.roundType || activeRound.roundType || 'Technical'})
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                aria-label="Close"
                                onClick={() => setShowCompleteModal(false)}
                                disabled={loading}
                                className="w-7 h-7 rounded-lg bg-white/15 hover:bg-white/25 flex items-center justify-center text-white text-xs cursor-pointer transition-colors"
                            >
                                <FontAwesomeIcon icon={faXmark} />
                            </button>
                        </div>

                        {/* Modal Scrollable Body */}
                        <form onSubmit={handleConfirmCompleteRound} className="p-5 space-y-4 overflow-y-auto">
                            {/* SECTION 1: 4 Parameters Rated Out of 5 */}
                            <div className="bg-slate-50/80 p-3.5 rounded-xl border border-slate-200/90 space-y-3">
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-2">
                                        <span className="w-2 h-2 rounded-full bg-amber-500" />
                                        <span className="text-[0.72rem] font-bold uppercase tracking-wider text-slate-800">
                                            Rate Candidate Performance (1 to 5)
                                        </span>
                                    </div>
                                    {/* Overall Score Badge */}
                                    {(() => {
                                        const vals = Object.values(evalRatings).map(Number).filter(v => v > 0);
                                        const avg = vals.length > 0 ? (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1) : '0.0';
                                        return (
                                            <div className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 font-bold text-xs">
                                                <FontAwesomeIcon icon={faStar} className="text-amber-500 text-[0.65rem]" />
                                                <span>Overall: {avg} / 5.0</span>
                                            </div>
                                        );
                                    })()}
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                                    {EVALUATION_PARAMETERS.map((param) => {
                                        const currentScore = evalRatings[param.key] || 0;
                                        return (
                                            <div
                                                key={param.key}
                                                className="bg-white p-2.5 rounded-xl border border-slate-200 shadow-2xs space-y-1.5"
                                            >
                                                <div className="flex items-center justify-between">
                                                    <div>
                                                        <span className="text-xs font-bold text-slate-800 block">
                                                            {param.label}
                                                        </span>
                                                        <span className="text-[0.62rem] text-slate-400 block">
                                                            {param.subtitle}
                                                        </span>
                                                    </div>
                                                    <span className="text-xs font-black text-amber-600 bg-amber-50 px-2 py-0.5 rounded-md border border-amber-200">
                                                        {currentScore}/5
                                                    </span>
                                                </div>

                                                {/* 1-5 Interactive Star Rating Selector */}
                                                <div className="flex items-center gap-1 pt-0.5">
                                                    {[1, 2, 3, 4, 5].map((starNum) => {
                                                        const isFilled = starNum <= currentScore;
                                                        return (
                                                            <button
                                                                key={starNum}
                                                                type="button"
                                                                onClick={() => handleRatingChange(param.key, starNum)}
                                                                className={`h-7 px-2 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1 cursor-pointer ${
                                                                    isFilled
                                                                        ? 'bg-amber-500 hover:bg-amber-600 text-white shadow-2xs scale-102'
                                                                        : 'bg-slate-100 hover:bg-amber-100 text-slate-400 hover:text-amber-700'
                                                                }`}
                                                                aria-pressed={starNum === currentScore}
                                                                title={`Rate ${starNum} out of 5 for ${param.label}`}
                                                            >
                                                                <FontAwesomeIcon icon={faStar} className="text-[0.65rem]" />
                                                                <span>{starNum}</span>
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>

                            {/* SECTION 2: Pros / Key Strengths (+) */}
                            <div className="bg-emerald-50/40 p-3.5 rounded-xl border border-emerald-200/80 space-y-2">
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-900">
                                        <div className="w-5 h-5 rounded-md bg-emerald-600 text-white flex items-center justify-center text-[0.65rem]">
                                            <FontAwesomeIcon icon={faPlus} />
                                        </div>
                                        <span>Candidate Strengths / Pros (+)</span>
                                    </div>
                                    <span className="text-[0.62rem] font-semibold text-emerald-700">
                                        {evalPros.length} selected
                                    </span>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                    {PROS_PRESETS.map((pro, idx) => {
                                        const isSelected = evalPros.includes(pro);
                                        return (
                                            <button
                                                key={idx}
                                                type="button"
                                                onClick={() => handleTogglePro(pro)}
                                                className={`text-[0.68rem] font-medium px-2.5 py-1.5 rounded-lg border transition-all cursor-pointer flex items-center gap-1.5 ${
                                                    isSelected
                                                        ? 'bg-emerald-600 text-white border-emerald-600 shadow-2xs font-semibold'
                                                        : 'bg-white text-slate-700 hover:bg-emerald-50 hover:text-emerald-900 border-slate-200'
                                                }`}
                                            >
                                                <span className={`font-bold ${isSelected ? 'text-white' : 'text-emerald-600'}`}>+</span>
                                                <span>{pro}</span>
                                                {isSelected && <FontAwesomeIcon icon={faCheck} className="text-[0.6rem] ml-0.5" />}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>

                            {/* SECTION 3: Cons / Areas for Improvement (-) */}
                            <div className="bg-rose-50/40 p-3.5 rounded-xl border border-rose-200/80 space-y-2">
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-1.5 text-xs font-bold text-rose-900">
                                        <div className="w-5 h-5 rounded-md bg-rose-600 text-white flex items-center justify-center text-[0.65rem]">
                                            <span className="font-black text-xs leading-none">-</span>
                                        </div>
                                        <span>Areas for Improvement / Cons (-)</span>
                                    </div>
                                    <span className="text-[0.62rem] font-semibold text-rose-700">
                                        {evalCons.length} selected
                                    </span>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                    {CONS_PRESETS.map((con, idx) => {
                                        const isSelected = evalCons.includes(con);
                                        return (
                                            <button
                                                key={idx}
                                                type="button"
                                                onClick={() => handleToggleCon(con)}
                                                className={`text-[0.68rem] font-medium px-2.5 py-1.5 rounded-lg border transition-all cursor-pointer flex items-center gap-1.5 ${
                                                    isSelected
                                                        ? 'bg-rose-600 text-white border-rose-600 shadow-2xs font-semibold'
                                                        : 'bg-white text-slate-700 hover:bg-rose-50 hover:text-rose-900 border-slate-200'
                                                }`}
                                            >
                                                <span className={`font-bold ${isSelected ? 'text-white' : 'text-rose-600'}`}>-</span>
                                                <span>{con}</span>
                                                {isSelected && <FontAwesomeIcon icon={faCheck} className="text-[0.6rem] ml-0.5" />}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>

                            {/* SECTION 4: Candidate Interview Feedback & Evaluation (Mandatory & Dynamic) */}
                            <div className="space-y-1.5">
                                <div className="flex items-center justify-between">
                                    <label className="text-[0.7rem] font-bold uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
                                        <span className="w-2 h-2 rounded-full bg-emerald-500" />
                                        <span>Candidate Interview Feedback & Evaluation</span>
                                        <span className="text-red-500 font-bold">*</span>
                                    </label>
                                    <div className="flex items-center gap-2">
                                        <button
                                            type="button"
                                            onClick={() => {
                                                const autoMsg = composeFeedbackMessage(evalRatings, evalPros, evalCons, evalCustomNote);
                                                setRoundFeedbackText(autoMsg);
                                                if (completeModalError) setCompleteModalError('');
                                            }}
                                            className="text-[0.62rem] text-indigo-600 hover:text-indigo-800 font-bold underline flex items-center gap-1 cursor-pointer"
                                            title="Sync / Regenerate feedback message from selected ratings, pros and cons"
                                        >
                                            <FontAwesomeIcon icon={faRotate} className="text-[0.58rem]" />
                                            <span>Re-sync with Selections</span>
                                        </button>
                                        <span className="text-[0.65rem] text-slate-400 font-medium">
                                            {roundFeedbackText.length} characters
                                        </span>
                                    </div>
                                </div>
                                <textarea
                                    rows={5}
                                    aria-label="Interview feedback"
                                    value={roundFeedbackText}
                                    onChange={e => {
                                        setRoundFeedbackText(e.target.value);
                                        if (completeModalError) setCompleteModalError('');
                                    }}
                                    placeholder="Evaluation feedback updates automatically when you rate parameters, select pros and cons, or type custom notes here..."
                                    className={`w-full p-3.5 rounded-xl border text-xs font-mono text-slate-800 outline-none transition-all resize-y shadow-xs leading-relaxed ${
                                        completeModalError
                                            ? 'border-red-400 bg-red-50/40 ring-2 ring-red-200'
                                            : 'border-slate-300 bg-slate-50/80 focus:bg-white focus:ring-2 focus:ring-emerald-500 focus:border-transparent'
                                    }`}
                                    required
                                />
                            </div>

                            {/* Error Banner */}
                            {completeModalError && (
                                <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-semibold flex items-center gap-2">
                                    <FontAwesomeIcon icon={faExclamationTriangle} className="text-red-500 shrink-0" />
                                    <span>{completeModalError}</span>
                                </div>
                            )}

                            {/* Footer */}
                            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                                <button
                                    type="button"
                                    onClick={() => setShowCompleteModal(false)}
                                    disabled={loading}
                                    className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={loading || !roundFeedbackText.trim()}
                                    className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all shadow-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                                >
                                    {loading ? (
                                        <>
                                            <FontAwesomeIcon icon={faSpinner} className="animate-spin text-xs" />
                                            <span>Submitting Feedback...</span>
                                        </>
                                    ) : (
                                        <>
                                            <FontAwesomeIcon icon={faCheckCircle} className="text-xs" />
                                            <span>Submit Feedback & Complete Round</span>
                                        </>
                                    )}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Status Confirmation Modal (Select, Reject & Put On Hold) */}
            {statusModalType && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
                    <div role="dialog" aria-modal="true" aria-label="Confirm candidate status" className="bg-white rounded-2xl w-full max-w-xl max-h-[92vh] border border-slate-100 shadow-2xl overflow-hidden flex flex-col animate-in zoom-in-95 duration-150">
                        {/* Modal Header */}
                        <div className={`p-4 text-white flex items-center justify-between ${
                            statusModalType === 'reject'
                                ? 'bg-gradient-to-r from-red-600 via-rose-600 to-red-700'
                                : statusModalType === 'hold'
                                ? 'bg-gradient-to-r from-amber-600 via-yellow-600 to-amber-700'
                                : 'bg-gradient-to-r from-emerald-600 via-teal-600 to-emerald-700'
                        }`}>
                            <div className="flex items-center gap-2.5">
                                <div className="w-8 h-8 rounded-xl bg-white/20 flex items-center justify-center text-white text-sm shrink-0">
                                    <FontAwesomeIcon icon={statusModalType === 'reject' ? faBan : statusModalType === 'hold' ? faPause : faStar} />
                                </div>
                                <div>
                                    <h4 className="text-sm font-bold tracking-tight">
                                        {statusModalType === 'reject'
                                            ? 'Reject Candidate'
                                            : statusModalType === 'hold'
                                            ? 'Put Candidate On Hold'
                                            : 'Select Candidate for Hiring'}
                                    </h4>
                                    <p className="text-[0.68rem] text-white/80 font-medium">
                                        {statusModalType === 'reject'
                                            ? 'Mandatory reason required. This will be recorded in discussion logs.'
                                            : statusModalType === 'hold'
                                            ? 'Mandatory reason required to pause candidate application progression.'
                                            : 'Confirm candidate selection to notify the Ats admin for final offer verification & release.'}
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                aria-label="Close"
                                onClick={() => setStatusModalType(null)}
                                disabled={loading}
                                className="w-7 h-7 rounded-lg bg-white/15 hover:bg-white/25 flex items-center justify-center text-white text-xs cursor-pointer transition-colors"
                            >
                                <FontAwesomeIcon icon={faXmark} />
                            </button>
                        </div>

                        {/* Modal Body */}
                        <form onSubmit={handleConfirmStatusAction} className="p-5 space-y-4 overflow-y-auto">
                            {/* Callout Banner on Top for Selection */}
                            {statusModalType === 'select' && (
                                <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5 flex items-start gap-3">
                                    <div className="w-8 h-8 rounded-lg bg-emerald-100 flex items-center justify-center text-emerald-700 shrink-0 mt-0.5">
                                        <FontAwesomeIcon icon={faCheckCircle} className="text-sm" />
                                    </div>
                                    <div className="text-xs text-emerald-950 leading-relaxed">
                                        <div className="font-bold text-emerald-950 text-xs">
                                            Candidate Cleared Evaluation — Ready for Selection
                                        </div>
                                        <p className="text-[0.72rem] text-emerald-800 mt-1">
                                            You are marking <span className="font-bold text-emerald-950">{application.candidate?.name || 'this candidate'}</span> as <strong>Selected by Company</strong> for <strong>{application.job?.title || 'this position'}</strong>.
                                        </p>
                                        <p className="text-[0.68rem] text-emerald-700 mt-1 font-medium">
                                            The Ats admin will be instantly notified to coordinate final CTC details, verify documents, and initiate official offer letter issuance.
                                        </p>
                                    </div>
                                </div>
                            )}

                            {/* 1. Primary Custom Reason / Remarks (Top) */}
                            <div className="space-y-1.5">
                                <div className="flex items-center justify-between">
                                    <label className="text-[0.7rem] font-bold uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
                                        <span className={`w-2 h-2 rounded-full ${
                                            statusModalType === 'reject'
                                                ? 'bg-red-500'
                                                : statusModalType === 'hold'
                                                ? 'bg-amber-500'
                                                : 'bg-emerald-500'
                                        }`}></span>
                                        <span>{statusModalType === 'select' ? 'Selection Remarks & Feedback' : 'Custom Reason & Remarks'}</span>
                                        {statusModalType !== 'select' && <span className="text-red-500 font-bold">*</span>}
                                        {statusModalType === 'select' && <span className="text-slate-400 font-normal text-[0.65rem] lowercase">(optional)</span>}
                                    </label>
                                    <div className="flex items-center gap-2">
                                        {customReasonText && (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setCustomReasonText('');
                                                    setSelectedPredefinedReason('');
                                                }}
                                                className="text-[0.65rem] text-slate-400 hover:text-slate-600 font-semibold cursor-pointer underline transition-colors"
                                            >
                                                Clear
                                            </button>
                                        )}
                                        <span className="text-[0.65rem] text-slate-400 font-medium">
                                            {customReasonText.length} characters
                                        </span>
                                    </div>
                                </div>
                                <textarea
                                    rows={3}
                                    aria-label="Reason and remarks"
                                    value={customReasonText}
                                    onChange={e => {
                                        setCustomReasonText(e.target.value);
                                        if (statusModalError) setStatusModalError('');
                                    }}
                                    placeholder={
                                        statusModalType === 'reject'
                                            ? 'Type specific custom rejection reason, or click any quick preset below to auto-fill (Mandatory)...'
                                            : statusModalType === 'hold'
                                            ? 'Type specific custom reason for putting candidate on hold, or click any preset below (Mandatory)...'
                                            : 'Add optional feedback, performance remarks, or CTC/joining recommendations (or choose from presets below)...'
                                    }
                                    className={`w-full p-3.5 rounded-xl border text-xs text-slate-800 outline-none transition-all resize-none shadow-xs ${
                                        statusModalError
                                            ? 'border-red-400 bg-red-50/40 ring-2 ring-red-200'
                                            : 'border-slate-300 bg-slate-50/80 focus:bg-white focus:ring-2 focus:ring-indigo-400 focus:border-transparent'
                                    }`}
                                    required={statusModalType !== 'select'}
                                />
                            </div>

                            {/* Divider Separator */}
                            <div className="relative flex py-0.5 items-center">
                                <div className="flex-grow border-t border-slate-200"></div>
                                <span className="shrink-0 mx-2.5 text-[0.62rem] font-bold uppercase tracking-wider text-slate-400 bg-white px-2 py-0.5 rounded-full border border-slate-100 shadow-xs">
                                    Or Choose From Common Presets
                                </span>
                                <div className="flex-grow border-t border-slate-200"></div>
                            </div>

                            {/* 2. Common Presets / Quick Chips */}
                            <div>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                    {(statusModalType === 'reject' 
                                        ? PREDEFINED_REJECTION_REASONS 
                                        : statusModalType === 'hold' 
                                        ? PREDEFINED_HOLD_REASONS 
                                        : PREDEFINED_SELECTION_REASONS
                                    ).map((opt, idx) => {
                                        const isSelected = selectedPredefinedReason === opt.label;
                                        return (
                                            <button
                                                key={idx}
                                                type="button"
                                                onClick={() => {
                                                    setSelectedPredefinedReason(opt.label);
                                                    setCustomReasonText(opt.description || opt.label);
                                                    setStatusModalError('');
                                                }}
                                                title={opt.description}
                                                className={`p-2.5 rounded-xl border text-left text-xs font-semibold transition-all cursor-pointer flex items-center justify-between gap-2 ${
                                                    isSelected
                                                        ? statusModalType === 'reject'
                                                            ? 'bg-red-50 border-red-400 text-red-900 shadow-xs ring-1 ring-red-300'
                                                            : statusModalType === 'hold'
                                                            ? 'bg-amber-50 border-amber-400 text-amber-900 shadow-xs ring-1 ring-amber-300'
                                                            : 'bg-emerald-50 border-emerald-400 text-emerald-900 shadow-xs ring-1 ring-emerald-300'
                                                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100 hover:border-slate-300'
                                                }`}
                                            >
                                                <div className="flex items-center gap-2 min-w-0">
                                                    <span className={`w-5 h-5 rounded-lg flex items-center justify-center text-[0.65rem] shrink-0 ${
                                                        isSelected
                                                            ? statusModalType === 'reject' 
                                                                ? 'bg-red-600 text-white' 
                                                                : statusModalType === 'hold' 
                                                                ? 'bg-amber-600 text-white' 
                                                                : 'bg-emerald-600 text-white'
                                                            : 'bg-slate-200/70 text-slate-500'
                                                    }`}>
                                                        <FontAwesomeIcon icon={isSelected ? faCheck : faTag} />
                                                    </span>
                                                    <span className="truncate leading-tight text-xs">{opt.label}</span>
                                                </div>
                                                {isSelected && (
                                                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                                        statusModalType === 'reject' 
                                                            ? 'bg-red-600' 
                                                            : statusModalType === 'hold' 
                                                            ? 'bg-amber-600' 
                                                            : 'bg-emerald-600'
                                                    }`}></span>
                                                )}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>

                            {/* Error Banner */}
                            {statusModalError && (
                                <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-semibold flex items-center gap-2">
                                    <FontAwesomeIcon icon={faExclamationTriangle} className="text-red-500 shrink-0" />
                                    <span>{statusModalError}</span>
                                </div>
                            )}

                            {/* Modal Footer Controls */}
                            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                                <button
                                    type="button"
                                    onClick={() => setStatusModalType(null)}
                                    disabled={loading}
                                    className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={loading || (statusModalType !== 'select' && !customReasonText.trim())}
                                    className={`px-5 py-2 rounded-xl text-white text-xs font-bold transition-all shadow-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                                        statusModalType === 'reject'
                                            ? 'bg-red-600 hover:bg-red-700'
                                            : statusModalType === 'hold'
                                            ? 'bg-amber-600 hover:bg-amber-700'
                                            : 'bg-emerald-600 hover:bg-emerald-700'
                                    }`}
                                >
                                    {loading ? (
                                        <>
                                            <FontAwesomeIcon icon={faSpinner} className="animate-spin text-xs" />
                                            <span>Processing...</span>
                                        </>
                                    ) : (
                                        <>
                                            <FontAwesomeIcon icon={statusModalType === 'reject' ? faBan : statusModalType === 'hold' ? faPause : faStar} className="text-xs" />
                                            <span>
                                                {statusModalType === 'reject'
                                                    ? 'Confirm Rejection'
                                                    : statusModalType === 'hold'
                                                    ? 'Confirm Put On Hold'
                                                    : 'Confirm Candidate Selection'}
                                            </span>
                                        </>
                                    )}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    );
}

function parseRounds(val1, val2) {
    const parseSingle = (v) => {
        if (!v) return null;
        if (Array.isArray(v)) return v;
        try {
            const p = JSON.parse(v);
            return Array.isArray(p) ? p : null;
        } catch {
            return null;
        }
    };
    return parseSingle(val1) || parseSingle(val2) || [];
}

function formatSchedulingMethod(method) {
    switch (method) {
        case 'direct': return 'Direct Online Invite';
        case 'candidate_availability': return 'Ask Candidate Dates';
        case 'proposed_slots': return 'Propose Time Slots';
        case 'face_to_face':
        case 'fixed_date': return 'Face to Face Interview';
        default: return method || 'Direct Invite';
    }
}

function getRejectionReason(application, rounds = []) {
    // 1. From rounds array
    const rWithReason = rounds.find(r => r.rejectionReason);
    if (rWithReason?.rejectionReason) return rWithReason.rejectionReason;

    // 2. From notes
    const notes = Array.isArray(application?.notes) ? application.notes : [];
    for (const n of notes) {
        const content = n.content || '';
        if (content.includes('rejected the candidate')) {
            if (content.includes('Reason:')) {
                const reason = content.split('Reason:')[1]?.trim();
                if (reason && reason !== '[]') return reason;
            }
            const parts = content.split('rejected the candidate');
            if (parts[1]) {
                const reason = parts[1].replace(/^[.\s:]+/, '').replace(/^Reason:\s*/i, '').trim();
                if (reason && reason !== '[]') return reason;
            }
        }
    }

    // 3. From followUpNotes
    // A list there is the staff follow-up log, not a reason for the rejection.
    if (typeof application?.followUpNotes === 'string') {
        const fn = application.followUpNotes.trim();
        if (fn && fn !== '[]' && fn !== '""') {
            try {
                const parsed = JSON.parse(fn);
                if (typeof parsed === 'string' && parsed) return parsed;
            } catch {
                return fn;
            }
        }
    }

    if (application?.clientFeedback?.rejectionReason) {
        return application.clientFeedback.rejectionReason;
    }

    return null;
}

function getHoldReason(application, rounds = []) {
    // 1. From rounds array
    const rWithHold = rounds.find(r => r.holdReason);
    if (rWithHold?.holdReason) return rWithHold.holdReason;

    // 2. From notes
    const notes = Array.isArray(application?.notes) ? application.notes : [];
    for (const n of notes) {
        const content = n.content || '';
        if (content.includes('ON HOLD. Reason:')) {
            const reason = content.split('ON HOLD. Reason:')[1]?.trim();
            if (reason) return reason;
        }
    }

    return null;
}

function getSelectionRemarks(application, rounds = []) {
    // 1. From rounds array
    const rWithRemarks = rounds.find(r => r.selectionRemarks);
    if (rWithRemarks?.selectionRemarks) return rWithRemarks.selectionRemarks;

    // 2. From notes
    const notes = Array.isArray(application?.notes) ? application.notes : [];
    for (const n of notes) {
        const content = n.content || '';
        if (content.includes('SELECTED BY COMPANY')) {
            if (content.includes('Remarks: "')) {
                const match = content.match(/Remarks:\s*"([^"]+)"/);
                if (match && match[1]) return match[1];
            } else if (content.includes('Remarks:')) {
                const parts = content.split('Remarks:')[1]?.split('\n')[0]?.trim();
                if (parts) return parts;
            }
        }
    }

    return null;
}
