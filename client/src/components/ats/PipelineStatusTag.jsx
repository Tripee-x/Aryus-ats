import './ats-components.css';

const statusLabels = {
    applied: 'Applied',
    ats_reviewed: 'ATS Reviewed',
    under_review: 'Under Review',
    interview_assigned: 'Interview Assigned',
    interview_in_progress: 'Interview In Progress',
    interview_completed: 'Interview Complete',
    shortlisted: 'Shortlisted',
    on_hold: 'On Hold',
    rejected: 'Rejected',
    hired: 'Hired',
    draft: 'Draft',
    published: 'Published',
    closed: 'Closed',
    PENDING: 'Pending',
    COMPLETED: 'Completed',
    EXPIRED: 'Expired',
    recruiter_screen: 'Recruiter Screen',
    manager_approval: 'Manager Approval',
    bdm_submission: 'Client Submission',
    client_review: 'Client Review',
    pm_approval: 'PM Approval',
};

const parseRounds = (roundsData) => {
    if (!roundsData) return [];
    if (Array.isArray(roundsData)) return roundsData;
    try {
        const parsed = JSON.parse(roundsData);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
};

function getApplicationDetailedStatus(app) {
    if (!app) return { label: 'Unknown', className: 'bg-slate-100 text-slate-700 border-slate-200' };

    // 1. Terminal / Final Decision States
    if (app.status === 'rejected' || app.companySelectionStatus === 'rejected') {
        return { label: 'Rejected', fullTitle: 'Application Rejected', className: 'bg-red-50 text-red-700 border-red-200' };
    }
    if (app.status === 'hired' || app.offerStatus === 'accepted') {
        return { label: 'Hired', fullTitle: 'Candidate Hired', className: 'bg-emerald-50 text-emerald-800 border-emerald-300 font-bold' };
    }
    if (app.companySelectionStatus === 'admin_confirmed' || app.offerStatus === 'admin_confirmed') {
        return { label: 'Confirmed', fullTitle: 'Selection Confirmed by Admin', className: 'bg-emerald-50 text-emerald-800 border-emerald-300 font-bold' };
    }
    if (app.companySelectionStatus === 'selected_by_company' || app.offerStatus === 'selected_by_company') {
        return { label: 'Selected', fullTitle: 'Selected by Company', className: 'bg-amber-50 text-amber-900 border-amber-300 font-bold' };
    }
    if (app.status === 'on_hold') {
        return { label: 'On Hold', fullTitle: 'Placed On Hold', className: 'bg-amber-50 text-amber-800 border-amber-200 font-semibold' };
    }

    // 2. Company / Client Interview Rounds (Compact Labels)
    const rounds = parseRounds(app.companyRounds || app.interviewResults?.companyRounds);
    if (rounds.length > 0) {
        const activeScheduled = rounds.find(r => r.status === 'scheduled');
        if (activeScheduled) {
            const rNum = activeScheduled.roundNumber || 1;
            const rFull = activeScheduled.roundName || `Round ${rNum}`;
            return {
                label: `Round ${rNum} Scheduled`,
                fullTitle: `${rFull}: Scheduled`,
                className: 'bg-indigo-50 text-indigo-700 border-indigo-200 font-semibold'
            };
        }
        const activeAwaiting = rounds.find(r => r.status === 'pending_candidate_response');
        if (activeAwaiting) {
            const rNum = activeAwaiting.roundNumber || 1;
            const rFull = activeAwaiting.roundName || `Round ${rNum}`;
            return {
                label: `Round ${rNum} Awaiting`,
                fullTitle: `${rFull}: Awaiting Candidate Slots`,
                className: 'bg-amber-50 text-amber-800 border-amber-200 font-semibold'
            };
        }
        const lastRound = rounds[rounds.length - 1];
        if (lastRound && lastRound.status === 'completed') {
            const rNum = lastRound.roundNumber || 1;
            const rFull = lastRound.roundName || `Round ${rNum}`;
            return {
                label: `Round ${rNum} Done`,
                fullTitle: `${rFull}: Completed`,
                className: 'bg-teal-50 text-teal-800 border-teal-200 font-semibold'
            };
        }
        if (lastRound && lastRound.status === 'pending_schedule') {
            const rNum = lastRound.roundNumber || 1;
            const rFull = lastRound.roundName || `Round ${rNum}`;
            return {
                label: `Round ${rNum} Pending`,
                fullTitle: `${rFull}: Pending Schedule`,
                className: 'bg-blue-50 text-blue-700 border-blue-200 font-semibold'
            };
        }
        if (lastRound) {
            const rNum = lastRound.roundNumber || 1;
            const rFull = lastRound.roundName || `Round ${rNum}`;
            return {
                label: `Round ${rNum} Active`,
                fullTitle: `${rFull}: In Progress`,
                className: 'bg-indigo-50 text-indigo-700 border-indigo-200 font-semibold'
            };
        }
    }

    // 3. Sent to Client / Client Submission Stage
    if (app.clientSubmission || app.pipelineStage === 'client_submission' || app.dateSentToClient) {
        return { label: 'Sent to Client', fullTitle: 'Submitted to Client', className: 'bg-violet-50 text-violet-700 border-violet-200 font-semibold' };
    }

    // 4. Closing / Final Client Evaluation
    if (app.pipelineStage === 'closing') {
        return { label: 'Client Review', fullTitle: 'Client Final Evaluation', className: 'bg-indigo-50 text-indigo-700 border-indigo-200 font-semibold' };
    }

    // 5. Technical Review Stage
    if (app.pipelineStage === 'tech_team_review') {
        return { label: 'Tech Review', fullTitle: 'Internal Technical Team Review', className: 'bg-sky-50 text-sky-700 border-sky-200 font-semibold' };
    }

    // 6. AI Interview Stage
    const summary = app.assignmentSummary;
    const isAiCompleted = summary?.status === 'COMPLETED' || summary?.aiCompleted || app.pipelineStage === 'ai_review';
    if (isAiCompleted) {
        return { label: 'AI Completed', fullTitle: 'AI Screening Cleared', className: 'bg-teal-50 text-teal-700 border-teal-200 font-semibold' };
    }
    const isMissed = summary && summary.status !== 'COMPLETED' && (summary.expired || summary.status === 'EXPIRED') && ['ai_round', 'interview_assigned'].includes(app.pipelineStage || app.status);
    if (isMissed) {
        return { label: 'AI Missed', fullTitle: 'AI Assessment Deadline Missed', className: 'bg-red-100 text-red-700 border-red-200 font-bold' };
    }
    if (app.pipelineStage === 'ai_round' || app.status === 'interview_assigned' || summary?.status === 'PENDING' || summary?.status === 'IN_PROGRESS') {
        return { label: 'AI Active', fullTitle: 'AI Assessment In Progress', className: 'bg-purple-50 text-purple-700 border-purple-200 font-semibold' };
    }

    // 7. Screening / ATS Stage
    if (app.status === 'shortlisted') {
        return { label: 'Shortlisted', fullTitle: 'Recruiter Shortlisted', className: 'bg-indigo-50 text-indigo-700 border-indigo-200 font-semibold' };
    }
    if (app.status === 'ats_reviewed' || app.pipelineStage === 'ats_review' || app.atsScore != null) {
        return { label: 'ATS Scored', fullTitle: 'Resume Parsed & ATS Evaluated', className: 'bg-blue-50 text-blue-700 border-blue-200 font-semibold' };
    }

    // 8. Default: Applied
    return { label: 'Applied', fullTitle: 'Application Submitted', className: 'bg-slate-100 text-slate-700 border-slate-200 font-medium' };
}

export default function PipelineStatusTag({ status, application, app }) {
    const targetApp = application || app;
    if (targetApp) {
        const { label, className, fullTitle } = getApplicationDetailedStatus(targetApp);
        return (
            <span
                title={fullTitle || label}
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[0.68rem] border shrink-0 whitespace-nowrap shadow-2xs ${className}`}
            >
                <span className="w-1.5 h-1.5 rounded-full bg-current opacity-70 shrink-0"></span>
                <span>{label}</span>
            </span>
        );
    }
    return (
        <span className={`pipeline-tag ${status || ''}`}>
            {statusLabels[status] || status || 'Unknown'}
        </span>
    );
}
