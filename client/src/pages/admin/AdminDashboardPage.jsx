import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import AdminSidebar from '../../components/ats/AdminSidebar';
import PipelineStatusTag from '../../components/ats/PipelineStatusTag';
import HeadlineScore from '../../components/ats/HeadlineScore';
import LoadError from '../../components/common/LoadError';
import apiClient from '../../api/apiClient';
import JobSearchSelect from '../../components/JobSearchSelect';
import { getAnalytics } from '../../api/apiClient';
import { formatISTDate, formatISTHeaderToday } from '../../utils/dateUtils';

// ─── SVG Icons ───────────────────────────────────────────────────────────────
const BriefcaseIcon = () => (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2" y="7" width="20" height="14" rx="2.5"/><path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"/>
    </svg>
);
const UsersIcon = () => (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>
        <path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>
    </svg>
);
const VideoIcon = () => (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2.5"/>
    </svg>
);
const CheckCircleIcon = () => (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>
    </svg>
);
const StarIcon = () => (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>
    </svg>
);
const TrophyIcon = () => (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/>
        <path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/>
        <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/>
        <path d="M18 2H6v7a6 6 0 0 0 12 0V2z"/>
    </svg>
);
const ChevronRightIcon = () => (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="9 18 15 12 9 6"/>
    </svg>
);
const AlertIcon = () => (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
        <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
    </svg>
);
const ArrowUpRightIcon = () => (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/>
    </svg>
);

// ─── Stat Card (Tailwind, clickable) ─────────────────────────────────────────
function StatCard({ icon, value, label, color = '#6366f1', sublabel, onClick }) {
    return (
        <button
            onClick={onClick}
            className="staff-stat-card group relative bg-white rounded-2xl border border-slate-100 shadow-[0_1px_4px_rgba(15,23,42,0.06)] p-5 flex items-center justify-between gap-3 w-full text-left cursor-pointer hover:-translate-y-0.5 hover:shadow-[0_6px_20px_rgba(15,23,42,0.10)] hover:border-slate-200 transition-all duration-200"
        >
            <div className="flex-1 min-w-0">
                <div className="text-[0.7rem] font-bold uppercase tracking-wider text-slate-400 mb-2">{label}</div>
                <div className="text-[2rem] font-black leading-none mb-2" style={{ color }}>{value}</div>
                <div className="flex items-center gap-1 opacity-100 transition-opacity duration-150">
                    <span className="text-[0.68rem] font-bold" style={{ color }}>
                        {sublabel || 'View details'}
                    </span>
                    <span style={{ color }}><ArrowUpRightIcon /></span>
                </div>
            </div>
            <div className="rounded-xl p-3 flex items-center justify-center flex-shrink-0 transition-transform duration-200 group-hover:scale-110"
                style={{ background: `${color}15`, color, border: `1px solid ${color}20` }}>
                {icon}
            </div>
            {/* bottom accent on hover */}
            <div className="absolute bottom-0 left-4 right-4 h-[2px] rounded-full opacity-0 group-hover:opacity-100 transition-opacity duration-200"
                style={{ background: `linear-gradient(90deg, ${color}, ${color}66)` }} />
        </button>
    );
}

// ─── Pipeline config ──────────────────────────────────────────────────────────
const PIPELINE_STAGES = [
    { key: 'applied',             label: 'Applied',   solid: '#6366f1', fill: 'rgba(99,102,241,0.14)',  label_c: '#6366f1' },
    { key: 'ats_reviewed',        label: 'ATS',       solid: '#8b5cf6', fill: 'rgba(139,92,246,0.14)',  label_c: '#8b5cf6' },
    { key: 'under_review',        label: 'Review',    solid: '#2563eb', fill: 'rgba(37,99,235,0.13)',   label_c: '#2563eb' },
    { key: 'interview_assigned',  label: 'Assigned',  solid: '#d97706', fill: 'rgba(217,119,6,0.13)',   label_c: '#b45309' },
    { key: 'interview_in_progress', label: 'Rounds',  solid: '#ea580c', fill: 'rgba(234,88,12,0.13)',   label_c: '#c2410c' },
    { key: 'interview_completed', label: 'Done',      solid: '#0d9488', fill: 'rgba(13,148,136,0.13)',  label_c: '#0d9488' },
    { key: 'shortlisted',         label: 'Shortlist', solid: '#059669', fill: 'rgba(5,150,105,0.13)',   label_c: '#059669' },
    { key: 'on_hold',             label: 'On hold',   solid: '#64748b', fill: 'rgba(100,116,139,0.14)', label_c: '#475569' },
    { key: 'rejected',            label: 'Rejected',  solid: '#dc2626', fill: 'rgba(220,38,38,0.12)',   label_c: '#dc2626' },
    { key: 'hired',               label: 'Hired',     solid: '#0284c7', fill: 'rgba(2,132,199,0.13)',   label_c: '#0284c7' },
];
const DONUT_SEGMENTS = [
    { key: 'applied',             label: 'Applied',      color: '#6366f1' },
    { key: 'ats_reviewed',        label: 'ATS Reviewed', color: '#8b5cf6' },
    { key: 'under_review',        label: 'Under Review', color: '#2563eb' },
    { key: 'interview_assigned',  label: 'Interview Assigned', color: '#d97706' },
    { key: 'interview_in_progress', label: 'In Interview', color: '#ea580c' },
    { key: 'interview_completed', label: 'Interviewed',  color: '#0d9488' },
    { key: 'shortlisted',         label: 'Shortlisted',  color: '#059669' },
    { key: 'on_hold',             label: 'On Hold',      color: '#64748b' },
    { key: 'rejected',            label: 'Rejected',     color: '#dc2626' },
    { key: 'hired',               label: 'Hired',        color: '#0284c7' },
];
// Any status without a segment of its own is still counted, so the ring always equals the total.
const ringSegments = (pipeline) => [
    ...DONUT_SEGMENTS,
    ...Object.keys(pipeline).filter(key => !DONUT_SEGMENTS.some(s => s.key === key))
        .map(key => ({ key, label: key.replace(/_/g, ' '), color: '#94a3b8' })),
];
const CHART_FONT = 'Inter, system-ui, sans-serif';

// ─── Pipeline Bar Chart (bars are clickable) ──────────────────────────────────
function PipelineColumnChart({ pipeline, onBarClick }) {
    const [animated, setAnimated] = useState(false);
    const [hovered, setHovered]   = useState(null);

    useEffect(() => {
        const t = setTimeout(() => setAnimated(true), 100);
        return () => { clearTimeout(t); setAnimated(false); };
    }, [pipeline]);

    const values    = PIPELINE_STAGES.map(s => pipeline[s.key] || 0);
    const max       = Math.max(...values, 1);
    const gridTicks = [0.25, 0.5, 0.75, 1];
    const CHART_H   = 195;
    const Y_LABEL_W = 28;

    return (
        <div className="flex">
            <div style={{ width: Y_LABEL_W, flexShrink: 0, position: 'relative', height: CHART_H, marginBottom: 36 }}>
                {gridTicks.map(f => (
                    <span key={f} style={{
                        position: 'absolute', bottom: `${f * 100}%`, right: 6,
                        transform: 'translateY(50%)', fontSize: '0.6rem', fontWeight: 600,
                        color: '#94a3b8', fontFamily: CHART_FONT, lineHeight: 1, userSelect: 'none',
                    }}>
                        {Math.round(max * f)}
                    </span>
                ))}
            </div>
            <div className="flex-1 min-w-0">
                <div style={{ position: 'relative', height: CHART_H }}>
                    {gridTicks.map(f => (
                        <div key={f} style={{
                            position: 'absolute', left: 0, right: 0, bottom: `${f * 100}%`,
                            borderTop: f === 1 ? '1.5px solid #e2e8f0' : '1px solid #f1f5f9', zIndex: 0,
                        }} />
                    ))}
                    <div className="flex items-end gap-1 sm:gap-2.5 h-full relative z-[1]">
                        {PIPELINE_STAGES.map((s, i) => {
                            const v     = values[i];
                            const pct   = (v / max) * 100;
                            const empty = v === 0;
                            const isHov = hovered === s.key;
                            return (
                                <button
                                    key={s.key}
                                    title={`${s.label}: ${v} — click to view`}
                                    disabled={empty}
                                    onClick={() => !empty && onBarClick(s.key)}
                                    onMouseEnter={() => !empty && setHovered(s.key)}
                                    onMouseLeave={() => setHovered(null)}
                                    style={{
                                        flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column',
                                        alignItems: 'center', justifyContent: 'flex-end',
                                        height: '100%', gap: 4,
                                        cursor: empty ? 'default' : 'pointer',
                                        background: 'none', border: 'none', padding: 0,
                                    }}
                                >
                                    <span style={{
                                        fontSize: '0.72rem', fontWeight: 800,
                                        color: empty ? '#cbd5e1' : s.solid,
                                        opacity: animated ? 1 : 0,
                                        transition: `opacity 0.28s ease ${i * 50}ms`,
                                        fontFamily: CHART_FONT, lineHeight: 1,
                                    }}>
                                        {v}
                                    </span>
                                    <div style={{
                                        width: '100%',
                                        height: animated ? `${Math.max(pct, empty ? 0 : 3)}%` : '0%',
                                        background: empty ? '#f8fafc' : isHov ? s.solid : s.fill,
                                        borderRadius: '6px 6px 2px 2px',
                                        border: empty ? '1.5px dashed #e9ecf0' : `1.5px solid ${s.solid}${isHov ? 'ff' : '22'}`,
                                        transition: `height 0.7s cubic-bezier(0.22,1,0.36,1) ${i * 50}ms, background 0.18s, border-color 0.18s`,
                                        position: 'relative', overflow: 'hidden',
                                        transform: isHov ? 'scaleY(1.03)' : 'scaleY(1)',
                                        transformOrigin: 'bottom',
                                    }}>
                                        {!empty && (
                                            <div style={{
                                                position: 'absolute', top: 0, left: 0, right: 0, height: 3,
                                                background: s.solid, borderRadius: '6px 6px 0 0',
                                            }} />
                                        )}
                                    </div>
                                </button>
                            );
                        })}
                    </div>
                </div>
                {/* Same gaps as the bars above; on a phone the names stand upright so all of them fit. */}
                <div className="flex gap-1 sm:gap-2.5 mt-2 pt-2 border-t border-slate-100">
                    {PIPELINE_STAGES.map((s, i) => (
                        <div key={s.key} className="flex-1 min-w-0 flex justify-center">
                            <span className="max-sm:[writing-mode:vertical-rl] whitespace-nowrap" style={{
                                fontSize: '0.6rem', fontWeight: 700, fontFamily: CHART_FONT,
                                color: values[i] > 0 ? s.label_c : '#cbd5e1',
                                lineHeight: 1.3,
                            }}>
                                {s.label}
                            </span>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
}

// ─── Donut Chart (segments are clickable) ─────────────────────────────────────
function ConversionDonut({ pipeline, onSegmentClick }) {
    const [hovered, setHovered] = useState(null);
    const SIZE = 164, cx = 82, cy = 82, r = 60, sw = 17;
    const circumference = 2 * Math.PI * r;
    const GAP_DEG = 3;
    const active = ringSegments(pipeline).filter(s => (pipeline[s.key] || 0) > 0);
    const total  = active.reduce((sum, s) => sum + (pipeline[s.key] || 0), 0);
    let   cumDeg = -90;

    return (
        <div className="flex flex-col items-center gap-4">
            <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`}>
                <circle cx={cx} cy={cy} r={r} fill="none" stroke="#f1f5f9" strokeWidth={sw} />
                {total > 0 && active.map(s => {
                    const val     = pipeline[s.key] || 0;
                    const deg     = (val / total) * 360;
                    const fillDeg = Math.max(deg - GAP_DEG, 0);
                    const arc     = (fillDeg / 360) * circumference;
                    const rot     = cumDeg;
                    cumDeg += deg;
                    const isHov   = hovered === s.key;
                    return (
                        <circle
                            key={s.key}
                            cx={cx} cy={cy} r={r}
                            fill="none"
                            stroke={s.color}
                            strokeWidth={isHov ? sw + 4 : sw}
                            strokeDasharray={`${arc} ${circumference}`}
                            strokeLinecap="round"
                            transform={`rotate(${rot} ${cx} ${cy})`}
                            style={{ cursor: 'pointer', transition: 'stroke-width 0.15s' }}
                            onClick={() => onSegmentClick(s.key)}
                            onMouseEnter={() => setHovered(s.key)}
                            onMouseLeave={() => setHovered(null)}
                        />
                    );
                })}
                <text x={cx} y={cy - 6} textAnchor="middle" fontSize="26" fontWeight="900" fill="#0f172a" fontFamily={CHART_FONT}>{total}</text>
                <text x={cx} y={cy + 11} textAnchor="middle" fontSize="9" fontWeight="700" fill="#94a3b8" fontFamily={CHART_FONT} letterSpacing="0.8">APPLICANTS</text>
            </svg>

            <div className="w-full flex flex-col gap-[7px]">
                {active.map(s => {
                    const v   = pipeline[s.key] || 0;
                    const pct = total > 0 ? Math.round((v / total) * 100) : 0;
                    return (
                        <button
                            key={s.key}
                            onClick={() => onSegmentClick(s.key)}
                            onMouseEnter={() => setHovered(s.key)}
                            onMouseLeave={() => setHovered(null)}
                            className="flex items-center gap-[9px] w-full text-left rounded-lg px-2 py-1 -mx-2 hover:bg-slate-50 transition-colors cursor-pointer border-none bg-transparent"
                        >
                            <div style={{ width: 3, height: 16, borderRadius: 99, background: s.color, flexShrink: 0 }} />
                            <span className="text-[0.74rem] text-slate-500 flex-1 font-medium">{s.label}</span>
                            <div className="w-[52px] h-[5px] rounded-full bg-slate-100 overflow-hidden flex-shrink-0">
                                <div style={{ width: `${pct}%`, height: '100%', background: s.color, borderRadius: 99, minWidth: pct > 0 ? 3 : 0 }} />
                            </div>
                            <span className="text-[0.68rem] text-slate-400 font-semibold min-w-[26px] text-right">{pct}%</span>
                            <span className="text-[0.76rem] font-extrabold min-w-[20px] text-right" style={{ color: s.color }}>{v}</span>
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

// ─── Quick Detail Drawer ───────────────────────────────────────────────────────
function DetailDrawer({ open, onClose, title, subtitle, color, applications, loading, error, onViewAll, onRowClick }) {
    useEffect(() => {
        const handleKey = (e) => e.key === 'Escape' && onClose();
        if (open) document.addEventListener('keydown', handleKey);
        return () => document.removeEventListener('keydown', handleKey);
    }, [open, onClose]);

    return (
        <>
            {/* Backdrop */}
            <div
                className={`fixed inset-0 bg-slate-900/30 backdrop-blur-[2px] z-40 transition-opacity duration-300 ${open ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
                onClick={onClose}
            />
            {/* Drawer */}
            <div inert={!open} role="dialog" aria-label={title} className={`fixed top-0 right-0 h-full w-[480px] max-w-full bg-white shadow-2xl z-50 flex flex-col transition-transform duration-300 ease-out ${open ? 'translate-x-0' : 'translate-x-full'}`}>
                {/* Header */}
                <div className="flex items-start justify-between px-6 pt-6 pb-4 border-b border-slate-100 flex-shrink-0">
                    <div>
                        <div className="flex items-center gap-2 mb-1">
                            <div className="w-3 h-3 rounded-full" style={{ background: color }} />
                            <h2 className="text-lg font-black text-slate-900">{title}</h2>
                        </div>
                        <p className="text-xs text-slate-400 font-medium">{subtitle}</p>
                    </div>
                    <button aria-label="Close" onClick={onClose} className="w-8 h-8 rounded-lg bg-slate-100 hover:bg-slate-200 flex items-center justify-center transition-colors text-slate-500 flex-shrink-0 ml-4">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                    </button>
                </div>

                {/* Body */}
                <div className="flex-1 overflow-y-auto">
                    {loading ? (
                        <div className="flex items-center justify-center gap-3 py-20 text-slate-400">
                            <div className="w-6 h-6 rounded-full border-[2.5px] border-slate-200 border-t-indigo-500 animate-spin" />
                            <span className="text-sm font-semibold">Loading…</span>
                        </div>
                    ) : error ? (
                        <LoadError message={error} />
                    ) : applications.length === 0 ? (
                        <div className="flex flex-col items-center justify-center py-20 text-slate-400">
                            <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="#cbd5e1" strokeWidth="1.5" className="mb-3">
                                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>
                            </svg>
                            <div className="text-sm font-semibold text-slate-500">No applicants found</div>
                        </div>
                    ) : (
                        <div className="divide-y divide-slate-50">
                            {applications.map((app, idx) => {
                                const name = app.candidate?.name || app.candidate?.email || '—';
                                const initials = name.split(' ').slice(0, 2).map(n => n[0]).join('').toUpperCase();
                                const avatarColors = ['#6366f1','#3b82f6','#10b981','#f59e0b','#0ea5e9','#8b5cf6','#ec4899','#14b8a6'];
                                const ac = avatarColors[idx % avatarColors.length];
                                return (
                                    <button
                                        key={app.id}
                                        onClick={() => onRowClick(app.id)}
                                        className="w-full flex items-center gap-4 px-6 py-4 hover:bg-slate-50 transition-colors text-left group"
                                    >
                                        <div className="w-10 h-10 rounded-xl flex items-center justify-center text-white text-xs font-extrabold flex-shrink-0 shadow-sm"
                                            style={{ background: `linear-gradient(135deg, ${ac}, ${ac}bb)` }}>
                                            {initials}
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <div className="font-bold text-slate-900 text-sm truncate">{name}</div>
                                            <div className="text-xs text-slate-400 mt-0.5 truncate">{app.job?.title || '—'}</div>
                                            <div className="flex items-center gap-2 mt-1">
                                                {/* The detailed score and its band, not the banded atsScore. */}
                                                <HeadlineScore source={app.atsBreakdown} legacyScore={app.atsScore} />
                                                {app.noticePeriod && (
                                                    <span className="text-[0.65rem] text-slate-400 font-medium">{app.noticePeriod}</span>
                                                )}
                                            </div>
                                        </div>
                                        <div className="flex flex-col items-end gap-1 flex-shrink-0">
                                            <PipelineStatusTag status={app.status} />
                                            <span className="text-[0.65rem] text-slate-400 font-medium">
                                                {formatISTDate(app.createdAt, { month: 'short', day: 'numeric' })}
                                            </span>
                                        </div>
                                        <ChevronRightIcon />
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>

                {/* Footer */}
                <div className="px-6 py-4 border-t border-slate-100 flex-shrink-0 bg-slate-50">
                    <button
                        onClick={onViewAll}
                        className="w-full flex items-center justify-center gap-2 h-10 rounded-xl font-bold text-sm text-white shadow-sm transition-all hover:-translate-y-0.5"
                        style={{ background: `linear-gradient(135deg, ${color}, ${color}cc)` }}
                    >
                        View all in Applicants
                        <ArrowUpRightIcon />
                    </button>
                </div>
            </div>
        </>
    );
}

// ─── Skeleton primitives ─────────────────────────────────────────────────────
function Sk({ w = 'w-full', h = 'h-4', rounded = 'rounded-lg', className = '' }) {
    return (
        <div className={`bg-slate-100 animate-pulse ${w} ${h} ${rounded} ${className}`} />
    );
}

// ─── Dashboard Skeleton ───────────────────────────────────────────────────────
function DashboardSkeleton() {
    return (
        <AdminLayout>
            {/* Header */}
            <div className="staff-dashboard-hero flex items-start justify-between mb-6">
                <div className="space-y-2">
                    <Sk w="w-32" h="h-3" rounded="rounded-full" />
                    <Sk w="w-48" h="h-8" rounded="rounded-xl" />
                    <Sk w="w-56" h="h-3" rounded="rounded-full" />
                </div>
                <Sk w="w-44" h="h-9" rounded="rounded-xl" />
            </div>

            {/* Stat cards */}
            <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4 mb-6">
                {Array.from({ length: 6 }).map((_, i) => (
                    <div key={i} className="bg-white rounded-2xl border border-slate-100 shadow-sm p-5 flex items-center justify-between gap-3">
                        <div className="flex-1 space-y-2.5">
                            <Sk w="w-16" h="h-2.5" rounded="rounded-full" />
                            <Sk w="w-12" h="h-8" rounded="rounded-lg" />
                            <Sk w="w-20" h="h-2" rounded="rounded-full" />
                        </div>
                        <Sk w="w-12" h="h-12" rounded="rounded-xl" />
                    </div>
                ))}
            </div>

            {/* Charts row */}
            <div className="grid grid-cols-1 xl:grid-cols-[1fr_300px] gap-5 mb-5">
                {/* Pipeline bar chart */}
                <div className="bg-white rounded-2xl border border-slate-100 p-5 shadow-sm">
                    <div className="flex justify-between items-start mb-6">
                        <div className="space-y-1.5">
                            <Sk w="w-40" h="h-4" rounded="rounded-full" />
                            <Sk w="w-56" h="h-3" rounded="rounded-full" />
                        </div>
                        <Sk w="w-52" h="h-9" rounded="rounded-xl" />
                    </div>
                    {/* Bars */}
                    <div className="flex items-end gap-3 h-48 px-1">
                        {[65, 45, 30, 80, 55, 40, 20, 70].map((pct, i) => (
                            <div key={i} className="flex-1 flex flex-col items-center gap-1.5 justify-end h-full">
                                <Sk w="w-full" h="h-2.5" rounded="rounded-full" />
                                <div
                                    className="w-full bg-slate-100 animate-pulse rounded-t-md"
                                    style={{ height: `${pct}%`, animationDelay: `${i * 80}ms` }}
                                />
                            </div>
                        ))}
                    </div>
                    {/* X-axis labels */}
                    <div className="flex gap-3 mt-3 px-1">
                        {Array.from({ length: 8 }).map((_, i) => (
                            <Sk key={i} w="flex-1" h="h-2.5" rounded="rounded-full" className={`animation-delay-${i}`} />
                        ))}
                    </div>
                </div>

                {/* Donut */}
                <div className="bg-white rounded-2xl border border-slate-100 p-5 shadow-sm flex flex-col">
                    <div className="space-y-1.5 mb-5">
                        <Sk w="w-28" h="h-4" rounded="rounded-full" />
                        <Sk w="w-40" h="h-3" rounded="rounded-full" />
                    </div>
                    {/* Donut circle */}
                    <div className="flex justify-center mb-5">
                        <div className="relative w-36 h-36">
                            <div className="w-36 h-36 rounded-full bg-slate-100 animate-pulse" />
                            <div className="absolute inset-[28px] rounded-full bg-white" />
                        </div>
                    </div>
                    {/* Legend */}
                    <div className="space-y-2.5 mt-auto">
                        {Array.from({ length: 5 }).map((_, i) => (
                            <div key={i} className="flex items-center gap-2">
                                <Sk w="w-3" h="h-3" rounded="rounded-sm" />
                                <Sk w="w-24" h="h-2.5" rounded="rounded-full" />
                                <Sk w="w-6" h="h-2.5" rounded="rounded-full" className="ml-auto" />
                            </div>
                        ))}
                    </div>
                </div>
            </div>

            {/* Recent applications table */}
            <div className="bg-white rounded-2xl border border-slate-100 p-5 shadow-sm mb-5">
                <div className="flex items-center justify-between mb-5">
                    <div className="space-y-1.5">
                        <Sk w="w-44" h="h-4" rounded="rounded-full" />
                        <Sk w="w-64" h="h-3" rounded="rounded-full" />
                    </div>
                    <Sk w="w-20" h="h-8" rounded="rounded-lg" />
                </div>
                {/* Table header */}
                <div className="grid grid-cols-6 gap-4 px-4 pb-2.5 border-b border-slate-100">
                    {['w-20','w-28','w-8','w-16','w-16','w-4'].map((w, i) => (
                        <Sk key={i} w={w} h="h-2.5" rounded="rounded-full" />
                    ))}
                </div>
                {/* Table rows */}
                {Array.from({ length: 6 }).map((_, i) => (
                    <div key={i} className="grid grid-cols-6 gap-4 items-center px-4 py-3.5 border-b border-slate-50"
                         style={{ animationDelay: `${i * 60}ms` }}>
                        {/* Candidate cell */}
                        <div className="flex items-center gap-3">
                            <Sk w="w-9" h="h-9" rounded="rounded-xl" />
                            <div className="space-y-1.5 flex-1">
                                <Sk w="w-24" h="h-3" rounded="rounded-full" />
                                <Sk w="w-32" h="h-2.5" rounded="rounded-full" />
                            </div>
                        </div>
                        <Sk w="w-28" h="h-3" rounded="rounded-full" />
                        <Sk w="w-8" h="h-6" rounded="rounded-lg" />
                        <Sk w="w-20" h="h-6" rounded="rounded-full" />
                        <Sk w="w-16" h="h-3" rounded="rounded-full" />
                        <Sk w="w-4" h="h-4" rounded="rounded" />
                    </div>
                ))}
            </div>
        </AdminLayout>
    );
}

// ─── Greeting ─────────────────────────────────────────────────────────────────
function getGreeting() {
    const h = new Date().getHours();
    if (h < 12) return 'Good morning';
    if (h < 17) return 'Good afternoon';
    return 'Good evening';
}

// ─── Dashboard Page ───────────────────────────────────────────────────────────
export default function AdminDashboardPage() {
    const navigate = useNavigate();
    const [data, setData]               = useState(null);
    const [analytics, setAnalytics]     = useState(null);
    const [loading, setLoading]         = useState(true);
    const [jobs, setJobs]               = useState([]);
    const [selectedJobId, setSelectedJobId] = useState('');
    const [pipeline, setPipeline]       = useState({});
    const [pipelineLoading, setPipelineLoading] = useState(false);

    // Drawer state
    const [drawer, setDrawer] = useState({ open: false, status: null, title: '', subtitle: '', color: '#6366f1', isJobs: false });
    const [drawerApps, setDrawerApps]     = useState([]);
    const [drawerLoading, setDrawerLoading] = useState(false);

    const [loadError, setLoadError] = useState('');
    const [drawerError, setDrawerError] = useState('');
    const showLoadError = (err) => setLoadError(err.response?.data?.error || 'Could not load this data. Please refresh the page.');

    const ready = useRef(false);

    useEffect(() => {
        Promise.all([
            apiClient.get('/admin/dashboard'),
            apiClient.get('/jobs'),
            getAnalytics().catch(() => ({ data: null })),
        ]).then(([dash, jobsRes, analyticsRes]) => {
            setData(dash.data);
            setPipeline(dash.data.pipeline || {});
            setJobs(jobsRes.data || []);
            setAnalytics(analyticsRes.data);
            ready.current = true;
        }).catch(showLoadError)
        .finally(() => setLoading(false));
    }, []);

    const handleJobFilter = (jobId) => {
        setSelectedJobId(jobId);
        setPipelineLoading(true);
        const url = jobId ? `/admin/dashboard?jobId=${jobId}` : '/admin/dashboard';
        apiClient.get(url)
            .then(res => setPipeline(res.data.pipeline || {}))
            .catch(showLoadError)
            .finally(() => setPipelineLoading(false));
    };

    // Open drawer with filtered applicants
    const openDrawer = ({ status, jobId, title, subtitle, color, viewAllUrl }) => {
        setDrawer({ open: true, status, title, subtitle, color, viewAllUrl });
        setDrawerApps([]);
        setDrawerError('');
        setDrawerLoading(true);
        // The list holds the people the number counts: rejected ones are in the total, and a chart may show one job.
        const url = status
            ? `/applications/all?status=${status}${jobId ? `&jobId=${jobId}` : ''}&sortBy=atsScore&sortOrder=desc`
            : '/applications/all?includeRejected=true&sortBy=date&sortOrder=desc';
        apiClient.get(url)
            .then(res => setDrawerApps(res.data || []))
            .catch(err => setDrawerError(err.response?.data?.error || 'The candidates could not be loaded.'))
            .finally(() => setDrawerLoading(false));
    };

    const closeDrawer = () => setDrawer(d => ({ ...d, open: false }));

    if (loading) return <DashboardSkeleton />;

    if (!data) return <AdminLayout><LoadError message={loadError} /></AdminLayout>;

    const stats    = data?.stats || {};
    const user     = JSON.parse(localStorage.getItem('user') || '{}');
    const today    = formatISTHeaderToday();
    const firstName = (user.name || '').split(' ')[0] || 'there';

    const statCards = [
        {
            icon: <BriefcaseIcon />, value: stats.openJobs || 0, label: 'Open Jobs',
            color: '#6366f1', sublabel: 'Manage jobs',
            onClick: () => navigate('/admin/jobs'),
        },
        {
            icon: <UsersIcon />, value: stats.totalApplicants || 0, label: 'Total Applicants',
            color: '#3b82f6', sublabel: 'View all applicants',
            onClick: () => openDrawer({ status: null, title: 'All Applicants', subtitle: 'Every candidate across all jobs', color: '#3b82f6', viewAllUrl: '/admin/applicants?includeRejected=true' }),
        },
        {
            icon: <VideoIcon />, value: stats.interviewAssigned || 0, label: 'Interviews Assigned',
            color: '#8b5cf6', sublabel: 'View assigned',
            onClick: () => openDrawer({ status: 'interview_assigned', title: 'Interviews Assigned', subtitle: 'Candidates with pending AI interview', color: '#8b5cf6', viewAllUrl: '/admin/applicants?status=interview_assigned' }),
        },
        {
            icon: <CheckCircleIcon />, value: stats.interviewCompleted || 0, label: 'Interviews Done',
            color: '#10b981', sublabel: 'Review results',
            onClick: () => openDrawer({ status: 'interview_completed', title: 'Interviews Completed', subtitle: 'Candidates who completed AI interview', color: '#10b981', viewAllUrl: '/admin/applicants?status=interview_completed' }),
        },
        {
            icon: <StarIcon />, value: stats.shortlisted || 0, label: 'Shortlisted',
            color: '#f59e0b', sublabel: 'View shortlist',
            onClick: () => openDrawer({ status: 'shortlisted', title: 'Shortlisted', subtitle: 'Candidates shortlisted for next round', color: '#f59e0b', viewAllUrl: '/admin/applicants?status=shortlisted' }),
        },
        {
            icon: <TrophyIcon />, value: stats.hired || 0, label: 'Hired',
            color: '#059669', sublabel: 'View hired',
            onClick: () => openDrawer({ status: 'hired', title: 'Hired Candidates', subtitle: 'Successfully placed candidates', color: '#059669', viewAllUrl: '/admin/applicants?status=hired' }),
        },
    ];

    return (
        <AdminLayout>
            {/* ── Header ── */}
            <div className="staff-dashboard-hero flex items-start justify-between mb-6">
                <div>
                    <p className="text-[0.72rem] font-bold tracking-widest uppercase text-indigo-500 mb-1">
                        {getGreeting()}, {firstName}
                    </p>
                    <h1 className="text-[1.8rem] font-black text-slate-900 tracking-tight mt-1">Dashboard</h1>
                    <p className="text-sm text-slate-400 font-medium mt-1.5">Your hiring progress, all in one place.</p>
                </div>
                <div className="text-xs font-semibold text-slate-500 bg-white border border-slate-200 rounded-xl px-3.5 py-2 shadow-sm whitespace-nowrap">
                    {today}
                </div>
            </div>

            {loadError && (
                <div role="alert" className="mb-5 px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">{loadError}</div>
            )}
            {/* ── Stat Cards ── */}
            <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4 mb-6">
                {statCards.map(c => (
                    <StatCard key={c.label} {...c} />
                ))}
            </div>

            {/* ── Charts Row ── */}
            <div className="grid grid-cols-1 xl:grid-cols-[1fr_300px] gap-5 mb-5">
                {/* Pipeline Bar Chart */}
                <div className="bg-white rounded-2xl border border-slate-100 p-5 shadow-sm">
                    <div className="flex justify-between items-start mb-4">
                        <div>
                            <h3 className="text-sm font-bold text-slate-800 mb-0.5">Candidate Pipeline</h3>
                            <p className="text-xs text-slate-400 font-medium">
                                Click a bar to view those candidates ·{' '}
                                {selectedJobId
                                    ? <span className="text-indigo-500 font-bold">filtered</span>
                                    : 'all jobs'}
                            </p>
                        </div>
                        <div className="relative flex items-center w-[250px] shrink-0">
                            <JobSearchSelect
                                jobs={jobs}
                                value={selectedJobId}
                                onChange={handleJobFilter}
                                placeholder="Search jobs..."
                                allowAll
                                compact
                            />
                        </div>
                    </div>
                    {pipelineLoading ? (
                        <div className="h-60 flex items-center justify-center gap-2.5 text-slate-400 text-sm font-medium">
                            <div className="w-[18px] h-[18px] rounded-full border-[2.5px] border-slate-200 border-t-indigo-500 animate-spin" />
                            Updating…
                        </div>
                    ) : (
                        <PipelineColumnChart
                            pipeline={pipeline}
                            onBarClick={(status) => {
                                const stage = PIPELINE_STAGES.find(s => s.key === status);
                                openDrawer({
                                    status,
                                    title: stage?.label || status,
                                    subtitle: `Candidates at the ${stage?.label} stage`,
                                    color: stage?.solid || '#6366f1',
                                    jobId: selectedJobId,
                                    viewAllUrl: `/admin/applicants?status=${status}${selectedJobId ? `&jobId=${selectedJobId}` : ''}`,
                                });
                            }}
                        />
                    )}
                </div>

                {/* Donut */}
                <div className="bg-white rounded-2xl border border-slate-100 p-5 shadow-sm">
                    <h3 className="text-sm font-bold text-slate-800 mb-0.5">Distribution</h3>
                    <p className="text-xs text-slate-400 font-medium mb-4">Click a segment to filter</p>
                    <ConversionDonut
                        pipeline={pipeline}
                        onSegmentClick={(status) => {
                            const seg = ringSegments(pipeline).find(s => s.key === status);
                            openDrawer({
                                status,
                                title: seg?.label || status,
                                subtitle: `Candidates with status: ${seg?.label}`,
                                color: seg?.color || '#6366f1',
                                jobId: selectedJobId,
                                viewAllUrl: `/admin/applicants?status=${status}${selectedJobId ? `&jobId=${selectedJobId}` : ''}`,
                            });
                        }}
                    />
                </div>
            </div>

            {/* ── Recent Applications ── */}
            <div className="bg-white rounded-2xl border border-slate-100 p-5 shadow-sm mb-5">
                <div className="flex items-center justify-between mb-5">
                    <div>
                        <h3 className="text-sm font-bold text-slate-800 mb-0.5">Recent Applications</h3>
                        <p className="text-xs text-slate-400 font-medium">Click a row to view full candidate profile</p>
                    </div>
                    <button
                        onClick={() => navigate('/admin/applicants')}
                        className="flex items-center gap-1.5 text-xs font-bold text-indigo-600 hover:text-indigo-700 bg-indigo-50 hover:bg-indigo-100 px-3 py-1.5 rounded-lg transition-colors"
                    >
                        View all <ArrowUpRightIcon />
                    </button>
                </div>

                {data?.recentApplications?.length ? (
                    <div className="overflow-x-auto"><table className="w-full text-sm border-collapse">
                        <thead>
                            <tr className="border-b border-slate-100">
                                <th className="text-left text-[0.7rem] font-bold text-slate-400 uppercase tracking-wider px-4 py-2.5">Candidate</th>
                                <th className="text-left text-[0.7rem] font-bold text-slate-400 uppercase tracking-wider px-4 py-2.5">Role</th>
                                <th className="text-left text-[0.7rem] font-bold text-slate-400 uppercase tracking-wider px-4 py-2.5">ATS</th>
                                <th className="text-left text-[0.7rem] font-bold text-slate-400 uppercase tracking-wider px-4 py-2.5">Status</th>
                                <th className="text-left text-[0.7rem] font-bold text-slate-400 uppercase tracking-wider px-4 py-2.5">Applied</th>
                                <th className="px-4 py-2.5" />
                            </tr>
                        </thead>
                        <tbody>
                            {data.recentApplications.map((app, idx) => {
                                const name = app.candidate?.name || app.candidate?.email || '-';
                                const initials = name.split(' ').slice(0, 2).map(n => n[0]).join('').toUpperCase() || '?';
                                const summary = app.assignmentSummary;
                                const isMissed = summary && summary.status !== 'COMPLETED' && (summary.expired || summary.status === 'EXPIRED') && ['ai_round', 'interview_assigned'].includes(app.pipelineStage || app.status);
                                const avatarColors = [
                                    ['#6366f1','#8b5cf6'],['#3b82f6','#6366f1'],['#10b981','#059669'],
                                    ['#f59e0b','#f97316'],['#0ea5e9','#3b82f6'],['#8b5cf6','#a855f7'],
                                ];
                                const [c1, c2] = isMissed ? ['#f43f5e','#dc2626'] : avatarColors[idx % avatarColors.length];
                                return (
                                    <tr
                                        key={app.id}
                                        onClick={() => navigate(`/admin/candidate/${app.id}`)}
                                        className={`border-b border-slate-50 cursor-pointer hover:bg-indigo-50/40 transition-colors group${isMissed ? ' bg-red-50' : ''}`}
                                    >
                                        <td className="px-4 py-3">
                                            <div className="flex items-center gap-3">
                                                <div style={{
                                                    width: 34, height: 34, borderRadius: 10,
                                                    background: `linear-gradient(135deg, ${c1}, ${c2})`,
                                                    color: '#fff', fontSize: '0.72rem', fontWeight: 800,
                                                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                                                    flexShrink: 0, boxShadow: `0 3px 10px ${c1}40`,
                                                }}>
                                                    {initials}
                                                </div>
                                                <div>
                                                    <div className="font-bold text-slate-900 text-sm">{name}</div>
                                                    <div className="text-xs text-slate-400 mt-0.5">{app.candidate?.email}</div>
                                                </div>
                                            </div>
                                        </td>
                                        <td className="px-4 py-3 text-slate-500 font-medium text-sm">{app.job?.title || '-'}</td>
                                        <td className="px-4 py-3">
                                            <HeadlineScore source={app.atsBreakdown} legacyScore={app.atsScore} empty={<span className="text-slate-300 text-xs">—</span>} />
                                        </td>
                                        <td className="px-4 py-3">
                                            <PipelineStatusTag application={app} />
                                        </td>
                                        <td className="px-4 py-3 text-xs text-slate-400 font-medium whitespace-nowrap">
                                            {formatISTDate(app.createdAt, { month: 'short', day: 'numeric', year: 'numeric' })}
                                        </td>
                                        <td className="px-4 py-3">
                                            <span className="text-slate-300 group-hover:text-indigo-400 transition-colors">
                                                <ChevronRightIcon />
                                            </span>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table></div>
                ) : (
                    <div className="flex flex-col items-center justify-center py-12 text-slate-400">
                        <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#cbd5e1" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="mb-3">
                            <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>
                        </svg>
                        <div className="text-sm font-bold text-slate-500 mb-1">No applications yet</div>
                        <div className="text-xs text-slate-400 font-medium">Applicants will appear here once they apply.</div>
                    </div>
                )}
            </div>

            {/* ── Analytics Row ── */}
            {analytics && (
                <div className="mt-7">
                    <h2 className="text-base font-bold text-slate-800 mb-4">Analytics</h2>
                    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4 mb-5">
                        {[
                            { label: 'AI Pass Rate',       value: `${analytics.interviewFunnel?.aiPassRate ?? 0}%`, color: '#10b981' },
                            { label: 'Hire Rate',          value: `${analytics.interviewFunnel?.hireRate ?? 0}%`,   color: '#059669' },
                            { label: 'Work Orders Active', value: analytics.workOrders?.active ?? 0,                color: '#6366f1' },
                            { label: 'Work Orders Signed', value: analytics.workOrders?.signed ?? 0,                color: '#8b5cf6' },
                            { label: 'Work Orders Draft',  value: analytics.workOrders?.draft ?? 0,                 color: '#94a3b8' },
                        ].map(item => (
                            <div key={item.label} className="bg-white rounded-xl border border-slate-100 px-5 py-4 shadow-sm">
                                <div className="text-[1.6rem] font-extrabold" style={{ color: item.color }}>{item.value}</div>
                                <div className="text-xs text-slate-500 mt-1">{item.label}</div>
                            </div>
                        ))}
                    </div>

                    {analytics.companyBreakdown?.length > 0 && (
                        <div className="bg-white rounded-xl border border-slate-100 px-6 py-5 shadow-sm mb-5">
                            <div className="font-bold text-sm text-slate-800 mb-3.5">Active Companies</div>
                            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2.5">
                                {analytics.companyBreakdown.map(c => (
                                    <button
                                        key={c.id}
                                        onClick={() => navigate(`/admin/companies/${c.id}`)}
                                        className="px-4 py-3 rounded-lg bg-slate-50 border border-slate-200 text-left hover:border-indigo-300 hover:bg-indigo-50/40 transition-colors group"
                                    >
                                        <div className="font-bold text-sm text-slate-800 group-hover:text-indigo-700">{c.name}</div>
                                        <div className="flex gap-3.5 mt-1.5">
                                            <span className="text-xs text-slate-500"><strong className="text-indigo-500">{c.openJobs}</strong> open jobs</span>
                                            <span className="text-xs text-slate-500"><strong className="text-blue-500">{c.totalApplications}</strong> applicants</span>
                                        </div>
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                </div>
            )}

            {/* ── Detail Drawer ── */}
            <DetailDrawer
                open={drawer.open}
                onClose={closeDrawer}
                title={drawer.title}
                subtitle={drawer.subtitle}
                color={drawer.color}
                applications={drawerApps}
                loading={drawerLoading}
                error={drawerError}
                onViewAll={() => { closeDrawer(); navigate(drawer.viewAllUrl || '/admin/applicants'); }}
                onRowClick={(id) => { closeDrawer(); navigate(`/admin/candidate/${id}`); }}
            />
        </AdminLayout>
    );
}

export function AdminLayout({ children }) {
    return (
        <div className="flex min-h-[calc(100vh-64px)]">
            <AdminSidebar />
            <main className="staff-main flex-1 min-w-0 ml-[220px] bg-slate-50 p-6">
                {children}
            </main>
        </div>
    );
}
