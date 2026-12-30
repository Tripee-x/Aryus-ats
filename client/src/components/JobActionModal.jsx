const tones = {
    primary: {
        icon: 'bg-indigo-50 text-indigo-600 ring-indigo-100',
        button: 'bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 shadow-indigo-200'
    },
    success: {
        icon: 'bg-emerald-50 text-emerald-600 ring-emerald-100',
        button: 'bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 shadow-emerald-200'
    },
    danger: {
        icon: 'bg-red-50 text-red-600 ring-red-100',
        button: 'bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 shadow-red-200'
    }
};

function ActionIcon({ tone }) {
    if (tone === 'danger') {
        return (
            <svg width="25" height="25" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                <path d="M3 6h18M9 6V4h6v2m-9 0 1 15h10l1-15M10 10v7m4-7v7" />
            </svg>
        );
    }
    if (tone === 'success') {
        return (
            <svg width="25" height="25" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                <path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7z" />
            </svg>
        );
    }
    return (
        <svg width="25" height="25" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
            <path d="M20 6 9 17l-5-5" />
        </svg>
    );
}

export default function JobActionModal({
    open,
    title,
    description,
    detail,
    warnings = [],
    jdWarnings = [],
    ackJdWarnings = false,
    onAckJdWarningsChange,
    confirmLabel,
    pendingLabel = 'Processing...',
    tone = 'primary',
    busy = false,
    onConfirm,
    onClose
}) {
    if (!open) return null;
    const style = tones[tone] || tones.primary;
    const needsAck = jdWarnings.length > 0 && !ackJdWarnings;

    return (
        <div className="fixed inset-0 z-[10000] flex items-center justify-center px-4" role="dialog" aria-modal="true" aria-labelledby="job-action-title">
            <div className="absolute inset-0 bg-slate-950/45 backdrop-blur-sm" onClick={busy ? undefined : onClose} />
            <div className="relative w-full max-w-[460px] overflow-hidden rounded-[24px] border border-white/70 bg-white shadow-[0_24px_70px_rgba(15,23,42,0.2)]">
                <div className="h-1.5 bg-gradient-to-r from-indigo-500 via-violet-500 to-fuchsia-500" />
                <div className="px-7 pb-6 pt-7 text-center">
                    <div className={`mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl ring-8 ${style.icon}`}>
                        <ActionIcon tone={tone} />
                    </div>
                    <h2 id="job-action-title" className="text-xl font-extrabold tracking-tight text-slate-900">{title}</h2>
                    <p className="mt-2 text-sm leading-6 text-slate-500">{description}</p>
                    {detail && (
                        <div className="mt-4 rounded-xl border border-slate-100 bg-slate-50 px-4 py-3 text-sm font-semibold text-slate-700">
                            {detail}
                        </div>
                    )}
                    {warnings.length > 0 && (
                        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-left">
                            <div className="flex items-center gap-1.5 mb-2">
                                <span className="text-amber-500 font-bold text-sm">⚠</span>
                                <span className="text-[0.7rem] font-bold text-amber-700 uppercase tracking-wider">Question Coverage Warnings</span>
                            </div>
                            <ul className="flex flex-col gap-1">
                                {warnings.map((w, i) => (
                                    <li key={i} className="text-[0.76rem] text-amber-800 leading-relaxed">• {w}</li>
                                ))}
                            </ul>
                            <p className="text-[0.7rem] text-amber-600 mt-1.5 font-medium">You can still save — AI generates freely when references run out.</p>
                        </div>
                    )}
                    {jdWarnings.length > 0 && (
                        <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-left">
                            <div className="flex items-center gap-1.5 mb-2">
                                <span className="text-rose-500 font-bold text-sm">⚠</span>
                                <span className="text-[0.7rem] font-bold text-rose-700 uppercase tracking-wider">Discriminatory language flagged</span>
                            </div>
                            <ul className="flex flex-col gap-1">
                                {jdWarnings.map((w, i) => (
                                    <li key={i} className="text-[0.76rem] text-rose-800 leading-relaxed">• {w.message || w.phrase}</li>
                                ))}
                            </ul>
                            <label className="mt-2.5 flex items-start gap-2 text-[0.76rem] font-semibold text-rose-800 cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={ackJdWarnings}
                                    onChange={(e) => onAckJdWarningsChange?.(e.target.checked)}
                                    disabled={busy}
                                    className="mt-0.5"
                                />
                                <span>I've reviewed these findings and want to publish anyway.</span>
                            </label>
                        </div>
                    )}
                    <div className="mt-7 flex gap-3">
                        <button
                            type="button"
                            onClick={onClose}
                            disabled={busy}
                            className="h-11 flex-1 rounded-xl border border-slate-200 bg-white text-sm font-bold text-slate-600 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            onClick={onConfirm}
                            disabled={busy || needsAck}
                            className={`h-11 flex-1 rounded-xl text-sm font-bold text-white shadow-lg transition-all disabled:cursor-wait disabled:opacity-70 ${style.button}`}
                        >
                            {busy ? pendingLabel : confirmLabel}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
}
