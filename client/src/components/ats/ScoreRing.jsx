import { BAND_ARC_TONE, BAND_TEXT_TONE, clampScore } from './atsDisplay';

/**
 * AN ATS SCORE AS A RING: the arc fills score/100 of the circle, starting at
 * 12 o'clock, with the percentage in the middle ("66%"). The arc takes the
 * band's colour; the band and threshold go in the tooltip and the accessible
 * name, so a narrow table cell carries the ring alone.
 *
 * tone:  the stored band CODE ('P0', 'Baseline', 'Reject') or 'legacy'; anything else is slate.
 *        A code picks a colour only — the words for a band are Strong / Partial / Low
 *        match (atsDisplay.js bandLabelFor), passed in as `label`, never the code.
 * size:  sm (the applicants table), md (page headers, dashboards), lg (the ATS assessment).
 * label: the accessible name, also the tooltip unless `title` is given.
 */
const SIZES = {
    sm: { dim: 40, stroke: 4, text: 'text-[0.68rem]', wide: 'text-[0.58rem]', caption: false },
    md: { dim: 44, stroke: 4, text: 'text-[0.7rem]', wide: 'text-[0.62rem]', caption: true },
    lg: { dim: 72, stroke: 6, text: 'text-lg', wide: 'text-base', caption: true },
};

export default function ScoreRing({ score, tone, size = 'sm', label, title }) {
    const { dim, stroke, text, wide, caption } = SIZES[size] || SIZES.sm;
    const value = clampScore(score);
    const shown = Math.round(value);
    const r = (dim - stroke) / 2;
    const c = dim / 2;
    const circumference = 2 * Math.PI * r;
    const arc = (value / 100) * circumference;

    return (
        <span
            role="img"
            aria-label={label}
            title={title ?? label}
            className="relative inline-flex shrink-0 items-center justify-center align-middle"
            style={{ width: dim, height: dim }}
        >
            <svg width={dim} height={dim} viewBox={`0 0 ${dim} ${dim}`} aria-hidden="true" className="absolute inset-0">
                <circle cx={c} cy={c} r={r} fill="none" strokeWidth={stroke} className="stroke-slate-200" />
                {/* A zero-length dash with a round cap would still draw a dot, so 0 has no arc. */}
                {arc > 0 && (
                    <circle
                        data-part="arc"
                        cx={c} cy={c} r={r} fill="none" strokeWidth={stroke} strokeLinecap="round"
                        strokeDasharray={`${arc} ${circumference}`}
                        transform={`rotate(-90 ${c} ${c})`}
                        className={`${BAND_ARC_TONE[tone] || 'stroke-slate-400'} transition-[stroke-dasharray] duration-500 ease-out motion-reduce:transition-none`}
                    />
                )}
            </svg>
            <span aria-hidden="true" className="relative flex flex-col items-center leading-none">
                {caption && <span className="text-[0.5rem] font-bold uppercase tracking-wider text-slate-400 mb-0.5">ATS</span>}
                {/* "100%" is one character wider than the rest; step it down so it clears the track. */}
                <span className={`${shown === 100 ? wide : text} font-extrabold tabular-nums ${BAND_TEXT_TONE[tone] || 'text-slate-600'}`}>{shown}%</span>
            </span>
        </span>
    );
}
