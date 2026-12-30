import { downloadResumeFile } from '../../utils/talentResumeDownload';
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { ArrowLeft, Cpu, RefreshCw, Search, SlidersHorizontal, X, ChevronLeft, ChevronRight } from 'lucide-react';
import AdminSidebar from '../../components/ats/AdminSidebar';
import CompanySidebar from '../../components/company/CompanySidebar';
import { Profile, ResumeViewerModal, TalentCandidateTable } from '../../components/ats/TalentCandidateViews';
import SendCandidateMailModal from '../../components/ats/SendCandidateMailModal';
import { PageHeader } from '../../components/common/PageHeader';
import OpportunityPoolIcon from '../../components/common/OpportunityPoolIcon';
import { usePermissions } from '../../hooks/usePermissions';
import apiClient from '../../api/apiClient';
import './ClientPoolPage.css';
import './JobRecommendationsPage.css';

const defaults = { search: '', role: '', designation: '', location: '', experience: '', sort: 'recommended' };
function Recommendations() {
    const { id } = useParams();
    const location = useLocation();
    const isOpportunity = location.pathname.includes('/opportunity-pool');
    const companyPortal = location.pathname.startsWith('/company/');
    const base = isOpportunity ? '/admin/opportunity-pool' : (companyPortal ? '/company' : '/admin');
    const Sidebar = isOpportunity ? AdminSidebar : (companyPortal ? CompanySidebar : AdminSidebar);

    const { hasPermission, isAdmin } = usePermissions();
    const canEdit = isOpportunity
        ? (isAdmin || hasPermission('opportunity_pool', 'edit'))
        : (isAdmin || hasPermission('jobs', 'edit'));

    const [data, setData] = useState(null), [loading, setLoading] = useState(true), [error, setError] = useState('');
    const [refresh, setRefresh] = useState(0), [filters, setFilters] = useState(defaults), [page, setPage] = useState(1);
    const [selected, setSelected] = useState(null), [viewing, setViewing] = useState(null), [downloadingId, setDownloadingId] = useState(null);
    const [mailingCandidate, setMailingCandidate] = useState(null), [notice, setNotice] = useState('');
    const reload = () => { setLoading(true); setError(''); setRefresh(value => value + 1); };
    useEffect(() => {
        const controller = new AbortController();
        const endpoint = isOpportunity
            ? `/ats/opportunity-pool/jobs/${id}/recommendations`
            : `/jobs/${id}/recommendations`;

        apiClient.get(endpoint, { signal: controller.signal })
            .then(response => { if (!controller.signal.aborted) { setData(response.data); setPage(1); } })
            .catch(err => { if (!controller.signal.aborted) setError(err.response?.data?.error || 'Unable to load profiles. Please retry.'); })
            .finally(() => { if (!controller.signal.aborted) setLoading(false); });
        return () => controller.abort();
    }, [id, refresh, isOpportunity]);
    const download = async (candidate, version = null) => {
        setDownloadingId(candidate.id);
        try { await downloadResumeFile(candidate, version); setNotice(`Downloaded resume for ${candidate.name}.`); }
        catch (err) { setNotice(err.message || 'Download failed. Please retry.'); }
        finally { setDownloadingId(null); }
    };
    const update = (key, value) => { setFilters(current => ({ ...current, [key]: value })); setPage(1); };
    const reset = () => { setFilters(defaults); setPage(1); };
    const facets = useMemo(() => Object.fromEntries(['role', 'designation', 'location'].map(key => [key,
        [...new Set((data?.candidates || []).map(candidate => candidate[key]).filter(Boolean))].sort()])), [data]);
    const isNamed = (name) => {
        if (!name || typeof name !== 'string') return false;
        const clean = name.trim().toLowerCase();
        return clean !== '' && !['unnamed', 'unnamed candidate', 'unnamed profile', 'unknown', 'n/a', 'na', 'null', 'none'].includes(clean);
    };
    const filtered = useMemo(() => {
        const rows = (data?.candidates || []).filter(candidate => {
            if (!isNamed(candidate.name)) return false;
            if (['role', 'designation', 'location'].some(key => filters[key] && candidate[key] !== filters[key])) return false;
            const years = candidate.experience;
            if (filters.experience && (years == null || !({ '0-3': years < 4, '4-7': years >= 4 && years < 8, '8-12': years >= 8 && years < 13, '13+': years >= 13 })[filters.experience])) return false;
            return [candidate.name, candidate.role, candidate.designation, candidate.location, candidate.email, candidate.phone, candidate.employer, ...(candidate.skills || []), ...(candidate.technologies || [])].join(' ').toLowerCase().includes(filters.search.toLowerCase().trim());
        });
        if (filters.sort === 'name') rows.sort((a, b) => a.name.localeCompare(b.name));
        if (filters.sort === 'experience') rows.sort((a, b) => (b.experience ?? -1) - (a.experience ?? -1));
        return rows;
    }, [data, filters]);
    const pages = Math.max(1, Math.ceil(filtered.length / 15));
    return <div className="talent-pool-page jd-pool-page"><Sidebar /><main className="talent-pool-main">
        <PageHeader
            icon={isOpportunity ? OpportunityPoolIcon : Cpu}
            eyebrow={isOpportunity ? "Opportunity Pool / Talent Matching" : "Recruitment / JD Recommendations"}
            title={isOpportunity ? "Opportunity Pool Matches" : "Client pool matches"}
            subtitle={data?.job?.title ? `${data.job.title}${data.job.company ? ' · ' + data.job.company : ''}` : 'Matching profiles from your existing Client pool'}
            backButton={
                <Link className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-semibold hover:border-indigo-300 hover:text-indigo-600 transition-colors shadow-xs" to={isOpportunity ? '/admin/opportunity-pool' : `${base}/jobs`}>
                    <ArrowLeft size={13} /> <span>{isOpportunity ? 'Back to opportunity pool' : 'Back to jobs'}</span>
                </Link>
            }
            actions={
                <div className="flex items-center gap-2 flex-wrap">
                    {!canEdit && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                            View Only
                        </span>
                    )}
                    <button className="tp-button" disabled={loading} onClick={reload}>
                        <RefreshCw size={14} /> Refresh
                    </button>
                </div>
            }
        />
        <div className="talent-update">
            <span>{loading ? 'Finding matching profiles…' : `${data?.total || 0} candidates recommended from your talent pool`}</span>
            {data && !isOpportunity && <Link className="tp-text-button" to={`${base}/jobs/${id}/edit`}>Edit job requirements</Link>}
            {data && isOpportunity && data.job?.url && <a className="tp-text-button" href={data.job.url} target="_blank" rel="noopener noreferrer">View original market posting ↗</a>}
        </div>
        {location.state?.justCreated && <div className="tp-notice">Job created successfully. Your recommended profiles are below.</div>}
        {notice && <div role="status" className="tp-notice">{notice}<button className="tp-icon-button" aria-label="Dismiss notification" onClick={() => setNotice('')}><X size={14} /></button></div>}
        <section className="talent-directory"><div className="talent-directory-heading"><div><h2>Recommended candidates <span>{loading ? '…' : filtered.length}</span></h2><p>Preview resumes, download files, send AI interview invitations, and open candidate profiles.</p></div><label className="tp-sort">Sort by<select value={filters.sort} onChange={event => update('sort', event.target.value)}><option value="recommended">JD relevance</option><option value="name">Name A–Z</option><option value="experience">Most experienced</option></select></label></div>
            <div className="tp-recruiter-search"><Search size={18} /><input aria-label="Search candidates" value={filters.search} onChange={event => update('search', event.target.value)} placeholder="Search by name, skills, company, email or phone…" /><span><SlidersHorizontal size={15} />Filters</span></div>
            <div className="tp-recruiter-filters">{['role', 'designation', 'location'].map(key => <label className="tp-filter-label" key={key}><span>{key === 'role' ? 'Roles' : key === 'designation' ? 'Designations' : 'Locations'}</span><select value={filters[key]} onChange={event => update(key, event.target.value)}><option value="">All {key}s</option>{facets[key]?.map(value => <option key={value} value={value}>{value}</option>)}</select></label>)}<label className="tp-filter-label"><span>Experience</span><select value={filters.experience} onChange={event => update('experience', event.target.value)}><option value="">All experience</option><option value="0-3">0–3 years</option><option value="4-7">4–7 years</option><option value="8-12">8–12 years</option><option value="13+">13+ years</option></select></label><button className="tp-text-button" onClick={reset}>Clear filters</button></div>
            {loading ? <div className="tp-empty" role="status"><RefreshCw className="tp-spin" size={24} />Loading candidates…</div> : error ? <div className="tp-empty" role="alert">{error}<button className="tp-button" onClick={reload}>Retry</button></div> : !filtered.length ? <div className="tp-empty"><Search size={28} /><h3>No candidates match these filters</h3><p>Try a broader role or remove a filter.</p><button className="tp-button" onClick={reset}>Clear filters</button></div> : <TalentCandidateTable candidates={filtered.slice((page - 1) * 15, page * 15)} onProfile={setSelected} onView={setViewing} onDownload={download} downloadingId={downloadingId} onSendMail={setMailingCandidate} canEdit={canEdit} />}
            <footer className="talent-pagination"><span>{loading ? 'Updating results…' : filtered.length ? `${(page - 1) * 15 + 1}–${Math.min(page * 15, filtered.length)} of ${filtered.length} candidates` : '0 candidates'}</span><div><button className="tp-icon-button" disabled={loading || page === 1} onClick={() => setPage(value => value - 1)} aria-label="Previous page"><ChevronLeft size={16} /></button><span>Page {page} of {pages}</span><button className="tp-icon-button" disabled={loading || page >= pages} onClick={() => setPage(value => value + 1)} aria-label="Next page"><ChevronRight size={16} /></button></div></footer>
        </section>
        {selected && <Profile candidate={selected} job={data?.job} onClose={() => setSelected(null)} onSendMail={setMailingCandidate} canEdit={canEdit} />}
        {viewing && <ResumeViewerModal key={viewing.id} candidate={viewing} onClose={() => setViewing(null)} onDownload={download} downloadingId={downloadingId} canEdit={canEdit} />}
        {mailingCandidate && <SendCandidateMailModal candidate={mailingCandidate} job={data?.job} onClose={() => setMailingCandidate(null)} onSuccess={msg => setNotice(msg)} />}
    </main></div>;
}
export default function JobRecommendationsPage() { const { id } = useParams(); return <Recommendations key={id} />; }
