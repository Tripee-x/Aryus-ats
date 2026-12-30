import { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { AdminLayout } from './AdminDashboardPage';
import { usePermissions } from '../../hooks/usePermissions';
import PipelineStatusTag from '../../components/ats/PipelineStatusTag';
import LoadError from '../../components/common/LoadError';
import apiClient from '../../api/apiClient';
import JobActionModal from '../../components/JobActionModal';
import { Briefcase } from 'lucide-react';
import { PageHeader } from '../../components/common/PageHeader';
import { formatISTDate } from '../../utils/dateUtils';
import { readStoredUser } from '../../utils/storedUser';
import { isClientPoolJob } from '../../utils/jobRecommendations';
import useJobPublishAck from '../../hooks/useJobPublishAck';
import PaginationBar from '../../components/common/PaginationBar';
import ScrollToTopButton from '../../components/common/ScrollToTopButton';

/* ── SVG icon helpers ── */
const Icons = {
    briefcase: (
        <svg width="22" height="22" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8">
            <rect x="2" y="7" width="20" height="14" rx="3" />
            <path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2" />
            <path d="M2 13h20" />
        </svg>
    ),
    rocket: (
        <svg width="20" height="20" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8">
            <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z" />
            <path d="M12 15l-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z" />
            <path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" />
        </svg>
    ),
    pencil: (
        <svg width="18" height="18" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
            <path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
        </svg>
    ),
    archive: (
        <svg width="22" height="22" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8">
            <path d="M21 8v13H3V8M1 3h22v5H1zM10 12h4" />
        </svg>
    ),
    search: (
        <svg width="18" height="18" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
            <circle cx="11" cy="11" r="8" /><path d="m21 21-4.35-4.35" />
        </svg>
    ),
    plus: (
        <svg width="18" height="18" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
            <path d="M12 5v14M5 12h14" />
        </svg>
    ),
    users: (
        <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8">
            <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" />
            <path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
    ),
    link: (
        <svg width="15" height="15" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
            <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
            <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
        </svg>
    ),
    copy: (
        <svg width="15" height="15" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
            <rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
    ),
    publish: (
        <svg width="15" height="15" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
            <path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7z" />
        </svg>
    ),
    xCircle: (
        <svg width="15" height="15" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="10" /><path d="m15 9-6 6M9 9l6 6" />
        </svg>
    ),
    trash: (
        <svg width="15" height="15" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
            <path d="M3 6h18M9 6V4h6v2m-9 0 1 15h10l1-15M10 10v7m4-7v7" />
        </svg>
    ),
    building: (
        <svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8">
            <path d="M3 21h18M9 8h1M9 12h1M9 16h1M14 8h1M14 12h1M14 16h1M5 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16" />
        </svg>
    ),
    mapPin: (
        <svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8">
            <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" /><circle cx="12" cy="10" r="3" />
        </svg>
    ),
    calendar: (
        <svg width="13" height="13" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8">
            <rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" />
        </svg>
    ),
    inbox: (
        <svg width="48" height="48" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.2">
            <path d="M22 12h-6l-2 3h-4l-2-3H2" /><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
        </svg>
    ),
};

/* ── Skeleton loader ── */
function JobCardSkeleton() {
    return (
        <div className="relative bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="h-1 w-full bg-slate-200 animate-pulse" />
            <div className="p-5">
                <div className="h-4 w-[65%] bg-slate-200 rounded-lg animate-pulse" />
                <div className="h-3 w-[45%] bg-slate-200 rounded-lg animate-pulse mt-2.5" />
                <div className="h-14 w-full bg-slate-100 rounded-xl animate-pulse mt-4" />
                <div className="h-8 w-[40%] bg-slate-200 rounded-full animate-pulse mt-4" />
            </div>
        </div>
    );
}

/* ── Toast component ── */
function Toast({ message, type, onClose }) {
    useEffect(() => {
        const t = setTimeout(onClose, 3000);
        return () => clearTimeout(t);
    }, [onClose]);

    const typeClasses = {
        success: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
        error:   'bg-red-50 text-red-700 border border-red-200',
        info:    'bg-blue-50 text-blue-700 border border-blue-200',
    };

    return (
        <div className={`flex items-center gap-2.5 px-4 py-3 rounded-xl text-sm font-semibold shadow-lg ${typeClasses[type] || typeClasses.info}`}>
            <span className="flex-1">{message}</span>
            <button onClick={onClose} className="ml-auto opacity-50 hover:opacity-100 text-lg leading-none transition-opacity">×</button>
        </div>
    );
}

/* ── View toggle icons ── */
const GridViewIcon = () => (
    <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
        <rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/>
        <rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>
    </svg>
);
const ListViewIcon = () => (
    <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
        <rect x="3" y="4" width="18" height="3" rx="1"/><rect x="3" y="10.5" width="18" height="3" rx="1"/><rect x="3" y="17" width="18" height="3" rx="1"/>
    </svg>
);

const STATUS_META = {
    published: { label: 'Published', bg: '#ecfdf5', color: '#047857', border: '#6ee7b7', dot: '#10b981' },
    draft:     { label: 'Draft',     bg: '#fffbeb', color: '#b45309', border: '#fde68a', dot: '#f59e0b' },
    closed:    { label: 'Closed',    bg: '#f9fafb', color: '#6b7280', border: '#e5e7eb', dot: '#9ca3af' },
};

/* ── Action icon button ── */
function ActionIcon({ className = '', title, onClick, children }) {
    return (
        <button
            title={title}
            onClick={onClick}
            className={`inline-flex items-center justify-center w-[30px] h-[30px] border border-slate-200 rounded-lg bg-white text-slate-500 cursor-pointer transition-all hover:-translate-y-px hover:shadow-sm text-sm ${className}`}
        >
            {children}
        </button>
    );
}

/* ── Table row ── */
function JobRow({ job, isAuthorized, canReadRubric, isAdmin, canViewApplicants, copiedId, onCopyLink, onDuplicate, onStatusChange, onDelete, onNavigate }) {
    const meta = STATUS_META[job.status] || STATUS_META.draft;
    const appCount = job._count?.applications || 0;

    return (
        <tr
            className="border-b border-slate-100 cursor-pointer hover:bg-slate-50 transition-colors"
            onClick={() => onNavigate(`/admin/applicants?jobId=${job.id}`)}
        >
            <td className="px-4 py-3.5 align-middle max-w-[280px]">
                <div className="font-semibold text-slate-900 text-[0.9rem] overflow-hidden text-ellipsis whitespace-nowrap max-w-[260px]">{job.title}</div>
                {isClientPoolJob(job) && <button className="text-xs font-semibold text-indigo-600 mt-1" onClick={event => { event.stopPropagation(); onNavigate(`/admin/jobs/${job.id}/recommendations`); }}>View pool recommendations →</button>}
                <div className="text-xs text-slate-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
                    {job.company?.name && (
                        <span className="inline-flex items-center gap-1 font-bold text-indigo-700 bg-indigo-50 border border-indigo-100 px-1.5 py-0.5 rounded text-[0.68rem]">
                            {Icons.building}{job.company.name}
                        </span>
                    )}
                    {job.department && <span>{job.department}</span>}
                    {job.department && job.location && <span className="text-slate-300">·</span>}
                    {job.location && <span>{job.location}</span>}
                </div>
            </td>
            <td className="px-4 py-3.5 align-middle">
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-indigo-50 text-indigo-500 text-[0.7rem] font-bold capitalize">
                    {(job.jobType || '').replace('_', ' ')}
                </span>
            </td>
            <td className="px-4 py-3.5 align-middle">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 10px', borderRadius: 20, background: meta.bg, color: meta.color, border: `1px solid ${meta.border}`, fontSize: '0.75rem', fontWeight: 700 }}>
                    <span style={{ width: 6, height: 6, borderRadius: '50%', background: meta.dot, flexShrink: 0 }} />
                    {meta.label}
                </span>
            </td>
            {canViewApplicants && (
                <td className="px-4 py-3.5 align-middle text-center">
                    <div className="font-bold text-base text-slate-900">{appCount}</div>
                    <div className="text-[0.68rem] text-slate-400 mt-px">applicants</div>
                </td>
            )}
            <td className="px-4 py-3.5 align-middle text-[0.78rem] text-slate-500">
                {formatISTDate(job.createdAt)}
            </td>
            <td className="px-4 py-3.5 align-middle" onClick={e => e.stopPropagation()}>
                <div className="flex gap-1.5 justify-end">
                    {isClientPoolJob(job) && <button
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-100 text-violet-700 border border-violet-200 text-xs font-bold hover:bg-violet-200 transition-colors"
                        onClick={event => { event.stopPropagation(); onNavigate(`/admin/jobs/${job.id}/recommendations`); }}
                    >Recommendations</button>}
                    {canViewApplicants && (
                        <button
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-50 text-indigo-500 border border-indigo-100 text-xs font-semibold hover:bg-indigo-100 transition-colors"
                            onClick={e => { e.stopPropagation(); onNavigate(`/admin/applicants?jobId=${job.id}`); }}
                        >
                            {Icons.users} <span>Applicants</span>
                        </button>
                    )}
                    {canReadRubric && (
                        <button
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                                job.rubricState === 'live'
                                    ? 'bg-teal-50 text-teal-600 border-teal-100 hover:bg-teal-100'
                                    : 'bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100'
                            }`}
                            onClick={e => { e.stopPropagation(); onNavigate(`/admin/jobs/${job.id}/rubric`); }}
                            title={job.rubricState === 'live'
                                ? 'Candidates are being scored against this rubric'
                                : 'No candidate is scored until this rubric is finalised'}
                        >
                            {job.rubricState === 'live' ? 'Rubric' : job.rubricState === 'draft' ? 'Rubric · draft' : 'Set up rubric'}
                        </button>
                    )}
                    <ActionIcon
                        title="Copy link"
                        className={copiedId === job.id ? 'bg-emerald-50 border-emerald-200 text-emerald-500' : ''}
                        onClick={e => onCopyLink(e, job.id)}
                    >
                        {copiedId === job.id ? '✓' : Icons.link}
                    </ActionIcon>
                    {isAuthorized && (
                        <>
                            {(job.status !== 'published' || isAdmin) && (
                                <ActionIcon title="Edit" onClick={e => { e.stopPropagation(); onNavigate(`/admin/jobs/${job.id}/edit`); }}>
                                    {Icons.pencil}
                                </ActionIcon>
                            )}
                            <ActionIcon title="Duplicate" onClick={e => onDuplicate(e, job)}>
                                {Icons.copy}
                            </ActionIcon>
                            {job.status === 'draft' && (
                                <ActionIcon title="Publish" className="hover:bg-emerald-50 hover:border-emerald-200 hover:text-emerald-600" onClick={e => onStatusChange(e, job, 'published')}>
                                    {Icons.publish}
                                </ActionIcon>
                            )}
                            {job.status === 'published' && (
                                <ActionIcon title="Close" className="hover:bg-red-50 hover:border-red-200 hover:text-red-500" onClick={e => onStatusChange(e, job, 'closed')}>
                                    {Icons.xCircle}
                                </ActionIcon>
                            )}
                            <ActionIcon title="Delete" className="hover:bg-red-50 hover:border-red-200 hover:text-red-500" onClick={e => onDelete(e, job)}>
                                {Icons.trash}
                            </ActionIcon>
                        </>
                    )}
                </div>
            </td>
        </tr>
    );
}

/* ────────────────────────────── Main Page ────────────────────────────────── */
export default function JobsListPage() {
    const [allJobs, setAllJobs] = useState([]);
    const [jobs, setJobs] = useState([]);
    const [companies, setCompanies] = useState([]);
    const [adminUser, setAdminUser] = useState(null);
    const [loading, setLoading] = useState(true);
    const [filters, setFilters] = useState({ status: '', search: '', companyId: '' });
    const [toasts, setToasts] = useState([]);
    const [copiedId, setCopiedId] = useState(null);
    const [view, setView] = useState('grid');
    const [currentPage, setCurrentPage] = useState(1);
    const [pageSize, setPageSize] = useState(15);
    const [pendingAction, setPendingAction] = useState(null);
    const [actionBusy, setActionBusy] = useState(false);
    const [loadError, setLoadError] = useState('');
    const { ackJdWarnings, setAckJdWarnings, resetAck, patchJobStatus } = useJobPublishAck();
    const navigate = useNavigate();

    const pushToast = useCallback((message, type = 'info') => {
        const id = Date.now();
        setToasts(t => [...t, { id, message, type }]);
    }, []);

    const removeToast = useCallback((id) => {
        setToasts(t => t.filter(x => x.id !== id));
    }, []);

    useEffect(() => {
        apiClient.get('/user').then(res => setAdminUser(res.data)).catch(console.error);
        apiClient.get('/companies').then(res => setCompanies(res.data || [])).catch(console.error);
    }, []);

    const fetchJobs = useCallback(() => {
        setLoading(true);
        const params = {};
        if (filters.search) params.search = filters.search;
        if (filters.companyId) params.companyId = filters.companyId;
        apiClient.get('/jobs', { params })
            .then(res => {
                const data = res.data || [];
                setAllJobs(data);
                let filteredData = data;
                if (filters.companyId) {
                    filteredData = filteredData.filter(j => j.companyId === filters.companyId || j.company?.id === filters.companyId);
                }
                if (filters.status) {
                    filteredData = filteredData.filter(j => j.status === filters.status);
                }
                setJobs(filteredData);
                setCurrentPage((page) => Math.min(page, Math.max(1, Math.ceil(filteredData.length / pageSize))));
            })
            .then(() => setLoadError(''))
            .catch(err => setLoadError(err.response?.data?.error || 'The jobs could not be loaded.'))
            .finally(() => setLoading(false));
    }, [filters.search, filters.companyId, filters.status]);

    useEffect(() => {
        let res = allJobs;
        if (filters.companyId) {
            res = res.filter(j => j.companyId === filters.companyId || j.company?.id === filters.companyId);
        }
        if (filters.status) {
            res = res.filter(j => j.status === filters.status);
        }
        setJobs(res);
        setCurrentPage(1);
    }, [filters.status, filters.companyId, allJobs]);

    useEffect(() => { fetchJobs(); }, [filters.search, filters.companyId]); // eslint-disable-line

    const handleDuplicate = (e, job) => {
        e.stopPropagation();
        setPendingAction({
            type: 'duplicate',
            job,
            title: 'Duplicate this job?',
            description: 'A new draft copy will be created with the same role configuration.',
            confirmLabel: 'Duplicate',
            pendingLabel: 'Duplicating...'
        });
    };

    const handleStatusChange = (e, job, status) => {
        e.stopPropagation();
        const publishing = status === 'published';
        resetAck();
        setPendingAction({
            type: 'status',
            job,
            status,
            tone: publishing ? 'success' : 'danger',
            title: publishing ? 'Publish this job?' : 'Close this job?',
            description: publishing
                ? 'Candidates will be able to discover and apply to this role.'
                : 'The role will no longer accept new candidate applications.',
            confirmLabel: publishing ? 'Publish Job' : 'Close Job',
            pendingLabel: publishing ? 'Publishing...' : 'Closing...',
            jdWarnings: []
        });
    };

    const handleDelete = (e, job) => {
        e.stopPropagation();
        setPendingAction({
            type: 'delete',
            job,
            tone: 'danger',
            title: 'Delete this job?',
            description: 'This permanently removes the role. Jobs with applicants cannot be deleted and should be closed instead.',
            confirmLabel: 'Delete Job',
            pendingLabel: 'Deleting...'
        });
    };

    const confirmAction = async () => {
        if (!pendingAction) return;
        setActionBusy(true);
        try {
            if (pendingAction.type === 'duplicate') {
                await apiClient.post(`/jobs/${pendingAction.job.id}/duplicate`);
                pushToast('Job duplicated successfully', 'success');
            } else if (pendingAction.type === 'status') {
                const result = await patchJobStatus(apiClient, pendingAction.job.id, pendingAction.status);
                if (!result.ok) {
                    // Keep the modal open with the findings shown instead of closing on error —
                    // the recruiter checks the acknowledgment box and confirms again.
                    setPendingAction((prev) => (prev ? { ...prev, jdWarnings: result.jdWarnings } : prev));
                    pushToast('This job description was flagged. Review the findings to publish.', 'error');
                    return;
                }
                pushToast(`Job ${pendingAction.status === 'published' ? 'published' : 'closed'} successfully`, 'success');
            } else if (pendingAction.type === 'delete') {
                await apiClient.delete(`/jobs/${pendingAction.job.id}`);
                pushToast('Job deleted successfully', 'success');
            }
            setPendingAction(null);
            fetchJobs();
        } catch (err) {
            pushToast(err.response?.data?.error || 'Job action failed', 'error');
        } finally {
            setActionBusy(false);
        }
    };

    const handleCopyLink = (e, id) => {
        e.stopPropagation();
        const url = `${window.location.origin}/jobs/${id}`;
        navigator.clipboard.writeText(url);
        setCopiedId(id);
        pushToast('Job link copied to clipboard', 'success');
        setTimeout(() => setCopiedId(null), 2000);
    };

    const { hasPermission, isModuleHidden, isAdmin: isSuperAdmin } = usePermissions();
    // The server and the job form refuse these roles whatever their module permission says.
    const canEditJobs = (isSuperAdmin || hasPermission('jobs', 'edit')) && !['recruiter', 'employee', 'company_onboarder'].includes(readStoredUser().role);
    const canViewApplicants = isSuperAdmin || hasPermission('applicants', 'view');
    const isCompanyUser = ['company_hr', 'company_admin', 'spoc'].includes(adminUser?.role);
    const canPostJob = canEditJobs || ['company_hr', 'company_admin'].includes(adminUser?.role);
    const isAuthorized = canEditJobs || isCompanyUser;
    // A recruiter reads the rubric (read-only on that screen) without
    // being able to edit the job itself.
    const canReadRubric = isAuthorized || adminUser?.role === 'recruiter';
    const isAdmin = isSuperAdmin;

    const handlePageSizeChange = (newSize) => {
        setPageSize(newSize);
        setCurrentPage(1);
    };

    const pageJobs = jobs.slice((currentPage - 1) * pageSize, currentPage * pageSize);
    const emptySlots = Math.max(0, pageSize - pageJobs.length);

    const scopedJobs = useMemo(() => {
        if (!filters.companyId) return allJobs;
        return allJobs.filter(j => j.companyId === filters.companyId || j.company?.id === filters.companyId);
    }, [allJobs, filters.companyId]);

    const activeCount = useMemo(() => scopedJobs.filter(j => j.status === 'published').length, [scopedJobs]);
    const draftCount  = useMemo(() => scopedJobs.filter(j => j.status === 'draft').length, [scopedJobs]);
    const closedCount = useMemo(() => scopedJobs.filter(j => j.status === 'closed').length, [scopedJobs]);

    const statCards = useMemo(() => [
        { label: 'Total Openings', count: scopedJobs.length, icon: Icons.briefcase, iconBg: 'linear-gradient(135deg, #6366f1, #818cf8)' },
        { label: 'Published',      count: activeCount,       icon: Icons.rocket,    iconBg: 'linear-gradient(135deg, #10b981, #34d399)' },
        { label: 'Drafts',         count: draftCount,        icon: Icons.pencil,    iconBg: 'linear-gradient(135deg, #f59e0b, #fbbf24)' },
        { label: 'Closed',         count: closedCount,       icon: Icons.archive,   iconBg: 'linear-gradient(135deg, #ef4444, #f87171)' },
    ], [scopedJobs.length, activeCount, draftCount, closedCount]);

    const statusFilterTabs = useMemo(() => [
        { value: '', label: 'All', count: scopedJobs.length },
        { value: 'published', label: 'Published', count: activeCount },
        { value: 'draft', label: 'Drafts', count: draftCount },
        { value: 'closed', label: 'Closed', count: closedCount },
    ], [scopedJobs.length, activeCount, draftCount, closedCount]);

    const getAccentGradient = (status) => {
        switch (status) {
            case 'published': return 'linear-gradient(135deg, #10b981, #34d399)';
            case 'draft': return 'linear-gradient(135deg, #f59e0b, #fbbf24)';
            case 'closed': return 'linear-gradient(135deg, #ef4444, #f87171)';
            default: return 'linear-gradient(135deg, #6366f1, #818cf8)';
        }
    };

    return (
        <AdminLayout>
            {/* ── Toast container ── */}
            <div className="fixed top-20 right-6 flex flex-col gap-2.5 z-[9999] max-w-[380px] w-full">
                {toasts.map(t => (
                    <Toast key={t.id} message={t.message} type={t.type} onClose={() => removeToast(t.id)} />
                ))}
            </div>

            {/* ── Standard Page Header ── */}
            <PageHeader
                icon={Briefcase}
                eyebrow="Recruitment Pipeline"
                title="Jobs Management"
                subtitle="Create, manage and track all job postings across your organization."
                actions={canPostJob && (
                    <div className="flex flex-wrap justify-end gap-2">
                        {!isCompanyUser && !isModuleHidden('client_pool') && (
                            <button
                                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-violet-50 border border-violet-200 text-violet-700 text-sm font-bold hover:bg-violet-100 transition-colors"
                                onClick={() => navigate('/admin/jobs/new?company=client-pool')}
                            >
                                {Icons.plus}
                                <span>Create job from the client pool</span>
                            </button>
                        )}
                        <button
                            className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-indigo-500 text-white text-sm font-bold cursor-pointer whitespace-nowrap shadow-lg shadow-indigo-200 hover:-translate-y-0.5 hover:shadow-xl hover:shadow-indigo-300 transition-all active:translate-y-0"
                            onClick={() => navigate(isCompanyUser ? '/admin/company-jobs/new' : '/admin/jobs/new')}
                        >
                            {Icons.plus}
                            <span>Create Job</span>
                        </button>
                    </div>
                )}
            />

            {/* ── Stats Row ── */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
                {statCards.map((stat, i) => (
                    <div key={i} className="flex items-center gap-4 p-5 bg-white border border-slate-100 rounded-2xl shadow-sm hover:-translate-y-0.5 transition-transform">
                        <div className="w-12 h-12 rounded-xl flex items-center justify-center text-white flex-shrink-0 shadow-md" style={{ background: stat.iconBg }}>
                            {stat.icon}
                        </div>
                        <div className="min-w-0">
                            <div className="text-[1.65rem] font-extrabold text-slate-900 tracking-tight leading-none">
                                {loading || loadError ? '–' : stat.count}
                            </div>
                            <div className="text-[0.72rem] font-semibold text-slate-400 uppercase tracking-wide mt-1">{stat.label}</div>
                        </div>
                    </div>
                ))}
            </div>

            {/* ── Filter / Search Bar ── */}
            <div className="flex items-center gap-3.5 px-3.5 py-2.5 bg-white border border-slate-200 rounded-2xl shadow-sm mb-6 flex-wrap">
                {/* Status tabs */}
                <div className="flex gap-1 flex-wrap">
                    {statusFilterTabs.map(tab => (
                        <button
                            key={tab.value}
                            onClick={() => { setCurrentPage(1); setFilters(f => ({ ...f, status: tab.value })); }}
                            className={`inline-flex items-center gap-1.5 px-4 py-2 border rounded-xl text-sm font-semibold cursor-pointer transition-all whitespace-nowrap ${
                                filters.status === tab.value
                                    ? 'bg-white text-indigo-500 border-indigo-200 shadow-sm'
                                    : 'bg-transparent text-slate-500 border-transparent hover:bg-indigo-50 hover:text-indigo-600'
                            }`}
                        >
                            {tab.label}
                            {!loading && (
                                <span className={`inline-flex items-center justify-center min-w-[22px] h-5 px-1.5 rounded-full text-[0.7rem] font-bold ${
                                    filters.status === tab.value
                                        ? 'bg-indigo-500 text-white'
                                        : 'bg-indigo-50 text-indigo-500'
                                 }`}>
                                    {tab.count}
                                </span>
                            )}
                        </button>
                    ))}
                </div>

                {/* Company filter dropdown (for Admin / Staff users) */}
                {!isCompanyUser && companies.length > 0 && (
                    <div className="relative min-w-[200px] flex-shrink-0">
                        <div className="relative flex items-center">
                            <span className="absolute left-3.5 text-indigo-500 pointer-events-none flex">
                                {Icons.building}
                            </span>
                            <select
                                aria-label="Company" value={filters.companyId}
                                onChange={e => {
                                    setCurrentPage(1);
                                    setFilters(f => ({ ...f, companyId: e.target.value }));
                                }}
                                className="w-full py-2 pr-8 pl-9.5 border border-slate-200 rounded-xl text-sm font-semibold text-slate-700 bg-white outline-none transition-all focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 cursor-pointer appearance-none shadow-2xs"
                            >
                                <option value="">All Companies ({companies.length})</option>
                                {companies.map(c => (
                                    <option key={c.id} value={c.id}>
                                        {c.name}
                                    </option>
                                ))}
                            </select>
                            <span className="absolute right-3 text-slate-400 pointer-events-none text-[0.65rem]">▼</span>
                        </div>
                    </div>
                )}

                {/* Search */}
                <div className="flex-1 relative min-w-[200px]">
                    <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none flex">
                        {Icons.search}
                    </span>
                    <input
                        className="w-full py-2 pr-9 pl-10 border border-slate-200 rounded-xl text-sm text-slate-700 outline-none transition-all focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 placeholder:text-slate-400"
                        placeholder="Search by title, keyword…"
                        value={filters.search}
                        onChange={e => { setCurrentPage(1); setFilters(f => ({ ...f, search: e.target.value })); }}
                        onKeyDown={e => e.key === 'Enter' && fetchJobs()}
                    />
                    {filters.search && (
                        <button
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-slate-200 text-slate-500 flex items-center justify-center text-sm hover:bg-slate-300 transition-colors"
                            onClick={() => { setCurrentPage(1); setFilters(f => ({ ...f, search: '' })); fetchJobs(); }}
                        >×</button>
                    )}
                </div>

                {/* View toggle */}
                <div className="flex gap-0.5 bg-slate-100 border border-slate-200 rounded-lg p-0.5 flex-shrink-0">
                    <button
                        onClick={() => setView('grid')}
                        title="Table view"
                        className={`flex items-center justify-center w-8 h-8 rounded-lg border-none cursor-pointer transition-all ${
                            view === 'grid' ? 'bg-white text-indigo-500 shadow-sm' : 'bg-transparent text-slate-400 hover:bg-white hover:text-slate-700'
                        }`}
                    >
                        <GridViewIcon />
                    </button>
                    <button
                        onClick={() => setView('card')}
                        title="Card view"
                        className={`flex items-center justify-center w-8 h-8 rounded-lg border-none cursor-pointer transition-all ${
                            view === 'card' ? 'bg-white text-indigo-500 shadow-sm' : 'bg-transparent text-slate-400 hover:bg-white hover:text-slate-700'
                        }`}
                    >
                        <ListViewIcon />
                    </button>
                </div>
            </div>

            {/* ── Top Pagination Bar (below filters) ── */}
            {!loading && jobs.length > 0 && (
                <div className="mb-4">
                    <PaginationBar
                        page={currentPage}
                        pageSize={pageSize}
                        totalItems={jobs.length}
                        onPageChange={setCurrentPage}
                        onPageSizeChange={handlePageSizeChange}
                        itemLabel="jobs"
                    />
                </div>
            )}
            {loading ? (
                view === 'grid' ? (
                    <div className="bg-white border border-slate-200 rounded-2xl overflow-x-auto shadow-sm">
                        <table className="w-full text-sm border-collapse">
                            <thead>
                                <tr className="bg-slate-50 border-b border-slate-200">
                                    {['Job Title', 'Type', 'Status', ...(canViewApplicants ? ['Applicants'] : []), 'Created', 'Actions'].map(h => (
                                        <th key={h} className="px-4 py-3 text-left text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">{h}</th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {Array.from({ length: Math.min(pageSize, 10) }, (_, index) => index + 1).map(i => (
                                    <tr key={i} className="border-b border-slate-100">
                                        {Array.from({ length: canViewApplicants ? 6 : 5 }, (_, index) => index + 1).map(j => (
                                            <td key={j} className="px-4 py-3.5">
                                                <div className="h-3.5 rounded-md bg-slate-200 animate-pulse" style={{ width: j === 1 ? '70%' : '50%' }} />
                                            </td>
                                        ))}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : (
                    <div className="grid grid-cols-3 gap-5 items-start">
                        {Array.from({ length: Math.min(pageSize, 9) }, (_, index) => index + 1).map(i => <JobCardSkeleton key={i} />)}
                    </div>
                )
            ) : loadError ? (
                <LoadError message={loadError} onRetry={fetchJobs} />
            ) : jobs.length === 0 ? (
                <div className="flex flex-col items-center justify-center text-center py-16 bg-white border border-dashed border-slate-200 rounded-2xl">
                    <div className="text-slate-300 mb-4">{Icons.inbox}</div>
                    <h3 className="text-[1.2rem] font-bold text-slate-700 mb-2">No jobs found</h3>
                    <p className="text-sm text-slate-400 max-w-[340px] leading-relaxed mb-5">
                        {filters.search || filters.status
                            ? 'Try adjusting your search or filters.'
                            : 'Get started by creating your first job posting.'}
                    </p>
                    {isAuthorized && !filters.search && !filters.status && (
                        <button
                            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-500 text-white text-sm font-bold shadow-lg shadow-indigo-200 hover:-translate-y-0.5 transition-all"
                            onClick={() => navigate('/admin/jobs/new')}
                        >
                            {Icons.plus} Create Your First Job
                        </button>
                    )}
                </div>
            ) : view === 'grid' ? (
                /* ── Table view ── */
                <div className="bg-white border border-slate-200 rounded-2xl overflow-x-auto shadow-sm">
                    <table className="w-full text-sm border-collapse">
                        <thead>
                            <tr className="bg-slate-50 border-b border-slate-200">
                                <th className="px-4 py-3 text-left text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider">Job Title</th>
                                <th className="px-4 py-3 text-left text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider">Type</th>
                                <th className="px-4 py-3 text-left text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider">Status</th>
                                {canViewApplicants && <th className="px-4 py-3 text-center text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider">Applicants</th>}
                                <th className="px-4 py-3 text-left text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider">Created</th>
                                <th className="px-4 py-3 text-right text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {pageJobs.map(job => (
                                <JobRow
                                    key={job.id}
                                    job={job}
                                    isAuthorized={isAuthorized}
                                    canReadRubric={canReadRubric}
                                    isAdmin={isAdmin}
                                    canViewApplicants={canViewApplicants}
                                    copiedId={copiedId}
                                    onCopyLink={handleCopyLink}
                                    onDuplicate={handleDuplicate}
                                    onStatusChange={handleStatusChange}
                                    onDelete={handleDelete}
                                    onNavigate={navigate}
                                />
                            ))}
                            {Array.from({ length: emptySlots }, (_, index) => (
                                <tr key={`empty-${index}`} className="h-[65px] border-b border-slate-50" aria-hidden="true">
                                    <td colSpan={canViewApplicants ? 6 : 5} />
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            ) : (
                /* ── Card view ── */
                <div className="grid grid-cols-3 gap-5 items-start">
                    {pageJobs.map(job => (
                        <div
                            key={job.id}
                            className="relative bg-white border border-slate-200 rounded-2xl overflow-hidden cursor-pointer shadow-sm hover:-translate-y-1 hover:shadow-md hover:border-indigo-200 transition-all duration-200"
                            onClick={() => navigate(`/admin/applicants?jobId=${job.id}`)}
                        >
                            <div className="h-1 w-full" style={{ background: getAccentGradient(job.status) }} />
                            <div className="p-5">
                                {/* Card Header */}
                                <div className="flex justify-between items-start gap-3 mb-4">
                                    <div className="flex-1 min-w-0">
                                        <h3 className="text-[1.08rem] font-bold text-slate-900 leading-tight tracking-tight mb-2 overflow-hidden [display:-webkit-box] [-webkit-line-clamp:2] [-webkit-box-orient:vertical]">
                                            {job.title}
                                        </h3>
                                        {isClientPoolJob(job) && <button className="text-xs font-semibold text-indigo-600 mb-2" onClick={event => { event.stopPropagation(); navigate(`/admin/jobs/${job.id}/recommendations`); }}>View pool recommendations →</button>}
                                        <div className="flex items-center gap-2.5 flex-wrap">
                                            {job.company?.name && (
                                                <span className="inline-flex items-center gap-1 text-[0.7rem] font-bold text-indigo-700 bg-indigo-50 border border-indigo-100 px-2 py-0.5 rounded-lg">
                                                    {Icons.building}{job.company.name}
                                                </span>
                                            )}
                                            {job.department && (
                                                <span className="inline-flex items-center gap-1 text-xs text-slate-500 font-medium">
                                                    {Icons.building}{job.department}
                                                </span>
                                            )}
                                            {job.location && (
                                                <span className="inline-flex items-center gap-1 text-xs text-slate-500 font-medium">
                                                    {Icons.mapPin}{job.location}
                                                </span>
                                            )}
                                            {job.jobType && (
                                                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-indigo-50 text-indigo-500 text-[0.7rem] font-bold capitalize">
                                                    {(job.jobType || '').replace('_', ' ')}
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                    <PipelineStatusTag status={job.status} />
                                </div>

                                {/* Metrics */}
                                <div className="flex items-center bg-slate-50 border border-slate-100 rounded-xl py-3 mb-4">
                                    {canViewApplicants && (
                                        <>
                                            <div className="flex-1 text-center">
                                                <div className="text-[1.1rem] font-extrabold text-slate-900 leading-none">{job._count?.applications || 0}</div>
                                                <div className="inline-flex items-center gap-1 mt-1 text-[0.68rem] font-semibold text-slate-400 uppercase tracking-wide">
                                                    {Icons.users} Applicants
                                                </div>
                                            </div>
                                            <div className="w-px h-8 bg-slate-200 flex-shrink-0" />
                                        </>
                                    )}
                                    <div className="flex-1 text-center">
                                        <div className="text-[1.1rem] font-extrabold text-slate-900 leading-none">
                                            {formatISTDate(job.createdAt, { month: 'short', day: 'numeric' })}
                                        </div>
                                        <div className="inline-flex items-center gap-1 mt-1 text-[0.68rem] font-semibold text-slate-400 uppercase tracking-wide">
                                            {Icons.calendar} Created
                                        </div>
                                    </div>
                                </div>

                                {/* Actions */}
                                <div className="flex items-center justify-between gap-2.5 pt-3.5 border-t border-slate-100">
                                    {canViewApplicants && (
                                        <button
                                            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-indigo-50 text-indigo-500 border border-indigo-100 text-sm font-semibold hover:bg-indigo-100 transition-colors"
                                            onClick={e => { e.stopPropagation(); navigate(`/admin/applicants?jobId=${job.id}`); }}
                                        >
                                            {Icons.users}<span>Applicants</span>
                                        </button>
                                    )}
                                    <div className="flex gap-1.5">
                                        <ActionIcon
                                            title="Copy link"
                                            className={copiedId === job.id ? 'bg-emerald-50 border-emerald-200 text-emerald-500' : ''}
                                            onClick={e => handleCopyLink(e, job.id)}
                                        >
                                            {copiedId === job.id ? '✓' : Icons.link}
                                        </ActionIcon>
                                        {isAuthorized && (
                                            <>
                                                {(job.status !== 'published' || isAdmin) && (
                                                    <ActionIcon title="Edit" onClick={e => { e.stopPropagation(); navigate(isCompanyUser ? `/admin/company-jobs/${job.id}/edit` : `/admin/jobs/${job.id}/edit`); }}>
                                                        {Icons.pencil}
                                                    </ActionIcon>
                                                )}
                                                <ActionIcon title="Duplicate" onClick={e => handleDuplicate(e, job)}>{Icons.copy}</ActionIcon>
                                                {job.status === 'draft' && (
                                                    <ActionIcon title="Publish" className="hover:bg-emerald-50 hover:border-emerald-200 hover:text-emerald-600" onClick={e => handleStatusChange(e, job, 'published')}>
                                                        {Icons.publish}
                                                    </ActionIcon>
                                                )}
                                                {job.status === 'published' && (
                                                    <ActionIcon title="Close" className="hover:bg-red-50 hover:border-red-200 hover:text-red-500" onClick={e => handleStatusChange(e, job, 'closed')}>
                                                        {Icons.xCircle}
                                                    </ActionIcon>
                                                )}
                                                <ActionIcon title="Delete" className="hover:bg-red-50 hover:border-red-200 hover:text-red-500" onClick={e => handleDelete(e, job)}>
                                                    {Icons.trash}
                                                </ActionIcon>
                                            </>
                                        )}
                                    </div>
                                </div>
                            </div>
                        </div>
                    ))}
                    {Array.from({ length: emptySlots }, (_, index) => (
                        <div key={`empty-${index}`} className="min-h-[218px] invisible" aria-hidden="true" />
                    ))}
                </div>
            )}
            <JobActionModal
                open={!!pendingAction}
                title={pendingAction?.title}
                description={pendingAction?.description}
                detail={pendingAction?.job?.title}
                confirmLabel={pendingAction?.confirmLabel}
                pendingLabel={pendingAction?.pendingLabel}
                tone={pendingAction?.tone}
                busy={actionBusy}
                jdWarnings={pendingAction?.jdWarnings || []}
                ackJdWarnings={ackJdWarnings}
                onAckJdWarningsChange={setAckJdWarnings}
                onClose={() => { setPendingAction(null); resetAck(); }}
                onConfirm={confirmAction}
            />
            <ScrollToTopButton />
        </AdminLayout>
    );
}
