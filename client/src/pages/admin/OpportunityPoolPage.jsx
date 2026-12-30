import { useState, useEffect, createElement } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
    Search, Briefcase, Building2, MapPin,
    ChevronLeft, ChevronRight, X, RefreshCw, Layers,
    BarChart3, ArrowUpRight, Star, SlidersHorizontal, Users,
    Clock, ExternalLink, Filter, Cpu, Eye, Sparkles
} from 'lucide-react';
import AdminSidebar from '../../components/ats/AdminSidebar';
import MultiSelectDropdown from '../../components/ats/MultiSelectDropdown';
import OpportunityPoolInsights from '../../components/ats/OpportunityPoolInsights';
import OpportunityJobDrawer from '../../components/ats/OpportunityJobDrawer';
import PageHeader from '../../components/common/PageHeader';
import OpportunityPoolIcon from '../../components/common/OpportunityPoolIcon';
import { usePermissions } from '../../hooks/usePermissions';
import apiClient from '../../api/apiClient';
import PaginationBar from '../../components/common/PaginationBar';
import ScrollToTopButton from '../../components/common/ScrollToTopButton';
import './OpportunityPoolPage.css';

const initialFilters = {
    search: '',
    company: '',
    location: '',
    skills: [],
    department: '',
    experience: '',
    sort: 'recent'
};

export default function OpportunityPoolPage() {
    const [searchParams, setSearchParams] = useSearchParams();
    const { hasPermission, isAdmin } = usePermissions();
    const canEdit = isAdmin || hasPermission('opportunity_pool', 'edit');

    const urlTab = searchParams.get('tab');
    const [tab, setTabState] = useState(urlTab === 'insights' || urlTab === 'market-insights' ? 'insights' : 'jobs');

    const setTab = (newTab) => {
        setTabState(newTab);
        setSearchParams(prev => {
            const next = new URLSearchParams(prev);
            if (newTab === 'jobs') {
                next.delete('tab');
            } else {
                next.set('tab', newTab);
            }
            return next;
        }, { replace: true });
    };

    useEffect(() => {
        const currentUrlTab = searchParams.get('tab');
        if ((currentUrlTab === 'insights' || currentUrlTab === 'market-insights') && tab !== 'insights') {
            setTabState('insights');
        } else if (!currentUrlTab && tab !== 'jobs') {
            setTabState('jobs');
        }
    }, [searchParams]);
    const [filters, setFilters] = useState(initialFilters);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(15);
    const [stats, setStats] = useState(null);
    const [facets, setFacets] = useState({});
    const [result, setResult] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [overviewError, setOverviewError] = useState('');
    const [refresh, setRefresh] = useState(0);
    const [selectedJob, setSelectedJob] = useState(null);

    // 1. Fetch Stats & Filter Options
    useEffect(() => {
        const controller = new AbortController();
        setOverviewError('');
        Promise.all([
            apiClient.get('/ats/opportunity-pool/stats', { signal: controller.signal }),
            apiClient.get('/ats/opportunity-pool/filters', { signal: controller.signal })
        ])
            .then(([s, f]) => {
                setStats(s.data);
                setFacets(f.data.facets || {});
            })
            .catch((err) => {
                if (!controller.signal.aborted) {
                    setOverviewError(err.response?.data?.error || 'Unable to refresh totals and filter options.');
                }
            });
        return () => controller.abort();
    }, [refresh]);

    // 2. Fetch Directory Jobs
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

                const { data } = await apiClient.get('/ats/opportunity-pool/directory', {
                    params: queryParams,
                    signal: controller.signal
                });
                if (!controller.signal.aborted) {
                    setResult(data);
                }
            } catch (err) {
                if (!controller.signal.aborted) {
                    setError(err.response?.data?.error || 'Unable to load job opportunities. Please retry.');
                }
            } finally {
                if (!controller.signal.aborted) {
                    setLoading(false);
                }
            }
        }, 200);

        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [filters, page, pageSize, refresh]);

    const handlePageSizeChange = (newSize) => {
        setPageSize(newSize);
        setPage(1);
    };

    const update = (key, value) => {
        setFilters(f => ({ ...f, [key]: value }));
        setPage(1);
    };

    const browse = (key, value) => {
        setFilters({ ...initialFilters, [key]: value });
        setPage(1);
        setTab('jobs');
    };

    const reset = () => {
        setFilters(initialFilters);
        setPage(1);
    };

    const total = result?.total ?? stats?.totalJobs ?? 0;

    const activeFilters = Object.entries(filters).filter(([key, value]) => {
        if (key === 'sort') return false;
        if (Array.isArray(value)) return value.length > 0;
        return Boolean(value);
    });

    const selectFilter = (key, label, options) => {
        return (
            <label className="tp-filter-label">
                <span>{label}</span>
                <select value={filters[key]} onChange={e => update(key, e.target.value)}>
                    <option value="">All {label.toLowerCase()}</option>
                    {(options || []).map(o => (
                        <option key={o.value} value={o.value}>
                            {o.value} {o.count != null ? `(${o.count})` : ''}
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
                    icon={OpportunityPoolIcon}
                    eyebrow="Recruitment / Market Intelligence"
                    title="Opportunity Pool"
                    subtitle="Discover active market job descriptions, track hiring companies, and analyze skill demand trends."
                    actions={
                        <div className="flex items-center gap-2 flex-wrap">
                            {!canEdit && (
                                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200" title="You have View-Only access to this module. Requisitions and actions require Edit permissions.">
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

                {/* Section Tabs Toolbar */}
                <div className="tp-section-toolbar">
                    <nav className="tp-tabs" aria-label="Opportunity pool sections">
                        <button
                            aria-pressed={tab === 'jobs'}
                            className={tab === 'jobs' ? 'active' : ''}
                            onClick={() => setTab('jobs')}
                        >
                            <Briefcase size={16} />
                            Job directory
                            <span>{stats?.totalJobs ?? '—'}</span>
                        </button>
                        <button
                            aria-pressed={tab === 'insights'}
                            className={tab === 'insights' ? 'active' : ''}
                            onClick={() => setTab('insights')}
                        >
                            <BarChart3 size={16} />
                            Market insights
                        </button>
                    </nav>
                </div>

                <div className="talent-update">
                    <span>
                        <span className="tp-live-dot" />
                        {stats ? 'Updated ' + new Date(stats.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Loading opportunity overview'}
                    </span>
                    <span>Scraped Market Intelligence · Technical Roles · Live Postings</span>
                </div>

                {/* Top Metrics Cards matching Client pool */}
                <section className="talent-metrics" aria-label="Pool overview">
                    {[
                        ['Total opportunities', stats?.totalJobs ?? total, 'Active aggregated market job descriptions', Briefcase, '', () => browse('search', '')],
                        ['Open positions', stats?.totalOpenings ?? 0, 'Total hiring openings across positions', Users, 'violet', () => browse('search', '')],
                        ['Hiring employers', stats?.totalCompanies ?? 0, 'Normalized active hiring companies', Building2, 'green', () => browse('search', '')],
                        ['Hiring locations', stats?.totalLocations ?? 0, 'Geographic cities and technical hubs', MapPin, 'amber', () => browse('search', '')],
                    ].map(([label, count, help, MetricIcon, tone, action]) => (
                        <div className={'talent-metric ' + tone} key={label}>
                            <div className="talent-metric-top">
                                <span>{label}</span>
                                {createElement(MetricIcon, { size: 18 })}
                            </div>
                            <strong>{count ?? '—'}</strong>
                            <p>{help}</p>
                            <button className="tp-metric-link" onClick={action} aria-label={'View ' + label.toLowerCase()}>
                                <ArrowUpRight size={17} />
                            </button>
                        </div>
                    ))}
                </section>

                {tab === 'insights' ? (
                    <>
                        <section className="tp-pool-insights" aria-label="Opportunity pool highlights">
                            <div
                                className="tp-insight-card cursor-pointer"
                                onClick={() => stats?.topLocations?.[0]?.location && browse('location', stats.topLocations[0].location)}
                            >
                                <span className="tp-insight-icon"><MapPin size={16} /></span>
                                <div>
                                    <small>Top Hiring Hub</small>
                                    <strong>{stats?.topLocations?.[0]?.location || 'Analyzing locations'}</strong>
                                </div>
                                {stats?.topLocations?.[0]?.count != null && <em>{stats.topLocations[0].count} opportunities</em>}
                            </div>
                            <div
                                className="tp-insight-card cursor-pointer"
                                onClick={() => stats?.topEmployers?.[0]?.company && browse('company', stats.topEmployers[0].company)}
                            >
                                <span className="tp-insight-icon purple"><Building2 size={16} /></span>
                                <div>
                                    <small>Most Active Employer</small>
                                    <strong>{stats?.topEmployers?.[0]?.company || 'Analyzing employers'}</strong>
                                </div>
                                {stats?.topEmployers?.[0]?.count != null && <em>{stats.topEmployers[0].count} positions</em>}
                            </div>
                            <div
                                className="tp-insight-card tp-insight-highlight cursor-pointer"
                                onClick={() => stats?.topSkills?.[0]?.skill_name && browse('skills', [stats.topSkills[0].skill_name])}
                            >
                                <span className="tp-insight-icon green"><Sparkles size={16} /></span>
                                <div>
                                    <small>Top Required Skill</small>
                                    <strong>{stats?.topSkills?.[0]?.skill_name || 'Analyzing skills'}</strong>
                                </div>
                                {stats?.topSkills?.[0]?.count != null && <em>{stats.topSkills[0].count} postings</em>}
                                <span className="tp-insight-arrow">→</span>
                            </div>
                        </section>

                        <OpportunityPoolInsights
                            stats={stats}
                            loading={!stats && !overviewError}
                            onApplyFilter={(dimKey, val) => browse(dimKey, val)}
                        />
                    </>
                ) : (
                    <>
                        {facets?.department?.length > 0 && (
                            <div className="tp-role-strip">
                                <span>Explore departments</span>
                                <button
                                    className={!filters.department ? 'active' : ''}
                                    onClick={() => update('department', '')}
                                >
                                    All departments
                                </button>
                                {facets.department.slice(0, 5).map(dept => (
                                    <button
                                        key={dept.value}
                                        className={filters.department === dept.value ? 'active' : ''}
                                        onClick={() => update('department', dept.value)}
                                    >
                                        {dept.value}<small>{dept.count}</small>
                                    </button>
                                ))}
                            </div>
                        )}

                        <section className="talent-directory">
                            {/* Directory Heading */}
                            <div className="talent-directory-heading">
                                <div>
                                    <h2>Find job opportunities <span>{loading ? '—' : result?.total ?? '—'}</span></h2>
                                    <p>Search market job postings, preview full requirements, and inspect required technical skills.</p>
                                </div>
                            <label className="tp-sort">
                                Sort by
                                <select value={filters.sort} onChange={e => update('sort', e.target.value)}>
                                    <option value="recent">Recently observed</option>
                                    <option value="title">Title A–Z</option>
                                    <option value="company">Company A–Z</option>
                                    <option value="experience">Most experienced</option>
                                </select>
                            </label>
                        </div>

                        {/* Search Bar */}
                        <div className="tp-recruiter-search">
                            <Search size={18} />
                            <input
                                aria-label="Search opportunities"
                                value={filters.search}
                                onChange={e => update('search', e.target.value)}
                                placeholder="Search by job title, company name, skill, or keywords…"
                            />
                            <span><SlidersHorizontal size={15} />Filters</span>
                        </div>

                        {/* Filters Grid (5 Columns matching Opportunity Pool filters) */}
                        <div className="tp-recruiter-filters opp-recruiter-filters">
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
                            {selectFilter('department', 'Departments', facets.department || [])}
                            <label className="tp-filter-label">
                                <span>Experience</span>
                                <select value={filters.experience} onChange={e => update('experience', e.target.value)}>
                                    <option value="">Any experience</option>
                                    <option value="0-2">0–2 years (Entry)</option>
                                    <option value="3-5">3–5 years (Mid)</option>
                                    <option value="6-8">6–8 years (Senior)</option>
                                    <option value="9+">9+ years (Lead/Principal)</option>
                                </select>
                            </label>
                        </div>

                        {/* Active Filter Chips */}
                        {activeFilters.length > 0 && (
                            <div className="tp-active-filters">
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
                                            {key === 'experience' ? `${value} yrs exp` : `${value}`}
                                            <X size={12} />
                                            <span className="sr-only">Remove filter</span>
                                        </button>
                                    );
                                })}
                                <button className="tp-text-button" onClick={reset}>
                                    Clear all
                                </button>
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
                                itemLabel="opportunities"
                                loading={loading}
                            />
                        </div>

                        {/* Directory Content */}
                        {loading ? (
                            <div className="opp-empty-state">
                                <RefreshCw className="opp-spin mx-auto mb-2 text-blue-600" size={26} />
                                <h3>Loading opportunities…</h3>
                                <p>Querying external job postings database</p>
                            </div>
                        ) : error ? (
                            <div className="opp-empty-state">
                                <Briefcase className="mx-auto mb-2 text-rose-500" size={26} />
                                <h3>Failed to load job postings</h3>
                                <p>{error}</p>
                                <button className="tp-button tp-primary" onClick={() => setRefresh(v => v + 1)}>
                                    Retry
                                </button>
                            </div>
                        ) : !result?.jobs?.length ? (
                            <div className="opp-empty-state">
                                <Search className="mx-auto mb-2 text-slate-400" size={26} />
                                <h3>No job opportunities match your criteria</h3>
                                <p>Try clearing some filters or searching for different keywords.</p>
                                <button className="tp-button tp-primary" onClick={reset}>
                                    Clear filters
                                </button>
                            </div>
                        ) : (
                            <div className="opp-jobs-grid">
                                {result.jobs.map(job => (
                                    <article
                                        key={job.id}
                                        className="opp-job-card"
                                        onClick={() => setSelectedJob(job)}
                                    >
                                        <div>
                                            <div className="opp-job-top">
                                                <h3 className="opp-job-title">{job.title}</h3>
                                                <span className="opp-job-source-tag">{job.source}</span>
                                            </div>

                                            <div className="opp-job-company-row">
                                                <strong>{job.company}</strong>
                                                {job.companyRating != null && (
                                                    <span className="opp-job-rating">
                                                        <Star size={11} fill="#b45309" color="#b45309" />
                                                        {job.companyRating}
                                                    </span>
                                                )}
                                            </div>

                                            <div className="opp-job-pills">
                                                <span className="opp-job-pill">
                                                    <Briefcase size={12} /> {job.experienceStr}
                                                </span>
                                                {job.locations?.length > 0 && (
                                                    <span className="opp-job-pill">
                                                        <MapPin size={12} /> {job.locations.slice(0, 2).join(', ')}
                                                        {job.locations.length > 2 && ` +${job.locations.length - 2}`}
                                                    </span>
                                                )}
                                                {job.openings > 1 && (
                                                    <span className="opp-job-pill highlight">
                                                        {job.openings} openings
                                                    </span>
                                                )}
                                            </div>

                                            {job.skills?.length > 0 && (
                                                <div className="opp-job-skills-row">
                                                    {job.skills.slice(0, 5).map((sk, i) => (
                                                        <span key={i} className="opp-skill-tag">{sk}</span>
                                                    ))}
                                                    {job.skills.length > 5 && (
                                                        <span className="opp-skill-tag more">
                                                            +{job.skills.length - 5}
                                                        </span>
                                                    )}
                                                </div>
                                            )}
                                        </div>

                                        <div className="opp-job-footer">
                                            <span>Seen {job.postedRaw}</span>
                                            <button
                                                className="opp-view-btn"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    setSelectedJob(job);
                                                }}
                                            >
                                                <span>View details</span>
                                                <ArrowUpRight size={13} />
                                            </button>
                                        </div>
                                    </article>
                                ))}
                            </div>
                        )}
                    </section>
                    </>
                )}

                {/* Full JD Detail Drawer */}
                {selectedJob && (
                    <OpportunityJobDrawer
                        job={selectedJob}
                        onClose={() => setSelectedJob(null)}
                        canEdit={canEdit}
                    />
                )}
                <ScrollToTopButton />
            </main>
        </div>
    );
}
