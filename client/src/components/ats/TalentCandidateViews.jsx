import { useEffect, useRef, useState, useCallback } from 'react';
import { FileText, RefreshCw, Download, X, Eye, ArrowUpRight, Mail, Phone, ExternalLink, AlertCircle, Building2, FileSpreadsheet, MessageSquare, Send } from 'lucide-react';
import PdfViewer from '../PdfViewer';
import LoadError from '../common/LoadError';
import { startPolling } from '../../utils/polling';
import apiClient from '../../api/apiClient';
import { formatISTDate, formatISTTime } from '../../utils/dateUtils';
import '../../pages/admin/ClientPoolPage.css';
const initials = name => name ? name.split(' ').filter(Boolean).slice(0, 2).map(n => n[0]).join('').toUpperCase() : '?';
const experienceLabel = c => c.experience != null ? c.experience + ' years' : c.workExp || 'Not provided';
const statusLabels = { mapped: 'Resume + Excel', resume_only: 'Resume only', excel_only: 'Excel only' };
function ResumeViewerModal({ candidate: c, initialHash = '', onClose, onDownload, downloadingId, canEdit = true }) {
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [viewerData, setViewerData] = useState(null);
    const [activeHash, setActiveHash] = useState(initialHash);
    const [retry, setRetry] = useState(0);
    const isDownloading = downloadingId === c.id;

    useEffect(() => {
        const controller = new AbortController();
        let objectUrl;
        const fetchDetails = async () => {
        try {
            const resumeId = c.resumeCandidateId || c.id;
            const { data } = await apiClient.get(`/ats/client-pool/resumes/${encodeURIComponent(resumeId)}/viewer-details`, {
                params: activeHash ? { hash: activeHash } : {}, signal: controller.signal
            });
            if (!data.url && data.isPdf && !controller.signal.aborted) {
                const response = await apiClient.get(`/ats/client-pool/resumes/${encodeURIComponent(resumeId)}/download`, {
                    responseType: 'blob', params: activeHash ? { hash: activeHash } : {}, signal: controller.signal
                });
                if (controller.signal.aborted) return;
                objectUrl = URL.createObjectURL(response.data);
                data.url = objectUrl;
            }
            if (!controller.signal.aborted) setViewerData(data);
        } catch (err) {
            if (!controller.signal.aborted) setError(err.response?.data?.error || 'Unable to load resume preview.');
        } finally {
            if (!controller.signal.aborted) setLoading(false);
        }
        };
        fetchDetails();
        return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
    }, [c.id, c.resumeCandidateId, activeHash, retry]);
    const selectVersion = hash => { if (hash === activeHash) return; setLoading(true); setError(''); setViewerData(null); setActiveHash(hash); };

    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [onClose]);

    const title = `${c.name || 'Candidate'} — Resume`;
    const versions = c.resumeVersions || [];

    return (
        <div className="tp-modal-overlay" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
            <div className="tp-resume-viewer-dialog" role="dialog" aria-modal="true" aria-label={title}>
                <div className="tp-resume-viewer-header">
                    <div className="tp-resume-viewer-title-group">
                        <div className="tp-resume-icon-badge">
                            <FileText size={18} />
                        </div>
                        <div>


                            <div className="tp-resume-viewer-name">
                                <h3>{c.name}</h3>
                                <span className="tp-badge matched">{c.role || c.designation || 'Client pool'}</span>
                            </div>
                            <p className="tp-resume-viewer-filename" title={viewerData?.fileName || c.resumeFile}>
                                {viewerData?.fileName || (c.resumeFile ? c.resumeFile.split(/[\\/]/).pop() : 'Resume Document')}
                                {viewerData?.bytes ? (
                                    <span className="tp-filesize"> ({Math.round(viewerData.bytes / 1024)} KB)</span>
                                ) : null}
                            </p>
                        </div>
                    </div>

                    <div className="tp-resume-viewer-actions">
                        {versions.length > 0 && (
                            <div className="tp-resume-version-pills">
                                <button
                                    type="button"
                                    className={`tp-pill-btn ${!activeHash ? 'active' : ''}`}
                                    onClick={() => selectVersion('')}
                                >
                                    Primary
                                </button>
                                {versions.map((v, i) => (
                                    <button
                                        key={v.hash}
                                        type="button"
                                        className={`tp-pill-btn ${activeHash === v.hash ? 'active' : ''}`}
                                        onClick={() => selectVersion(v.hash)}
                                    >
                                        Version {i + 2}
                                    </button>
                                ))}
                            </div>
                        )}

                        {viewerData?.url && (
                            <a
                                href={viewerData.url}
                                target="_blank"
                                rel="noreferrer"
                                className="tp-button tp-btn-sm"
                                title="Open resume in a new tab"
                            >
                                <ExternalLink size={14} />
                                <span>Open in Tab</span>
                            </a>
                        )}

                        {canEdit ? (
                            <button
                                type="button"
                                className="tp-button tp-primary tp-btn-sm"
                                disabled={isDownloading}
                                onClick={() => onDownload(c, activeHash ? { hash: activeHash, extension: viewerData?.extension } : null)}
                                title="Download resume file"
                            >
                                {isDownloading ? <RefreshCw className="tp-spin" size={14} /> : <Download size={14} />}
                                <span>{isDownloading ? 'Downloading…' : 'Download'}</span>
                            </button>
                        ) : (
                            <button
                                type="button"
                                className="tp-button tp-btn-sm opacity-50 cursor-not-allowed"
                                disabled
                                title="Edit permission required to download resume file"
                            >
                                <Download size={14} />
                                <span>Download</span>
                            </button>
                        )}

                        <button
                            type="button"
                            className="tp-icon-button"
                            onClick={onClose}
                            aria-label="Close resume viewer"
                        >
                            <X size={16} />
                        </button>
                    </div>
                </div>

                <div className="tp-resume-viewer-body">
                    {loading ? (
                        <div className="tp-viewer-status">
                            <RefreshCw className="tp-spin" size={32} />
                            <p>Loading candidate resume preview...</p>
                        </div>
                    ) : error ? (
                        <div className="tp-viewer-status tp-viewer-error">
                            <AlertCircle size={36} className="tp-error-icon" />
                            <h4>Unable to display preview</h4>
                            <p>{error}</p>
                            <div className="tp-viewer-fallback-actions">
                                <button type="button" className="tp-button" onClick={() => { setLoading(true); setError(''); setRetry(value => value + 1); }}>
                                    <RefreshCw size={14} /> Retry
                                </button>
                                <button
                                    type="button"
                                    className="tp-button tp-primary"
                                    disabled={isDownloading}
                                    onClick={() => onDownload(c, activeHash ? { hash: activeHash, extension: viewerData?.extension } : null)}
                                >
                                    <Download size={14} /> Download File Instead
                                </button>
                            </div>
                        </div>
                    ) : viewerData?.isPdf ? (
                        <div className="tp-pdf-container">
                            <PdfViewer
                                url={viewerData.url || viewerData.streamUrl}
                                title={`${c.name} — Resume`}
                                height="100%"
                            />
                        </div>
                    ) : (
                        <div className="tp-viewer-status tp-doc-fallback">
                            <div className="tp-doc-icon-large">
                                <FileText size={52} />
                            </div>
                            <h4>Word Document ({viewerData?.extension?.toUpperCase() || 'DOCX'})</h4>
                            <p className="tp-doc-name">{viewerData?.fileName || c.resumeFile}</p>
                            <p className="tp-doc-hint">
                                In-app PDF preview is designed for PDF resumes. Word documents (.docx/.doc) can be downloaded directly to view on your device.
                            </p>
                            {canEdit ? (
                                <button
                                    type="button"
                                    className="tp-button tp-primary tp-btn-lg"
                                    disabled={isDownloading}
                                    onClick={() => onDownload(c, activeHash ? { hash: activeHash, extension: viewerData?.extension } : null)}
                                >
                                    <Download size={16} /> Download {viewerData?.fileName || 'Document'}
                                </button>
                            ) : (
                                <p className="tp-doc-hint text-amber-600 font-medium">
                                    Document download requires Edit permission.
                                </p>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}

const contextLabels = { work: 'Work', client: 'Client', academic: 'Academic', personal: 'Personal', other: 'Project' };
const monthsLabel = m => (m >= 12 ? `${Math.round(m / 1.2) / 10} yr` : `${m} mo`);

// Projects, what the candidate did on each, and certifications, as extracted from the stored resume.
function HandsOnSection({ resumeId }) {
    const [state, setState] = useState({ loading: true, error: '', handsOn: null });

    useEffect(() => {
        const controller = new AbortController();
        apiClient.get(`/ats/client-pool/resumes/${encodeURIComponent(resumeId)}/hands-on`, { signal: controller.signal })
            .then(({ data }) => setState({ loading: false, error: '', handsOn: data.handsOn }))
            .catch(err => { if (!controller.signal.aborted) setState({ loading: false, error: err.response?.data?.error || 'Unable to load project details.', handsOn: null }); });
        return () => controller.abort();
    }, [resumeId]);

    if (state.loading) return <p className="tp-handson-note">Loading project details…</p>;
    if (state.error) return <p className="tp-handson-note"><AlertCircle size={14} /> {state.error}</p>;
    if (!state.handsOn) return <p className="tp-handson-note">Project details have not been extracted from this resume yet.</p>;
    const { projects, certifications, handsOnSkills } = state.handsOn;

    return (
        <>
            {handsOnSkills.length > 0 && (
                <>
                    <h3 className="tp-section-title">Hands-on skills</h3>
                    <div className="tp-tags tp-handson-skills">
                        {handsOnSkills.map(s => (
                            <span key={`${s.skillId}-${s.skill}`} title={`Used in ${s.projects} project${s.projects === 1 ? '' : 's'}`}>
                                {s.skill}{s.months > 0 && <b>{monthsLabel(s.months)}</b>}
                            </span>
                        ))}
                    </div>
                </>
            )}

            <h3 className="tp-section-title">Projects & hands-on work ({projects.length})</h3>
            {projects.length === 0 && <p className="tp-handson-note">No projects described in this resume.</p>}
            <div className="tp-handson-projects">
                {projects.map((p, i) => (
                    <article key={i} className="tp-handson-project">
                        <header>
                            <strong>{p.title}</strong>
                            <span className="tp-handson-context">{contextLabels[p.context] || 'Project'}</span>
                        </header>
                        {(p.organization || p.role || p.period) && (
                            <p className="tp-handson-meta">
                                {[p.role, p.organization, p.period].filter(Boolean).join(' · ')}
                                {p.durationMonths > 0 && ` · ${monthsLabel(p.durationMonths)}`}
                                {p.datesFrom === 'job' && <em title="The project states no dates of its own"> (job dates)</em>}
                            </p>
                        )}
                        <ul>{p.handsOnWork.map((work, j) => <li key={j}>{work}</li>)}</ul>
                        {p.outcomes.length > 0 && <p className="tp-handson-outcomes"><strong>Outcomes: </strong>{p.outcomes.join('; ')}</p>}
                        {p.skills.length > 0 && (
                            <div className="tp-tags">
                                {p.skills.map(s => (
                                    <span key={s.name} title={s.skill && s.skill !== s.name ? `Skill: ${s.skill}` : undefined}>{s.name}</span>
                                ))}
                            </div>
                        )}
                    </article>
                ))}
            </div>

            <h3 className="tp-section-title">Certifications ({certifications.length})</h3>
            {certifications.length === 0
                ? <p className="tp-handson-note">No certifications listed in this resume.</p>
                : (
                    <ul className="tp-handson-certs">
                        {certifications.map(cert => (
                            <li key={cert.name}>
                                <strong>{cert.name}</strong>
                                {(cert.issuer || cert.year) && <span>{[cert.issuer, cert.year].filter(Boolean).join(' · ')}</span>}
                            </li>
                        ))}
                    </ul>
                )}
        </>
    );
}

function Profile({ candidate: c, onClose, onSendMail, job, canEdit = true }) {
    const dialog = useRef(null);

    useEffect(() => { dialog.current?.showModal(); }, []);

    // Compute Skills Analysis ONLY when job is provided (from Recommendations page)
    let matchedSkills = [];
    let missingSkills = [];

    if (job) {
        const evidence = c.checks?.skills?.evidence || [];
        if (evidence.length > 0) {
            // Skills used on projects first: they are the stronger evidence and rank the recommendation.
            matchedSkills = evidence
                .filter(item => Boolean(item.matched))
                .sort((a, b) => (b.source === 'projects') - (a.source === 'projects'))
                .map(item => item.source === 'projects'
                    ? { label: item.matched, projects: item.projects, months: item.months }
                    : item.matched || item.requirement);
            missingSkills = evidence
                .filter(item => !item.matched && (item.type === 'required' || !item.type))
                .map(item => item.requirement);
            if (missingSkills.length === 0) {
                missingSkills = evidence.filter(item => !item.matched).map(item => item.requirement);
            }
        } else {
            // Fallback from job.requiredSkills
            let jdSkills = [];
            if (Array.isArray(job.requiredSkills)) {
                jdSkills = job.requiredSkills;
            } else if (typeof job.requiredSkills === 'string') {
                try {
                    const parsed = JSON.parse(job.requiredSkills);
                    if (Array.isArray(parsed)) jdSkills = parsed;
                } catch {
                    jdSkills = job.requiredSkills.split(',').map(s => s.trim()).filter(Boolean);
                }
            }
            const candidateSkillsList = [
                ...(c.skills || []),
                ...(c.technologies || [])
            ].map(s => String(s).toLowerCase().trim());

            jdSkills.forEach(req => {
                const reqLower = String(req).toLowerCase().trim();
                const matched = candidateSkillsList.some(s => s === reqLower || s.includes(reqLower) || reqLower.includes(s));
                if (matched) matchedSkills.push(req);
                else missingSkills.push(req);
            });
        }
    }

    return (
        <dialog ref={dialog} className="talent-profile tp-profile-modal" onCancel={onClose} onClick={e => { if (e.target === e.currentTarget) onClose(); }} aria-labelledby="profile-name">
            <div className="talent-profile-heading">
                <div>
                    <span className="talent-eyebrow">Candidate profile</span>
                    <h2 id="profile-name">{c.name}</h2>
                    <p>{c.designation || c.role || 'Designation not provided'}</p>
                </div>
                <div className="tp-profile-header-actions">
                    {onSendMail && (
                        <button
                            type="button"
                            className={`tp-button tp-primary tp-btn-sm ${!canEdit ? 'opacity-50 cursor-not-allowed' : ''}`}
                            disabled={!canEdit}
                            onClick={() => { if (canEdit) { onClose(); onSendMail(c); } }}
                            title={!canEdit ? "Edit permission required to send job invitations" : "Send job opportunity email with site link"}
                        >
                            <Mail size={14} />
                            <span>Send Job Opportunity</span>
                        </button>
                    )}
                    <button autoFocus className="tp-icon-button" aria-label="Close profile" onClick={onClose}><X size={16} /></button>
                </div>
            </div>
            <div className="talent-profile-body">
                {c.resumeAvailable && (
                    <div className="tp-profile-resume-banner">
                        <div className="tp-profile-resume-text">
                            <FileText size={20} className="tp-resume-banner-icon" />
                            <div>
                                <strong>{c.resumeFile ? c.resumeFile.split(/[\\/]/).pop() : 'Parsed Resume'}</strong>
                                <span>Ready for inline viewing and download</span>
                            </div>
                        </div>
                    </div>
                )}

                {c.resumeVersions?.map((version, index) => (
                    <div key={version.hash} className="tp-profile-resume-banner tp-secondary-version">
                        <div className="tp-profile-resume-text">
                            <FileText size={18} />
                            <div>
                                <strong>Additional Resume Version {index + 1}</strong>
                                <span>Format: {version.extension?.toUpperCase() || 'FILE'}</span>
                            </div>
                        </div>
                    </div>
                ))}

                <div className="tp-contact-links">
                    {c.email && <a href={'mailto:' + c.email}><Mail size={15} />{c.email}</a>}
                    {c.phone && <a href={'tel:' + c.phone}><Phone size={15} />{c.phone}</a>}
                </div>
                <dl className="talent-detail-grid">
                    {[
                        ['Technical role', c.role],
                        ['Experience', experienceLabel(c)],
                        ['Current company', c.employer],
                        ['Current location', c.location],
                        ['Preferred location', c.preferredLocation],
                        ['Annual salary', c.annualSalary]
                    ].map(([label, value]) => (
                        <div key={label}><dt>{label}</dt><dd>{value || 'Not provided'}</dd></div>
                    ))}
                </dl>
                <div className="talent-summary">
                    <h3>{c.origin === 'resume' ? 'Work summary' : 'Excel resume title'}</h3>
                    <p>{c.summary || 'No summary available.'}</p>
                </div>

                {/* Skills Analysis - Displayed ONLY when opened from recommendations page */}
                {job && (
                    <div className="tp-skills-analysis-section">
                        <h3 className="tp-section-title" style={{ margin: '0 0 10px' }}>Skills Analysis</h3>
                        <div className="tp-analysis-block">
                            <div className="tp-analysis-subtitle text-emerald">
                                Matched ({matchedSkills.length})
                            </div>
                            <div className="tp-tags tp-tags-matched">
                                {matchedSkills.map((s, i) => typeof s === 'string'
                                    ? <span key={`matched-${i}`} className="tp-tag-matched" title="Listed in the resume's skills">{s}</span>
                                    : (
                                        <span key={`matched-${i}`} className="tp-tag-matched tp-tag-handson"
                                            title={`Used in ${s.projects} project${s.projects === 1 ? '' : 's'}`}>
                                            {s.label}<b>{s.months > 0 ? monthsLabel(s.months) : `${s.projects} proj`}</b>
                                        </span>
                                    ))}
                                {matchedSkills.length === 0 && <span className="tp-none-label">None</span>}
                            </div>
                        </div>
                        <div className="tp-analysis-block" style={{ marginTop: '12px' }}>
                            <div className="tp-analysis-subtitle text-rose">
                                Missing ({missingSkills.length})
                            </div>
                            <div className="tp-tags tp-tags-missing">
                                {missingSkills.map((s, i) => (
                                    <span key={`missing-${i}`} className="tp-tag-missing">{s}</span>
                                ))}
                                {missingSkills.length === 0 && <span className="tp-none-label">None</span>}
                            </div>
                        </div>
                    </div>
                )}

                <h3 className="tp-section-title">Skills & technologies</h3>
                {c.checks && <section className="talent-summary"><h3>JD match details</h3>{Object.entries(c.checks).map(([key, item]) => <p key={key}><strong>{item.label}: </strong>{item.detail}</p>)}</section>}
                <div className="tp-tags">
                    {[...new Set([...(c.skills || []), ...(c.technologies || [])])].map(skill => <span key={skill}>{skill}</span>)}
                    {!c.skills?.length && !c.technologies?.length && <p>No parsed skills available.</p>}
                </div>

                {(c.resumeCandidateId || c.origin === 'resume') && <HandsOnSection resumeId={c.resumeCandidateId || c.id} />}

                {/* Candidate Notes & Discussion for Admin Users */}
                <TalentCandidateNotesSection candidateId={c.id} />
            </div>
        </dialog>
    );
}

function TalentCandidateNotesSection({ candidateId }) {
    const [loadFailed, setLoadFailed] = useState(false);
    const [notes, setNotes] = useState([]);
    const [content, setContent] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [loading, setLoading] = useState(true);
    const notesEndRef = useRef(null);

    const currentUser = (() => {
        try {
            return JSON.parse(localStorage.getItem('user') || '{}');
        } catch {
            return {};
        }
    })();
    const currentUserId = currentUser.id || currentUser.userId;

    const fetchNotes = useCallback(async () => {
        if (!candidateId) return true;
        try {
            const { data } = await apiClient.get(`/ats/client-pool/candidates/${encodeURIComponent(candidateId)}/notes`);
            if (Array.isArray(data)) {
                setNotes(data);
            }
            setLoadFailed(false);
            return true;
        } catch (err) {
            console.error('Failed to load candidate notes', err);
            setLoadFailed(true);
            return false;
        } finally {
            setLoading(false);
        }
    }, [candidateId]);

    useEffect(() => {
        return startPolling(fetchNotes, 4000, { now: true });
    }, [fetchNotes]);

    const [emptyWarning, setEmptyWarning] = useState(false);
    const textareaRef = useRef(null);

    const handleSend = async (e) => {
        if (e) e.preventDefault();
        const text = content.trim();
        if (!text) {
            setEmptyWarning(true);
            textareaRef.current?.focus();
            setTimeout(() => setEmptyWarning(false), 3000);
            return;
        }
        if (submitting) return;

        setEmptyWarning(false);
        setContent('');
        setSubmitting(true);
        try {
            const { data } = await apiClient.post(`/ats/client-pool/candidates/${encodeURIComponent(candidateId)}/notes`, { content: text });
            if (data) {
                setNotes(prev => [...prev, data]);
                setTimeout(() => notesEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 50);
            }
        } catch (err) {
            console.error('Failed to post candidate note', err);
            setContent(text);
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div className="tp-candidate-notes-section">
            <div className="tp-notes-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <MessageSquare size={16} color="#4f46e5" />
                    <h3 className="tp-section-title" style={{ margin: 0 }}>
                        Candidate Notes & Discussion
                    </h3>
                    <span className="tp-badge-count">{notes.length}</span>
                </div>
                <span style={{ fontSize: '11px', color: '#64748b', fontWeight: '500' }}>Admin Internal Discussion</span>
            </div>

            <div className="tp-notes-list">
                {loading && notes.length === 0 ? (
                    <div className="tp-notes-empty">
                        <RefreshCw size={18} className="tp-spin" />
                        <span>Loading team notes…</span>
                    </div>
                ) : loadFailed && notes.length === 0 ? (
                    <LoadError message="The notes could not be loaded." onRetry={fetchNotes} />
                ) : notes.length === 0 ? (
                    <div className="tp-notes-empty">
                        <MessageSquare size={22} color="#cbd5e1" style={{ marginBottom: '4px' }} />
                        <span style={{ fontWeight: '600', color: '#475569', fontSize: '12px' }}>No notes posted yet</span>
                        <span style={{ fontSize: '11px', color: '#94a3b8' }}>Add internal notes, interview feedback, or updates for this candidate below.</span>
                    </div>
                ) : (
                    notes.map((item) => {
                        const isMe = Boolean(currentUserId && item.authorId && String(item.authorId) === String(currentUserId));
                        const timeStr = item.createdAt ? formatISTTime(item.createdAt, { hour: '2-digit', minute: '2-digit' }) : '';
                        const dateStr = item.createdAt ? formatISTDate(item.createdAt) : '';

                        return (
                            <div key={item.id} className={`tp-note-item ${isMe ? 'is-me' : ''}`}>
                                <div className="tp-note-meta">
                                    <span className="tp-note-author font-bold">
                                        {isMe ? 'You' : item.authorName || 'Admin'}
                                    </span>
                                    <span className="tp-note-role">
                                        {item.authorRole || 'Staff'}
                                    </span>
                                    <span className="tp-note-time">
                                        {timeStr} · {dateStr}
                                    </span>
                                </div>
                                <div className="tp-note-body">
                                    {item.content}
                                </div>
                            </div>
                        );
                    })
                )}
                <div ref={notesEndRef} />
            </div>

            <form onSubmit={handleSend} className="tp-note-input-form" style={{ flexDirection: 'column', gap: '6px' }}>
                {emptyWarning && (
                    <div style={{ fontSize: '11px', color: '#b45309', background: '#fef3c7', padding: '4px 10px', borderRadius: '6px', fontWeight: '600' }}>
                        Please type a message or note before clicking Post.
                    </div>
                )}
                <div style={{ display: 'flex', width: '100%', gap: '8px', alignItems: 'flex-start' }}>
                    <textarea
                        ref={textareaRef}
                        rows={2}
                        value={content}
                        onChange={e => {
                            setContent(e.target.value);
                            if (emptyWarning) setEmptyWarning(false);
                        }}
                        onKeyDown={e => {
                            if (e.key === 'Enter' && !e.shiftKey) {
                                e.preventDefault();
                                handleSend();
                            }
                        }}
                        placeholder="Write a message or note for this candidate... (Enter to post, Shift+Enter for new line)"
                        className="tp-note-textarea"
                    />
                    <button
                        type="submit"
                        disabled={submitting}
                        className="tp-note-send-btn"
                        style={{ cursor: submitting ? 'wait' : 'pointer' }}
                    >
                        {submitting ? <RefreshCw size={14} className="tp-spin" /> : <Send size={14} />}
                        <span>Post</span>
                    </button>
                </div>
            </form>
        </div>
    );
}

export function TalentCandidateTable({ candidates, onProfile, onView, onDownload, downloadingId, onCompanyClick, onSendMail, canEdit = true }) {
    const isNamed = (name) => {
        if (!name || typeof name !== 'string') return false;
        const clean = name.trim().toLowerCase();
        return clean !== '' && !['unnamed', 'unnamed candidate', 'unnamed profile', 'unknown', 'n/a', 'na', 'null', 'none'].includes(clean);
    };
    const visibleCandidates = (candidates || []).filter(c => isNamed(c.name));

    return (
        <div className="talent-table-scroll">
            <table className="talent-table">
                <thead>
                    <tr>
                        {[
                            { label: 'Candidate', className: 'tp-col-candidate' },
                            { label: 'Company', className: 'tp-col-company' },
                            { label: 'Role & designation', className: 'tp-col-role' },
                            { label: 'Experience', className: 'tp-col-experience' },
                            { label: 'Location', className: 'tp-col-location' },
                            { label: 'Profile source', className: 'tp-col-source' },
                            { label: 'Actions', className: 'tp-col-actions' }
                        ].map((col, i) => (
                            <th key={i} scope="col" className={col.className}>{col.label}</th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {visibleCandidates.map(c => (
                        <tr key={c.origin + c.id}>
                            <td className="tp-col-candidate">
                                <div className="tp-candidate-cell">
                                    <span className="tp-avatar">{initials(c.name)}</span>
                                    <div>
                                        <button className="tp-candidate-name" onClick={() => onProfile(c)}>{c.name}</button>
                                        <span title={c.email || c.phone}>{c.email || c.phone || 'Candidate'}</span>
                                    </div>
                                </div>
                            </td>
                            <td className="tp-col-company">
                                <div className="tp-company-cell">
                                    <button
                                        type="button"
                                        className={`tp-company-pill ${c.employer ? 'has-company' : 'no-company'}`}
                                        title={c.employer ? (onCompanyClick ? `Filter candidates by ${c.employer}` : c.employer) : 'Company not specified'}
                                        onClick={() => { if (c.employer && onCompanyClick) onCompanyClick(c.employer); }}
                                        disabled={!c.employer || !onCompanyClick}
                                    >
                                        <Building2 size={11} />
                                        <span>{c.employer || 'Not provided'}</span>
                                    </button>
                                </div>
                            </td>
                            <td className="tp-col-role">
                                <strong>{c.role || 'Role not classified'}</strong>
                                <span title={c.designation}>{c.designation || 'Designation not provided'}</span>
                                {c.searchMatch ? (
                                    // From a plain-English search: which of the searched skills this person has.
                                    <div className="tp-row-skills tp-search-match">
                                        {c.searchMatch.matched.map(skill => <span key={'has-' + skill} className="tp-search-has" title={`Has ${skill}`}>{skill}</span>)}
                                        {c.searchMatch.missing.map(skill => <span key={'no-' + skill} className="tp-search-missing" title={`${skill} not found on this profile`}>{skill}</span>)}
                                    </div>
                                ) : (
                                    <div className="tp-row-skills">
                                        {c.skills?.slice(0, 1).map(skill => <span key={skill}>{skill}</span>)}
                                        {c.skills?.length > 1 && <small>+{c.skills.length - 1}</small>}
                                    </div>
                                )}
                            </td>
                            <td className="tp-col-experience"><strong>{experienceLabel(c)}</strong></td>
                            <td className="tp-col-location">
                                <strong>{c.location || 'Not provided'}</strong>
                                {c.preferredLocation && <small title={c.preferredLocation}>Prefers {c.preferredLocation}</small>}
                            </td>
                            <td className="tp-col-source">
                                <span
                                    className={'tp-badge ' + (c.status === 'mapped' ? 'matched' : '') + (c.resumeAvailable ? ' tp-badge-clickable' : '')}
                                    onClick={() => { if (c.resumeAvailable) onView(c); }}
                                    title={c.resumeAvailable ? 'Click to preview resume in app' : undefined}
                                >
                                    {c.origin === 'resume' ? <FileText size={12} /> : <FileSpreadsheet size={12} />}
                                    {statusLabels[c.status] || (c.resumeAvailable ? 'Available' : 'Not uploaded')}
                                </span>
                            </td>
                            <td className="tp-col-actions tp-actions-cell">
                                <div className="tp-action-buttons">
                                    {onSendMail && (
                                        <button
                                            type="button"
                                            className={`tp-action-btn tp-action-mail ${!canEdit ? 'opacity-50 cursor-not-allowed' : ''}`}
                                            title={!canEdit ? "Edit permission required to send job emails" : "Send job opportunity email with link to apply"}
                                            aria-label={`Send job opportunity email to ${c.name}`}
                                            disabled={!canEdit}
                                            onClick={() => { if (canEdit) onSendMail(c); }}
                                        >
                                            <Mail size={13} />
                                            <span>Send Mail</span>
                                        </button>
                                    )}
                                    {(c.resumeAvailable || c.resumeFile) && (
                                        <>
                                            <button
                                                type="button"
                                                className="tp-action-btn tp-action-view"
                                                title="Preview resume in app"
                                                aria-label={`Preview ${c.name} resume in app`}
                                                onClick={() => onView(c)}
                                            >
                                                <Eye size={12} />
                                                <span>Preview</span>
                                            </button>
                                            <button
                                                type="button"
                                                className={`tp-action-btn tp-action-download ${!canEdit ? 'opacity-50 cursor-not-allowed' : ''}`}
                                                title={!canEdit ? "Edit permission required to download resume" : "Download resume"}
                                                aria-label={`Download ${c.name} resume`}
                                                disabled={!canEdit || downloadingId === c.id}
                                                onClick={() => { if (canEdit) onDownload(c); }}
                                            >
                                                {downloadingId === c.id ? <RefreshCw className="tp-spin" size={12} /> : <Download size={12} />}
                                                <span>Download</span>
                                            </button>
                                        </>
                                    )}
                                    <button
                                        type="button"
                                        className="tp-action-btn tp-action-profile"
                                        title="View candidate profile"
                                        aria-label={`View profile for ${c.name}`}
                                        onClick={() => onProfile(c)}
                                    >
                                        <ArrowUpRight size={14} />
                                        <span>Profile</span>
                                    </button>
                                </div>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}
export { Profile, ResumeViewerModal };
