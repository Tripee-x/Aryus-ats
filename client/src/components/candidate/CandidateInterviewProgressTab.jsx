import { useState } from 'react';
import apiClient from '../../api/apiClient';
import {
    formatInterviewScheduleDisplay, parseMeetingSlot, combineDateAndTime, addMinutesToTime
} from '../../utils/interviewTimeUtils';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faCalendarCheck, faCheck, faSpinner, faVideo, faStar, faCalendarDays, faLocationDot } from '@fortawesome/free-solid-svg-icons';
import FeedbackModal from '../common/FeedbackModal';

export default function CandidateInterviewProgressTab({ application, onUpdate }) {
    const rounds = parseRounds(application?.companyRounds, application?.interviewResults);
    const selectionStatus = application?.companySelectionStatus || 'pending';
    const isRejected = selectionStatus === 'rejected' || application?.status === 'rejected' || application?.offerStatus === 'rejected';

    const [selectedSlot, setSelectedSlot] = useState(null);
    const [customDate, setCustomDate] = useState('');
    const [customStartTime, setCustomStartTime] = useState('10:00');
    const [customEndTime, setCustomEndTime] = useState('11:00');
    const [loading, setLoading] = useState(false);
    const [feedbackModal, setFeedbackModal] = useState(null);

    const handleSubmitResponse = async (roundNum, method) => {
        let dateToSend = null;
        let slotData = null;

        if (method === 'proposed_slots') {
            if (!selectedSlot) {
                setFeedbackModal({
                    title: 'Slot Selection Required',
                    message: 'Please select one of the proposed time slots to continue.',
                    type: 'warning'
                });
                return;
            }
            const parsed = parseMeetingSlot(selectedSlot);
            dateToSend = parsed.startIso || combineDateAndTime(parsed.date, parsed.startTime) || (typeof selectedSlot === 'string' ? selectedSlot : null);
            slotData = parsed;
        } else if (method === 'candidate_availability') {
            if (!customDate || !customStartTime) {
                setFeedbackModal({
                    title: 'Date & Time Required',
                    message: 'Please specify both your preferred interview Date and Start Time.',
                    type: 'warning'
                });
                return;
            }
            dateToSend = combineDateAndTime(customDate, customStartTime);
            slotData = {
                date: customDate,
                startTime: customStartTime,
                endTime: customEndTime || addMinutesToTime(customStartTime, 60),
                startIso: dateToSend,
                endIso: combineDateAndTime(customDate, customEndTime || addMinutesToTime(customStartTime, 60))
            };
        }

        setLoading(true);
        try {
            await apiClient.post(`/applications/${application.id}/candidate-respond-interview`, {
                roundNumber: roundNum,
                action: method,
                selectedDateTime: dateToSend,
                selectedSlotData: slotData
            });
            setFeedbackModal({
                title: 'Interview Confirmed',
                message: 'Thank you! Your interview date & time has been confirmed.',
                type: 'success'
            });
            setSelectedSlot(null);
            setCustomDate('');
            if (onUpdate) onUpdate();
        } catch (err) {
            setFeedbackModal({
                title: 'Submission Failed',
                message: err.response?.data?.error || 'Failed to submit response. Please try again.',
                type: 'error'
            });
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="bg-white border border-slate-200/90 rounded-2xl shadow-md overflow-hidden p-5 space-y-5">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-xl bg-indigo-600 text-white flex items-center justify-center font-bold text-xs shadow-xs">
                        <FontAwesomeIcon icon={faCalendarCheck} />
                    </div>
                    <div>
                        <h3 className="text-sm font-bold uppercase tracking-wider text-slate-900">
                            Interview Rounds & Progress
                        </h3>
                        <p className="text-xs text-slate-500 font-medium mt-0.5">
                            Track interview rounds, respond to availability, & view status
                        </p>
                    </div>
                </div>
                <span className={`text-xs font-bold px-3 py-1 rounded-full border ${
                    isRejected 
                        ? 'bg-red-50 border-red-200 text-red-700' 
                        : selectionStatus === 'admin_confirmed' || selectionStatus === 'selected_by_company'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                        : 'bg-indigo-50 border-indigo-200 text-indigo-700'
                }`}>
                    {isRejected ? 'Rejected' : selectionStatus === 'admin_confirmed' ? 'Selected & Confirmed' : selectionStatus === 'selected_by_company' ? 'Selected by Company' : 'In Progress'}
                </span>
            </div>

            {/* Rejection banner */}
            {isRejected && (
                <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-900 space-y-2.5">
                    <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-red-800">
                        <div className="w-6 h-6 rounded-full bg-red-200 text-red-700 flex items-center justify-center shrink-0 font-extrabold text-xs">
                            ✕
                        </div>
                        <span>Application Status: Rejected</span>
                    </div>
                    <p className="text-xs text-red-700 leading-relaxed font-medium">
                        We appreciate your interest in this position. Unfortunately, the company has decided not to proceed with your application at this time.
                    </p>
                </div>
            )}

            {/* Selection Banner (If Selected) */}
            {(selectionStatus === 'selected_by_company' || selectionStatus === 'admin_confirmed') && !isRejected && (
                <div className="p-4 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 text-white shadow-md space-y-1.5">
                    <div className="flex items-center gap-2 text-xs font-black uppercase tracking-wider">
                        <FontAwesomeIcon icon={faStar} className="text-amber-300 text-sm" />
                        <span>🎉 Congratulations! Candidate Selection Confirmed</span>
                    </div>
                    <p className="text-xs text-emerald-100 font-medium leading-relaxed">
                        You have successfully cleared all interview rounds and have been selected for this position! The HR team will contact you with next steps.
                    </p>
                </div>
            )}

            {/* Multi-Round Cards Display */}
            {rounds.length === 0 ? (
                <div className="text-center py-8 text-slate-400 space-y-2 bg-slate-50/60 rounded-xl border border-dashed border-slate-200">
                    <FontAwesomeIcon icon={faCalendarDays} className="text-3xl text-slate-300" />
                    <div className="text-xs font-bold text-slate-600">No interview rounds scheduled yet</div>
                    <p className="text-[0.72rem] text-slate-400 max-w-xs mx-auto">
                        Your application is currently under review. Once an interview round is scheduled by the hiring team, details and scheduling options will appear here.
                    </p>
                </div>
            ) : (
                <div className="space-y-4">
                    {rounds.map((round) => {
                        const isRoundPendingResponse = round.status === 'pending_candidate_response';
                        const isRoundScheduled = round.status === 'scheduled';
                        const isRoundCompleted = round.status === 'completed';

                        return (
                            <div
                                key={round.roundNumber}
                                className={`border rounded-2xl p-4 transition-all space-y-3 ${
                                    isRoundPendingResponse
                                        ? 'border-indigo-400 bg-indigo-50/30 shadow-md ring-2 ring-indigo-400/20'
                                        : isRoundCompleted
                                        ? 'border-emerald-200 bg-emerald-50/20'
                                        : isRoundScheduled
                                        ? 'border-slate-200 bg-white shadow-xs'
                                        : 'border-slate-200 bg-slate-50/50'
                                }`}
                            >
                                {/* Round Header */}
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-2">
                                        <span className={`w-6 h-6 rounded-lg text-xs font-bold flex items-center justify-center ${
                                            isRoundCompleted
                                                ? 'bg-emerald-100 text-emerald-700'
                                                : isRoundScheduled
                                                ? 'bg-indigo-100 text-indigo-700'
                                                : 'bg-slate-200 text-slate-700'
                                        }`}>
                                            R{round.roundNumber}
                                        </span>
                                        <div>
                                            <h4 className="text-xs font-bold text-slate-900">
                                                {round.roundName || `Round ${round.roundNumber}`}
                                            </h4>
                                            <span className="text-[0.62rem] font-semibold text-slate-500 block">
                                                Type: {round.roundType || 'Technical'} · Category: {formatCategory(round.schedulingMethod)}
                                            </span>
                                        </div>
                                    </div>

                                    <span className={`text-[0.62rem] font-bold px-2.5 py-0.5 rounded-full border ${
                                        isRoundCompleted
                                            ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                                            : isRoundScheduled
                                            ? 'bg-indigo-100 text-indigo-800 border-indigo-200'
                                            : isRoundPendingResponse
                                            ? 'bg-amber-100 text-amber-800 border-amber-200 animate-pulse'
                                            : 'bg-slate-100 text-slate-600 border-slate-200'
                                    }`}>
                                        {isRoundCompleted
                                            ? '✓ Completed'
                                            : isRoundScheduled
                                            ? '✓ Scheduled & Confirmed'
                                            : isRoundPendingResponse
                                            ? '⏳ Action Required'
                                            : 'Pending'}
                                    </span>
                                </div>

                                {/* Scheduled Details Display */}
                                {(round.scheduledAt || round.candidateSelectedSlot || round.interviewDate) && (
                                    <div className="bg-gradient-to-r from-indigo-50/80 via-sky-50/40 to-slate-50 border border-indigo-200/90 rounded-2xl p-3.5 flex items-center justify-between gap-3 text-xs shadow-xs">
                                        <div className="flex items-center gap-3 min-w-0">
                                            <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-indigo-600 to-violet-600 text-white flex items-center justify-center shadow-xs shrink-0">
                                                <FontAwesomeIcon icon={faCalendarCheck} className="text-base" />
                                            </div>
                                            <div className="min-w-0">
                                                <span className="text-[0.65rem] font-black text-indigo-800 uppercase tracking-wider block">
                                                    {round.candidateSelectedSlot ? 'Your Confirmed Interview Slot' : 'Confirmed Interview Date & Time Window'}
                                                </span>
                                                <span className="text-sm font-black text-slate-900 block mt-0.5 tracking-tight font-mono">
                                                    {formatInterviewScheduleDisplay(round)}
                                                </span>
                                            </div>
                                        </div>
                                        <span className="text-[0.65rem] font-bold px-2.5 py-1 rounded-full bg-indigo-100 text-indigo-800 border border-indigo-200 shrink-0">
                                            ✓ Confirmed
                                        </span>
                                    </div>
                                )}

                                {/* Location / Address Display for Face to Face */}
                                {(round.schedulingMethod === 'face_to_face' || round.schedulingMethod === 'fixed_date' || round.location) && (
                                    <div className="bg-white border border-slate-200/90 rounded-xl p-3 flex items-start gap-3 text-xs shadow-2xs">
                                        <div className="w-8 h-8 rounded-lg bg-emerald-50 border border-emerald-100 flex items-center justify-center text-emerald-600 shrink-0 mt-0.5">
                                            <FontAwesomeIcon icon={faLocationDot} />
                                        </div>
                                        <div>
                                            <span className="text-[0.62rem] font-bold text-slate-400 uppercase tracking-wider block">
                                                Office Location / In-Person Interview Address
                                            </span>
                                            <span className="font-bold text-slate-900 leading-relaxed whitespace-pre-wrap mt-0.5 block">
                                                {round.location || 'Office Address to be confirmed by HR'}
                                            </span>
                                        </div>
                                    </div>
                                )}

                                {/* Meeting Link (Hidden once round is completed) */}
                                {round.meetingLink && round.schedulingMethod !== 'face_to_face' && round.schedulingMethod !== 'fixed_date' && !isRoundCompleted && (
                                    <div className="bg-white border border-slate-200/90 rounded-xl p-2.5 text-xs flex items-center justify-between">
                                        <span className="flex items-center gap-1.5 font-semibold text-slate-700 text-[0.72rem]">
                                            <FontAwesomeIcon icon={faVideo} className="text-indigo-600" />
                                            Interview Meeting Link Available
                                        </span>
                                        <a
                                            href={round.meetingLink}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-[0.68rem] transition-all cursor-pointer shadow-xs"
                                        >
                                            Join Meeting
                                        </a>
                                    </div>
                                )}

                                {/* Instructions / Notes */}
                                {round.notes && (
                                    <p className="text-[0.68rem] text-slate-600 bg-white p-2.5 rounded-xl border border-slate-200/60 italic">
                                        Note from HR: "{round.notes}"
                                    </p>
                                )}

                                {/* INTERACTIVE RESPONSE FORM (Categorized for candidate) */}
                                {isRoundPendingResponse && !isRejected && (
                                    <div className="pt-2 border-t border-indigo-100 space-y-3">
                                        <div className="flex items-center gap-1.5 text-xs font-bold text-indigo-900">
                                            <span className="w-2 h-2 rounded-full bg-indigo-600 animate-ping" />
                                            <span>Please Confirm Your Interview Availability</span>
                                        </div>

                                        {/* Category 2: Ask Candidate Dates (Separate Date, Start Time, End Time) */}
                                        {round.schedulingMethod === 'candidate_availability' && (
                                            <div className="space-y-2 bg-indigo-50/50 p-3 rounded-xl border border-indigo-100">
                                                <p className="text-xs text-slate-700 font-semibold leading-relaxed">
                                                    The interviewer has requested your availability. Please select your preferred date & time window:
                                                </p>
                                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                                    <label className="block">
                                                        <span className="block text-[0.6rem] font-bold text-slate-500 mb-1">Preferred Date *</span>
                                                        <input
                                                            type="date"
                                                            value={customDate}
                                                            onChange={e => setCustomDate(e.target.value)}
                                                            className="w-full p-2 text-xs rounded-xl border border-slate-300 outline-none focus:ring-2 focus:ring-indigo-400 bg-white font-semibold text-slate-900"
                                                            required
                                                        />
                                                    </label>
                                                    <label className="block">
                                                        <span className="block text-[0.6rem] font-bold text-slate-500 mb-1">Start Time *</span>
                                                        <input
                                                            type="time"
                                                            value={customStartTime}
                                                            onChange={e => {
                                                                setCustomStartTime(e.target.value);
                                                                if (e.target.value) {
                                                                    setCustomEndTime(addMinutesToTime(e.target.value, 60));
                                                                }
                                                            }}
                                                            className="w-full p-2 text-xs rounded-xl border border-slate-300 outline-none focus:ring-2 focus:ring-indigo-400 bg-white font-semibold text-slate-900"
                                                            required
                                                        />
                                                    </label>
                                                    <label className="block">
                                                        <span className="block text-[0.6rem] font-bold text-slate-500 mb-1">End Time *</span>
                                                        <input
                                                            type="time"
                                                            value={customEndTime}
                                                            onChange={e => setCustomEndTime(e.target.value)}
                                                            className="w-full p-2 text-xs rounded-xl border border-slate-300 outline-none focus:ring-2 focus:ring-indigo-400 bg-white font-semibold text-slate-900"
                                                            required
                                                        />
                                                    </label>
                                                </div>
                                            </div>
                                        )}

                                        {/* Category 3: Proposed Time Slots (Separate Date, Start Time, End Time) */}
                                        {round.schedulingMethod === 'proposed_slots' && (
                                            <div className="space-y-2">
                                                <p className="text-xs text-slate-600 leading-relaxed font-semibold">
                                                    Please select one of the proposed time slot options for your interview:
                                                </p>
                                                <div className="space-y-2">
                                                    {round.proposedSlots?.map((slot, idx) => (
                                                        <label key={idx} className={`flex items-center gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                                                            selectedSlot === slot ? 'border-indigo-600 bg-indigo-50/80 shadow-xs' : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-800'
                                                        }`}>
                                                            <input
                                                                type="radio"
                                                                name={`slotChoice_${round.roundNumber}`}
                                                                value={typeof slot === 'object' ? JSON.stringify(slot) : slot}
                                                                checked={selectedSlot === slot || (typeof selectedSlot === 'object' && JSON.stringify(selectedSlot) === JSON.stringify(slot))}
                                                                onChange={() => setSelectedSlot(slot)}
                                                            />
                                                            <FontAwesomeIcon icon={faCalendarDays} className="text-indigo-600" />
                                                            <div className="min-w-0 flex-1">
                                                                <span className="font-bold text-indigo-700 text-xs mr-2">Option {idx + 1}:</span>
                                                                <span className="font-semibold text-slate-800 text-xs">{formatInterviewScheduleDisplay(slot)}</span>
                                                            </div>
                                                        </label>
                                                    ))}
                                                </div>
                                            </div>
                                        )}

                                        {/* Category 4: Fixed Date / Direct Invite Confirm */}
                                        {(round.schedulingMethod === 'fixed_date' || round.schedulingMethod === 'face_to_face' || round.schedulingMethod === 'direct') && (
                                            <div className="space-y-2 bg-slate-50 p-3 rounded-xl border border-slate-200">
                                                <p className="text-xs text-slate-700 leading-relaxed font-medium">
                                                    An interview has been scheduled for <strong>{round.roundName}</strong> on <strong className="text-indigo-700">{formatInterviewScheduleDisplay(round)}</strong>. Click below to accept & confirm:
                                                </p>
                                            </div>
                                        )}

                                        <button
                                            type="button"
                                            onClick={() => handleSubmitResponse(round.roundNumber, round.schedulingMethod)}
                                            disabled={loading}
                                            className="w-full h-9 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-bold text-xs transition-all shadow-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                                        >
                                            {loading ? (
                                                <FontAwesomeIcon icon={faSpinner} className="animate-spin text-xs" />
                                            ) : (
                                                <>
                                                    <FontAwesomeIcon icon={faCheck} className="text-xs" />
                                                    <span>Confirm Interview Availability</span>
                                                </>
                                            )}
                                        </button>
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}

            <FeedbackModal
                isOpen={Boolean(feedbackModal)}
                onClose={() => setFeedbackModal(null)}
                title={feedbackModal?.title}
                message={feedbackModal?.message}
                type={feedbackModal?.type}
            />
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

function formatCategory(method) {
    switch (method) {
        case 'direct': return 'Direct Online Invite';
        case 'candidate_availability': return 'Candidate Availability Request';
        case 'proposed_slots': return 'Proposed Time Slots';
        case 'face_to_face':
        case 'fixed_date': return 'Face to Face Interview';
        default: return 'Direct Invite';
    }
}

