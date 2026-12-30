import { formatLabel } from '../../utils/formatLabel';
import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { CompanyLayout } from '../../components/company/CompanySidebar';
import PdfViewer from '../../components/PdfViewer';
import PipelineStatusTag from '../../components/ats/PipelineStatusTag';
import HeadlineScore from '../../components/ats/HeadlineScore';
import CandidateChatBox from '../../components/ats/CandidateChatBox';
import CompanyInterviewSchedulerBox from '../../components/company/CompanyInterviewSchedulerBox';
import LoadError from '../../components/common/LoadError';
import apiClient from '../../api/apiClient';
import { formatISTDate, formatISTDateTime, istToUTC } from '../../utils/dateUtils';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowLeft, faFileLines, faEnvelope, faPhone, faMapMarkerAlt, faXmark } from '@fortawesome/free-solid-svg-icons';
import { ChevronUp } from 'lucide-react';
import { useToast } from '../../hooks/useToast';
// The same ATS surface the admin candidate page shows — review cards, recruiter's
// read, score audit, re-score.
import { ATSFirstRoundScoresSection, RecruiterReadSection, ScoreAuditSection } from '../../components/ats/AtsAssessment';
import { parseStoredJSON, asArray, asObject, buildATSReviewDisplay } from '../../components/ats/atsDisplay';
import { rescoreApplication } from '../../utils/rescore';

const btnBase = 'inline-flex items-center justify-center gap-1.5 font-semibold rounded-xl transition-all cursor-pointer disabled:opacity-60';
const btnPrimary = `${btnBase} h-8 px-3.5 text-xs bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white shadow-[0_2px_6px_rgba(99,102,241,0.3)] hover:-translate-y-0.5`;
const btnSecondary = `${btnBase} h-8 px-3.5 text-xs bg-white border border-slate-200 hover:border-slate-300 text-slate-700`;

const skillTag = 'inline-block px-2 py-0.5 rounded-full text-[0.72rem] font-semibold bg-slate-100 text-slate-600 border border-slate-200';
const skillTagMatched = 'inline-block px-2 py-0.5 rounded-full text-[0.72rem] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200';
const skillTagMissing = 'inline-block px-2 py-0.5 rounded-full text-[0.72rem] font-semibold bg-red-50 text-red-700 border border-red-200';

function Section({ title, children }) {
    return (
        <div className="bg-white border border-slate-100 rounded-2xl p-5 mb-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-3">{title}</h3>
            {children}
        </div>
    );
}

function InfoTile({ label, value }) {
    return (
        <div className="px-3 py-2 bg-slate-50 border border-slate-100 rounded-xl">
            <div className="text-[0.65rem] font-bold text-slate-400 uppercase tracking-wider mb-0.5">{label}</div>
            <div className="text-xs font-bold text-slate-800 truncate">{value || '—'}</div>
        </div>
    );
}

export default function CompanyCandidateDetailPage() {
    const { id } = useParams();
    const navigate = useNavigate();

    const [app, setApp] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [showResumeModal, setShowResumeModal] = useState(false);
    const [showSelfieModal, setShowSelfieModal] = useState(false);
    const [followUpForm, setFollowUpForm] = useState({ note: '', nextFollowUpDate: '' });
    const [followUpSaving, setFollowUpSaving] = useState(false);
    const [rescoring, setRescoring] = useState(false);
    const [showScrollTop, setShowScrollTop] = useState(false);
    const { toast } = useToast();

    useEffect(() => {
        const handleScroll = () => {
            const scrollY = window.scrollY || document.documentElement.scrollTop || 0;
            setShowScrollTop(scrollY > 300);
        };
        window.addEventListener('scroll', handleScroll, { passive: true });
        handleScroll();
        return () => window.removeEventListener('scroll', handleScroll);
    }, []);

    const refresh = async () => {
        const res = await apiClient.get(`/applications/${id}`);
        setApp(res.data);
    };

    // Same contract as the admin page: a fresh read is written as a new score row,
    // the old one stays on record; an unfrozen rubric is refused with the reason and
    // the rubric screen is one click away.
    const handleRescore = async () => {
        if (rescoring) return;
        setRescoring(true);
        try {
            // An unchanged candidate gets the stored score back; only
            // an explicit "score again anyway" sends force: true.
            const { tone, message } = await rescoreApplication({ apiClient, id, confirm: (q) => window.confirm(q) });
            toast(message, tone, 6000);
            await refresh();
        } catch (err) {
            const body = err.response?.data || {};
            if (body.code === 'RUBRIC_NOT_FROZEN') {
                toast(`${body.error} Open the rubric to ${body.hasDraft ? 'finalise the draft' : 'set one up'}.`, 'error', 9000);
                if (app?.jobId) navigate(`/company/jobs/${app.jobId}/rubric`);
                return;
            }
            toast(body.error || 'Failed to re-score candidate', 'error', 6000);
        } finally {
            setRescoring(false);
        }
    };

    // Floating compact header visible on scroll down
    const [showStickyHeader, setShowStickyHeader] = useState(false);
    const headerSentinelRef = useRef(null);

    useEffect(() => {
        const checkScroll = () => {
            if (headerSentinelRef.current) {
                const rect = headerSentinelRef.current.getBoundingClientRect();
                // Topbar is 64px high. When the candidate header card scrolls above it, show compact bar.
                setShowStickyHeader(rect.top <= 75);
            } else {
                setShowStickyHeader(window.scrollY > 200);
            }
        };

        window.addEventListener('scroll', checkScroll, { passive: true });
        checkScroll();
        return () => window.removeEventListener('scroll', checkScroll);
    }, []);

    const handleAddFollowUp = async () => {
        if (!followUpForm.note.trim()) {
            alert('Enter a follow-up note.');
            return;
        }
        setFollowUpSaving(true);
        try {
            await apiClient.post(`/applications/${id}/follow-up`, {
                ...followUpForm,
                nextFollowUpDate: followUpForm.nextFollowUpDate ? istToUTC(followUpForm.nextFollowUpDate) : null,
            });
            setFollowUpForm({ note: '', nextFollowUpDate: '' });
            const res = await apiClient.get(`/applications/${id}`);
            setApp(res.data);
        } catch (err) {
            alert(err.response?.data?.error || 'Failed to add follow-up');
        } finally {
            setFollowUpSaving(false);
        }
    };

    useEffect(() => {
        setLoading(true);
        setError(null);
        apiClient.get(`/applications/${id}`)
            .then(res => {
                const currentUser = JSON.parse(localStorage.getItem('user') || '{}');
                if (currentUser?.companyId && res.data?.job?.companyId && res.data.job.companyId !== currentUser.companyId) {
                    setError('Access denied: You do not have permission to view this application');
                    return;
                }
                if (currentUser?.groupId && res.data?.job?.groupId) {
                    const userGroupId = currentUser.groupId;
                    const userGroupCode = currentUser.groupIdCode;
                    const jobGroupId = res.data.job.groupId;
                    const jobGroupCode = res.data.job.group?.groupId;
                    const jobGroupUuid = res.data.job.group?.id;
                    const isMatch = (jobGroupId === userGroupId) || 
                                    (jobGroupCode && jobGroupCode === userGroupId) || 
                                    (jobGroupUuid && jobGroupUuid === userGroupId) ||
                                    (userGroupCode && (jobGroupId === userGroupCode || jobGroupCode === userGroupCode));
                    if (!isMatch) {
                        setError('Access denied: You do not have permission to view this application');
                        return;
                    }
                }
                setApp(res.data);
            })
            .catch(err => {
                const msg = err.response?.data?.error || err.message || 'Failed to load candidate details';
                setError(msg);
            })
            .finally(() => setLoading(false));
    }, [id]);

    if (loading) {
        return (
            <CompanyLayout>
                <div className="flex items-center justify-center h-64 text-slate-400 text-sm">
                    <div className="w-6 h-6 rounded-full border-[2.5px] border-slate-200 border-t-indigo-500 animate-spin mr-2" />
                    Loading candidate details...
                </div>
            </CompanyLayout>
        );
    }

    if (error || !app) {
        return (
            <CompanyLayout>
                <LoadError message={error || 'Candidate profile not found.'} />
                <button type="button" className={`${btnSecondary} mt-4`} onClick={() => navigate('/company/applicants')}>Back to Applicants</button>
            </CompanyLayout>
        );
    }

    const parsedResume = asObject(parseStoredJSON(app.parsedResume, {}));
    const atsBreakdown = asObject(parseStoredJSON(app.atsBreakdown, {}));
    const matchedSkills = asArray(parseStoredJSON(app.matchedSkills, []));
    const missingSkills = asArray(parseStoredJSON(app.missingSkills, []));
    const answers = asArray(parseStoredJSON(app.questionnaireAnswers, []));
    const resumeViewerUrl = app.resumeViewerUrl || app.candidate?.resumeViewerUrl || app.resumeUrl || app.candidate?.resumeUrl || null;
    const experienceEntries = asArray(parseStoredJSON(app.experienceDetails, parsedResume.experience || []));
    const educationEntries = asArray(parseStoredJSON(app.educationDetails, parsedResume.education || []));
    const projectEntries = asArray(parseStoredJSON(app.projectDetails, parsedResume.projects || []));
    const atsReviewDisplay = buildATSReviewDisplay(atsBreakdown, matchedSkills, missingSkills, answers, app.atsScore);
    const candidatePhoto = app.photoUrl || app.candidate?.photoUrl || null;

    return (
        <CompanyLayout>
            {/* ── Compact Floating Frozen Header (Visible when Scrolled Down) ── */}
            <div
                className={`fixed top-16 left-0 md:left-[240px] right-0 z-30 bg-white/95 backdrop-blur-md border-b border-slate-200 shadow-md transition-all duration-200 ease-in-out ${
                    showStickyHeader
                        ? 'translate-y-0 opacity-100 pointer-events-auto'
                        : '-translate-y-full opacity-0 pointer-events-none'
                }`}
            >
                <div className="px-6 py-2.5 flex items-center justify-between gap-3 border-b border-slate-100/80">
                    {/* Left: Candidate Info Snapshot */}
                    <div className="flex items-center gap-2.5 min-w-0">
                        {candidatePhoto ? (
                            <img
                                src={candidatePhoto}
                                alt={app.candidate?.name || 'Candidate'}
                                onClick={() => setShowSelfieModal(true)}
                                className="w-8 h-8 rounded-lg object-cover border border-slate-200 shrink-0 shadow-xs cursor-pointer hover:ring-2 hover:ring-indigo-400 transition-all"
                                title="View full photo"
                            />
                        ) : (
                            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-white font-bold text-xs shrink-0 shadow-xs">
                                {(app.candidate?.name || app.candidate?.email || app.email || '?').charAt(0).toUpperCase()}
                            </div>
                        )}
                        <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                                <h2 className="text-sm font-bold text-slate-900 truncate">
                                    {app.candidate?.name || app.candidateName || app.email || 'Candidate'}
                                </h2>
                                {app.job?.title && (
                                    <span className="text-xs text-slate-500 truncate hidden sm:inline">
                                        · Applying for: <strong className="text-slate-700">{app.job.title}</strong>
                                    </span>
                                )}
                            </div>
                            <div className="text-[0.7rem] text-slate-400 truncate hidden md:block">
                                {app.candidate?.email || app.email}
                                {(app.candidate?.phone || app.phone) && ` · ${app.candidate?.phone || app.phone}`}
                                {(app.candidate?.location || app.location) && ` · ${app.candidate?.location || app.location}`}
                                {app.totalExperience && ` · ${app.totalExperience} yrs exp`}
                            </div>
                        </div>
                    </div>

                    {/* Right: Badges, Resume & Back to Top button */}
                    <div className="flex items-center gap-2 shrink-0">
                        {/* The detailed score and its band, not the banded atsScore. */}
                        <HeadlineScore source={atsBreakdown} legacyScore={app.atsScore} />
                        <PipelineStatusTag status={app.status} />
                        {resumeViewerUrl && (
                            <button
                                type="button"
                                onClick={() => setShowResumeModal(true)}
                                className="hidden sm:inline-flex items-center gap-1 h-7 px-2.5 rounded-lg text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 transition-colors shadow-2xs cursor-pointer"
                                title="View candidate resume"
                            >
                                <FontAwesomeIcon icon={faFileLines} className="text-indigo-600 text-[0.65rem]" />
                                <span>Resume</span>
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
                            className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 hover:text-indigo-600 transition-colors cursor-pointer"
                            title="Scroll back to top of candidate page"
                        >
                            <span>↑ Top</span>
                        </button>
                    </div>
                </div>
            </div>

            <div className="max-w-7xl mx-auto space-y-5 pb-12">
                {/* Back Button & Top Header Bar */}
                <div className="flex items-center justify-between flex-wrap gap-3">
                    <button
                        onClick={() => navigate('/company/applicants')}
                        className={`${btnSecondary} text-xs`}
                    >
                        <FontAwesomeIcon icon={faArrowLeft} className="text-[0.65rem]" /> Back to Applicants
                    </button>

                    <div className="flex items-center gap-2">
                        <HeadlineScore source={atsBreakdown} legacyScore={app.atsScore} />
                        <PipelineStatusTag status={app.status} />
                    </div>
                </div>

                {/* Candidate Main Info Header Card */}
                {(() => {
                    return (
                        <div className="bg-white border border-slate-100 rounded-2xl p-6 shadow-xs flex items-start justify-between flex-wrap gap-4">
                            <div className="flex items-start gap-4">
                                {candidatePhoto ? (
                                    <div className="relative shrink-0">
                                        <button
                                            type="button"
                                            aria-label="View full photo"
                                            onClick={() => setShowSelfieModal(true)}
                                            className="w-20 h-20 sm:w-24 sm:h-24 rounded-2xl overflow-hidden border-2 border-slate-200 shadow-sm bg-slate-100 cursor-pointer group hover:border-indigo-400 transition-all hover:shadow-md relative"
                                            title="View full photo"
                                        >
                                            <img
                                                src={candidatePhoto}
                                                alt={app.candidate?.name || 'Candidate selfie'}
                                                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                                            />
                                            <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white text-xs font-semibold rounded-2xl">
                                                View
                                            </div>
                                        </button>
                                        <span className="absolute -bottom-1.5 -right-1 bg-emerald-500 text-white text-[0.6rem] font-bold px-1.5 py-0.5 rounded-full shadow-xs uppercase tracking-tight flex items-center gap-1 border border-white">
                                            <span className="w-1 h-1 rounded-full bg-white animate-pulse" />
                                            Photo
                                        </span>
                                    </div>
                                ) : (
                                    <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-white font-bold text-xl shadow-sm shrink-0">
                                        {(app.candidate?.name || app.candidate?.email || '?').charAt(0).toUpperCase()}
                                    </div>
                                )}
                                <div>
                                    <span className="text-xs font-bold text-indigo-600 bg-indigo-50 px-3 py-1 rounded-full uppercase tracking-wider">
                                        Candidate Profile
                                    </span>
                                    <h1 className="text-[1.6rem] font-black text-slate-900 tracking-tight mt-2">
                                        {app.candidate?.name || app.candidateName || app.email}
                                    </h1>
                                    <div className="text-xs text-slate-500 mt-1.5 flex items-center gap-4 flex-wrap">
                                        <span><FontAwesomeIcon icon={faEnvelope} className="mr-1 text-slate-400" />{app.candidate?.email || app.email}</span>
                                        {(app.candidate?.phone || app.phone) && (
                                            <span><FontAwesomeIcon icon={faPhone} className="mr-1 text-slate-400" />{app.candidate?.phone || app.phone}</span>
                                        )}
                                        {(app.candidate?.location || app.location) && (
                                            <span><FontAwesomeIcon icon={faMapMarkerAlt} className="mr-1 text-slate-400" />{app.candidate?.location || app.location}</span>
                                        )}
                                    </div>
                                </div>
                            </div>
                        </div>
                    );
                })()}

                {/* Sentinel for detecting when candidate header card scrolls out of view */}
                <div ref={headerSentinelRef} className="h-0 w-full -mt-3 mb-2" />

                {/* TWO COLUMN LAYOUT: Left = Candidate Info, Right = Interaction Chat Box */}
                <div className="grid grid-cols-1 lg:grid-cols-[1fr_380px] xl:grid-cols-[1fr_420px] gap-6 items-start">
                    
                    {/* LEFT COLUMN: Candidate Content */}
                    <div className="space-y-5">
                        
                        {/* Professional Details Tile Bar */}
                        <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-5 mb-4">
                                <InfoTile label="Experience" value={app.totalExperience ? `${app.totalExperience} years` : '—'} />
                                <InfoTile label="Current CTC" value={app.currentCTC ? `${app.currentCTC} LPA` : '—'} />
                                <InfoTile label="Expected CTC" value={app.expectedCTC ? `${app.expectedCTC} LPA` : '—'} />
                                <InfoTile label="Notice Period" value={app.noticePeriod || '—'} />
                                <InfoTile label="Work Auth" value={app.workAuthorization || '—'} />
                            </div>
                            <div className="flex gap-2 flex-wrap">
                                {app.candidate?.linkedIn && (
                                    <a href={app.candidate.linkedIn} target="_blank" rel="noreferrer" className={btnSecondary}>
                                        LinkedIn
                                    </a>
                                )}
                                {app.candidate?.github && (
                                    <a href={app.candidate.github} target="_blank" rel="noreferrer" className={btnSecondary}>
                                        GitHub
                                    </a>
                                )}
                                {resumeViewerUrl && (
                                    <button className={btnPrimary} onClick={() => setShowResumeModal(true)}>
                                        <FontAwesomeIcon icon={faFileLines} className="text-[0.65rem]" /> View Resume
                                    </button>
                                )}
                            </div>
                        </div>

                        {/* AI Recruiter Summary */}
                        {app.aiSummary && (
                            <Section title="AI Recruiter Summary">
                                <p className="text-sm text-slate-600 leading-relaxed whitespace-pre-wrap">{app.aiSummary}</p>
                            </Section>
                        )}

                        {/* Professional Experience */}
                        {experienceEntries.length > 0 && (
                            <Section title="Professional Experience">
                                {experienceEntries.map((entry, index) => (
                                    <div key={`${entry.company || 'company'}-${index}`} className={`py-3.5 ${index < experienceEntries.length - 1 ? 'border-b border-slate-100' : ''}`}>
                                        <div className="font-bold text-slate-900 text-sm">{entry.role || 'Role not provided'}</div>
                                        <div className="text-xs text-slate-500 mt-1">
                                            {[entry.company, entry.location, entry.duration].filter(Boolean).join(' · ') || 'Experience details'}
                                        </div>
                                        {entry.description && <p className="mt-2 text-sm text-slate-600 leading-relaxed">{entry.description}</p>}
                                    </div>
                                ))}
                            </Section>
                        )}

                        {/* Education */}
                        {educationEntries.length > 0 && (
                            <Section title="Education">
                                {educationEntries.map((entry, index) => (
                                    <div key={`${entry.institution || 'institution'}-${index}`} className={`py-3.5 ${index < educationEntries.length - 1 ? 'border-b border-slate-100' : ''}`}>
                                        <div className="font-bold text-slate-900 text-sm">{entry.degree || 'Education entry'}</div>
                                        <div className="text-xs text-slate-500 mt-1">
                                            {[entry.institution, entry.fieldOfStudy, entry.year, entry.grade].filter(Boolean).join(' · ')}
                                        </div>
                                    </div>
                                ))}
                            </Section>
                        )}

                        {/* Projects */}
                        {projectEntries.length > 0 && (
                            <Section title="Projects">
                                {projectEntries.map((entry, index) => (
                                    <div key={`${entry.name || 'project'}-${index}`} className={`py-3.5 ${index < projectEntries.length - 1 ? 'border-b border-slate-100' : ''}`}>
                                        <div className="font-bold text-slate-900 text-sm">{entry.name || 'Project'}</div>
                                        {entry.technologies?.length > 0 && (
                                            <div className="flex flex-wrap gap-1 mt-2">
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
                            <div className="mb-3">
                                <div className="text-xs font-bold text-emerald-600 mb-2">Matched ({matchedSkills.length})</div>
                                <div className="flex flex-wrap gap-1.5">
                                    {matchedSkills.map((s, i) => <span key={i} className={skillTagMatched}>{s}</span>)}
                                    {matchedSkills.length === 0 && <span className="text-xs text-slate-400">None</span>}
                                </div>
                            </div>
                            <div>
                                <div className="text-xs font-bold text-red-500 mb-2">Missing ({missingSkills.length})</div>
                                <div className="flex flex-wrap gap-1.5">
                                    {missingSkills.map((s, i) => <span key={i} className={skillTagMissing}>{s}</span>)}
                                    {missingSkills.length === 0 && <span className="text-xs text-slate-400">None</span>}
                                </div>
                            </div>
                        </Section>

                        {/* The ATS assessment — same surface as the admin page */}
                        <ATSFirstRoundScoresSection
                            app={app}
                            atsBreakdown={atsBreakdown}
                            atsReviewDisplay={atsReviewDisplay}
                            canRescoreAts={app.atsScore != null}
                            onRescore={handleRescore}
                            rescoring={rescoring}
                            screeningPending={false}
                            answeredScreeningCount={0}
                            screeningQuestionCount={0}
                        />
                        <RecruiterReadSection atsBreakdown={atsBreakdown} />
                        {atsBreakdown?.engine === 'advanced' && (atsBreakdown?.scoreId || app.latestScoreId) && (
                            <ScoreAuditSection scoreId={atsBreakdown.scoreId || app.latestScoreId} />
                        )}

                        {/* Application for This Job */}
                        <Section title="Application for This Job">
                            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 mb-4">
                                <InfoTile label="Role" value={app.job?.title || '—'} />
                                <InfoTile label="Department" value={app.job?.department || '—'} />
                                <InfoTile label="Location" value={app.job?.location || '—'} />
                                <InfoTile label="Job Type" value={formatLabel(app.job?.jobType)} />
                                <InfoTile label="Applied On" value={app.createdAt ? formatISTDateTime(app.createdAt) : '—'} />
                                <InfoTile label="Status" value={formatLabel(app.status)} />
                                <InfoTile label="Submission Source" value={app.submissionSource === 'staff_submission' ? 'Staff Submitted' : 'Candidate Self Submitted'} />
                            </div>
                            {app.job?.description && (
                                <div>
                                    <div className="text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider mb-2">Job Description</div>
                                    <p className="text-sm text-slate-600 leading-relaxed whitespace-pre-wrap">{app.job.description}</p>
                                </div>
                            )}
                        </Section>

                    </div>

                    {/* RIGHT COLUMN: Interactive Chat & Collaboration Box + Interview Scheduler + Follow-up Log */}
                    <div className="w-full space-y-4">
                        <CandidateChatBox
                            applicationId={app.id}
                            initialNotes={app.notes || []}
                        />
                        <CompanyInterviewSchedulerBox
                            application={app}
                            onUpdate={() => {
                                apiClient.get(`/applications/${id}`).then(res => setApp(res.data)).catch(() => {});
                            }}
                        />

                        {/* Follow-up Log under Interview Round Manager */}
                        <Section title="Follow-up Log">
                            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 mb-4">
                                <textarea
                                    aria-label="Follow-up note"
                                value={followUpForm.note}
                                    onChange={e => setFollowUpForm(f => ({ ...f, note: e.target.value }))}
                                    placeholder="How is the candidate settling in? Any updates..."
                                    rows={2}
                                    className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm text-slate-700 resize-vertical outline-none focus:ring-2 focus:ring-indigo-400 mb-2 placeholder:text-slate-400 font-[inherit]"
                                />
                                <div className="flex gap-2 items-end flex-wrap">
                                    <label className="flex-1 min-w-[140px] block">
                                        <span className="block text-[0.72rem] font-bold text-slate-500 uppercase tracking-wider mb-1">Next Follow-up Date</span>
                                        <input
                                            type="date"
                                            value={followUpForm.nextFollowUpDate}
                                            onChange={e => setFollowUpForm(f => ({ ...f, nextFollowUpDate: e.target.value }))}
                                            className="w-full h-9 px-2.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-700 outline-none focus:ring-2 focus:ring-indigo-400"
                                        />
                                    </label>
                                    <button
                                        className={`${btnPrimary} h-9 px-4 text-xs`}
                                        onClick={handleAddFollowUp}
                                        disabled={followUpSaving}
                                    >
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
                                    <div key={entry.id || i} className="px-3.5 py-2.5 bg-white border border-slate-100 rounded-xl mb-2.5 shadow-2xs">
                                        <div className="text-xs text-slate-700 leading-relaxed font-medium">{entry.note}</div>
                                        <div className="flex justify-between items-center mt-2 text-[0.68rem] text-slate-400 font-semibold border-t border-slate-50 pt-1.5">
                                            <span>{entry.addedByName || 'User'} · {formatISTDate(entry.createdAt)}</span>
                                            {entry.nextFollowUpDate && (
                                                <span className="text-indigo-600 font-bold">Next: {formatISTDate(entry.nextFollowUpDate)}</span>
                                            )}
                                        </div>
                                    </div>
                                ));
                            })()}
                        </Section>
                    </div>

                </div>

                {/* Resume PDF Viewer Modal */}
                {showResumeModal && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
                        <div role="dialog" aria-modal="true" aria-label="Resume" className="bg-white rounded-2xl shadow-2xl border border-slate-100 w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
                            <div className="flex items-center justify-between px-5 py-3 border-b border-slate-100 bg-slate-50">
                                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                                    <FontAwesomeIcon icon={faFileLines} className="text-indigo-600" />
                                    {app.candidate?.name || 'Candidate'} — Resume
                                </h3>
                                <button
                                    aria-label="Close"
                                    onClick={() => setShowResumeModal(false)}
                                    className="w-8 h-8 flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-200 transition-colors"
                                >
                                    <FontAwesomeIcon icon={faXmark} />
                                </button>
                            </div>
                            <div className="p-4 flex-1 overflow-y-auto">
                                <PdfViewer url={resumeViewerUrl} title={`${app.candidate?.name || 'Candidate'} Resume`} height={700} />
                            </div>
                        </div>
                    </div>
                )}

                {/* Selfie Photo Preview Modal */}
                {showSelfieModal && candidatePhoto && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-xs" onClick={() => setShowSelfieModal(false)}>
                        <div role="dialog" aria-modal="true" aria-label="Candidate photo" className="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl border border-slate-100" onClick={e => e.stopPropagation()}>
                            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
                                <div>
                                    <h3 className="text-sm font-bold text-slate-900">Candidate photo</h3>
                                    <p className="text-xs text-slate-400">{app.candidate?.name || app.candidateName || app.email}</p>
                                </div>
                                <button
                                    aria-label="Close"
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
            </div>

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
        </CompanyLayout>
    );
}
