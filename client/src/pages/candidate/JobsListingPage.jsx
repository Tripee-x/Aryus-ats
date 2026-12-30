import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import apiClient from '../../api/apiClient';
import { formatISTDate } from '../../utils/dateUtils';

const SearchIcon = () => <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></svg>;
const LocationIcon = () => <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>;
const BriefcaseIcon = () => <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>;
const ClockIcon = () => <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>;
const ArrowIcon = () => <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>;
const CheckIcon = () => <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>;
const LaptopIcon = () => <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><line x1="2" y1="20" x2="22" y2="20"/></svg>;
const BuildingIcon = () => <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="2" width="16" height="20" rx="2" ry="2"/><path d="M9 22v-4h6v4"/><path d="M8 6h.01"/><path d="M16 6h.01"/><path d="M12 6h.01"/><path d="M12 10h.01"/><path d="M12 14h.01"/><path d="M16 10h.01"/><path d="M16 14h.01"/><path d="M8 10h.01"/><path d="M8 14h.01"/></svg>;
const AwardIcon = () => <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="8" r="7"/><polyline points="8.21 13.89 7 23 12 20 17 23 15.79 13.88"/></svg>;
const CalendarIcon = () => <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>;
const XIcon = () => <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>;

const DEPT_COLORS = { IT:'#7c3aed', Engineering:'#2563eb', Product:'#db2777', Design:'#d97706', Marketing:'#059669', Sales:'#ea580c', Finance:'#0284c7', HR:'#9333ea', Operations:'#16a34a' };
const JOB_TYPE_LABELS = { full_time:'Full time', part_time:'Part time', contract:'Contract', remote:'Remote', internship:'Internship' };
const WORK_MODE_LABELS = { onsite:'Onsite', remote:'Remote', hybrid:'Hybrid' };
const EXP_LEVELS = [
  { id: 'entry', label: 'Entry level (0–1 yrs)' },
  { id: 'junior', label: 'Junior (1–3 yrs)' },
  { id: 'mid', label: 'Mid-level (3–5 yrs)' },
  { id: 'senior', label: 'Senior (5–8 yrs)' },
  { id: 'lead', label: 'Lead / Principal (8+ yrs)' }
];
const DATE_POSTED_OPTIONS = [
  { id: '24h', label: 'Past 24 hours' },
  { id: '7d', label: 'Past week' },
  { id: '30d', label: 'Past month' }
];
const SORT_OPTIONS = [
  { id: 'newest', label: 'Most Recent' },
  { id: 'exp_low', label: 'Experience: Low to High' },
  { id: 'exp_high', label: 'Experience: High to Low' },
  { id: 'title_asc', label: 'Role Title: A to Z' }
];

const JobSkeletonList = () => (
  <div className="mk-job-list">
    {[1, 2, 3, 4, 5].map((i) => (
      <article key={i} className="mk-job-row mk-job-row-skeleton">
        <div className="mk-job-index">
          <span className="mk-skeleton-box" style={{ width: 7, height: 7, borderRadius: '50%', marginTop: 3 }} />
          <span className="mk-skeleton-box" style={{ width: 64, height: 11, borderRadius: 4 }} />
        </div>
        <div className="mk-job-copy">
          <div>
            <span className="mk-skeleton-box" style={{ width: `${45 + (i % 3) * 15}%`, height: 26, borderRadius: 6 }} />
          </div>
          <div style={{ display: 'grid', gap: 6, margin: '10px 0 14px' }}>
            <span className="mk-skeleton-box" style={{ width: '92%', height: 13, borderRadius: 4 }} />
            <span className="mk-skeleton-box" style={{ width: '68%', height: 13, borderRadius: 4 }} />
          </div>
          <div className="mk-job-meta">
            <span className="mk-skeleton-box" style={{ width: 95, height: 16, borderRadius: 4 }} />
            <span className="mk-skeleton-box" style={{ width: 80, height: 16, borderRadius: 4 }} />
            <span className="mk-skeleton-box" style={{ width: 100, height: 16, borderRadius: 4 }} />
          </div>
          <div className="mk-job-skills">
            <span className="mk-skeleton-box" style={{ width: 55, height: 20, borderRadius: 999 }} />
            <span className="mk-skeleton-box" style={{ width: 70, height: 20, borderRadius: 999 }} />
            <span className="mk-skeleton-box" style={{ width: 60, height: 20, borderRadius: 999 }} />
          </div>
        </div>
        <div className="mk-job-action">
          <span className="mk-skeleton-box" style={{ width: 72, height: 11, borderRadius: 4 }} />
          <span className="mk-skeleton-box" style={{ width: 88, height: 16, borderRadius: 4 }} />
        </div>
      </article>
    ))}
  </div>
);

export default function JobsListingPage() {
  const [jobs, setJobs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [options, setOptions] = useState({
    cities: [],
    departments: [],
    skills: [],
    workModes: ['onsite', 'remote', 'hybrid'],
    jobTypes: ['full_time', 'part_time', 'contract', 'remote', 'internship'],
    industries: []
  });
  const [filters, setFilters] = useState({
    search: '',
    location: '',
    department: '',
    jobType: '',
    workMode: '',
    experienceLevel: '',
    datePosted: '',
    skills: '',
    sort: 'newest'
  });
  const [appliedJobMap, setAppliedJobMap] = useState({});
  const [isSticky, setIsSticky] = useState(false);
  const sentinelRef = useRef(null);
  const resultsSectionRef = useRef(null);
  const hasAutoScrolledRef = useRef(false);
  const latestFetchRef = useRef(0);
  const pageMountTimeRef = useRef(Date.now());
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    const onScroll = () => sentinelRef.current && setIsSticky(sentinelRef.current.getBoundingClientRect().top <= 76);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Only auto-scroll down to lose the hero once on first load
  useEffect(() => {
    if (sessionStorage.getItem('hasAutoScrolledJobs') || hasAutoScrolledRef.current) {
      return;
    }

    const cancelOnUserScroll = () => {
      hasAutoScrolledRef.current = true;
      sessionStorage.setItem('hasAutoScrolledJobs', 'true');
    };

    window.addEventListener('wheel', cancelOnUserScroll, { passive: true, once: true });
    window.addEventListener('touchmove', cancelOnUserScroll, { passive: true, once: true });

    const elapsed = Date.now() - pageMountTimeRef.current;
    const remainingTime = Math.max(0, 2000 - elapsed);

    const timer = setTimeout(() => {
      window.removeEventListener('wheel', cancelOnUserScroll);
      window.removeEventListener('touchmove', cancelOnUserScroll);

      if (hasAutoScrolledRef.current || loading || sessionStorage.getItem('hasAutoScrolledJobs')) return;

      const target = sentinelRef.current || resultsSectionRef.current;
      if (target) {
        hasAutoScrolledRef.current = true;
        sessionStorage.setItem('hasAutoScrolledJobs', 'true');
        const rect = target.getBoundingClientRect();
        // Scroll down just enough to lose the hero banner (clearing fixed navbar)
        const offsetPosition = Math.max(0, rect.top + window.pageYOffset - 85);

        window.scrollTo({
          top: offsetPosition,
          behavior: 'smooth'
        });
      }
    }, remainingTime);

    return () => {
      clearTimeout(timer);
      window.removeEventListener('wheel', cancelOnUserScroll);
      window.removeEventListener('touchmove', cancelOnUserScroll);
    };
  }, [loading, jobs.length]);

  const fetchJobs = async (activeFilters = filters) => {
    const fetchId = ++latestFetchRef.current;
    setLoading(true);
    setLoadError('');
    const params = {};
    Object.entries(activeFilters).forEach(([k, v]) => { if (v) params[k] = v; });
    try {
      const res = await apiClient.get('/jobs/public', { params });
      if (fetchId === latestFetchRef.current) setJobs(Array.isArray(res.data) ? res.data : []);
    } catch (err) {
      if (fetchId === latestFetchRef.current) setLoadError(err.response?.data?.error || 'Please check your connection and try again.');
    } finally {
      if (fetchId === latestFetchRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    apiClient.get('/jobs/options')
      .then(res => setOptions({
        cities: res.data?.cities || [],
        departments: res.data?.departments || [],
        skills: res.data?.skills || [],
        workModes: res.data?.workModes || ['onsite', 'remote', 'hybrid'],
        jobTypes: res.data?.jobTypes || ['full_time', 'part_time', 'contract', 'remote', 'internship'],
        industries: res.data?.industries || []
      }))
      .catch(console.error);
  }, []);

  useEffect(() => { fetchJobs(); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- first load; filters fetch for themselves

  useEffect(() => {
    const token = localStorage.getItem('token');
    const user = JSON.parse(localStorage.getItem('user') || '{}');
    if (!token || (user.role && user.role !== 'candidate')) {
      setAppliedJobMap({});
      return;
    }
    apiClient.get('/applications/my')
      .then(res => {
        const map = {};
        (res.data || []).forEach(a => {
          const jid = a.jobId || a.job?.id;
          if (jid) map[jid] = a;
        });
        setAppliedJobMap(map);
      })
      .catch(console.error);
  }, [location.state]);

  const safeParseJSON = (s) => { try { return JSON.parse(s); } catch { return []; } };
  const mergeOptions = (existing, values) => {
    const set = new Set(existing);
    values.forEach(v => { const value = String(v || '').trim(); if (value) set.add(value); });
    return [...set].sort((a, b) => a.localeCompare(b));
  };
  const cityChoices = useMemo(() => mergeOptions(options.cities, [filters.location]), [options.cities, filters.location]);
  const departmentChoices = useMemo(() => mergeOptions(options.departments, [filters.department]), [options.departments, filters.department]);

  const activeFilterCount = [
    filters.location,
    filters.department,
    filters.jobType,
    filters.workMode,
    filters.experienceLevel,
    filters.datePosted,
    filters.skills
  ].filter(Boolean).length;

  const resetFilters = () => {
    const empty = {
      search: '',
      location: '',
      department: '',
      jobType: '',
      workMode: '',
      experienceLevel: '',
      datePosted: '',
      skills: '',
      sort: 'newest'
    };
    setFilters(empty);
    fetchJobs(empty);
  };

  const handleClearFilter = (key) => {
    const updated = { ...filters, [key]: '' };
    setFilters(updated);
    fetchJobs(updated);
  };

  return (
    <div className="mk-jobs-page">
      <header className="mk-jobs-hero">
        <div>
          <span className="mk-eyebrow"><i />Ats Careers</span>
          <h1>Find a role that <em>fits you.</em></h1>
          <p>Browse open roles, see what each one asks for, and follow your application from one account.</p>
        </div>
        <aside>
          <span>Open positions</span>
          <strong>{loading ? <span className="mk-skeleton-box" style={{ width: 68, height: 60, borderRadius: 10, display: 'inline-block', opacity: 0.7 }} /> : loadError ? '–' : String(jobs.length).padStart(2, '0')}</strong>
          <small>Published roles, updated as jobs open and close.</small>
        </aside>
      </header>
      <main className="mk-jobs-main">
        <div ref={sentinelRef} />
        {isSticky && <div className="mk-job-filter-spacer" />}
        <section className={`mk-job-filters ${isSticky ? 'is-sticky' : ''}`}>
          <div className="mk-job-search">
            <SearchIcon />
            <input
              aria-label="Search roles, keywords or skills"
              placeholder="Search roles, keywords or skills"
              value={filters.search}
              onChange={e => setFilters(f => ({ ...f, search: e.target.value }))}
              onKeyDown={e => e.key === 'Enter' && fetchJobs()}
            />
            <button onClick={() => fetchJobs()}>Search <ArrowIcon /></button>
          </div>
          <div className="mk-job-filters-expanded">
            <select aria-label="Location" value={filters.location} onChange={e => { const v = e.target.value; setFilters(f => ({ ...f, location: v })); fetchJobs({ ...filters, location: v }); }}>
              <option value="">All locations</option>
              {cityChoices.map(o => <option key={o} value={o}>{o}</option>)}
            </select>
            <select aria-label="Department" value={filters.department} onChange={e => { const v = e.target.value; setFilters(f => ({ ...f, department: v })); fetchJobs({ ...filters, department: v }); }}>
              <option value="">All departments</option>
              {departmentChoices.map(o => <option key={o} value={o}>{o}</option>)}
            </select>
            <select aria-label="Work mode" value={filters.workMode} onChange={e => { const v = e.target.value; setFilters(f => ({ ...f, workMode: v })); fetchJobs({ ...filters, workMode: v }); }}>
              <option value="">All work modes</option>
              <option value="onsite">Onsite</option>
              <option value="remote">Remote</option>
              <option value="hybrid">Hybrid</option>
            </select>
            <select aria-label="Experience" value={filters.experienceLevel} onChange={e => { const v = e.target.value; setFilters(f => ({ ...f, experienceLevel: v })); fetchJobs({ ...filters, experienceLevel: v }); }}>
              <option value="">All experience</option>
              {EXP_LEVELS.map(exp => <option key={exp.id} value={exp.id}>{exp.label}</option>)}
            </select>
            <select aria-label="Job type" value={filters.jobType} onChange={e => { const v = e.target.value; setFilters(f => ({ ...f, jobType: v })); fetchJobs({ ...filters, jobType: v }); }}>
              <option value="">All job types</option>
              <option value="full_time">Full time</option>
              <option value="part_time">Part time</option>
              <option value="contract">Contract</option>
              <option value="remote">Remote</option>
              <option value="internship">Internship</option>
            </select>
            <select aria-label="Date posted" value={filters.datePosted} onChange={e => { const v = e.target.value; setFilters(f => ({ ...f, datePosted: v })); fetchJobs({ ...filters, datePosted: v }); }}>
              <option value="">Any date posted</option>
              {DATE_POSTED_OPTIONS.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}
            </select>
            <select aria-label="Sort by" value={filters.sort} onChange={e => { const v = e.target.value; setFilters(f => ({ ...f, sort: v })); fetchJobs({ ...filters, sort: v }); }}>
              {SORT_OPTIONS.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </div>

          {/* Active Filter Pills Bar */}
          {activeFilterCount > 0 && (
            <div className="mk-job-active-filters">
              <span className="mk-job-skills-label">Active ({activeFilterCount}):</span>
              {filters.location && (
                <span className="mk-filter-pill">
                  Location: {filters.location}
                  <button type="button" aria-label="Remove location filter" onClick={() => handleClearFilter('location')}><XIcon /></button>
                </span>
              )}
              {filters.department && (
                <span className="mk-filter-pill">
                  Dept: {filters.department}
                  <button type="button" aria-label="Remove department filter" onClick={() => handleClearFilter('department')}><XIcon /></button>
                </span>
              )}
              {filters.workMode && (
                <span className="mk-filter-pill">
                  Work Mode: {WORK_MODE_LABELS[filters.workMode] || filters.workMode}
                  <button type="button" aria-label="Remove work mode filter" onClick={() => handleClearFilter('workMode')}><XIcon /></button>
                </span>
              )}
              {filters.experienceLevel && (
                <span className="mk-filter-pill">
                  Exp: {EXP_LEVELS.find(l => l.id === filters.experienceLevel)?.label || filters.experienceLevel}
                  <button type="button" aria-label="Remove experience filter" onClick={() => handleClearFilter('experienceLevel')}><XIcon /></button>
                </span>
              )}
              {filters.jobType && (
                <span className="mk-filter-pill">
                  Type: {JOB_TYPE_LABELS[filters.jobType] || filters.jobType}
                  <button type="button" aria-label="Remove job type filter" onClick={() => handleClearFilter('jobType')}><XIcon /></button>
                </span>
              )}
              {filters.datePosted && (
                <span className="mk-filter-pill">
                  Date: {DATE_POSTED_OPTIONS.find(d => d.id === filters.datePosted)?.label || filters.datePosted}
                  <button type="button" aria-label="Remove date filter" onClick={() => handleClearFilter('datePosted')}><XIcon /></button>
                </span>
              )}
              {filters.skills && (
                <span className="mk-filter-pill">
                  Skills: {filters.skills}
                  <button type="button" aria-label="Remove skills filter" onClick={() => handleClearFilter('skills')}><XIcon /></button>
                </span>
              )}
              <button className="mk-job-clear" onClick={resetFilters}>Clear all</button>
            </div>
          )}
        </section>

        {/* Application submission success notification */}
        {location.state?.justApplied && (
          <div className="mk-job-success">
            <span><CheckIcon /></span>
            Application submitted. You can follow it under My Applications.
          </div>
        )}

        {/* Already applied banner */}
        {location.state?.alreadyApplied && (
          <div className="mk-job-success" style={{ background: '#ecfdf5', borderColor: '#a7f3d0', color: '#065f46' }}>
            <span><CheckIcon /></span>
            You have already applied for this job.
            {location.state?.applicationId && (
              <button
                onClick={() => navigate(`/candidate/application/${location.state.applicationId}`)}
                style={{ marginLeft: 'auto', background: '#fff', border: '1px solid #6ee7b7', color: '#047857', padding: '4px 10px', borderRadius: '6px', cursor: 'pointer', fontWeight: 600, fontSize: '0.8rem' }}
              >
                View Application <ArrowIcon />
              </button>
            )}
          </div>
        )}

        <section className="mk-job-results" ref={resultsSectionRef}>
          {loading ? (
            <JobSkeletonList />
          ) : loadError ? (
            <div className="mk-job-state" role="alert"><SearchIcon /><h2>Jobs could not be loaded</h2><p>{loadError}</p><button onClick={() => fetchJobs()}>Try again</button></div>
          ) : jobs.length === 0 ? (
            <div className="mk-job-state"><SearchIcon /><h2>No roles found</h2><p>Try adjusting your search or filters.</p><button onClick={resetFilters}>Reset search</button></div>
          ) : (
            <>
              <div className="mk-job-result-head">
                <span>{jobs.length} open position{jobs.length === 1 ? '' : 's'}</span>
                {filters.search && <small>Results for &ldquo;{filters.search}&rdquo;</small>}
              </div>
              <div className="mk-job-list">
                {jobs.map((job) => {
                  const skills = safeParseJSON(job.requiredSkills);
                  const userApp = appliedJobMap[job.id];
                  const isApplied = Boolean(userApp);
                  return (
                    <article
                      key={job.id}
                      className="mk-job-row"
                      onClick={() => navigate(`/jobs/${job.id}`)}
                    >
                      <div className="mk-job-index">
                        <span style={{ background: DEPT_COLORS[job.department] || '#4a7c3f' }} />
                        <small>{job.department || 'General'}</small>
                      </div>
                      <div className="mk-job-copy">
                        <div>
                          <h2><Link to={`/jobs/${job.id}`} onClick={e => e.stopPropagation()}>{job.title}</Link></h2>
                          {job.company?.name && (
                            <span style={{ fontSize: '11px', fontWeight: 700, color: '#4a7c3f', background: '#eaf4e7', padding: '2px 8px', borderRadius: '999px', marginLeft: '6px' }}>
                              {job.company.name}
                            </span>
                          )}
                          {isApplied && <em><CheckIcon />Applied</em>}
                        </div>
                        <p>{job.description}</p>
                        <div className="mk-job-meta">
                          {job.location && <span><LocationIcon />{job.location}</span>}
                          {job.workMode && <span style={{ textTransform: 'capitalize' }}><LaptopIcon />{job.workMode}</span>}
                          <span><BriefcaseIcon />{JOB_TYPE_LABELS[job.jobType] || 'Full time'}</span>
                          {job.minExperience != null && <span><ClockIcon />{job.maxExperience ? `${job.minExperience}–${job.maxExperience}` : `${job.minExperience}+`} years</span>}
                          {job.industryType && <span><BuildingIcon />{job.industryType}</span>}
                        </div>
                        {skills.length > 0 && (
                          <div className="mk-job-skills">
                            {skills.slice(0, 4).map(s => <span key={s}>{s}</span>)}
                            {skills.length > 4 && <span>+{skills.length - 4}</span>}
                          </div>
                        )}
                      </div>
                      <div className="mk-job-action">
                        <small>{formatISTDate(job.createdAt, { month: 'short', day: 'numeric', year: 'numeric' })}</small>
                        <span>View role <ArrowIcon /></span>
                      </div>
                    </article>
                  );
                })}
              </div>
            </>
          )}
        </section>
      </main>
    </div>
  );
}
