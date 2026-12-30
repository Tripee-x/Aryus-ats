import { downloadResumeFile } from '../../utils/talentResumeDownload';
import { Profile, ResumeViewerModal, TalentCandidateTable } from '../../components/ats/TalentCandidateViews';
import { createElement, useEffect, useState } from 'react';
import {
    Search, SlidersHorizontal, Users, FileText,
    ArrowUpRight, ChevronLeft, ChevronRight, X, RefreshCw,
    MapPin, Cpu, AlertCircle, BarChart3, Eye, Check, Sparkles, Filter
} from 'lucide-react';
import AdminSidebar from '../../components/ats/AdminSidebar';
import ClientPoolInsights from '../../components/ats/ClientPoolInsights';
import MultiSelectDropdown from '../../components/ats/MultiSelectDropdown';
import PoolSmartSearch from '../../components/ats/PoolSmartSearch';
import { PageHeader } from '../../components/common/PageHeader';
import { usePermissions } from '../../hooks/usePermissions';
import apiClient from '../../api/apiClient';
import PaginationBar from '../../components/common/PaginationBar';
import ScrollToTopButton from '../../components/common/ScrollToTopButton';
import './ClientPoolPage.css';

const initialFilters = {
    search: '',
    searchMode: 'AND', // 'AND' = specific / match all, 'OR' = broad / match any
    role: '',
    designation: '',
    company: '',
    location: '',
    skills: [],
    experience: '',
    status: '',
    sourceFile: '',
    sort: 'recent'
};
const statusLabels = { mapped: 'Resume + Excel', resume_only: 'Resume only', excel_only: 'Excel only' };

function extractSearchTokens(raw) {
    if (!raw || typeof raw !== 'string') return [];
    const tokens = [];
    const regex = /"([^"]+)"|'([^']+)'|([^\s,]+)/g;
    let match;
    while ((match = regex.exec(raw.trim())) !== null) {
        const token = match[1] || match[2] || match[3];
        if (token && token.trim() && !['AND', 'OR', '&&', '||'].includes(token.trim().toUpperCase())) {
            tokens.push(token.trim());
        }
    }
    return [...new Set(tokens)];
}

export default function ClientPoolPage() {
    const { hasPermission, isAdmin } = usePermissions();
    const canEdit = isAdmin || hasPermission('client_pool', 'edit');

    const [tab, setTab] = useState('candidates');
    const [filters, setFilters] = useState(initialFilters);
    const [inputSearch, setInputSearch] = useState('');
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(15);
    const [stats, setStats] = useState(null);
    const [facets, setFacets] = useState({});
    const [result, setResult] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [overviewError, setOverviewError] = useState('');
    const [refresh, setRefresh] = useState(0);
    const [selected, setSelected] = useState(null);
    const [notice, setNotice] = useState('');

    // In-app resume viewer state
    const [viewingResumeCandidate, setViewingResumeCandidate] = useState(null);
    const [viewingResumeHash, setViewingResumeHash] = useState('');
    const [downloadingId, setDownloadingId] = useState(null);

    const handleDownload = async (candidate, version = null) => {
        setDownloadingId(candidate.id);
        try {
            await downloadResumeFile(candidate, version);
            setNotice(`Downloaded resume for ${candidate.name}.`);
        } catch (err) {
            setNotice(err.message || 'Download failed. Please retry.');
        } finally {
            setDownloadingId(null);
        }
    };

    const handleOpenViewer = (candidate, hash = '') => {
        setViewingResumeCandidate(candidate);
        setViewingResumeHash(hash);
    };

    // Active parsed search keywords
    const searchKeywords = extractSearchTokens(inputSearch);

    // Remove single keyword from search
    const handleRemoveKeywordToken = (termToRemove) => {
        const tokens = extractSearchTokens(inputSearch);
        const remaining = tokens.filter(t => t.toLowerCase() !== termToRemove.toLowerCase());
        setInputSearch(remaining.join(' '));
        setPage(1);
    };

    // Clear all search keywords
    const handleClearSearch = () => {
        setInputSearch('');
        setPage(1);
    };

    useEffect(() => {
        const controller = new AbortController();
        setOverviewError('');
        Promise.all([
            apiClient.get('/ats/client-pool/stats', { signal: controller.signal }),
            apiClient.get('/ats/client-pool/directory-filters', { signal: controller.signal })
        ])
            .then(([s, f]) => { setStats(s.data); setFacets(f.data.facets); })
            .catch((err) => { if (!controller.signal.aborted) setOverviewError(err.response?.data?.error || 'Unable to refresh totals and filter options.'); });
        return () => controller.abort();
    }, [refresh]);

    useEffect(() => {
        const controller = new AbortController();
        setLoading(true);
        setError('');
        const timer = setTimeout(async () => {
            try {
                const queryParams = { ...filters, page, limit: pageSize };
                if (Array.isArray(filters.skills) && filters.skills.length > 0) {
                    queryParams.skills = filters.skills.join(',');
                } else {
                    delete queryParams.skills;
                }

                // Parse search keywords from input
                const tokens = extractSearchTokens(inputSearch);
                if (tokens.length > 0) {
                    queryParams.searchTerms = tokens.join(',');
                    queryParams.searchMode = filters.searchMode || 'AND';
                    delete queryParams.search;
                } else {
                    delete queryParams.search;
                    delete queryParams.searchTerms;
                    delete queryParams.searchMode;
                }

                const { data } = await apiClient.get('/ats/client-pool/directory', {
                    params: queryParams,
                    signal: controller.signal
                });
                if (!controller.signal.aborted) setResult(data);
            } catch (err) {
                if (!controller.signal.aborted) setError(err.response?.data?.error || 'Unable to load candidates. Please retry.');
            } finally {
                if (!controller.signal.aborted) setLoading(false);
            }
        }, 220);
        return () => { clearTimeout(timer); controller.abort(); };
    }, [filters, inputSearch, page, pageSize, refresh]);

    const handlePageSizeChange = (newSize) => {
        setPageSize(newSize);
        setPage(1);
    };

    const update = (key, value) => { setFilters(f => ({ ...f, [key]: value })); setPage(1); };
    const browse = (key, value) => { setFilters({ ...initialFilters, [key]: value }); setInputSearch(''); setPage(1); setTab('candidates'); };
    const reset = () => { setFilters(initialFilters); setInputSearch(''); setPage(1); };
    const total = result?.total ?? stats?.directoryCandidateCount ?? 0;
    const activeFilters = Object.entries(filters).filter(([key, value]) => {
        if (key === 'sort' || key === 'search' || key === 'searchTerms' || key === 'searchMode') return false;
        if (Array.isArray(value)) return value.length > 0;
        return Boolean(value);
    });
    const hasActiveFilters = activeFilters.length > 0 || searchKeywords.length > 0;

    const selectFilter = (key, label, options) => {
        const optionMap = new Map();
        const garbage = new Set([
            '...', '-', '--', '---', 'n/a', 'na', 'none', 'null', 'undefined',
            'confidential', 'career confidential', 'aerospace industry', 'automotive industry',
            'it industry', 'other', 'unknown', 'not specified'
        ]);

        for (const o of (options || [])) {
            if (!o || !o.value || typeof o.value !== 'string') continue;
            const val = o.value.trim();
            if (garbage.has(val.toLowerCase()) || val.length < 2) continue;
            const lower = val.toLowerCase();
            if (!optionMap.has(lower)) {
                optionMap.set(lower, { value: val, count: o.count || 0 });
            } else {
                optionMap.get(lower).count += (o.count || 0);
            }
        }
        const sortedOptions = [...optionMap.values()].sort((a, b) => 
            (a.value || '').localeCompare(b.value || '', undefined, { sensitivity: 'base' })
        );

        // Find match for current filter value case-insensitively
        const activeVal = filters[key] || '';
        const matchingOption = sortedOptions.find(o => o.value.toLowerCase() === activeVal.toLowerCase());
        const selectedVal = matchingOption ? matchingOption.value : activeVal;

        return (
            <label className="tp-filter-label">
                <span>{label}</span>
                <select value={selectedVal} onChange={e => update(key, e.target.value)}>
                    <option value="">All {label.toLowerCase()}</option>
                    {sortedOptions.map(o => (
                        <option key={o.value} value={o.value}>
                            {o.value}{o.count != null ? ' (' + o.count + ')' : ''}
                        </option>
                    ))}
                </select>
            </label>
        );
    };

    return (
        <div className="talent-pool-page">
            <AdminSidebar />
            <main className="talent-pool-main">
                {/* Unified Standard Page Header */}
                <PageHeader
                    icon={Cpu}
                    eyebrow="Recruitment / Talent Intelligence"
                    title="Client pool"
                    subtitle="Find the right expertise across your resumes and Naukri imports."
                    actions={
                        <div className="flex items-center gap-2 flex-wrap">
                            {!canEdit && (
                                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200" title="You have View-Only access to this module. Resume downloads and actions require Edit permissions.">
                                    <Eye size={13} />
                                    View Only
                                </span>
                            )}
                            <button className="tp-button" onClick={() => setRefresh(v => v + 1)}>
                                <RefreshCw size={14} /> Refresh
                            </button>
                        </div>
                    }
                />

                {overviewError && (
                    <div role="alert" className="tp-alert">
                        {overviewError} <button className="tp-text-button" onClick={() => setRefresh(v => v + 1)}>Retry</button>
                    </div>
                )}
                {notice && (
                    <div role="status" className="tp-notice">
                        {notice}
                        <button className="tp-icon-button" onClick={() => setNotice('')} aria-label="Dismiss notification">
                            <X size={14} />
                        </button>
                    </div>
                )}

                {/* Section Tabs Toolbar */}
                <div className="tp-section-toolbar">
                    <nav className="tp-tabs" aria-label="Talent pool sections">
                        <button aria-pressed={tab === 'candidates'} className={tab === 'candidates' ? 'active' : ''} onClick={() => setTab('candidates')}>
                            <Users size={16} />Candidate directory<span>{stats?.directoryCandidateCount ?? '—'}</span>
                        </button>
                        <button aria-pressed={tab === 'search'} className={tab === 'search' ? 'active' : ''} onClick={() => setTab('search')}>
                            <Sparkles size={16} />Smart search
                        </button>
                        <button aria-pressed={tab === 'insights'} className={tab === 'insights' ? 'active' : ''} onClick={() => setTab('insights')}>
                            <BarChart3 size={16} />Recruiting insights
                        </button>
                    </nav>
                </div>

                {tab === 'insights' ? (
                    <>

                <div className="talent-update">
                    <span>
                        <span className="tp-live-dot" />
                        {stats ? 'Updated ' + new Date(stats.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Loading pool overview'}
                    </span>
                    <span>3DEXPERIENCE · ENOVIA · CATIA · PLM</span>
                </div>

                <section className="talent-metrics" aria-label="Pool overview">
                    {[
                    ['All candidates', stats?.directoryCandidateCount ?? total, 'Every candidate in the searchable pool', Users, '', () => browse('search', '')],
                    ['Resumes ready', stats?.withBlobCount, 'Profiles with a resume ready to view', FileText, 'violet', () => browse('search', '')],
                    ['Locations', stats?.withLocationCount, 'Candidates with a detected current location', MapPin, 'green', () => browse('search', '')],
                    ['Roles represented', stats?.rolesBreakdown?.length ?? 0, 'Technical role groups across the pool', Cpu, 'amber', () => browse('search', '')],
                ].map(([label, count, help, MetricIcon, tone, action]) => (
                        <div className={'talent-metric ' + tone} key={label}>
                            <div className="talent-metric-top">
                                <span>{label}</span>
                                {createElement(MetricIcon, { size: 18 })}
                            </div>
                            <strong>{count ?? '—'}</strong>
                            <p>{help}</p>
                            <button className="tp-metric-link" onClick={action} aria-label={'View ' + label.toLowerCase()}><ArrowUpRight size={17} /></button>
                        </div>
                    ))}
                </section>

                <section className="tp-pool-insights" aria-label="Pool highlights">
                    <div className="tp-insight-card">
                        <span className="tp-insight-icon"><MapPin size={16} /></span>
                        <div><small>Most common location</small><strong>{stats?.topCurrentLocations?.[0]?.location || 'Building your talent map'}</strong></div>
                        {stats?.topCurrentLocations?.[0]?.count != null && <em>{stats.topCurrentLocations[0].count} profiles</em>}
                    </div>
                    <div className="tp-insight-card">
                        <span className="tp-insight-icon purple"><Cpu size={16} /></span>
                        <div><small>Most represented employer</small><strong>{stats?.topEmployers?.[0]?.employer || 'No employer data yet'}</strong></div>
                        {stats?.topEmployers?.[0]?.count != null && <em>{stats.topEmployers[0].count} profiles</em>}
                    </div>
                    <div className="tp-insight-card tp-insight-highlight">
                        <span className="tp-insight-icon green"><FileText size={16} /></span>
                        <div><small>Resume coverage</small><strong>{stats?.resumeCoverageRate ?? 0}% ready to review</strong></div>
                        <span className="tp-insight-arrow">→</span>
                    </div>
                </section>

                    <ClientPoolInsights
                        facets={facets}
                        totalCandidates={stats?.directoryCandidateCount ?? 0}
                        loading={!stats && !overviewError}
                        onApplyFilter={(dimKey, val) => {
                            browse(dimKey, val);
                        }}
                    />
                    </>
                ) : tab === 'candidates' ? (
                    <>
                        <div className="tp-role-strip">
                            <span>Explore roles</span>
                            <button className={!filters.role ? 'active' : ''} onClick={() => update('role', '')}>All roles</button>
                            {[...(facets.role || [])].sort((a, b) => b.count - a.count).slice(0, 5).map(role => (
                                <button key={role.value} className={filters.role === role.value ? 'active' : ''} onClick={() => update('role', role.value)}>
                                    {role.value}<small>{role.count}</small>
                                </button>
                            ))}
                        </div>

                        <section className="talent-directory">
                            <div className="talent-directory-heading">
                                <div>
                                    <h2>Find your next candidate <span>{loading ? '—' : result?.total ?? '—'}</span></h2>
                                    <p>Search expertise, preview resumes instantly, and open any profile for the complete candidate snapshot.</p>
                                </div>
                                <label className="tp-sort">
                                    Sort by
                                    <select value={filters.sort} onChange={e => update('sort', e.target.value)}>
                                        <option value="recent">Recently added</option>
                                        <option value="name">Name A–Z</option>
                                        <option value="experience">Most experienced</option>
                                    </select>
                                </label>
                            </div>

                            <div className="tp-search-filter-wrapper">
                                <div className="tp-recruiter-search">
                                    <Search size={18} className="tp-search-icon" />
                                    <input
                                        aria-label="Search candidates"
                                        value={inputSearch}
                                        onChange={e => {
                                            setInputSearch(e.target.value);
                                            setPage(1);
                                        }}
                                        onKeyDown={e => {
                                            if (e.key === 'Enter') {
                                                e.currentTarget.blur();
                                            }
                                        }}
                                        placeholder="Search by name, skills, company, role, location, keywords (e.g. CATIA Pune)..."
                                        className="tp-search-full-input"
                                    />
                                    {inputSearch && (
                                        <button
                                            type="button"
                                            onClick={handleClearSearch}
                                            className="tp-search-clear-btn"
                                            title="Clear search keywords"
                                        >
                                            <X size={13} />
                                            <span>Clear</span>
                                        </button>
                                    )}
                                    <span>
                                        <SlidersHorizontal size={15} />
                                        Filters
                                    </span>
                                </div>

                                {/* Dedicated Search Match Logic Strip - Directly Below Search Bar */}
                                <div className="tp-search-logic-strip">
                                    <div className="tp-search-logic-left">
                                        <span className="tp-logic-label" title="Choose whether candidates must match all keywords or any keyword">
                                            Match Logic:
                                        </span>
                                        <div className="tp-logic-toggle" role="group" aria-label="Search keyword matching logic">
                                            <button
                                                type="button"
                                                className={`tp-logic-btn ${filters.searchMode === 'AND' ? 'active' : ''}`}
                                                onClick={() => update('searchMode', 'AND')}
                                                title="Specific Match (AND): Candidate must match ALL keywords"
                                            >
                                                <Check size={12} />
                                                <span>All Keywords (AND)</span>
                                            </button>
                                            <button
                                                type="button"
                                                className={`tp-logic-btn ${filters.searchMode === 'OR' ? 'active' : ''}`}
                                                onClick={() => update('searchMode', 'OR')}
                                                title="Broad Match (OR): Candidate can match ANY keyword"
                                            >
                                                <Sparkles size={12} />
                                                <span>Any Keyword (OR)</span>
                                            </button>
                                        </div>
                                    </div>

                                    {/* Keyword feedback / summary */}
                                    {searchKeywords.length > 1 ? (
                                        <div className="tp-search-logic-hint">
                                            {filters.searchMode === 'AND' ? (
                                                <span className="tp-hint-and">
                                                    <strong>Specific Match:</strong> Candidates must contain <u>all {searchKeywords.length}</u> keywords:{' '}
                                                    {searchKeywords.map((k, i) => (
                                                        <span key={k} className="tp-token-pill">
                                                            {k}{i < searchKeywords.length - 1 ? ' + ' : ''}
                                                        </span>
                                                    ))}
                                                </span>
                                            ) : (
                                                <span className="tp-hint-or">
                                                    <strong>Broad Match:</strong> Candidates matching <u>any</u> keyword:{' '}
                                                    {searchKeywords.map((k, i) => (
                                                        <span key={k} className="tp-token-pill">
                                                            {k}{i < searchKeywords.length - 1 ? ' | ' : ''}
                                                        </span>
                                                    ))}
                                                </span>
                                            )}
                                        </div>
                                    ) : (
                                        <span className="tp-search-logic-subhint">
                                            Type multiple keywords (e.g. <em>CATIA Pune</em>) to filter candidates with precision
                                        </span>
                                    )}
                                </div>
                            </div>

                            <div className="tp-recruiter-filters">
                                {selectFilter('role', 'Roles', facets.role || [])}
                                {selectFilter('designation', 'Designations', facets.designation || [])}
                                {selectFilter('company', 'Companies', facets.company || [])}
                                {selectFilter('location', 'Locations', facets.location || [])}
                                <MultiSelectDropdown
                                    label="Skills"
                                    options={facets.skills || []}
                                    selectedValues={filters.skills || []}
                                    onChange={newSkills => update('skills', newSkills)}
                                    placeholder="All skills"
                                    searchPlaceholder="Search skills..."
                                />
                                <label className="tp-filter-label">
                                    <span>Experience</span>
                                    <select value={filters.experience} onChange={e => update('experience', e.target.value)}>
                                        <option value="">Any experience</option>
                                        {['0-3', '4-7', '8-12', '13+'].map(v => <option key={v} value={v}>{v} years</option>)}
                                    </select>
                                </label>
                            </div>

                            {hasActiveFilters && (
                                <div className="tp-active-filters">
                                    {/* Active search filter chips with AND/OR indicator */}
                                    {searchKeywords.map((term) => (
                                        <button
                                            key={`search-term-${term}`}
                                            onClick={() => handleRemoveKeywordToken(term)}
                                            className="tp-active-search-btn"
                                            title={`Remove search keyword "${term}"`}
                                        >
                                            <span className="tp-active-search-prefix">Keyword ({filters.searchMode}):</span>
                                            <strong>{term}</strong>
                                            <X size={12} />
                                            <span className="sr-only">Remove {term} filter</span>
                                        </button>
                                    ))}

                                    {/* Dropdown filters */}
                                    {activeFilters.map(([key, value]) => {
                                        if (key === 'skills' && Array.isArray(value)) {
                                            return value.map(skill => (
                                                <button
                                                    key={`skill-${skill}`}
                                                    onClick={() => update('skills', value.filter(s => s !== skill))}
                                                >
                                                    Skill: {skill}
                                                    <X size={12} />
                                                    <span className="sr-only">Remove {skill} filter</span>
                                                </button>
                                            ));
                                        }
                                        return (
                                            <button key={key} onClick={() => update(key, '')}>
                                                {key === 'status' ? statusLabels[value] : value}
                                                <X size={12} />
                                                <span className="sr-only">Remove filter</span>
                                            </button>
                                        );
                                    })}
                                    <button className="tp-text-button" onClick={reset}>Clear all</button>
                                </div>
                            )}

                            {/* ── Top Pagination Bar (below filters) ── */}
                            <div className="mb-4 px-[22px]">
                                <PaginationBar
                                    page={page}
                                    pageSize={pageSize}
                                    totalItems={result?.total || 0}
                                    onPageChange={setPage}
                                    onPageSizeChange={handlePageSizeChange}
                                    itemLabel="candidates"
                                    loading={loading}
                                />
                            </div>

                            {loading ? (
                                <div className="tp-empty" role="status">
                                    <RefreshCw className="tp-spin" size={24} />Loading candidates…
                                </div>
                            ) : error ? (
                                <div className="tp-empty" role="alert">
                                    {error}
                                    <button className="tp-button" onClick={() => setRefresh(v => v + 1)}>Retry</button>
                                </div>
                            ) : !result?.candidates.length ? (
                                <div className="tp-empty">
                                    <Search size={28} />
                                    <h3>No candidates match these filters</h3>
                                    <p>Try a broader role or remove a filter.</p>
                                    <button className="tp-button" onClick={reset}>Clear filters</button>
                                </div>
                            ) : (
                                <TalentCandidateTable
                                    candidates={result.candidates}
                                    onProfile={setSelected}
                                    onView={handleOpenViewer}
                                    onDownload={handleDownload}
                                    downloadingId={downloadingId}
                                    onCompanyClick={employer => update('company', employer)}
                                    canEdit={canEdit}
                                />
                            )}
                        </section>
                        <p className="tp-directory-note">Roles, skills, experience, and locations are organized into one searchable candidate directory.</p>
                    </>
                ) : null}

                {/* Kept mounted so a search survives a look at the directory and back. */}
                <div hidden={tab !== 'search'}>
                    <PoolSmartSearch onView={handleOpenViewer} onDownload={handleDownload} downloadingId={downloadingId} />
                </div>

                {selected && (
                    <Profile
                        candidate={selected}
                        onClose={() => setSelected(null)}
                        canEdit={canEdit}
                    />
                )}

                {viewingResumeCandidate && (
                    <ResumeViewerModal
                        key={`${viewingResumeCandidate.origin}:${viewingResumeCandidate.id}:${viewingResumeHash}`}
                        candidate={viewingResumeCandidate}
                        initialHash={viewingResumeHash}
                        onClose={() => setViewingResumeCandidate(null)}
                        onDownload={handleDownload}
                        downloadingId={downloadingId}
                        canEdit={canEdit}
                    />
                )}
                <ScrollToTopButton />
            </main>
        </div>
    );
}
