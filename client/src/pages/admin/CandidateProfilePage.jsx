import { formatLabel } from '../../utils/formatLabel';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AdminLayout } from './AdminDashboardPage';
import PdfViewer from '../../components/PdfViewer';
import useAuthedFileUrl from '../../hooks/useAuthedFileUrl';
import InterviewReportModal from '../../components/ats/InterviewReportModal';
import HeadlineScore from '../../components/ats/HeadlineScore';
import LoadError from '../../components/common/LoadError';
import apiClient from '../../api/apiClient';
import { formatISTDate } from '../../utils/dateUtils';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowLeft, faEnvelope, faPhone, faLocationDot, faArrowUpRightFromSquare } from '@fortawesome/free-solid-svg-icons';

const btnBase = 'inline-flex items-center justify-center gap-1.5 font-semibold rounded-xl transition-all cursor-pointer disabled:opacity-60';
const btnSecondary = `${btnBase} h-8 px-3.5 text-xs bg-white border border-slate-200 hover:border-slate-300 text-slate-700`;

const skillTagMatched = 'inline-block px-2 py-0.5 rounded-full text-[0.72rem] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200';

export default function CandidateProfilePage() {
    const { userId } = useParams();
    const navigate = useNavigate();
    const [loaded, setLoaded] = useState({ userId: null, profile: null, error: null });
    const [activeTab, setActiveTab] = useState('applications');
    const [selectedResumeId, setSelectedResumeId] = useState(null);

    useEffect(() => {
        let active = true;
        apiClient.get(`/admin/candidates/${userId}/profile`)
            .then((res) => ({ profile: res.data, error: null }), (err) => ({ profile: null, error: err.response?.data?.error || 'Failed to load profile' }))
            .then((next) => { if (active) setLoaded({ userId, ...next }); });
        return () => { active = false; };
    }, [userId]);

    const loading = loaded.userId !== userId;
    const { profile, error } = loaded;

    const user = profile?.user || null;
    const applications = profile?.applications || [];
    const resumeEntries = buildResumeEntries(user, applications);

    // The first resume until another one is chosen.
    const activeResume = resumeEntries.find((entry) => entry.id === selectedResumeId) || resumeEntries[0] || null;

    // Called unconditionally, before this component's own early returns below —
    // see hooks/useAuthedFileUrl.js (a protected /api/files/... URL 401s on a
    // plain browser-native load; this resolves it to a blob: URL fetched with
    // the app's own auth token instead).
    const { url: resolvedActiveResumeUrl } = useAuthedFileUrl(activeResume?.url || null);

    if (loading) return (
        <AdminLayout>
            <div className="flex items-center justify-center h-60 text-slate-400 text-sm">
                <div className="w-6 h-6 rounded-full border-[2.5px] border-slate-200 border-t-indigo-500 animate-spin mr-2" />
                Loading...
            </div>
        </AdminLayout>
    );
    if (error) return (
        <AdminLayout>
            <LoadError message={error} />
        </AdminLayout>
    );
    if (!profile || !user) return null;

    return (
        <AdminLayout>
            {/* Header */}
            <div className="mb-6">
                <button onClick={() => navigate(-1)} className={`${btnSecondary} mb-4`}>
                    <FontAwesomeIcon icon={faArrowLeft} className="text-[0.65rem]" />
                    Back
                </button>
                <div className="flex items-start justify-between flex-wrap gap-4">
                    <div className="flex items-start gap-4">
                        {user.photoUrl ? (
                            <div className="relative shrink-0">
                                <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-2xl overflow-hidden border-2 border-slate-200 shadow-sm bg-slate-100">
                                    <img
                                        src={user.photoUrl}
                                        alt={user.name || 'Candidate selfie'}
                                        className="w-full h-full object-cover"
                                    />
                                </div>
                                <span className="absolute -bottom-1.5 -right-1 bg-emerald-500 text-white text-[0.6rem] font-bold px-1.5 py-0.5 rounded-full shadow-xs uppercase tracking-tight flex items-center gap-1 border border-white">
                                    Selfie
                                </span>
                            </div>
                        ) : (
                            <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-white font-bold text-xl shadow-sm shrink-0">
                                {(user.name || user.email || '?').charAt(0).toUpperCase()}
                            </div>
                        )}
                        <div>
                            <h1 className="text-[1.6rem] font-black text-slate-900 tracking-tight">{user.name || 'Candidate'}</h1>
                            <div className="flex flex-wrap items-center gap-4 mt-2 text-sm text-slate-500">
                                <span className="flex items-center gap-1.5">
                                    <FontAwesomeIcon icon={faEnvelope} className="text-xs text-slate-400" />
                                    {user.email}
                                </span>
                                {user.phone && (
                                    <span className="flex items-center gap-1.5">
                                        <FontAwesomeIcon icon={faPhone} className="text-xs text-slate-400" />
                                        {user.phone}
                                    </span>
                                )}
                                {user.location && (
                                    <span className="flex items-center gap-1.5">
                                        <FontAwesomeIcon icon={faLocationDot} className="text-xs text-slate-400" />
                                        {user.location}
                                    </span>
                                )}
                            </div>
                            <div className="flex gap-2 mt-3 flex-wrap">
                                {user.linkedIn && (
                                    <a href={normalizeExternalUrl(user.linkedIn)} target="_blank" rel="noreferrer"
                                        className={`${btnSecondary} gap-1`}>
                                        LinkedIn <FontAwesomeIcon icon={faArrowUpRightFromSquare} className="text-[0.6rem]" />
                                    </a>
                                )}
                                {user.github && (
                                    <a href={normalizeExternalUrl(user.github)} target="_blank" rel="noreferrer"
                                        className={`${btnSecondary} gap-1`}>
                                        GitHub <FontAwesomeIcon icon={faArrowUpRightFromSquare} className="text-[0.6rem]" />
                                    </a>
                                )}
                            </div>
                        </div>
                    </div>
                    <div className="text-right">
                        <span className="inline-block bg-indigo-50 border border-indigo-200 text-indigo-700 font-bold text-sm px-4 py-1.5 rounded-full mb-2">
                            {applications.length} Application{applications.length !== 1 ? 's' : ''}
                        </span>
                        <div className="text-[0.72rem] text-slate-400 font-mono">ID: {userId}</div>
                        <div className="text-xs text-slate-400 mt-1">Joined: {formatISTDate(user.createdAt)}</div>
                    </div>
                </div>
            </div>

            {/* Stats */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 mb-6">
                <StatBox label="Total Applications" value={applications.length} colorCls="text-indigo-600" />
                <StatBox label="Shortlisted" value={applications.filter(a => a.status === 'shortlisted' || a.status === 'hired').length} colorCls="text-emerald-600" />
                <StatBox label="Rejected" value={applications.filter(a => a.status === 'rejected').length} colorCls="text-red-500" />
                <StatBox label="In Progress" value={applications.filter(a => !['shortlisted', 'hired', 'rejected'].includes(a.status)).length} colorCls="text-amber-500" />
            </div>

            {/* Tabs */}
            <div className="flex gap-1 mb-5 border-b border-slate-100">
                {['applications', 'resumes'].map((tab) => (
                    <button
                        key={tab}
                        onClick={() => setActiveTab(tab)}
                        className={`px-5 py-2.5 text-sm font-semibold border-b-2 -mb-px transition-all capitalize ${activeTab === tab ? 'text-indigo-600 border-indigo-500' : 'text-slate-500 border-transparent hover:text-slate-700'}`}
                    >
                        {tab}
                    </button>
                ))}
            </div>

            {/* Applications Tab */}
            {activeTab === 'applications' && (
                <div>
                    {applications.length === 0 ? (
                        <div className="text-center py-12 text-slate-400 text-sm">No applications found</div>
                    ) : applications.map((application) => (
                        <ApplicationCard
                            key={application.id}
                            app={application}
                            onView={() => navigate(`/admin/candidate/${application.id}`)}
                        />
                    ))}
                </div>
            )}

            {/* Resumes Tab */}
            {activeTab === 'resumes' && (
                <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                    <div className="text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider mb-4">Candidate Resumes</div>
                    {resumeEntries.length === 0 ? (
                        <div className="text-sm text-slate-400 py-4">No resumes available for this candidate</div>
                    ) : (
                        <div className="grid grid-cols-[280px_1fr] gap-4 items-start">
                            <div className="space-y-2">
                                {resumeEntries.map((entry) => (
                                    <button
                                        key={entry.id}
                                        type="button"
                                        onClick={() => setSelectedResumeId(entry.id)}
                                        className={`w-full text-left p-3.5 rounded-xl border transition-all ${activeResume?.id === entry.id ? 'border-indigo-300 bg-indigo-50' : 'border-slate-200 bg-slate-50 hover:border-slate-300'}`}
                                    >
                                        <div className="font-semibold text-sm text-slate-900">{entry.title}</div>
                                        <div className="text-xs text-slate-500 mt-1">{entry.subtitle}</div>
                                        <div className="text-xs text-slate-400 mt-1">{entry.fileName || 'Resume'}</div>
                                    </button>
                                ))}
                            </div>
                            <div className="min-h-[540px]">
                                {activeResume ? (
                                    <>
                                        <div className="flex items-center justify-between mb-3">
                                            <div>
                                                <div className="font-bold text-slate-900 text-sm">{activeResume.title}</div>
                                                <div className="text-xs text-slate-500 mt-0.5">{activeResume.subtitle}</div>
                                            </div>
                                            <a href={resolvedActiveResumeUrl || activeResume.url} target="_blank" rel="noreferrer" className={btnSecondary}>Open</a>
                                        </div>
                                        <PdfViewer url={activeResume.url} title={activeResume.title} height={820} />
                                    </>
                                ) : (
                                    <div className="text-sm text-slate-400">Select a resume to preview it.</div>
                                )}
                            </div>
                        </div>
                    )}
                </div>
            )}
        </AdminLayout>
    );
}

// On-demand version of useAuthedFileUrl for a list of cards, where pre-fetching
// every visible resume on render (one hook instance per card) would mean N blob
// fetches for N cards the user never opens. Only fetches when actually clicked.
// Same reasoning as the hook: a plain browser-native <a href> load of a
// protected /api/files/... URL 401s with nothing to show, because it never
// carries the Bearer header apiClient's interceptor attaches.
async function openAuthedResumeUrl(url) {
    if (!url) return;
    if (!/^\/(api\/)?files\//.test(url)) {
        window.open(url, '_blank', 'noopener,noreferrer');
        return;
    }
    try {
        const path = url.replace(/^\/api(?=\/)/, '');
        const res = await apiClient.get(path, { responseType: 'blob' });
        const blobUrl = URL.createObjectURL(res.data);
        window.open(blobUrl, '_blank', 'noopener,noreferrer');
        // Revoked after a delay rather than immediately — the new tab needs to
        // finish loading the blob before the URL is invalidated.
        setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
    } catch (err) {
        window.alert(err.response?.status === 404 ? 'This file could not be found.' : err.response?.data?.error || 'Could not open this file.');
    }
}

function ApplicationCard({ app, onView }) {
    const [showReports, setShowReports] = useState(false);
    const matchedSkills = asArray(parseStoredJSON(app.matchedSkills, []));
    const answers = asArray(parseStoredJSON(app.questionnaireAnswers, []));
    const interviewData = app.interviewAssignment?.interview;
    const hasReports = interviewData && (interviewData.aiReport || interviewData.chatTranscript !== '[]' || interviewData.videoRounds !== '[]');
    const canViewReport = Boolean(app.interviewAssignment?.canAccessAiReport);

    return (
        <div className="bg-white border border-slate-100 rounded-2xl px-5 py-4 mb-3 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
            <div className="flex items-start justify-between mb-3">
                <div>
                    <div className="font-bold text-slate-900">{app.job?.title || '-'}</div>
                    <div className="flex items-center gap-2 mt-1">
                        {app.job?.id && <span className="font-mono text-[0.7rem] bg-slate-100 px-1.5 py-0.5 rounded text-slate-500">#{app.job.id.slice(-6).toUpperCase()}</span>}
                        {app.job?.department && <span className="text-xs text-slate-400">{app.job.department}</span>}
                    </div>
                    <div className="text-xs text-slate-400 mt-1">Applied {formatISTDate(app.createdAt)}</div>
                </div>
                <div className="flex items-center gap-2 flex-wrap justify-end">
                    {/* The detailed score and its band, not the banded atsScore. */}
                    <HeadlineScore source={app.atsBreakdown} legacyScore={app.atsScore} />
                    <StatusBadge status={app.status} />
                    {hasReports && canViewReport && (
                        <button
                            className={`${btnBase} h-7 px-3 text-xs bg-gradient-to-r from-indigo-600 to-violet-600 text-white`}
                            onClick={() => setShowReports(true)}
                        >
                            View Reports
                        </button>
                    )}
                    <button className={`${btnBase} h-7 px-3 text-xs bg-white border border-slate-200 hover:border-slate-300 text-slate-700`} onClick={onView}>
                        View Details
                    </button>
                </div>
            </div>

            <div className={`flex flex-wrap gap-4 py-2.5 border-t border-slate-50 ${answers.length > 0 ? 'border-b' : ''} text-xs text-slate-500`}>
                {app.totalExperience != null && <span><strong className="text-slate-700">{app.totalExperience} yrs</strong> exp</span>}
                {app.currentCompany && <span>At <strong className="text-slate-700">{app.currentCompany}</strong></span>}
                {app.noticePeriod && <span>Notice: <strong className="text-slate-700">{app.noticePeriod}</strong></span>}
                {app.expectedCTC && <span>Expected CTC: <strong className="text-slate-700">{app.expectedCTC} LPA</strong></span>}
                {(app.resumeViewerUrl || app.resumeUrl) && (
                    <button
                        type="button"
                        onClick={() => openAuthedResumeUrl(app.resumeViewerUrl || app.resumeUrl)}
                        className="text-indigo-600 font-semibold hover:text-indigo-500"
                    >Resume</button>
                )}
            </div>

            {matchedSkills.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mt-3">
                    {matchedSkills.slice(0, 6).map((skill, i) => <span key={i} className={skillTagMatched}>{skill}</span>)}
                </div>
            )}

            {answers.length > 0 && (
                <div className="mt-3 px-3.5 py-3 bg-slate-50 rounded-xl">
                    <div className="text-[0.7rem] font-bold text-slate-500 uppercase tracking-wider mb-2">Questionnaire Answers</div>
                    {answers.map((answer, i) => (
                        <div key={i} className="mb-2">
                            <div className="text-xs font-semibold text-slate-500">Q: {answer.question}</div>
                            <div className="text-sm text-slate-800 mt-0.5">A: {answer.answer}</div>
                        </div>
                    ))}
                </div>
            )}

            {showReports && (
                <div className="fixed inset-0 z-[99999]">
                    <InterviewReportModal assignment={app.interviewAssignment} onClose={() => setShowReports(false)} />
                </div>
            )}
        </div>
    );
}

function StatBox({ label, value, colorCls }) {
    return (
        <div className="bg-white border border-slate-100 rounded-2xl px-5 py-4 text-center shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
            <div className={`text-2xl font-black ${colorCls}`}>{value}</div>
            <div className="text-xs text-slate-500 mt-1">{label}</div>
        </div>
    );
}

function StatusBadge({ status }) {
    const map = {
        active: 'bg-blue-50 border-blue-200 text-blue-700',
        shortlisted: 'bg-indigo-50 border-indigo-200 text-indigo-700',
        hired: 'bg-emerald-50 border-emerald-200 text-emerald-700',
        rejected: 'bg-red-50 border-red-200 text-red-700',
        on_hold: 'bg-amber-50 border-amber-200 text-amber-700',
    };
    return (
        <span className={`inline-block text-[0.7rem] font-bold px-2.5 py-0.5 rounded-full border capitalize ${map[status] || 'bg-slate-100 border-slate-200 text-slate-600'}`}>
            {formatLabel(status)}
        </span>
    );
}

function normalizeExternalUrl(value) {
    if (!value) return '';
    if (/^https?:\/\//i.test(value)) return value;
    return `https://${value}`;
}

function parseStoredJSON(value, fallback) {
    if (value == null || value === '') return fallback;
    let parsed = value;
    for (let i = 0; i < 3; i += 1) {
        if (typeof parsed !== 'string') return parsed;
        try { parsed = JSON.parse(parsed); } catch { return fallback; }
    }
    return parsed;
}

function asArray(value) { return Array.isArray(value) ? value : []; }

function buildResumeEntries(user, applications) {
    const entries = [];
    const seenUrls = new Set();
    if (user?.resumeUrl) {
        entries.push({
            id: 'profile',
            title: 'Profile Resume',
            subtitle: 'Default resume saved on candidate profile',
            fileName: user.resumeFileName || 'Profile resume',
            url: user.resumeViewerUrl || user.resumeUrl
        });
        seenUrls.add(user.resumeUrl);
    }
    (applications || [])
        .filter((application) => application.resumeUrl && !seenUrls.has(application.resumeUrl))
        .forEach((application) => {
            entries.push({
                id: `application-${application.id}`,
                title: application.job?.title || 'Application Resume',
                subtitle: `Applied on ${formatISTDate(application.createdAt)}${application.job?.id ? ` | #${application.job.id.slice(-6).toUpperCase()}` : ''}`,
                fileName: application.resumeFileName || 'Application resume',
                url: application.resumeViewerUrl || application.resumeUrl
            });
            seenUrls.add(application.resumeUrl);
        });
    return entries;
}
