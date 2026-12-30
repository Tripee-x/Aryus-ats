import { useEffect, useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { AdminLayout } from './AdminDashboardPage';
import { usePermissions } from '../../hooks/usePermissions';
import { RefreshCw } from 'lucide-react';
import { PageHeader } from '../../components/common/PageHeader';
import LoadError from '../../components/common/LoadError';
import apiClient from '../../api/apiClient';
import { formatISTDate } from '../../utils/dateUtils';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
    faHandshake, faArrowsRotate, faCheck, faCalendarCheck, faBuilding,
    faFilter, faSearch, faXmark, faCheckSquare, faSquare,
    faLayerGroup, faRotateLeft,
    faSort,
    faListUl, faTableCellsLarge, faClockRotateLeft
} from '@fortawesome/free-solid-svg-icons';

const GROUP_META = {
    overdue:   { label: 'Overdue',   dotCls: 'bg-red-500',    badgeCls: 'bg-red-50 border-red-200 text-red-700',    headCls: 'text-red-600' },
    today:     { label: 'Due Today', dotCls: 'bg-amber-500',  badgeCls: 'bg-amber-50 border-amber-200 text-amber-700',  headCls: 'text-amber-700' },
    this_week: { label: 'This Week', dotCls: 'bg-blue-500',   badgeCls: 'bg-blue-50 border-blue-200 text-blue-700',   headCls: 'text-blue-700' },
    later:     { label: 'Later',     dotCls: 'bg-slate-400',  badgeCls: 'bg-slate-100 border-slate-200 text-slate-600', headCls: 'text-slate-600' },
};

function parseStoredJSON(value, fallback = []) {
    if (!value) return fallback;
    let parsed = value;
    for (let i = 0; i < 3; i++) {
        if (typeof parsed !== 'string') return parsed;
        try { parsed = JSON.parse(parsed); } catch { return fallback; }
    }
    return parsed;
}

export default function FollowUpsPage() {
    const navigate = useNavigate();
    const { hasPermission, isAdmin } = usePermissions();
    const canEditFollowUps = isAdmin || hasPermission('follow_ups', 'edit');

    const [grouped, setGrouped]         = useState({ overdue: [], today: [], this_week: [], later: [] });
    const [loading, setLoading]         = useState(true);
    const [error, setError]             = useState('');
    const [quickForm, setQuickForm]     = useState({ appId: null, note: '', nextFollowUpDate: '' });
    const [quickSaving, setQuickSaving] = useState(false);

    // Companies and Groups Filter State
    const [companies, setCompanies]             = useState([]);
    const [selectedCompanyId, setSelectedCompanyId] = useState('');
    const [companyGroups, setCompanyGroups]       = useState([]);
    const [loadingGroups, setLoadingGroups]       = useState(false);
    const [selectedGroupIds, setSelectedGroupIds] = useState([]); // array of group ids or groupNames
    const [searchQuery, setSearchQuery]           = useState('');

    // Sorting & View Options State
    const [sortBy, setSortBy]                   = useState('date_asc'); // 'date_asc', 'date_desc', 'name_asc', 'name_desc', 'company_asc', 'role_asc', 'recent_note'
    const [statusFilter, setStatusFilter]       = useState('all'); // 'all', 'overdue', 'today', 'this_week', 'later'
    const [viewMode, setViewMode]               = useState('grouped'); // 'grouped', 'list'

    // Fetch initial follow ups and companies list
    const fetchFollowUps = async () => {
        try {
            setLoading(true);
            const res = await apiClient.get('/applications/upcoming-follow-ups');
            setError('');
            setGrouped(res.data || { overdue: [], today: [], this_week: [], later: [] });
        } catch (err) {
            setError(err.response?.data?.error || 'Failed to load follow-ups');
        } finally {
            setLoading(false);
        }
    };

    const fetchCompanies = async () => {
        try {
            const res = await apiClient.get('/companies');
            setCompanies(res.data || []);
        } catch (err) {
            console.error('[FollowUpsPage] Failed to fetch companies:', err);
        }
    };

    useEffect(() => {
        fetchFollowUps();
        fetchCompanies();
    }, []);

    // When selected company changes, fetch its available groups
    useEffect(() => {
        if (selectedCompanyId) {
            setLoadingGroups(true);
            apiClient.get(`/companies/${selectedCompanyId}/groups`)
                .then(res => {
                    setCompanyGroups(res.data || []);
                    setSelectedGroupIds([]); // Reset group selection on company change
                })
                .catch(err => {
                    console.error('[FollowUpsPage] Failed to load company groups:', err);
                    setCompanyGroups([]);
                    setSelectedGroupIds([]);
                })
                .finally(() => setLoadingGroups(false));
        } else {
            setCompanyGroups([]);
            setSelectedGroupIds([]);
        }
    }, [selectedCompanyId]);

    // Handle Group Multi-Select toggling
    const toggleGroupSelection = (groupId) => {
        setSelectedGroupIds(prev => {
            if (prev.includes(groupId)) {
                return prev.filter(id => id !== groupId);
            } else {
                return [...prev, groupId];
            }
        });
    };

    const handleSelectAllGroups = () => {
        if (selectedGroupIds.length === companyGroups.length) {
            setSelectedGroupIds([]);
        } else {
            setSelectedGroupIds(companyGroups.map(g => g.id));
        }
    };

    const handleClearFilters = () => {
        setSelectedCompanyId('');
        setSelectedGroupIds([]);
        setSearchQuery('');
        setSortBy('date_asc');
        setStatusFilter('all');
    };

    const getAppMeta = (app) => {
        if (!app.nextFollowUpDate) return GROUP_META.later;
        const now = new Date();
        const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const endOfToday = new Date(startOfToday.getTime() + 86400000);
        const endOfWeek = new Date(startOfToday.getTime() + 7 * 86400000);
        const d = new Date(app.nextFollowUpDate);
        if (d < startOfToday) return GROUP_META.overdue;
        if (d < endOfToday) return GROUP_META.today;
        if (d < endOfWeek) return GROUP_META.this_week;
        return GROUP_META.later;
    };

    const sortList = (list) => {
        if (!Array.isArray(list)) return [];
        return [...list].sort((a, b) => {
            switch (sortBy) {
                case 'date_asc': {
                    const dateA = a.nextFollowUpDate ? new Date(a.nextFollowUpDate).getTime() : Infinity;
                    const dateB = b.nextFollowUpDate ? new Date(b.nextFollowUpDate).getTime() : Infinity;
                    return dateA - dateB;
                }
                case 'date_desc': {
                    const dateA = a.nextFollowUpDate ? new Date(a.nextFollowUpDate).getTime() : 0;
                    const dateB = b.nextFollowUpDate ? new Date(b.nextFollowUpDate).getTime() : 0;
                    return dateB - dateA;
                }
                case 'name_asc': {
                    const nameA = (a.candidate?.name || a.candidate?.email || '').toLowerCase();
                    const nameB = (b.candidate?.name || b.candidate?.email || '').toLowerCase();
                    return nameA.localeCompare(nameB);
                }
                case 'name_desc': {
                    const nameA = (a.candidate?.name || a.candidate?.email || '').toLowerCase();
                    const nameB = (b.candidate?.name || b.candidate?.email || '').toLowerCase();
                    return nameB.localeCompare(nameA);
                }
                case 'company_asc': {
                    const compA = (a.job?.company?.name || '').toLowerCase();
                    const compB = (b.job?.company?.name || '').toLowerCase();
                    return compA.localeCompare(compB);
                }
                case 'role_asc': {
                    const roleA = (a.job?.title || '').toLowerCase();
                    const roleB = (b.job?.title || '').toLowerCase();
                    return roleA.localeCompare(roleB);
                }
                case 'recent_note': {
                    const aNotes = parseStoredJSON(a.followUpNotes, []);
                    const bNotes = parseStoredJSON(b.followUpNotes, []);
                    const dateA = aNotes[0]?.createdAt ? new Date(aNotes[0].createdAt).getTime() : 0;
                    const dateB = bNotes[0]?.createdAt ? new Date(bNotes[0].createdAt).getTime() : 0;
                    return dateB - dateA;
                }
                default:
                    return 0;
            }
        });
    };

    const filteredGrouped = useMemo(() => {
        const filterList = (list) => {
            if (!Array.isArray(list)) return [];
            return list.filter(app => {
                const targetCompanyObj = companies.find(c => c.id === selectedCompanyId);
                const targetCompName = (targetCompanyObj?.name || '').toLowerCase().trim();
                const targetCompCode = (targetCompanyObj?.portalAccessCode || '').toLowerCase().trim();

                const appCompanyId = app.job?.companyId || app.job?.company?.id;
                const appCompanyName = (app.job?.company?.name || '').toLowerCase().trim();
                const appCompanyCode = (app.job?.company?.portalAccessCode || '').toLowerCase().trim();

                if (selectedCompanyId) {
                    const matchesComp = (appCompanyId && appCompanyId === selectedCompanyId) ||
                                        (targetCompName && appCompanyName && appCompanyName === targetCompName) ||
                                        (targetCompCode && appCompanyCode && appCompanyCode === targetCompCode);
                    if (!matchesComp) return false;
                }

                if (selectedGroupIds.length > 0) {
                    const appGroupObj = app.job?.group;
                    const appGroupId = app.job?.groupId || appGroupObj?.id;
                    const appGroupCode = appGroupObj?.groupId;
                    const appGroupName = (appGroupObj?.groupName || '').toLowerCase().trim();

                    const matchesGroup = selectedGroupIds.some(selId => {
                        if (selId === '__ungrouped__') return !appGroupId;
                        return selId === appGroupId ||
                               selId === appGroupCode ||
                               (appGroupName && selId.toLowerCase() === appGroupName);
                    });

                    if (!matchesGroup) return false;
                }

                if (searchQuery.trim()) {
                    const q = searchQuery.toLowerCase().trim();
                    const candName = (app.candidate?.name || '').toLowerCase();
                    const candEmail = (app.candidate?.email || '').toLowerCase();
                    const candPhone = (app.candidate?.phone || '').toLowerCase();
                    const jobTitle = (app.job?.title || '').toLowerCase();
                    const compName = (app.job?.company?.name || '').toLowerCase();
                    const grpName = (app.job?.group?.groupName || app.job?.group?.groupId || '').toLowerCase();

                    const matches = candName.includes(q) ||
                                    candEmail.includes(q) ||
                                    candPhone.includes(q) ||
                                    jobTitle.includes(q) ||
                                    compName.includes(q) ||
                                    grpName.includes(q);
                    if (!matches) return false;
                }

                return true;
            });
        };

        return {
            overdue: sortList(filterList(grouped.overdue)),
            today: sortList(filterList(grouped.today)),
            this_week: sortList(filterList(grouped.this_week)),
            later: sortList(filterList(grouped.later)),
        };
    }, [grouped, selectedCompanyId, selectedGroupIds, searchQuery, companies, sortBy]);

    const allFilteredList = useMemo(() => {
        const combined = [
            ...(filteredGrouped.overdue || []),
            ...(filteredGrouped.today || []),
            ...(filteredGrouped.this_week || []),
            ...(filteredGrouped.later || [])
        ];
        return sortList(combined);
    }, [filteredGrouped, sortBy]);

    const displayedItems = useMemo(() => {
        if (statusFilter === 'all') return allFilteredList;
        return filteredGrouped[statusFilter] || [];
    }, [statusFilter, allFilteredList, filteredGrouped]);

    const totalRawCount = Object.values(grouped).reduce((sum, arr) => sum + (arr?.length || 0), 0);
    const totalFilteredCount = allFilteredList.length;

    const hasActiveFilters = Boolean(
        selectedCompanyId ||
        selectedGroupIds.length > 0 ||
        searchQuery.trim() ||
        statusFilter !== 'all' ||
        sortBy !== 'date_asc'
    );
    const selectedCompanyObj = companies.find(c => c.id === selectedCompanyId);

    const handleQuickLog = async () => {
        if (!quickForm.note.trim()) return;
        setQuickSaving(true);
        try {
            await apiClient.post(`/applications/${quickForm.appId}/follow-up`, {
                note: quickForm.note,
                nextFollowUpDate: quickForm.nextFollowUpDate ? quickForm.nextFollowUpDate : null
            });
            setQuickForm({ appId: null, note: '', nextFollowUpDate: '' });
            await fetchFollowUps();
        } catch (err) {
            alert(err.response?.data?.error || 'Failed to log follow-up');
        } finally {
            setQuickSaving(false);
        }
    };

    const renderCandidateCard = (app, meta = null) => {
        const appMeta = meta || getAppMeta(app);
        const lastFollowUp = parseStoredJSON(app.followUpNotes, [])[0];
        const isExpanded   = quickForm.appId === app.id;
        const companyName  = app.job?.company?.name || 'Company';
        const groupName    = app.job?.group?.groupName || app.job?.group?.groupId;

        return (
            <div
                key={app.id}
                className={`bg-white rounded-2xl border overflow-hidden transition-all shadow-[0_1px_4px_rgba(15,23,42,0.06)] ${
                    isExpanded ? 'border-indigo-300 shadow-[0_0_0_3px_rgba(99,102,241,0.07)]' : 'border-slate-200/80 hover:border-slate-300'
                }`}
            >
                <div className="px-4 py-3.5 border-b border-slate-50 space-y-2">
                    <div className="flex justify-between items-start gap-2">
                        <div className="min-w-0">
                            <div className="font-bold text-slate-900 text-sm truncate">{app.candidate?.name || app.candidate?.email || '—'}</div>
                            <div className="text-xs text-slate-500 font-medium mt-0.5 truncate">
                                {app.job?.title || '—'}{app.job?.department ? ` · ${app.job.department}` : ''}
                            </div>
                        </div>
                        {app.nextFollowUpDate && (
                            <span className={`text-[0.68rem] font-bold px-2 py-1 rounded-lg border flex-shrink-0 ${appMeta.badgeCls}`}>
                                <FontAwesomeIcon icon={faCalendarCheck} className="mr-1" />
                                {formatISTDate(app.nextFollowUpDate)}
                            </span>
                        )}
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                        <span className="text-[0.65rem] font-bold px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-700 flex items-center gap-1">
                            <FontAwesomeIcon icon={faBuilding} className="text-slate-400 text-[0.6rem]" />
                            {companyName}
                        </span>
                        {groupName && (
                            <span className="text-[0.65rem] font-bold px-2 py-0.5 rounded-md bg-indigo-50 border border-indigo-200 text-indigo-700 flex items-center gap-1">
                                <FontAwesomeIcon icon={faLayerGroup} className="text-indigo-400 text-[0.6rem]" />
                                {groupName}
                            </span>
                        )}
                    </div>
                </div>

                {lastFollowUp && (
                    <div className="px-4 py-2.5 bg-slate-50/70 border-b border-slate-100">
                        <div className="text-xs text-slate-700 italic leading-relaxed">"{lastFollowUp.note}"</div>
                        <div className="text-[0.65rem] text-slate-400 mt-1 font-medium flex items-center gap-1.5">
                            <FontAwesomeIcon icon={faClockRotateLeft} className="text-[0.6rem]" />
                            <span>{lastFollowUp.addedByName || 'Staff Member'} · {formatISTDate(lastFollowUp.createdAt)}</span>
                        </div>
                    </div>
                )}

                <div className="px-4 py-3">
                    {canEditFollowUps && isExpanded ? (
                        <div className="flex flex-col gap-2">
                            <textarea
                                value={quickForm.note}
                                onChange={e => setQuickForm(f => ({ ...f, note: e.target.value }))}
                                placeholder="Follow-up note..."
                                rows={2}
                                autoFocus
                                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm text-slate-700 outline-none focus:ring-2 focus:ring-indigo-400 resize-none font-[inherit] placeholder:text-slate-400"
                            />
                            <div className="flex gap-2">
                                <input
                                    type="date"
                                    value={quickForm.nextFollowUpDate}
                                    onChange={e => setQuickForm(f => ({ ...f, nextFollowUpDate: e.target.value }))}
                                    className="flex-1 h-8 px-2.5 rounded-lg border border-slate-200 text-xs text-slate-700 outline-none focus:ring-2 focus:ring-indigo-400"
                                />
                                <button
                                    onClick={handleQuickLog}
                                    disabled={quickSaving}
                                    className="text-xs font-semibold text-white bg-gradient-to-r from-indigo-600 to-violet-600 px-3 py-1.5 rounded-lg transition-all disabled:opacity-60 cursor-pointer shadow-xs"
                                >
                                    {quickSaving ? '...' : 'Save'}
                                </button>
                                <button
                                    onClick={() => setQuickForm({ appId: null, note: '', nextFollowUpDate: '' })}
                                    className="text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
                                >
                                    Cancel
                                </button>
                            </div>
                        </div>
                    ) : (
                        <div className="flex gap-2">
                            {canEditFollowUps && (
                                <button
                                    onClick={() => setQuickForm({ appId: app.id, note: '', nextFollowUpDate: '' })}
                                    className="flex-1 text-xs font-semibold text-white bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 py-2 rounded-xl transition-all text-center cursor-pointer shadow-xs flex items-center justify-center gap-1.5"
                                >
                                    <FontAwesomeIcon icon={faHandshake} className="text-xs" />
                                    <span>Log Follow-up</span>
                                </button>
                            )}
                            <button
                                onClick={() => navigate(`/admin/candidate/${app.id}`)}
                                className={`${canEditFollowUps ? 'px-3.5' : 'flex-1'} text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 py-2 rounded-xl transition-colors cursor-pointer text-center`}
                            >
                                View Candidate
                            </button>
                        </div>
                    )}
                </div>
            </div>
        );
    };

    return (
        <AdminLayout>
            <PageHeader
                icon={RefreshCw}
                eyebrow="Post-Hiring Retention"
                title="Follow-ups"
                subtitle="Planned check-ins with candidates, before and after they join"
                actions={
                    <div className="flex items-center gap-3 flex-wrap">
                        <span className="text-xs text-slate-600 bg-slate-100 px-3 py-1.5 rounded-xl font-semibold border border-slate-200">
                            {hasActiveFilters ? `${totalFilteredCount} of ${totalRawCount} candidates` : `${totalRawCount} total candidates`}
                        </span>
                        <button
                            onClick={() => { fetchFollowUps(); fetchCompanies(); }}
                            className="inline-flex items-center gap-2 h-9 px-4 bg-white border border-slate-200 hover:border-slate-300 text-slate-700 font-semibold rounded-xl text-sm transition-colors shadow-xs cursor-pointer"
                        >
                            <FontAwesomeIcon icon={faArrowsRotate} />
                            Refresh
                        </button>
                    </div>
                }
            />

            <div className="bg-white border border-slate-200/90 rounded-2xl p-4 mb-6 shadow-xs space-y-3.5">
                <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3 flex-wrap">
                    <div className="flex items-center gap-2 text-xs font-bold text-slate-800 uppercase tracking-wider">
                        <FontAwesomeIcon icon={faFilter} className="text-indigo-600" />
                        Filter & Sort Follow-ups
                    </div>
                    <div className="flex items-center gap-2">
                        <div className="flex items-center bg-slate-100 p-0.5 rounded-xl border border-slate-200/80 text-xs">
                            <button
                                type="button"
                                onClick={() => setViewMode('grouped')}
                                className={`px-2.5 py-1 rounded-lg font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${
                                    viewMode === 'grouped' ? 'bg-white text-indigo-700 shadow-xs font-bold' : 'text-slate-600 hover:text-slate-900'
                                }`}
                                title="Group by status categories (Overdue, Today, This Week, Later)"
                            >
                                <FontAwesomeIcon icon={faTableCellsLarge} className="text-[0.7rem]" />
                                <span>Grouped</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => setViewMode('list')}
                                className={`px-2.5 py-1 rounded-lg font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${
                                    viewMode === 'list' ? 'bg-white text-indigo-700 shadow-xs font-bold' : 'text-slate-600 hover:text-slate-900'
                                }`}
                                title="View continuous flat list sorted by selected criteria"
                            >
                                <FontAwesomeIcon icon={faListUl} className="text-[0.7rem]" />
                                <span>Flat List</span>
                            </button>
                        </div>

                        {hasActiveFilters && (
                            <button
                                type="button"
                                onClick={handleClearFilters}
                                className="text-xs font-semibold text-rose-600 hover:text-rose-700 bg-rose-50 hover:bg-rose-100 px-2.5 py-1 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer border border-rose-200/60"
                            >
                                <FontAwesomeIcon icon={faRotateLeft} className="text-[0.65rem]" />
                                Reset Filters
                            </button>
                        )}
                    </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                    <div className="md:col-span-4 space-y-1">
                        <label className="block text-[0.68rem] font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                            <FontAwesomeIcon icon={faBuilding} className="text-indigo-500" />
                            1. Filter by Company
                        </label>
                        <select aria-label="1. Filter by Company"
                            value={selectedCompanyId}
                            onChange={e => setSelectedCompanyId(e.target.value)}
                            className="w-full h-10 px-3 text-xs rounded-xl border border-slate-200 bg-slate-50 outline-none focus:bg-white focus:ring-2 focus:ring-indigo-400 font-semibold text-slate-800 transition-all cursor-pointer"
                        >
                            <option value="">All Companies ({companies.length})</option>
                            {companies.map(c => (
                                <option key={c.id} value={c.id}>
                                    {c.name} {c.portalAccessCode ? `(${c.portalAccessCode})` : ''}
                                </option>
                            ))}
                        </select>
                    </div>

                    <div className="md:col-span-4 space-y-1">
                        <label className="block text-[0.68rem] font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                            <FontAwesomeIcon icon={faSort} className="text-indigo-500" />
                            Sort Follow-ups By
                        </label>
                        <select aria-label="Sort Follow-ups By"
                            value={sortBy}
                            onChange={e => setSortBy(e.target.value)}
                            className="w-full h-10 px-3 text-xs rounded-xl border border-slate-200 bg-slate-50 outline-none focus:bg-white focus:ring-2 focus:ring-indigo-400 font-semibold text-slate-800 transition-all cursor-pointer"
                        >
                            <option value="date_asc">📅 Follow-up Date: Earliest / Due First</option>
                            <option value="date_desc">📅 Follow-up Date: Latest / Furthest First</option>
                            <option value="name_asc">🔤 Candidate Name: A → Z</option>
                            <option value="name_desc">🔤 Candidate Name: Z → A</option>
                            <option value="company_asc">🏢 Company Name: A → Z</option>
                            <option value="role_asc">💼 Job Title / Role: A → Z</option>
                            <option value="recent_note">📝 Recently Logged Activity First</option>
                        </select>
                    </div>

                    <div className="md:col-span-4 space-y-1">
                        <label className="block text-[0.68rem] font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                            <FontAwesomeIcon icon={faSearch} className="text-slate-400" />
                            Search Candidate / Role / Details
                        </label>
                        <div className="relative">
                            <input
                                type="text"
                                value={searchQuery}
                                onChange={e => setSearchQuery(e.target.value)}
                                placeholder="Candidate name, email, role, company..."
                                className="w-full h-10 pl-9 pr-9 text-xs rounded-xl border border-slate-200 bg-slate-50 outline-none focus:bg-white focus:ring-2 focus:ring-indigo-400 font-medium text-slate-800 transition-all"
                            />
                            <FontAwesomeIcon icon={faSearch} className="absolute left-3 top-3 text-xs text-slate-400" />
                            {searchQuery && (
                                <button
                                    type="button"
                                    onClick={() => setSearchQuery('')}
                                    className="absolute right-3 top-3 text-xs text-slate-400 hover:text-slate-600 cursor-pointer"
                                >
                                    <FontAwesomeIcon icon={faXmark} />
                                </button>
                            )}
                        </div>
                    </div>
                </div>

                {selectedCompanyId ? (
                    <div className="pt-3 border-t border-slate-100 space-y-2">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                            <label className="text-[0.68rem] font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                                <FontAwesomeIcon icon={faLayerGroup} className="text-indigo-600" />
                                2. Select Groups in {selectedCompanyObj?.name || 'Company'} ({companyGroups.length} available)
                            </label>
                            {companyGroups.length > 0 && (
                                <div className="flex items-center gap-2">
                                    <button
                                        type="button"
                                        onClick={handleSelectAllGroups}
                                        className="text-[0.7rem] font-bold text-indigo-600 hover:text-indigo-700 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-1 rounded-lg transition-colors cursor-pointer border border-indigo-200/60"
                                    >
                                        {selectedGroupIds.length === companyGroups.length ? 'Deselect All Groups' : 'Select All Groups'}
                                    </button>
                                </div>
                            )}
                        </div>
                        {loadingGroups ? (
                            <div className="py-3 text-xs text-slate-400 italic">Loading company groups...</div>
                        ) : companyGroups.length === 0 ? (
                            <div className="py-2.5 px-3 rounded-xl bg-slate-50 border border-slate-200/70 text-xs text-slate-500">
                                No groups configured for {selectedCompanyObj?.name}.
                            </div>
                        ) : (
                            <div className="flex flex-wrap gap-2 pt-1">
                                {companyGroups.map(grp => {
                                    const isSelected = selectedGroupIds.includes(grp.id);
                                    return (
                                        <button
                                            key={grp.id}
                                            type="button"
                                            onClick={() => toggleGroupSelection(grp.id)}
                                            className={`px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-2 transition-all cursor-pointer ${
                                                isSelected
                                                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                                                    : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100 hover:border-slate-300'
                                            }`}
                                        >
                                            <FontAwesomeIcon icon={isSelected ? faCheckSquare : faSquare} className={`text-xs ${isSelected ? 'text-white' : 'text-slate-400'}`} />
                                            <span>{grp.groupName}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                ) : (
                    <div className="pt-2 border-t border-slate-100 text-[0.72rem] text-slate-400 flex items-center gap-1.5">
                        <span>💡 Select a specific company above to view and filter by its associated groups.</span>
                    </div>
                )}

                <div className="pt-2 border-t border-slate-100 flex items-center gap-2 flex-wrap">
                    <span className="text-[0.68rem] font-bold text-slate-400 uppercase tracking-wider mr-1">Due Status:</span>
                    {[
                        { id: 'all', label: 'All Statuses', count: totalFilteredCount },
                        { id: 'overdue', label: 'Overdue', count: filteredGrouped.overdue.length, dotCls: 'bg-red-500' },
                        { id: 'today', label: 'Due Today', count: filteredGrouped.today.length, dotCls: 'bg-amber-500' },
                        { id: 'this_week', label: 'This Week', count: filteredGrouped.this_week.length, dotCls: 'bg-blue-500' },
                        { id: 'later', label: 'Later', count: filteredGrouped.later.length, dotCls: 'bg-slate-400' },
                    ].map(tab => {
                        const isActive = statusFilter === tab.id;
                        return (
                            <button
                                key={tab.id}
                                type="button"
                                onClick={() => setStatusFilter(tab.id)}
                                className={`px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${
                                    isActive
                                        ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                                        : 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700'
                                }`}
                            >
                                {tab.dotCls && <span className={`w-2 h-2 rounded-full ${tab.dotCls}`} />}
                                <span>{tab.label}</span>
                                <span className={`text-[0.62rem] px-1.5 py-0.2 rounded-full font-bold ${
                                    isActive ? 'bg-slate-700 text-white' : 'bg-slate-200 text-slate-600'
                                }`}>
                                    {tab.count}
                                </span>
                            </button>
                        );
                    })}
                </div>

                {hasActiveFilters && (
                    <div className="flex items-center gap-2 pt-2 border-t border-slate-100 text-xs flex-wrap">
                        <span className="text-[0.68rem] font-bold text-slate-400 uppercase tracking-wider">Active Criteria:</span>
                        {selectedCompanyObj && (
                            <span className="inline-flex items-center gap-1.5 bg-indigo-50 border border-indigo-200 text-indigo-800 text-[0.7rem] font-bold px-2.5 py-0.5 rounded-lg">
                                <FontAwesomeIcon icon={faBuilding} className="text-[0.65rem]" />
                                Company: {selectedCompanyObj.name}
                                <button type="button" onClick={() => setSelectedCompanyId('')} className="text-indigo-400 hover:text-indigo-700 cursor-pointer">
                                    <FontAwesomeIcon icon={faXmark} />
                                </button>
                            </span>
                        )}
                        {selectedGroupIds.length > 0 && (
                            <span className="inline-flex items-center gap-1.5 bg-violet-50 border border-violet-200 text-violet-800 text-[0.7rem] font-bold px-2.5 py-0.5 rounded-lg">
                                <FontAwesomeIcon icon={faLayerGroup} className="text-[0.65rem]" />
                                Groups: {selectedGroupIds.length} selected
                                <button type="button" onClick={() => setSelectedGroupIds([])} className="text-violet-400 hover:text-violet-700 cursor-pointer">
                                    <FontAwesomeIcon icon={faXmark} />
                                </button>
                            </span>
                        )}
                        {searchQuery && (
                            <span className="inline-flex items-center gap-1.5 bg-slate-100 border border-slate-200 text-slate-800 text-[0.7rem] font-bold px-2.5 py-0.5 rounded-lg">
                                <FontAwesomeIcon icon={faSearch} className="text-[0.65rem]" />
                                Query: "{searchQuery}"
                                <button type="button" onClick={() => setSearchQuery('')} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                                    <FontAwesomeIcon icon={faXmark} />
                                </button>
                            </span>
                        )}
                        {statusFilter !== 'all' && (
                            <span className="inline-flex items-center gap-1.5 bg-amber-50 border border-amber-200 text-amber-900 text-[0.7rem] font-bold px-2.5 py-0.5 rounded-lg">
                                Status: {statusFilter.replace('_', ' ').toUpperCase()}
                                <button type="button" onClick={() => setStatusFilter('all')} className="text-amber-500 hover:text-amber-800 cursor-pointer">
                                    <FontAwesomeIcon icon={faXmark} />
                                </button>
                            </span>
                        )}
                        {sortBy !== 'date_asc' && (
                            <span className="inline-flex items-center gap-1.5 bg-slate-100 border border-slate-200 text-slate-800 text-[0.7rem] font-bold px-2.5 py-0.5 rounded-lg">
                                <FontAwesomeIcon icon={faSort} className="text-[0.65rem]" />
                                Sort: {sortBy.replace('_', ' ')}
                                <button type="button" onClick={() => setSortBy('date_asc')} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                                    <FontAwesomeIcon icon={faXmark} />
                                </button>
                            </span>
                        )}
                    </div>
                )}
            </div>

            {error ? <LoadError message={error} onRetry={fetchFollowUps} /> : loading ? (
                <div className="flex items-center justify-center h-60 text-slate-400 text-sm">Loading follow-ups...</div>
            ) : totalRawCount === 0 ? (
                <div className="flex flex-col items-center justify-center py-24 text-center">
                    <div className="w-14 h-14 rounded-2xl bg-emerald-50 flex items-center justify-center text-emerald-500 text-2xl mb-4">
                        <FontAwesomeIcon icon={faCheck} />
                    </div>
                    <div className="font-semibold text-slate-700 mb-1">All caught up!</div>
                    <div className="text-sm text-slate-400 max-w-xs">No pending follow-ups. They appear here once a candidate is marked hired and a follow-up date is set.</div>
                </div>
            ) : totalFilteredCount === 0 ? (
                <div className="flex flex-col items-center justify-center py-20 text-center bg-white border border-slate-100 rounded-2xl p-8 shadow-xs">
                    <div className="w-12 h-12 rounded-2xl bg-indigo-50 flex items-center justify-center text-indigo-500 text-xl mb-3">
                        <FontAwesomeIcon icon={faFilter} />
                    </div>
                    <div className="font-bold text-slate-800 mb-1">No follow-ups match the selected filters</div>
                    <p className="text-xs text-slate-400 max-w-sm mb-4">
                        Try changing the selected company, groups, or due status, or clear the search query.
                    </p>
                    <button
                        type="button"
                        onClick={handleClearFilters}
                        className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs shadow-xs transition-all cursor-pointer"
                    >
                        Clear All Filters
                    </button>
                </div>
            ) : viewMode === 'list' || statusFilter !== 'all' ? (
                <div className="space-y-4">
                    <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-600 uppercase tracking-wider">
                            Showing {displayedItems.length} Candidate Follow-ups
                        </span>
                    </div>
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(340px,1fr))] gap-3.5">
                        {displayedItems.map(app => renderCandidateCard(app))}
                    </div>
                </div>
            ) : (
                <div className="flex flex-col gap-8">
                    {Object.entries(GROUP_META).map(([key, meta]) => {
                        const items = filteredGrouped[key] || [];
                        if (items.length === 0) return null;
                        return (
                            <div key={key}>
                                <div className="flex items-center gap-2.5 mb-4">
                                    <span className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${meta.dotCls}`} />
                                    <h3 className={`text-[0.78rem] font-bold uppercase tracking-wider ${meta.headCls}`}>{meta.label}</h3>
                                    <span className={`text-[0.7rem] font-bold px-2 py-0.5 rounded-full border ${meta.badgeCls}`}>{items.length}</span>
                                </div>

                                <div className="grid grid-cols-[repeat(auto-fill,minmax(340px,1fr))] gap-3.5">
                                    {items.map(app => renderCandidateCard(app, meta))}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </AdminLayout>
    );
}
