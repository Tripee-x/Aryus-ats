import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CompanyLayout } from '../../components/company/CompanySidebar';
import apiClient from '../../api/apiClient';
import { formatISTDate, istToUTC } from '../../utils/dateUtils';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faHandshake, faArrowsRotate, faCheck, faCalendarCheck } from '@fortawesome/free-solid-svg-icons';
import { RefreshCw } from 'lucide-react';
import PageHeader from '../../components/common/PageHeader';
import LoadError from '../../components/common/LoadError';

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

export default function CompanyFollowUpsPage() {
    const navigate = useNavigate();
    const [grouped, setGrouped]     = useState({ overdue: [], today: [], this_week: [], later: [] });
    const [loading, setLoading]     = useState(true);
    const [error, setError]         = useState('');
    const [quickForm, setQuickForm] = useState({ appId: null, note: '', nextFollowUpDate: '' });
    const [quickSaving, setQuickSaving] = useState(false);

    const fetchFollowUps = async () => {
        try {
            setLoading(true);
            setError('');
            const res = await apiClient.get('/applications/upcoming-follow-ups');
            setGrouped(res.data || { overdue: [], today: [], this_week: [], later: [] });
        } catch (err) {
            setError(err.response?.data?.error || 'Failed to load follow-ups');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => { fetchFollowUps(); }, []);

    const totalCount = Object.values(grouped).reduce((sum, arr) => sum + (arr?.length || 0), 0);

    const handleQuickLog = async () => {
        if (!quickForm.note.trim()) return;
        setQuickSaving(true);
        try {
            await apiClient.post(`/applications/${quickForm.appId}/follow-up`, {
                note: quickForm.note,
                nextFollowUpDate: quickForm.nextFollowUpDate ? istToUTC(quickForm.nextFollowUpDate) : null
            });
            setQuickForm({ appId: null, note: '', nextFollowUpDate: '' });
            await fetchFollowUps();
        } catch (err) {
            alert(err.response?.data?.error || 'Failed to log follow-up');
        } finally {
            setQuickSaving(false);
        }
    };

    return (
        <CompanyLayout>
            <div className="space-y-6 pb-12">
                <PageHeader
                    icon={RefreshCw}
                    eyebrow="Company Portal"
                    title="Candidate Follow-ups"
                    subtitle="Track check-ins and log notes for candidates"
                    actions={
                        <div className="flex items-center gap-3 flex-wrap">
                            <span className="text-xs text-slate-500 bg-slate-100 px-2.5 py-1 rounded-full font-medium">{error ? '–' : totalCount} total</span>
                            <button
                                onClick={fetchFollowUps}
                                className="inline-flex items-center gap-2 h-9 px-4 bg-white border border-slate-200 hover:border-slate-300 text-slate-700 font-semibold rounded-xl text-xs transition-colors shadow-xs cursor-pointer"
                            >
                                <FontAwesomeIcon icon={faArrowsRotate} />
                                Refresh
                            </button>
                        </div>
                    }
                />

                {loading ? (
                    <div className="flex items-center justify-center h-60 text-slate-400 text-sm font-medium">Loading follow-ups...</div>
                ) : error ? (
                    <LoadError message={error} onRetry={fetchFollowUps} />
                ) : totalCount === 0 ? (
                    <div className="flex flex-col items-center justify-center py-20 bg-white border border-slate-100 rounded-2xl text-center shadow-xs">
                        <div className="w-14 h-14 rounded-2xl bg-emerald-50 flex items-center justify-center text-emerald-500 text-xl mb-3">
                            <FontAwesomeIcon icon={faCheck} />
                        </div>
                        <div className="font-bold text-slate-800 text-sm mb-1">All caught up!</div>
                        <div className="text-xs text-slate-400 max-w-xs">No pending follow-ups. They appear here when follow-up dates are set for candidates.</div>
                    </div>
                ) : (
                    <div className="flex flex-col gap-6">
                        {Object.entries(GROUP_META).map(([key, meta]) => {
                            const items = grouped[key] || [];
                            if (items.length === 0) return null;
                            return (
                                <div key={key}>
                                    <div className="flex items-center gap-2 mb-3">
                                        <span className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${meta.dotCls}`} />
                                        <h3 className={`text-xs font-bold uppercase tracking-wider ${meta.headCls}`}>{meta.label}</h3>
                                        <span className={`text-[0.68rem] font-bold px-2 py-0.5 rounded-full border ${meta.badgeCls}`}>{items.length}</span>
                                    </div>

                                    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,320px),1fr))] gap-3">
                                        {items.map(app => {
                                            const lastFollowUp = parseStoredJSON(app.followUpNotes, [])[0];
                                            const isExpanded   = quickForm.appId === app.id;
                                            return (
                                                <div
                                                    key={app.id}
                                                    className={`bg-white rounded-2xl border overflow-hidden transition-all shadow-xs ${
                                                        isExpanded ? 'border-indigo-300 ring-2 ring-indigo-100' : 'border-slate-100'
                                                    }`}
                                                >
                                                    <div className="px-4 py-3.5 border-b border-slate-50">
                                                        <div className="flex justify-between items-start gap-2">
                                                            <div className="min-w-0">
                                                                <div className="font-bold text-slate-900 text-sm">{app.candidate?.name || app.candidate?.email || '—'}</div>
                                                                <div className="text-xs text-slate-400 mt-0.5">
                                                                    {app.job?.title || '—'}{app.job?.department ? ` · ${app.job.department}` : ''}
                                                                </div>
                                                            </div>
                                                            {app.nextFollowUpDate && (
                                                                <span className={`text-[0.68rem] font-bold px-2 py-1 rounded-lg border flex-shrink-0 ${meta.badgeCls}`}>
                                                                    <FontAwesomeIcon icon={faCalendarCheck} className="mr-1" />
                                                                    {formatISTDate(app.nextFollowUpDate, { day: 'numeric', month: 'short' })}
                                                                </span>
                                                            )}
                                                        </div>
                                                    </div>

                                                    {lastFollowUp && (
                                                        <div className="px-4 py-2.5 bg-slate-50/60 border-b border-slate-50">
                                                            <div className="text-xs text-slate-600 italic leading-relaxed">"{lastFollowUp.note}"</div>
                                                            <div className="text-[0.65rem] text-slate-400 mt-1 font-semibold">{lastFollowUp.addedByName || 'User'} · {formatISTDate(lastFollowUp.createdAt)}</div>
                                                        </div>
                                                    )}

                                                    <div className="px-4 py-3">
                                                        {isExpanded ? (
                                                            <div className="flex flex-col gap-2">
                                                                <textarea
                                                                    value={quickForm.note}
                                                                    onChange={e => setQuickForm(f => ({ ...f, note: e.target.value }))}
                                                                    aria-label="Follow-up note"
                                                                    placeholder="Follow-up note..."
                                                                    rows={2}
                                                                    autoFocus
                                                                    className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs text-slate-700 outline-none focus:ring-2 focus:ring-indigo-400 resize-none font-[inherit] placeholder:text-slate-400"
                                                                />
                                                                <div className="flex gap-2">
                                                                    <input
                                                                        type="date"
                                                                        aria-label="Next follow-up date"
                                                                        value={quickForm.nextFollowUpDate}
                                                                        onChange={e => setQuickForm(f => ({ ...f, nextFollowUpDate: e.target.value }))}
                                                                        className="flex-1 min-w-0 h-8 px-2.5 rounded-lg border border-slate-200 text-xs text-slate-700 outline-none focus:ring-2 focus:ring-indigo-400"
                                                                    />
                                                                    <button
                                                                        onClick={handleQuickLog}
                                                                        disabled={quickSaving}
                                                                        className="text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 rounded-lg transition-colors disabled:opacity-60 cursor-pointer"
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
                                                                <button
                                                                    onClick={() => setQuickForm({ appId: app.id, note: '', nextFollowUpDate: '' })}
                                                                    className="flex-1 text-xs font-bold text-white bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 py-2 rounded-xl transition-all text-center cursor-pointer"
                                                                >
                                                                    <FontAwesomeIcon icon={faHandshake} className="mr-1.5" />
                                                                    Log Follow-up
                                                                </button>
                                                                <button
                                                                    onClick={() => navigate(`/company/candidate/${app.id}`)}
                                                                    className="text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 px-3 py-2 rounded-xl transition-colors cursor-pointer"
                                                                >
                                                                    View
                                                                </button>
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        </CompanyLayout>
    );
}
