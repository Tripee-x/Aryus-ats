import { useCallback, useState } from 'react';

/**
 * Shared handling for the JD-warnings acknowledgment flow on PATCH /jobs/:id/status.
 *
 * When a job's description is flagged by the proxy scanner, the status endpoint answers 409 with {
 * jdWarnings } instead of publishing. The recruiter (admin or company portal) has to see those
 * findings, check an acknowledgment box, and resend the same request with acknowledgedJdWarnings:
 * true. JobsListPage and CompanyJobsListPage both need this same round trip, so it lives here once.
 */
export default function useJobPublishAck() {
    const [ackJdWarnings, setAckJdWarnings] = useState(false);

    const resetAck = useCallback(() => setAckJdWarnings(false), []);

    // Sends the status PATCH. Resolves { ok: true } on success, or
    // { ok: false, jdWarnings } when the server 409s with findings to show —
    // the caller keeps its confirmation modal open in that case instead of
    // treating it like any other failure. Any other error is re-thrown.
    const patchJobStatus = useCallback(async (apiClient, jobId, status) => {
        try {
            await apiClient.patch(`/jobs/${jobId}/status`, {
                status,
                acknowledgedJdWarnings: ackJdWarnings
            });
            return { ok: true };
        } catch (err) {
            const jdWarnings = err.response?.status === 409 ? err.response?.data?.jdWarnings : null;
            if (jdWarnings?.length) {
                return { ok: false, jdWarnings };
            }
            throw err;
        }
    }, [ackJdWarnings]);

    return { ackJdWarnings, setAckJdWarnings, resetAck, patchJobStatus };
}
