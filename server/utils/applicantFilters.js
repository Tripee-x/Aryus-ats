/**
 * The status filter of the applicants lists: what the database is asked for, and what is
 * left to check on the loaded rows, because it is stored in a text column or in a table
 * the application has no relation to.
 */
'use strict';

const SELECTED = ['selected_by_company', 'admin_confirmed'];

const CONDITIONS = {
    closed: { status: { in: ['rejected', 'hired'] } },
    selected: { OR: [{ companySelectionStatus: { in: SELECTED } }, { offerStatus: { in: SELECTED } }] },
    rejected: { OR: [{ status: 'rejected' }, { companySelectionStatus: 'rejected' }] },
    sent_to_client: { OR: [{ clientSubmission: { isNot: null } }, { pipelineStage: 'client_submission' }] },
    // Wider than the answer: whether the assigned interview is finished is checked on the rows.
    ai_completed: { OR: [{ pipelineStage: 'ai_review' }, { interviewAssignmentId: { not: null } }] },
    ai_round: { OR: [{ pipelineStage: 'ai_round' }, { status: 'interview_assigned' }] },
};
CONDITIONS.selected_by_company = CONDITIONS.selected;
CONDITIONS.ai_in_progress = CONDITIONS.ai_round;

const hasClientRound = (wanted) => (app) => {
    try {
        const rounds = JSON.parse(app.companyRounds || '[]');
        return Array.isArray(rounds) && rounds.some((r) => r.status === wanted);
    } catch { return false; }
};
const ROW_CHECKS = {
    interview_scheduled: hasClientRound('scheduled'),
    client_interview_completed: hasClientRound('completed'),
    // assignmentSummary is added to each row before it is answered (enrichWithAssignmentSummary).
    ai_completed: (app) => app.pipelineStage === 'ai_review' || Boolean(app.assignmentSummary?.aiCompleted),
};

/** @returns {{ conditions: object[], check: (row: object) => boolean }} */
function applicantFilter({ status, includeRejected }) {
    const conditions = [];
    if (Object.hasOwn(CONDITIONS, status || '')) conditions.push(CONDITIONS[status]);
    // Otherwise the status itself, which is what the dashboard counts. The 'shortlist' STAGE is where
    // every scored applicant waits for a decision, so it does not make anyone shortlisted.
    else if (status && !Object.hasOwn(ROW_CHECKS, status)) conditions.push({ status });

    // Rejected candidates are left out unless asked for.
    if (String(includeRejected) !== 'true' && !['rejected', 'closed'].includes(status)) {
        conditions.push({ status: { not: 'rejected' }, NOT: { companySelectionStatus: 'rejected' } });
    }
    return { conditions, check: Object.hasOwn(ROW_CHECKS, status || '') ? ROW_CHECKS[status] : () => true };
}

module.exports = { applicantFilter };
