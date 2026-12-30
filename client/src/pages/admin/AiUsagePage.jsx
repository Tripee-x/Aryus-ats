import { useEffect, useState, useCallback } from 'react';
import AdminSidebar from '../../components/ats/AdminSidebar';
import LoadError from '../../components/common/LoadError';
import PageHeader from '../../components/common/PageHeader';
import apiClient from '../../api/apiClient';
import { formatISTDateTime } from '../../utils/dateUtils';
import { formatInr } from '../../utils/money';
import { balanceMessage, modelRateText } from './aiUsageView';
import {
    Cpu, Zap, IndianRupee, BarChart3, RefreshCw, Settings2,
    ChevronDown, Clock, FileText, Video, MessageSquare, Brain,
    Mic, TrendingUp, AlertCircle, CheckCircle2, Loader2,
    ArrowUpDown, Filter, ChevronLeft, ChevronRight,
} from 'lucide-react';

// ── Feature metadata ──────────────────────────────────────────────────────────
const FEATURE_META = {
    interview_chat:  { label: 'Interview Chat',    icon: MessageSquare, color: 'text-indigo-600',  bg: 'bg-indigo-50',  border: 'border-indigo-200' },
    mcq_gen:         { label: 'MCQ Generation',    icon: FileText,      color: 'text-violet-600',  bg: 'bg-violet-50',  border: 'border-violet-200' },
    video_analysis:  { label: 'Video Analysis',    icon: Video,         color: 'text-blue-600',    bg: 'bg-blue-50',    border: 'border-blue-200'   },
    video_question:  { label: 'Video Questions',   icon: Video,         color: 'text-cyan-600',    bg: 'bg-cyan-50',    border: 'border-cyan-200'   },
    topics_gen:      { label: 'Topic Generation',  icon: Brain,         color: 'text-teal-600',    bg: 'bg-teal-50',    border: 'border-teal-200'   },
    report_gen:      { label: 'Report Generation', icon: BarChart3,     color: 'text-emerald-600', bg: 'bg-emerald-50', border: 'border-emerald-200'},
    transcription:   { label: 'Transcription',     icon: Mic,           color: 'text-rose-600',    bg: 'bg-rose-50',    border: 'border-rose-200'   },
    jd_parse:        { label: 'JD Parsing',        icon: FileText,      color: 'text-amber-600',   bg: 'bg-amber-50',   border: 'border-amber-200'  },
    resume_parse:    { label: 'Resume Parsing',    icon: FileText,      color: 'text-orange-600',  bg: 'bg-orange-50',  border: 'border-orange-200' },
    ats_relevance:   { label: 'ATS Relevance',     icon: Cpu,           color: 'text-lime-700',    bg: 'bg-lime-50',    border: 'border-lime-200'   },
    ats_summary:     { label: 'ATS Summary',       icon: Brain,         color: 'text-green-600',   bg: 'bg-green-50',   border: 'border-green-200'  },
    tts_gen:         { label: 'Text-to-Speech',    icon: Mic,           color: 'text-pink-600',    bg: 'bg-pink-50',    border: 'border-pink-200'   },
    question_classify: { label: 'Q. Classify',     icon: Zap,           color: 'text-slate-600',   bg: 'bg-slate-50',   border: 'border-slate-200'  },
};
const getFeatureMeta = (key) => FEATURE_META[key] || { label: key, icon: Zap, color: 'text-slate-600', bg: 'bg-slate-50', border: 'border-slate-200' };

const RANGES = [
    { value: 'today', label: 'Today' },
    { value: '7d',    label: 'Last 7 days' },
    { value: '30d',   label: 'Last 30 days' },
];

// Every amount on this screen is rupees; the server converts, this only formats.
const fmtCost = formatInr;
const fmtTokens = (n) =>
    n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M`
    : n >= 1_000   ? `${(n / 1_000).toFixed(1)}K`
    : String(n);

// The list spans two providers now, so a model id is "<provider>:<model>" and a
// bare model name no longer says who hosts it. The id is an internal key — every
// place that used to print it raw goes through these.
const PROVIDER_LABEL = { groq: 'Groq', deepseek: 'DeepSeek' };
const providerLabel = (provider) => PROVIDER_LABEL[provider] || provider;
const modelLabel = (id, models) =>
    models?.find(m => m.id === id)?.name || String(id || '').split(':').pop() || '—';

// ── Stat card ─────────────────────────────────────────────────────────────────
function StatCard({ icon: Icon, label, value, sub, iconCls, loading }) {
    return (
        <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)] flex items-center gap-4">
            <div className={`w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0 ${iconCls}`}>
                <Icon size={20} />
            </div>
            <div className="flex-1 min-w-0">
                <p className="text-[0.68rem] font-bold uppercase tracking-wider text-slate-400 mb-1">{label}</p>
                {loading
                    ? <div className="h-7 w-24 bg-slate-100 animate-pulse rounded" />
                    : <p className="text-2xl font-black text-slate-900 leading-none">{value}</p>}
                {sub && !loading && <p className="text-xs text-slate-400 mt-1">{sub}</p>}
            </div>
        </div>
    );
}

// ── Mini bar chart (daily) ────────────────────────────────────────────────────
function DailyChart({ daily, loading }) {
    if (loading) return <div className="h-32 bg-slate-50 rounded-xl animate-pulse" />;
    const entries = Object.entries(daily || {}).sort(([a], [b]) => a.localeCompare(b)).slice(-14);
    if (!entries.length) return (
        <div className="h-32 flex items-center justify-center text-slate-400 text-sm bg-slate-50 rounded-xl border border-dashed border-slate-200">
            No data for this period
        </div>
    );
    const maxCost = Math.max(...entries.map(([, v]) => v.costInr), 0.0001);
    return (
        <div className="flex items-end gap-1 h-32">
            {entries.map(([day, v]) => {
                const pct = (v.costInr / maxCost) * 100;
                return (
                    <div key={day} className="flex-1 flex flex-col items-center gap-1 group relative">
                        <div className="w-full bg-indigo-100 hover:bg-indigo-400 rounded-t transition-colors" style={{ height: `${Math.max(pct, 4)}%` }} />
                        <span className="text-[0.55rem] text-slate-400 rotate-[-45deg] origin-top-left whitespace-nowrap hidden group-hover:block absolute -bottom-5 left-1/2">
                            {day.slice(5)} · {fmtCost(v.costInr)}
                        </span>
                    </div>
                );
            })}
        </div>
    );
}

// ── Model selector modal ──────────────────────────────────────────────────────
function ModelSelector({ activeModel, models, onSave, saving }) {
    const [selected, setSelected] = useState(activeModel);

    return (
        <div className="flex flex-col gap-3">
            {models.map(m => {
                const isCurrent = m.id === activeModel;
                const isSelected = m.id === selected;
                return (
                    <div
                        key={m.id}
                        onClick={() => setSelected(m.id)}
                        className={`p-4 rounded-xl border-2 cursor-pointer transition-all ${isSelected ? 'border-indigo-500 bg-indigo-50' : 'border-slate-200 bg-white hover:border-slate-300'}`}
                    >
                        <div className="flex items-center justify-between mb-1.5">
                            <div className="flex items-center gap-2">
                                <span className="text-sm font-bold text-slate-900">{m.name}</span>
                                {m.provider && (
                                    <span className="px-2 py-0.5 bg-slate-100 text-slate-600 text-[0.65rem] font-bold rounded-full border border-slate-200">{providerLabel(m.provider)}</span>
                                )}
                                {isCurrent && (
                                    <span className="px-2 py-0.5 bg-emerald-100 text-emerald-700 text-[0.65rem] font-bold rounded-full border border-emerald-200">Active</span>
                                )}
                            </div>
                            <div className={`w-4 h-4 rounded-full border-2 flex items-center justify-center flex-shrink-0 ${isSelected ? 'border-indigo-500 bg-indigo-500' : 'border-slate-300'}`}>
                                {isSelected && <div className="w-2 h-2 rounded-full bg-white" />}
                            </div>
                        </div>
                        <div className="flex items-center gap-4 text-xs text-slate-500">
                            <span className="flex items-center gap-1">
                                <IndianRupee size={11} />
                                {modelRateText(m.pricingInr)}
                            </span>
                            <span className="flex items-center gap-1">
                                <Brain size={11} />
                                {(m.contextWindow / 1000).toFixed(0)}K ctx
                            </span>
                        </div>
                    </div>
                );
            })}
            <button
                onClick={() => onSave(selected)}
                disabled={saving || selected === activeModel}
                className="mt-2 w-full h-10 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold rounded-xl text-sm transition-all flex items-center justify-center gap-2"
            >
                {saving ? <><Loader2 size={16} className="animate-spin" /> Saving…</> : 'Apply Model'}
            </button>
        </div>
    );
}

// ── Main page ─────────────────────────────────────────────────────────────────
export default function AiUsagePage() {
    const [range, setRange]             = useState('30d');
    const [stats, setStats]             = useState(null);
    const [logs, setLogs]               = useState([]);
    const [logTotal, setLogTotal]       = useState(0);
    const [logPage, setLogPage]         = useState(1);
    const [logPages, setLogPages]       = useState(1);
    const [featureFilter, setFeatureFilter] = useState('');
    const [config, setConfig]           = useState(null);
    const [balance, setBalance]         = useState(null);
    const [loading, setLoading]         = useState(true);
    const [logsLoading, setLogsLoading] = useState(false);
    const [saving, setSaving]           = useState(false);
    const [toast, setToast]             = useState(null);
    const [showModelConfig, setShowModelConfig] = useState(false);

    const showToast = (msg, type = 'success') => {
        setToast({ msg, type });
        setTimeout(() => setToast(null), 3500);
    };

    const [statsError, setStatsError] = useState('');
    const [logsError, setLogsError] = useState('');
    const loadStats = useCallback(async () => {
        setLoading(true);
        try {
            const [statsRes, cfgRes] = await Promise.all([
                apiClient.get(`/ai-usage/stats?range=${range}`),
                apiClient.get('/ai-usage/config'),
            ]);
            setStats(statsRes.data);
            setStatsError('');
            setConfig(cfgRes.data);
        } catch (err) {
            setStatsError(err.response?.data?.error || 'The usage figures could not be loaded.');
        } finally {
            setLoading(false);
        }
    }, [range]);

    const loadLogs = useCallback(async () => {
        setLogsLoading(true);
        try {
            const params = new URLSearchParams({ page: logPage, limit: 20 });
            if (featureFilter) params.set('feature', featureFilter);
            const res = await apiClient.get(`/ai-usage/logs?${params}`);
            setLogs(res.data.logs || []);
            setLogsError('');
            setLogTotal(res.data.total || 0);
            setLogPages(res.data.pages || 1);
        } catch (err) {
            setLogsError(err.response?.data?.error || 'The logs could not be loaded.');
        } finally {
            setLogsLoading(false);
        }
    }, [logPage, featureFilter]);

    useEffect(() => { loadStats(); }, [loadStats]);
    useEffect(() => { loadLogs(); }, [loadLogs]);

    // AI balance watchdog — read-only, no live model
    // call: just the last figure the server-side monitor polled (index.js).
    useEffect(() => {
        let cancelled = false;
        apiClient.get('/ai-usage/balance')
            .then((res) => { if (!cancelled) setBalance(res.data); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, []);

    const handleModelSave = async (model) => {
        setSaving(true);
        try {
            await apiClient.put('/ai-usage/config', { model });
            setConfig(c => ({ ...c, activeModel: model }));
            setStats(s => s ? { ...s, activeModel: model } : s);
            setShowModelConfig(false);
            showToast(`Model switched to ${modelLabel(model, config?.availableModels)}`);
        } catch (err) {
            showToast(err.response?.data?.error || 'Failed to update model', 'error');
        } finally {
            setSaving(false);
        }
    };

    const activeModelMeta = config?.availableModels?.find(m => m.id === config?.activeModel);

    return (
        <div className="flex min-h-screen bg-slate-50">
            <AdminSidebar />
            <main className="ml-[220px] flex-1 p-8 max-w-[1400px]">

                {/* Toast */}
                {toast && (
                    <div className={`fixed top-5 right-5 z-50 flex items-center gap-2 px-4 py-3 rounded-xl shadow-lg text-sm font-semibold border ${
                        toast.type === 'error'
                            ? 'bg-red-50 text-red-700 border-red-200'
                            : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    }`}>
                        {toast.type === 'error' ? <AlertCircle size={16} /> : <CheckCircle2 size={16} />}
                        {toast.msg}
                    </div>
                )}

                {/* ── Standard Page Header ── */}
                <PageHeader
                    icon={Cpu}
                    eyebrow="System Operations"
                    title="AI Usage & Cost"
                    subtitle="Monitor token consumption, estimated costs, and manage your LLM model."
                    actions={
                        <div className="flex items-center gap-2 flex-wrap">
                            {/* Range selector */}
                            <div className="flex bg-white border border-slate-200 rounded-xl p-1 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                                {RANGES.map(r => (
                                    <button
                                        key={r.value}
                                        onClick={() => setRange(r.value)}
                                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                                            range === r.value
                                                ? 'bg-indigo-600 text-white shadow-sm'
                                                : 'text-slate-500 hover:text-slate-800'
                                        }`}
                                    >
                                        {r.label}
                                    </button>
                                ))}
                            </div>
                            <button
                                onClick={loadStats}
                                disabled={loading}
                                className="p-2 rounded-xl bg-white border border-slate-200 text-slate-500 hover:text-slate-800 shadow-[0_1px_4px_rgba(15,23,42,0.06)] transition-all cursor-pointer"
                                title="Refresh"
                            >
                                <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
                            </button>
                        </div>
                    }
                />

                {/* ── AI balance banner ──
                    `low` is the server monitor's own verdict against
                    AI_BALANCE_ALERT_INR, so this banner and the alert email
                    use one threshold, not two copies of it. */}
                {balance?.low && (
                    <div className="flex items-center gap-2 px-4 py-3 mb-6 rounded-xl bg-red-50 text-red-700 border border-red-200 text-sm font-semibold">
                        <AlertCircle size={16} className="flex-shrink-0" />
                        {balanceMessage(balance)}
                    </div>
                )}

                {statsError && <div className="mb-6"><LoadError message={statsError} onRetry={loadStats} /></div>}

                {/* ── Top stat cards ── */}
                <div className="grid grid-cols-4 gap-4 mb-6">
                    <StatCard icon={Zap}         label="Total API Calls"     value={stats?.totalCalls ?? '—'}             sub="in selected period"         iconCls="bg-indigo-50 text-indigo-600"  loading={loading} />
                    <StatCard icon={Brain}        label="Total Tokens"        value={stats ? fmtTokens(stats.totalTokens ?? 0) : '—'}   sub={stats && `${fmtTokens(stats?.promptTokens ?? 0)} in · ${fmtTokens(stats?.completionTokens ?? 0)} out`} iconCls="bg-violet-50 text-violet-600" loading={loading} />
                    <StatCard icon={IndianRupee}   label="Est. Cost"     value={stats ? fmtCost(stats.estimatedCostInr ?? 0) : '—'} sub={
                        /* Summed per call in rupees by the server, at the rate stored on each call,
                           so a later rate change cannot restate what last month cost. */
                        stats?.cacheSavingsInr ? `${fmtCost(stats.cacheSavingsInr)} saved by prompt caching` : 'estimated, in rupees'
                    } iconCls="bg-emerald-50 text-emerald-600" loading={loading} />
                    <StatCard icon={Cpu}          label="Active Model"        value={loading ? '—' : (activeModelMeta?.name?.split(' ').slice(0, 3).join(' ') || modelLabel(stats?.activeModel, config?.availableModels))} sub="click Model Config to change" iconCls="bg-amber-50 text-amber-600" loading={false} />
                </div>

                {/* Rubric builds: every call of one compile shares an id, so
                    they can be counted, failed builds included. Older rows carry no
                    id and are shown apart rather than guessed into builds. */}
                {!loading && stats?.compiles && (stats.compiles.count > 0 || stats.compiles.unattributedCalls > 0) && (
                    <p className="text-xs text-slate-500 -mt-3 mb-6">
                        Rubric builds in this period: <span className="font-semibold text-slate-700">{stats.compiles.count}</span>
                        {' '}({stats.compiles.calls} calls, {fmtCost(stats.compiles.costInr)})
                        {stats.compiles.unattributedCalls > 0 && ` · ${stats.compiles.unattributedCalls} older build calls (${fmtCost(stats.compiles.unattributedCostInr)}) predate build tracking`}
                    </p>
                )}

                {/* ── Model config + chart row ── */}
                <div className="grid grid-cols-[1fr_1.6fr] gap-5 mb-6">

                    {/* Model config card */}
                    <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] p-5 flex flex-col">
                        <div className="flex items-center justify-between mb-4">
                            <div className="flex items-center gap-2">
                                <div className="w-8 h-8 rounded-xl bg-amber-50 flex items-center justify-center text-amber-600">
                                    <Settings2 size={16} />
                                </div>
                                <div>
                                    <p className="text-sm font-bold text-slate-800">Model Configuration</p>
                                    <p className="text-xs text-slate-400">Applied to all AI interview rounds</p>
                                </div>
                            </div>
                            <button
                                onClick={() => setShowModelConfig(v => !v)}
                                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-indigo-600 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg transition-all"
                            >
                                <Settings2 size={12} />
                                {showModelConfig ? 'Close' : 'Change Model'}
                            </button>
                        </div>

                        {!showModelConfig ? (
                            <div className="flex-1 flex flex-col gap-3">
                                {/* The stored pick can stop being reachable — Groq decommissioned a
                                    model, or it needs an enterprise plan this account does not have.
                                    The interview stack itself already falls
                                    back to the default model for every call (services/groq.js); this
                                    banner is what makes that silent fallback visible here instead. */}
                                {config && config.activeModelAvailable === false && (
                                    <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-800">
                                        <AlertCircle size={14} className="mt-0.5 shrink-0" />
                                        <span>
                                            <strong>{modelLabel(config.activeModel, null) || config.activeModel}</strong> is no
                                            longer available. Interview calls are currently falling back to{' '}
                                            <strong>{modelLabel(config.fallbackModel, config.availableModels)}</strong>.
                                            Pick an available model below.
                                        </span>
                                    </div>
                                )}
                                {/* Current model info */}
                                <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
                                    <div className="flex items-center gap-2 mb-2">
                                        <span className="w-2 h-2 rounded-full bg-emerald-500" />
                                        <span className="text-xs font-bold text-slate-600 uppercase tracking-wide">Current Model</span>
                                    </div>
                                    {loading ? <div className="h-5 w-40 bg-slate-100 rounded animate-pulse" /> : (
                                        <>
                                            <p className="text-sm font-black text-slate-900">{activeModelMeta?.name || modelLabel(stats?.activeModel, config?.availableModels)}</p>
                                            {activeModelMeta && (
                                                <div className="flex items-center gap-3 mt-1.5 text-xs text-slate-500">
                                                    <span>{providerLabel(activeModelMeta.provider)}</span>
                                                    <span>·</span>
                                                    <span>{formatInr(activeModelMeta.pricingInr?.input)}/M input</span>
                                                    <span>·</span>
                                                    <span>{formatInr(activeModelMeta.pricingInr?.output)}/M output</span>
                                                    <span>·</span>
                                                    <span>{(activeModelMeta.contextWindow / 1000).toFixed(0)}K ctx</span>
                                                </div>
                                            )}
                                        </>
                                    )}
                                </div>
                                {/* Pricing breakdown note */}
                                <div className="bg-indigo-50 border border-indigo-100 rounded-xl p-3 text-xs text-indigo-700 leading-relaxed">
                                    <strong>Provider pricing:</strong> Each AI interview round consumes tokens. Cost = (prompt tokens × input rate + completion tokens × output rate) ÷ 1M, shown in rupees.
                                </div>
                            </div>
                        ) : (
                            <div className="flex-1 overflow-y-auto">
                                {config ? (
                                    <ModelSelector
                                        key={config.activeModel}
                                        activeModel={config.activeModel}
                                        models={config.availableModels}
                                        onSave={handleModelSave}
                                        saving={saving}
                                    />
                                ) : (
                                    <div className="flex items-center justify-center h-24 text-slate-400">
                                        <Loader2 size={20} className="animate-spin mr-2" /> Loading…
                                    </div>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Daily usage chart */}
                    <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] p-5">
                        <div className="flex items-center justify-between mb-4">
                            <div className="flex items-center gap-2">
                                <div className="w-8 h-8 rounded-xl bg-indigo-50 flex items-center justify-center text-indigo-600">
                                    <TrendingUp size={16} />
                                </div>
                                <div>
                                    <p className="text-sm font-bold text-slate-800">Daily Cost Trend</p>
                                    <p className="text-xs text-slate-400">Estimated rupees per day</p>
                                </div>
                            </div>
                        </div>
                        <DailyChart daily={stats?.daily} loading={loading} />
                    </div>
                </div>

                {/* ── Feature breakdown ── */}
                <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] p-5 mb-6">
                    <div className="flex items-center gap-2 mb-4">
                        <div className="w-8 h-8 rounded-xl bg-violet-50 flex items-center justify-center text-violet-600">
                            <BarChart3 size={16} />
                        </div>
                        <div>
                            <p className="text-sm font-bold text-slate-800">Usage by Feature</p>
                            <p className="text-xs text-slate-400">Breakdown of AI calls by interview feature</p>
                        </div>
                    </div>

                    {loading ? (
                        <div className="grid grid-cols-4 gap-3">
                            {[1,2,3,4].map(i => <div key={i} className="h-20 bg-slate-50 rounded-xl animate-pulse" />)}
                        </div>
                    ) : !stats?.byFeature || !Object.keys(stats.byFeature).length ? (
                        <div className="text-center py-10 text-slate-400 text-sm border border-dashed border-slate-200 rounded-xl">
                            No usage data for this period yet. Data appears here as AI interviews are conducted.
                        </div>
                    ) : (
                        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                            {Object.entries(stats.byFeature)
                                .sort(([, a], [, b]) => b.costInr - a.costInr)
                                .map(([key, v]) => {
                                    const meta = getFeatureMeta(key);
                                    const Icon = meta.icon;
                                    return (
                                        <div key={key} className={`p-4 rounded-xl border ${meta.bg} ${meta.border}`}>
                                            <div className="flex items-center gap-2 mb-2">
                                                <Icon size={14} className={meta.color} />
                                                <span className={`text-xs font-bold ${meta.color}`}>{meta.label}</span>
                                            </div>
                                            <p className="text-lg font-black text-slate-900">{v.calls} <span className="text-xs font-normal text-slate-400">calls</span></p>
                                            <p className="text-xs text-slate-500 mt-0.5">{fmtTokens(v.tokens)} tokens</p>
                                            <p className={`text-xs font-bold mt-1 ${meta.color}`}>{fmtCost(v.costInr)}</p>
                                        </div>
                                    );
                                })}
                        </div>
                    )}
                </div>

                {/* ── Recent logs table ── */}
                <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] overflow-hidden">
                    <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
                        <div className="flex items-center gap-2">
                            <div className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-slate-600">
                                <Clock size={15} />
                            </div>
                            <div>
                                <p className="text-sm font-bold text-slate-800">Recent Calls</p>
                                <p className="text-xs text-slate-400">{logTotal} total records</p>
                            </div>
                        </div>
                        <div className="flex items-center gap-2">
                            <div className="relative">
                                <Filter size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                                <select
                                    className="h-8 pl-7 pr-8 text-xs border border-slate-200 rounded-lg bg-white text-slate-700 outline-none focus:border-indigo-400 appearance-none"
                                    value={featureFilter}
                                    onChange={e => { setFeatureFilter(e.target.value); setLogPage(1); }}
                                >
                                    <option value="">All features</option>
                                    {/* FEATURE_META only names the interview and JD features. The
                                        screening engine logs its own (CANDIDATE_SCORE, RESUME_LENS,
                                        RUBRIC_BUILD…), so a filter built from the static list alone
                                        cannot select the calls that account for most of the spend.
                                        Union the two, and let anything actually present be filtered. */}
                                    {Array.from(new Set([
                                        ...Object.keys(FEATURE_META),
                                        ...Object.keys(stats?.byFeature || {}),
                                    ])).map((k) => (
                                        <option key={k} value={k}>{FEATURE_META[k]?.label || k}</option>
                                    ))}
                                </select>
                                <ChevronDown size={11} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                            </div>
                        </div>
                    </div>

                    {/* Table */}
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="border-b border-slate-100">
                                    {['Time', 'Feature', 'Model', 'Prompt', 'Completion', 'Total', 'Est. Cost', 'Duration'].map(h => (
                                        <th key={h} className="text-left px-4 py-3 text-[0.68rem] font-bold uppercase tracking-wider text-slate-400 whitespace-nowrap">
                                            {h}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {logsLoading ? (
                                    [...Array(5)].map((_, i) => (
                                        <tr key={i} className="border-b border-slate-50">
                                            {[...Array(8)].map((_, j) => (
                                                <td key={j} className="px-4 py-3">
                                                    <div className="h-3 bg-slate-100 rounded animate-pulse w-16" />
                                                </td>
                                            ))}
                                        </tr>
                                    ))
                                ) : logsError ? (
                                    <tr><td colSpan={8} className="p-4"><LoadError message={logsError} onRetry={loadLogs} /></td></tr>
                                ) : !logs.length ? (
                                    <tr>
                                        <td colSpan={8} className="px-4 py-12 text-center text-slate-400 text-sm">
                                            No logs found{featureFilter ? ` for "${getFeatureMeta(featureFilter).label}"` : ''}.
                                        </td>
                                    </tr>
                                ) : logs.map(log => {
                                    const meta = getFeatureMeta(log.feature);
                                    const Icon = meta.icon;
                                    return (
                                        <tr key={log.id} className="border-b border-slate-50 hover:bg-slate-50 transition-colors">
                                            <td className="px-4 py-3 text-xs text-slate-500 whitespace-nowrap">
                                                {formatISTDateTime(log.createdAt, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                                            </td>
                                            <td className="px-4 py-3">
                                                <span className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[0.68rem] font-bold border ${meta.bg} ${meta.color} ${meta.border}`}>
                                                    <Icon size={11} />
                                                    {meta.label}
                                                </span>
                                            </td>
                                            <td className="px-4 py-3 text-xs text-slate-600 font-mono whitespace-nowrap">
                                                {log.model.split('/').pop().slice(0, 22)}
                                            </td>
                                            <td className="px-4 py-3 text-xs text-slate-700 font-medium text-right">
                                                {fmtTokens(log.promptTokens)}
                                            </td>
                                            <td className="px-4 py-3 text-xs text-slate-700 font-medium text-right">
                                                {fmtTokens(log.completionTokens)}
                                            </td>
                                            <td className="px-4 py-3 text-xs font-bold text-slate-800 text-right">
                                                {fmtTokens(log.totalTokens)}
                                            </td>
                                            <td className="px-4 py-3 text-xs font-bold text-emerald-600 whitespace-nowrap text-right">
                                                {fmtCost(log.estimatedCostInr)}
                                            </td>
                                            <td className="px-4 py-3 text-xs text-slate-400 whitespace-nowrap">
                                                {log.durationMs ? `${(log.durationMs / 1000).toFixed(1)}s` : '—'}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>

                    {/* Pagination */}
                    {logPages > 1 && (
                        <div className="flex items-center justify-between px-5 py-3 border-t border-slate-100">
                            <span className="text-xs text-slate-400">Page {logPage} of {logPages}</span>
                            <div className="flex items-center gap-1">
                                <button
                                    onClick={() => setLogPage(p => Math.max(1, p - 1))}
                                    disabled={logPage === 1}
                                    className="w-7 h-7 flex items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50 disabled:opacity-40 transition-all"
                                >
                                    <ChevronLeft size={13} />
                                </button>
                                <button
                                    onClick={() => setLogPage(p => Math.min(logPages, p + 1))}
                                    disabled={logPage === logPages}
                                    className="w-7 h-7 flex items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50 disabled:opacity-40 transition-all"
                                >
                                    <ChevronRight size={13} />
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            </main>
        </div>
    );
}
