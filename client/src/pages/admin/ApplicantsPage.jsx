import { useState, useEffect, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AdminLayout } from './AdminDashboardPage';
import ApplicantsTable from '../../components/ats/ApplicantsTable';
import LoadError from '../../components/common/LoadError';
import apiClient from '../../api/apiClient';
import JobSearchSelect from '../../components/JobSearchSelect';
import { Users } from 'lucide-react';
import { PageHeader } from '../../components/common/PageHeader';
import useApplicantList from '../../hooks/useApplicantList';
import useSearchAsYouType from '../../hooks/useSearchAsYouType';
import { useNotifications } from '../../hooks/useNotifications';
import PaginationBar from '../../components/common/PaginationBar';
import ScrollToTopButton from '../../components/common/ScrollToTopButton';

export default function ApplicantsPage() {
    const [jobs, setJobs] = useState([]);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(15);
    const [searchParams] = useSearchParams();
    const [showJobChooser, setShowJobChooser] = useState(!searchParams.get('jobId'));
    const [chosenJobId, setChosenJobId] = useState(searchParams.get('jobId') || '');
    const [filters, setFilters] = useState({
        jobId: searchParams.get('jobId') || '',
        status: searchParams.get('status') || '',
        search: '',
        sortBy: 'date', sortOrder: 'desc',
        includeRejected: searchParams.get('includeRejected') === 'true',
        atsRange: ''
    });
    const [appliedFilters, setAppliedFilters] = useState(filters);
    const { applications, loading, error: loadError } = useApplicantList(appliedFilters);
    const navigate = useNavigate();
    const { candidateUnreadMap } = useNotifications();
    const selectedFilterJob = jobs.find((job) => job.id === filters.jobId);
    const selectedJobNeedsPublishing = Boolean(
        filters.jobId && selectedFilterJob && selectedFilterJob.status !== 'published'
    );

    // Text typed in the search box is applied after a short pause, on Enter, or with the next filter change.
    const changeFilters = (patch) => {
        const next = { ...filters, ...patch };
        setFilters(next);
        setAppliedFilters(next);
        setPage(1);
    };
    useSearchAsYouType(filters.search, appliedFilters.search, () => changeFilters({}));

    useEffect(() => {
        apiClient.get('/jobs').then(res => setJobs(res.data)).catch(() => {});
    }, []);

    const applyJobChoice = () => {
        changeFilters({ jobId: chosenJobId });
        setShowJobChooser(false);
    };

    const handleSort = (field) => {
        changeFilters({
            sortBy: field,
            sortOrder: filters.sortBy === field && filters.sortOrder === 'desc' ? 'asc' : 'desc'
        });
    };

    const handlePageSizeChange = (newSize) => {
        setPageSize(newSize);
        setPage(1);
    };

    const paginatedApplications = useMemo(() => {
        const start = (page - 1) * pageSize;
        return applications.slice(start, start + pageSize);
    }, [applications, page, pageSize]);

    const selectClass = 'h-9 pl-3 pr-8 border border-slate-200 rounded-lg text-sm text-slate-700 bg-white outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 appearance-none cursor-pointer';

    return (
        <AdminLayout>
            {showJobChooser && (
                <>
                    <div className="fixed inset-0 z-40 bg-slate-900/45 backdrop-blur-sm" />
                    <div className="fixed inset-0 z-50 flex items-center justify-center p-5">
                        <div className="w-full max-w-lg bg-white border border-slate-100 rounded-2xl shadow-2xl p-6">
                            <div className="flex items-start justify-between mb-2">
                                <div className="text-[0.72rem] font-bold uppercase tracking-wider text-indigo-500">Applicants Filter</div>
                                <button
                                    type="button"
                                    title="Close"
                                    onClick={() => setShowJobChooser(false)}
                                    className="w-7 h-7 -mt-1 -mr-1 flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition-colors text-xl leading-none"
                                >
                                    &times;
                                </button>
                            </div>
                            <h2 className="text-xl font-bold text-slate-900 mb-1">Select a Job First</h2>
                            <p className="text-sm text-slate-500 mb-5">Choose which job applicants you want to review, or view all accessible applicants.</p>

                            <div className="mb-5">
                                <label className="block text-xs font-bold uppercase tracking-wide text-slate-500 mb-2">Select Job</label>
                                <JobSearchSelect
                                    jobs={jobs}
                                    value={chosenJobId}
                                    onChange={(jobId) => setChosenJobId(jobId)}
                                    placeholder="Search by job title, department..."
                                    allowAll
                                />
                            </div>

                            <div className="flex items-center justify-between gap-3 pt-4 border-t border-slate-100">
                                <button
                                    type="button"
                                    onClick={() => {
                                        setChosenJobId('');
                                        changeFilters({ jobId: '' });
                                        setShowJobChooser(false);
                                    }}
                                    className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 transition-colors"
                                >
                                    View All Applicants
                                </button>
                                <div className="flex items-center gap-2">
                                    <button
                                        type="button"
                                        onClick={() => setShowJobChooser(false)}
                                        className="px-4 py-2 border border-slate-200 rounded-xl text-sm font-semibold text-slate-600 hover:bg-slate-50 transition-colors"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="button"
                                        onClick={applyJobChoice}
                                        className="px-5 py-2 bg-indigo-600 text-white rounded-xl text-sm font-semibold hover:bg-indigo-700 transition-colors shadow-sm"
                                    >
                                        Continue
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                </>
            )}

            {/* ── Standard Page Header ── */}
            <PageHeader
                title="Applicants"
                subtitle="Review, evaluate, and track candidate applications"
                icon={Users}
            />

            {/* ── Filters Toolbar ── */}
            <div className="flex flex-wrap items-center gap-3 mb-4">
                <div className="relative min-w-[200px] flex-1">
                    <svg className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></svg>
                    <input
                        className="w-full h-9 pl-9 pr-3 border border-slate-200 rounded-lg text-sm text-slate-700 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 placeholder:text-slate-400"
                        aria-label="Search candidates"
                        placeholder="Search candidates..."
                        value={filters.search}
                        onChange={e => setFilters(f => ({ ...f, search: e.target.value }))}
                        onKeyDown={e => e.key === 'Enter' && changeFilters({})}
                    />
                </div>
                <div className="relative min-w-[230px]">
                    <JobSearchSelect
                        jobs={jobs}
                        value={filters.jobId}
                        onChange={(jobId) => {
                            setChosenJobId(jobId);
                            changeFilters({ jobId });
                        }}
                        placeholder="Search jobs..."
                        allowAll
                        compact
                    />
                </div>
                <div className="relative">
                    <select aria-label="Status" className={selectClass} value={filters.status} onChange={e => changeFilters({ status: e.target.value })}>
                        <option value="">All Statuses {!filters.includeRejected ? '(Active)' : ''}</option>
                        <option value="selected_by_company">Selected by Company</option>
                        <option value="interview_scheduled">Interview Scheduled (Client)</option>
                        <option value="client_interview_completed">Interview Completed (Client)</option>
                        <option value="sent_to_client">Sent to Client</option>
                        <option value="ai_completed">AI Round Completed</option>
                        <option value="ai_round">AI Round In Progress</option>
                        <option value="under_review">Under Review</option>
                        <option value="interview_assigned">Interview Assigned</option>
                        <option value="interview_in_progress">In Interview</option>
                        <option value="interview_completed">Interviewed</option>
                        <option value="shortlisted">Shortlisted</option>
                        <option value="ats_reviewed">ATS Reviewed</option>
                        <option value="applied">Applied</option>
                        <option value="on_hold">On Hold</option>
                        <option value="rejected">Rejected</option>
                        <option value="hired">Hired</option>
                        <option value="closed">Closed (Hired / Rejected)</option>
                    </select>
                    <svg className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="6 9 12 15 18 9"/></svg>
                </div>
                <label className="flex items-center gap-2 h-9 px-3 border border-slate-200 rounded-lg bg-slate-50 hover:bg-white text-xs font-semibold text-slate-700 cursor-pointer select-none transition-colors">
                    <input
                        type="checkbox"
                        checked={Boolean(filters.includeRejected || filters.status === 'rejected' || filters.status === 'closed')}
                        disabled={filters.status === 'rejected' || filters.status === 'closed'}
                        onChange={e => changeFilters({ includeRejected: e.target.checked })}
                        className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500 border-slate-300 cursor-pointer"
                    />
                    <span>Show rejected candidates</span>
                </label>
            </div>

            {/* ── ATS Score Category Tabs ── */}
            <div className="flex items-center gap-2 mb-4 overflow-x-auto pb-1">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 shrink-0 mr-1">ATS Category:</span>
                {[
                    { id: '', label: 'All Scores' },
                    { id: '80-100', label: '80 – 100% (High)' },
                    { id: '60-80', label: '60 – 80% (Good)' },
                    { id: '40-60', label: '40 – 60% (Moderate)' },
                    { id: 'below_40', label: 'Below 40% (Low)' },
                ].map(tab => {
                    const isActive = filters.atsRange === tab.id;
                    return (
                        <button
                            key={tab.id}
                            type="button"
                            onClick={() => changeFilters({ atsRange: tab.id })}
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all border shrink-0 cursor-pointer ${
                                isActive
                                    ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                                    : 'bg-white text-slate-600 border-slate-200 hover:border-indigo-300 hover:bg-slate-50'
                            }`}
                        >
                            {tab.label}
                        </button>
                    );
                })}
            </div>

            {/* ── Top Pagination Bar (below filters) ── */}
            {!loading && !selectedJobNeedsPublishing && (
                <div className="mb-3">
                    <PaginationBar
                        page={page}
                        pageSize={pageSize}
                        totalItems={applications.length}
                        onPageChange={setPage}
                        onPageSizeChange={handlePageSizeChange}
                        itemLabel="candidates"
                    />
                </div>
            )}

            {/* ── Table ── */}
            {loading ? (
                <div className="flex items-center justify-center py-16 text-slate-400">
                    <div className="w-8 h-8 rounded-full border-[3px] border-slate-200 border-t-indigo-500 animate-spin mr-3" />
                    <span className="text-sm font-semibold">Loading…</span>
                </div>
            ) : loadError ? (
                <LoadError message={loadError} onRetry={() => changeFilters({})} />
            ) : selectedJobNeedsPublishing ? (
                <div className="bg-white border border-amber-200 rounded-2xl shadow-sm px-6 py-12 text-center">
                    <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-amber-50 text-amber-600">
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M12 9v4" />
                            <path d="M12 17h.01" />
                            <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
                        </svg>
                    </div>
                    <h2 className="text-lg font-bold text-slate-900">Publish job to see applicants</h2>
                    <p className="mt-2 text-sm text-slate-500">
                        {selectedFilterJob.title} is currently {selectedFilterJob.status}. Publish this job before reviewing its applicants.
                    </p>
                </div>
            ) : (
                <>
                    <ApplicantsTable
                        applications={paginatedApplications}
                        filters={filters}
                        onSort={handleSort}
                        candidateUnreadMap={candidateUnreadMap}
                        basePath="/admin"
                        navigate={navigate}
                    />
                </>
            )}
            <ScrollToTopButton />
        </AdminLayout>
    );
}
