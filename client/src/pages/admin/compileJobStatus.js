// What the rubric screen does with one poll of a compile job
// (GET /screening/compile-jobs/:id → { status, result, error }).
//
// A job parked as paused_billing (server/services/jobs/scoringQueue.js, when the
// AI balance runs out) is a wait, not a failure: the balance watchdog re-queues
// paused jobs after a top-up, so the screen keeps polling and says why, the
// same way BulkUploadPage labels a paused row.
export const COMPILE_PAUSED_MESSAGE = 'Paused: the AI balance is low; this resumes automatically after a top-up';

const FALLBACK_ERROR = 'Could not generate the rubric.';

export function compilePollStep(job) {
    const status = job && job.status;
    if (status === 'queued' || status === 'running') return { next: 'poll', paused: false };
    if (status === 'paused_billing') return { next: 'poll', paused: true, message: COMPILE_PAUSED_MESSAGE };
    // reused: the inputs had not changed, so the server returned the latest
    // rubric with no model call.
    if (status === 'done') return { next: 'done', reused: Boolean(job.result && job.result.reused) };
    // failed, and any status this screen does not know: stop rather than poll
    // forever on something that will never become done.
    return { next: 'failed', error: (status === 'failed' && job.error) || FALLBACK_ERROR };
}
