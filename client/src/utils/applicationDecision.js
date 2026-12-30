import { publishApplicationChange } from './applicationSync';

// Shortlist / Hold / Reject as ONE action, wherever it is taken: the My Reviews card and the
// application page both go through submitDecision, so the two screens cannot disagree about a
// candidate.
//
// What it does:
//   - always files the reviewer's recommendation (POST /applications/:id/reviewer-feedback), which
//   both screens read;
//   - for someone who runs the pipeline (canActOnPipeline) it also acts on it: Shortlist at the
//   shortlist stage forwards the AI interview (the next round), Hold puts the application on hold,
//   Reject rejects it. A person is deciding, so the ATS's never-reject rule is intact; screening
//   itself still never changes a status;
//   - for a reviewer who only reviews (employee) it files the recommendation and nothing else moves.

/** Mirrors PIPELINE_ACTION_ROLES in server/routes/applicationRoutes.js: the roles the pipeline routes admit. */
export const PIPELINE_ACTION_ROLES = ['hr_admin', 'super_admin', 'recruitment_manager', 'recruiter', 'bdm', 'hiring_manager'];

/** The stages whose next round is the AI interview (the page's "Shortlist Decision" block). */
export const SHORTLIST_STAGES = ['shortlist', 'ats_review', 'applied'];

export const DECISIONS = Object.freeze({
    shortlist: { recommendation: 'hire', label: 'Shortlist' },
    hold: { recommendation: 'hold', label: 'Hold' },
    reject: { recommendation: 'reject', label: 'Reject' },
});

export const canActOnPipeline = (roleOrRoles) => {
    const roles = Array.isArray(roleOrRoles) ? roleOrRoles : [roleOrRoles];
    return roles.some((r) => PIPELINE_ACTION_ROLES.includes(r));
};

export const isShortlistStage = (stage) => SHORTLIST_STAGES.includes(stage);

const failure = (err, fallback) => err?.response?.data?.error || err?.message || fallback;

/**
 * @param {object} p
 * @param {object} p.apiClient     axios-like client
 * @param {string} p.applicationId
 * @param {'shortlist'|'hold'|'reject'} p.decision
 * @param {string} p.stage         the stage the recommendation is filed under (the reviewer's assignment stage)
 * @param {string} [p.pipelineStage] where the application is now (decides whether Shortlist moves it)
 * @param {string} [p.note]
 * @param {boolean} [p.canAct]     canActOnPipeline(role)
 * @param {object} [p.assign]      AI interview settings for Shortlist: { questionCount, videoQuestionCount, completeBy }
 * @param {boolean} [p.sendApplicantEmail] the answer to the email-testing question, on the retry
 * @returns {Promise<{ok: boolean, partial?: boolean, error?: string, movedToNextRound?: boolean, notice?: string, needsEmailDecision?: {message: string}}>}
 */
export async function submitDecision({ apiClient, applicationId, decision, stage, pipelineStage, note = '', canAct = false, assign = null, sendApplicantEmail }) {
    const spec = DECISIONS[decision];
    if (!spec) return { ok: false, error: 'Choose Shortlist, Hold or Reject.' };
    if (!stage) return { ok: false, error: 'This review has no stage to record the decision under.' };
    const base = `/applications/${applicationId}`;

    const moves = decision === 'shortlist' && canAct && isShortlistStage(pipelineStage) && assign;
    let notice;
    if (moves) {
        // The forward goes first: if it fails nothing was recorded, so nothing disagrees with the pipeline.
        try {
            const payload = { ...assign };
            if (typeof sendApplicantEmail === 'boolean') payload.sendApplicantEmail = sendApplicantEmail;
            const { data } = await apiClient.post(`${base}/assign-interview`, payload);
            notice = data?.notice; // what the server left out of the interview, such as its video round
        } catch (err) {
            if (err?.response?.status === 409 && err.response.data?.requiresApplicantEmailDecision) {
                return { ok: false, needsEmailDecision: { message: err.response.data.message || 'Send the interview link email to the applicant?' } };
            }
            return { ok: false, error: failure(err, 'Could not forward the candidate to the AI interview.') };
        }
    }

    try {
        await apiClient.post(`${base}/reviewer-feedback`, { stage, feedback: note, recommendation: spec.recommendation });
    } catch (err) {
        // After a successful forward the candidate has moved even though the recommendation was not filed: say so and refresh.
        if (moves) publishApplicationChange(applicationId, decision);
        return { ok: false, partial: Boolean(moves), error: failure(err, 'Could not record the decision.'), movedToNextRound: Boolean(moves), notice };
    }

    if (canAct && (decision === 'hold' || decision === 'reject')) {
        try {
            await apiClient.patch(`${base}/status`, { status: decision === 'hold' ? 'on_hold' : 'rejected' });
        } catch (err) {
            publishApplicationChange(applicationId, decision);
            return { ok: false, partial: true, error: failure(err, 'The recommendation was recorded but the status could not be changed.') };
        }
    }

    publishApplicationChange(applicationId, decision);
    return { ok: true, movedToNextRound: Boolean(moves), notice };
}

/** The sentence both screens show after a decision (one wording, so they say the same thing). */
export const decisionNotice = (result) => {
    const word = { shortlist: 'Shortlisted', hold: 'Put on hold', reject: 'Rejected' }[result?.decision] || 'Decision recorded';
    const extra = result?.notice ? ` ${result.notice}` : '';
    if (result?.ok === false) return result?.error ? `${word}, but: ${result.error}${extra}` : '';
    return `${word}.${result?.movedToNextRound ? ' The candidate moved on to the AI interview.' : ''}${extra}`;
};
