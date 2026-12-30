import { useEffect, useState } from 'react';
import { Mail, X, Send, Sparkles, AlertCircle, RefreshCw, ExternalLink, Briefcase, Building2, User, Link as LinkIcon } from 'lucide-react';
import apiClient from '../../api/apiClient';
import '../../pages/admin/ClientPoolPage.css';

export default function SendCandidateMailModal({
    candidate,
    job,
    onClose,
    onSuccess
}) {
    // Only recipient email can be changed, and kept empty by default for testing mode
    const [recipientEmail, setRecipientEmail] = useState('');
    const [sending, setSending] = useState(false);
    const [error, setError] = useState('');

    const candidateName = candidate?.name || 'Candidate';
    const candidateOriginalEmail = candidate?.email || '';
    const jobTitle = job?.title || candidate?.role || 'Technical Specialist';
    // A client pool job has no company of its own; the API names it 'Client pool' and leaves it out of the email.
    const companyName = job?.company === 'Client pool' ? '' : job?.company || '';

    // Non-configurable job link
    const jobLink = job?.url
        ? job.url
        : (typeof window !== 'undefined'
            ? `${window.location.origin}/jobs/${job?.id || ''}`
            : `/jobs/${job?.id || ''}`);

    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape' && !sending) onClose();
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [onClose, sending]);

    const handleSubmit = async (e) => {
        e.preventDefault();
        const trimmedEmail = recipientEmail.trim();
        if (!trimmedEmail) {
            setError('Please enter a recipient email address.');
            return;
        }
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(trimmedEmail)) {
            setError('Please enter a valid email address (e.g. name@domain.com).');
            return;
        }

        setSending(true);
        setError('');

        try {
            const isOpp = job?.isOpportunity || (typeof window !== 'undefined' && window.location?.pathname?.includes('/opportunity-pool'));
            const endpoint = isOpp
                ? `/ats/opportunity-pool/jobs/${job?.id}/recommendations/send-mail`
                : `/jobs/${job?.id}/recommendations/send-mail`;
            const payload = {
                candidateId: candidate?.id,
                candidateName,
                recipientEmail: trimmedEmail
            };

            const response = await apiClient.post(endpoint, payload);
            if (onSuccess) {
                onSuccess(response.data?.message || `Job opportunity email sent successfully to ${trimmedEmail}!`);
            }
            onClose();
        } catch (err) {
            console.error('[SendCandidateMailModal] Error:', err);
            setError(err.response?.data?.error || err.message || 'Failed to send email. Please retry.');
        } finally {
            setSending(false);
        }
    };

    return (
        <div className="tp-modal-overlay" onClick={(e) => { if (e.target === e.currentTarget && !sending) onClose(); }}>
            <div className="tp-mail-modal-dialog" role="dialog" aria-modal="true" aria-labelledby="send-mail-modal-title">
                {/* Header */}
                <div className="tp-mail-modal-header">
                    <div className="tp-mail-modal-title-wrap">
                        <div className="tp-mail-modal-icon">
                            <Mail size={20} />
                        </div>
                        <div>
                            <div className="tp-mail-modal-headline">
                                <h3 id="send-mail-modal-title">Send Job Opportunity</h3>
                                <span className="tp-badge matched">Client pool recommendation</span>
                            </div>
                            <p className="tp-mail-modal-subtitle">
                                Email the candidate with the job link so they can visit our site, register, and apply.
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        className="tp-icon-button"
                        onClick={onClose}
                        disabled={sending}
                        aria-label="Close dialog"
                    >
                        <X size={18} />
                    </button>
                </div>

                {/* Body */}
                <form onSubmit={handleSubmit} className="tp-mail-modal-body">
                    {/* Testing Mode Banner */}
                    <div className="tp-test-mode-banner">
                        <div className="tp-test-mode-icon">
                            <Sparkles size={16} />
                        </div>
                        <div className="tp-test-mode-text">
                            <strong>Testing Mode</strong>
                            <span>
                                Enter any email address below (e.g. your personal or test inbox) to receive the job opportunity email.
                            </span>
                        </div>
                    </div>

                    {error && (
                        <div className="tp-mail-modal-alert" role="alert">
                            <AlertCircle size={16} />
                            <span>{error}</span>
                        </div>
                    )}

                    {/* Non-configurable Job & Candidate details */}
                    <div className="tp-mail-job-strip">
                        <div className="tp-mail-job-item">
                            <User size={14} />
                            <span>Candidate: <strong>{candidateName}</strong></span>
                        </div>
                        <div className="tp-mail-job-item">
                            <Briefcase size={14} />
                            <span>Role: <strong>{jobTitle}</strong></span>
                        </div>
                        <div className="tp-mail-job-item">
                            <Building2 size={14} />
                            <span>Company: <strong>{companyName || 'Not set'}</strong></span>
                        </div>
                    </div>

                    {/* Recipient Email Input (Only editable field, kept empty by default for testing) */}
                    <div className="tp-mail-form-group">
                        <label htmlFor="recipientEmail">
                            Recipient Email Address <span className="tp-required">*</span>
                        </label>
                        <input
                            id="recipientEmail"
                            type="email"
                            value={recipientEmail}
                            onChange={(e) => setRecipientEmail(e.target.value)}
                            placeholder="Enter recipient email address..."
                            required
                            autoFocus
                            disabled={sending}
                            className="tp-input-highlight"
                        />
                        {candidateOriginalEmail && (
                            <div className="tp-candidate-email-hint">
                                <span>Detected on resume: <strong>{candidateOriginalEmail}</strong></span>
                                <button
                                    type="button"
                                    className="tp-text-btn-xs"
                                    onClick={() => setRecipientEmail(candidateOriginalEmail)}
                                    disabled={sending}
                                >
                                    Use this email
                                </button>
                            </div>
                        )}
                    </div>

                    {/* Non-configurable Job Link */}
                    <div className="tp-mail-form-group">
                        <label>
                            Job Link <span className="tp-field-hint">(Fixed — included in email button)</span>
                        </label>
                        <div className="tp-readonly-link-box">
                            <LinkIcon size={14} className="tp-readonly-link-icon" />
                            <span className="tp-readonly-link-text">{jobLink}</span>
                            <a
                                href={jobLink}
                                target="_blank"
                                rel="noreferrer"
                                className="tp-input-link-preview"
                                title="Open job page in new tab"
                            >
                                <ExternalLink size={14} />
                            </a>
                        </div>
                    </div>

                    {/* Email Preview Card */}
                    <div className="tp-email-preview-card">
                        <div className="tp-email-preview-header">
                            <span className="tp-preview-tag">Email Preview</span>
                            <strong>Subject: We found a job opportunity for you: {jobTitle}{companyName && ` at ${companyName}`}</strong>
                        </div>
                        <div className="tp-email-preview-content">
                            <p>Hi <strong>{candidateName}</strong>,</p>
                            <p>
                                We reviewed your profile and technical experience and found an exciting role that matches your skills for the <strong>{jobTitle}</strong> position{companyName && ` at ${companyName}`}.
                            </p>
                            <p>
                                To review the full job requirements, register your profile on our portal, and submit your application, please visit our site:
                            </p>
                            <div className="tp-preview-cta">
                                <span className="tp-preview-cta-button">View Job & Apply</span>
                            </div>
                            <small>Candidate will register or log in on our site to apply.</small>
                        </div>
                    </div>

                    {/* Footer */}
                    <div className="tp-mail-modal-footer">
                        <button
                            type="button"
                            className="tp-button"
                            onClick={onClose}
                            disabled={sending}
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            className="tp-button tp-primary"
                            disabled={sending || !recipientEmail.trim()}
                        >
                            {sending ? (
                                <>
                                    <RefreshCw className="tp-spin" size={15} />
                                    <span>Sending Mail…</span>
                                </>
                            ) : (
                                <>
                                    <Send size={15} />
                                    <span>Send Job Opportunity Email</span>
                                </>
                            )}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
