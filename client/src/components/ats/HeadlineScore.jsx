import { headlineScoreOf, headlineLabel, requirementReasonsOf, bandLabelFor, bandToneOf, verificationNotesOf, BAND_TEXT_TONE } from './atsDisplay';
import ScoreRing from './ScoreRing';

/**
 * A candidate's headline score, one component for every screen.
 *
 * The computed score as a ring filled to that percentage, coloured by the band it earned, with the
 * band and the rubric threshold in its tooltip. It is the same number as Application.atsScore; the
 * banded overallScore is internal. The band is written as the server's `bandLabel` (Strong / Partial /
 * Low match; the mirror in atsDisplay.js for an old payload). The stored code P0 / Baseline / Reject
 * only picks the colour and is never printed: the ATS recommends, HR decides, so no screen says
 * "Reject". A low match also says WHICH requirement it missed and, labelled, the rubric score before
 * the requirement lowered it. A row the advanced engine never scored shows its old number in a slate
 * ring, labelled "Legacy" in the tooltip. With nothing to show it renders `empty` (default: nothing),
 * so each page keeps its own empty state.
 *
 * The number is always on screen: the ring's percentage in every variant, and the band word in the
 * full variant sits beside it, never in its place. Where the resume's own claim and its dates disagree
 * the full variant adds a "Needs verification" note: the number is left as it is and nothing is
 * rejected.
 *
 * variant:
 *   pill    — a small ring (page headers, dashboards)
 *   stacked — the ring alone, for the ~70px ATS cell of the applicants table
 *   full    — a large ring with the band, threshold and (for a low match) the reason beside it
 */
// No "P0" in either tooltip: it is a rubric tier name, never an outcome word
// (docs/ATS_SCORING_STRATEGY.md §2).
const LEGACY_TITLE = 'The old banded ATS number: no match score is on record for this copy of the application (scored by the legacy engine, or saved before the match score was shown; opening the candidate refreshes a saved copy).';
const THRESHOLD_TITLE = 'The score this rubric requires for a Strong match';

const SIZE = { stacked: 'sm', pill: 'md', full: 'lg' };

export default function HeadlineScore({ source, legacyScore, variant = 'pill', empty = null }) {
    const h = headlineScoreOf(source, legacyScore);
    if (h.kind === 'none') return empty;

    const size = SIZE[variant] || 'md';
    const label = headlineLabel(h);

    if (h.kind === 'legacy') {
        return <ScoreRing score={h.score} tone="legacy" size={size} label={label} title={`${label}. ${LEGACY_TITLE}`} />;
    }

    const lowMatchReasons = requirementReasonsOf(source);
    const verification = verificationNotesOf(source);
    // "Before the requirement" is true only of a row stored with the old low band (band 'Reject'), whose
    // headline was cut down from the rubric score. In newer rows the requirement's own rule scores 0 and
    // the headline IS the rubric score, so the same figure "before" it would be a second, wrong-worded
    // copy of the headline.
    const beforeRequirement = lowMatchReasons.length && h.band === 'Reject' && h.realizedScore != null
        ? `Rubric score before the requirement: ${Math.round(h.realizedScore)}%`
        : null;
    // The ring is a narrow cell in most places, so the reason rides in its tooltip;
    // the accessible name stays the short label.
    const title = lowMatchReasons.length
        ? [label, ...lowMatchReasons.slice(0, 1), beforeRequirement].filter(Boolean).join('. ').replace(/\.\.+/g, '.')
        : undefined;
    // The colour follows the words: a Baseline row that reads "Low match" is drawn red, not amber.
    const tone = bandToneOf(h);
    const ring = <ScoreRing score={h.p0Score} tone={tone} size={size} label={label} title={title} />;
    if (variant !== 'full') return ring;

    return (
        <div className="flex items-center gap-3">
            {ring}
            <div className="leading-snug">
                <div className={`text-sm font-extrabold uppercase tracking-wide ${BAND_TEXT_TONE[tone] || 'text-slate-500'}`}>
                    {bandLabelFor(h.band, h.bandLabel, h.p0Score, h.p0Threshold) || 'Not assessed'}
                </div>
                {h.p0Threshold != null && (
                    <div className="text-xs text-slate-500" title={THRESHOLD_TITLE}>
                        Threshold {h.p0Threshold}
                    </div>
                )}
                {lowMatchReasons.map((reason) => (
                    <div key={reason} className="mt-1 text-xs text-slate-700 max-w-md">{reason}</div>
                ))}
                {beforeRequirement && <div className="text-xs text-slate-500">{beforeRequirement}</div>}
                {verification.length > 0 && (
                    <div className="mt-1.5 max-w-md rounded-lg border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs text-amber-900" data-testid="needs-verification">
                        <span className="font-bold uppercase tracking-wide text-[0.65rem] text-amber-800">Needs verification</span>
                        {verification.map((note) => (
                            <div key={note} className="mt-0.5 leading-snug">{note.replace(/^Needs verification:\s*/i, '')}</div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}
