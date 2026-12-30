/**
 * THE ATS ASSESSMENT, AS ONE SURFACE.
 *
 * Everything the screening engine writes about a candidate — the two review
 * cards, the recruiter's read (resumeLens), the arithmetic audit behind the
 * number, and the re-score control — lived inline in the admin candidate page.
 * The company portal (the hiring manager's side) had a stale copy of the first
 * card and none of the rest, so the person who shaped the rubric could not see
 * what it produced. One component, both portals; the page supplies the
 * application and decides whether re-scoring is offered.
 */
import { useState, useEffect } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faSpinner, faDownload } from '@fortawesome/free-solid-svg-icons';
import apiClient from '../../api/apiClient';
import HeadlineScore from './HeadlineScore';
import {
    verdictStateOf, VERDICT_TONE, bandLabelFor, reasonCodeWords, secondOpinionReasonText,
    TIER_LABELS, tierOfRule, riskVerdictOf, RISK_VERDICT_TONE, isYearsCriterion, yearsCriterionText,
    scoreExplanationOf, verificationNotesOf, redFlagNotesOf, reviewNoteText, asArray,
} from './atsDisplay';

const btnBase = 'inline-flex items-center justify-center gap-1.5 font-semibold rounded-lg transition-all duration-200 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';
const btnSecondary = `${btnBase} h-8 px-3.5 text-xs bg-white border border-slate-200 hover:border-slate-300 text-slate-700`;

export function Section({ title, actions, children }) {
    return (
        <div className="bg-white border border-slate-100 rounded-2xl p-5 mb-4 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
            <div className="flex items-center justify-between gap-3 mb-4">
                <div className="text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider">{title}</div>
                {actions}
            </div>
            {children}
        </div>
    );
}

// The report is the same PDF a recruiter can hand to someone who never had
// access to the JD or the raw resume (candidateReportModel.js's whole point),
// so the button that fetches it lives right next to the score it summarises.
// apiClient (not a plain <a href>) because the route is authenticated — the
// browser's own download attribute cannot attach the bearer token, so this
// fetches the PDF as a blob through the same axios instance every other
// authenticated request in this app uses (see apiClient.js's request
// interceptor), then hands the browser that blob to save, the same way
// utils/talentResumeDownload.js already downloads a resume.
async function downloadCandidateReportPdf(applicationId) {
    const response = await apiClient.get(`/ats/applications/${applicationId}/report.pdf`, {
        responseType: 'blob',
    });
    const url = URL.createObjectURL(response.data);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'candidate-report.pdf';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function DownloadReportButton({ applicationId }) {
    const [downloading, setDownloading] = useState(false);
    const [error, setError] = useState('');

    const handleClick = async () => {
        setDownloading(true);
        setError('');
        try {
            await downloadCandidateReportPdf(applicationId);
        } catch (err) {
            setError(err.response?.data?.error || 'Could not download the report. The candidate may not be scored yet.');
        } finally {
            setDownloading(false);
        }
    };

    return (
        <div className="flex flex-col items-end gap-1">
            <button
                type="button"
                className={btnSecondary}
                onClick={handleClick}
                disabled={downloading}
                aria-busy={downloading}
            >
                <FontAwesomeIcon icon={downloading ? faSpinner : faDownload} spin={downloading} />
                {downloading ? 'Preparing…' : 'Download report (PDF)'}
            </button>
            {error && <span className="text-[0.68rem] text-rose-600 text-right max-w-[220px]">{error}</span>}
        </div>
    );
}

export function ATSFirstRoundScoresSection({
    app,
    atsBreakdown,
    atsReviewDisplay,
    canRescoreAts,
    onRescore,
    rescoring = false,
    screeningPending,
    answeredScreeningCount,
    screeningQuestionCount
}) {
    // The report is built from a CandidateScore row, and an application scored
    // by the legacy engine has an atsScore but no row, so its download is always
    // a 409. The same two fields the detail pages key the score audit on say whether a row
    // exists.
    const hasScoreRow = Boolean(atsBreakdown?.scoreId || app.latestScoreId);
    return (
        <Section
            title="ATS First Round Scores"
            actions={!screeningPending && app.atsScore != null && hasScoreRow ? <DownloadReportButton applicationId={app.id} /> : null}
        >
            {screeningPending && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                    <div className="font-bold">ATS score pending screening answers</div>
                    <p className="text-xs mt-1">{answeredScreeningCount}/{screeningQuestionCount} questions answered. Complete the recruiter-approved AI phone screening before ATS scoring begins.</p>
                </div>
            )}
            {!screeningPending && app.atsScore == null && (
                <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm text-indigo-800">
                    <div className="font-bold">ATS scoring in progress</div>
                    <p className="text-xs mt-1">The screening answers are available. This page will update automatically when scoring finishes.</p>
                </div>
            )}
            {!screeningPending && app.atsScore != null && atsReviewDisplay.needsDetailedReview && (
                <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800 leading-relaxed">
                    This score was created before detailed HR and Technical findings were enabled. Available evidence is shown below. Re-score to calculate consistency, education-gap and career-gap findings.
                </div>
            )}
            {/* The headline number is p0Score, the computed score, with the band it was classified as. The
                threshold is shown as the marker a recruiter needs to read the number against, not baked into it. */}
            {!screeningPending && app.atsScore != null && atsBreakdown?.engine === 'advanced' && atsBreakdown.p0Score != null && (
                <div className="mb-3">
                    <HeadlineScore source={atsBreakdown} variant="full" />
                </div>
            )}
            {!screeningPending && app.atsScore != null && atsBreakdown?.engine === 'advanced' && (
                <div className="space-y-3 mb-4">
                    <ScoreBreakdown atsBreakdown={atsBreakdown} />
                    <ATSReviewCard
                        title="Why This Candidate"
                        score={atsReviewDisplay.technical.score}
                        scoreLabel="key signals"
                        scoreHint="How well the resume hit the signals weighted highest for this role"
                        pros={atsReviewDisplay.technical.pros}
                        concerns={atsReviewDisplay.technical.concerns}
                        prosEmptyText={atsReviewDisplay.technical.prosEmptyText || 'Nothing the engine could verify as a strength.'}
                        concernsEmptyText={atsReviewDisplay.technical.concernsEmptyText}
                        details={[['Summary', atsReviewDisplay.technical.mappingSummary]]}
                    />
                    <RiskChecksCard hr={atsBreakdown.hr} />
                </div>
            )}
            {!screeningPending && app.atsScore != null && atsBreakdown?.engine !== 'advanced' && (
                <div className="space-y-3 mb-4">
                    {/* Legacy scores: their Technical/HR split genuinely IS skill-match /
                        consistency-check, so the old two-card read stays as it was. */}
                    <ATSReviewCard
                        title="Technical Review"
                        score={atsReviewDisplay.technical.score}
                        pros={atsReviewDisplay.technical.pros}
                        concerns={atsReviewDisplay.technical.concerns}
                        details={[['JD / Resume Mapping', atsReviewDisplay.technical.mappingSummary]]}
                    />
                    <ATSReviewCard
                        title="HR Review"
                        score={atsReviewDisplay.hr.score}
                        pros={atsReviewDisplay.hr.pros}
                        concerns={atsReviewDisplay.hr.concerns}
                        details={[
                            ['Consistency', atsReviewDisplay.hr.consistency],
                            ['Education Gap', atsReviewDisplay.hr.educationGap],
                            ['Career Gap', atsReviewDisplay.hr.careerGap]
                        ]}
                    />
                </div>
            )}
            {/* Legacy per-dimension bars (skillMatch, jdRelevance, questionnaireFit, ...)
                — each a plain {score, weight} object. Filtered on THAT shape rather
                than an ever-growing key-name exclusion list, so a new non-bar field
                on atsBreakdown (mustHaves, keyPoints, recruiterRead, engine — all
                added for the advanced-engine breakdown) can never accidentally render
                here as a broken 0% bar the way it briefly did. */}
            {!screeningPending && Object.entries(atsBreakdown).filter(([key, val]) => (
                !['technical', 'hr'].includes(key)
                && val && typeof val === 'object' && !Array.isArray(val)
                && val.score != null && Number.isFinite(Number(val.score))
            )).map(([key, val]) => (
                <div key={key} className="flex items-center justify-between mb-2.5 px-3 py-2 bg-slate-50 rounded-lg">
                    <span className="text-sm font-medium text-slate-700 capitalize">{key.replace(/([A-Z])/g, ' $1')}</span>
                    <div className="flex items-center gap-2">
                        <div className="w-24 h-1.5 bg-slate-200 rounded-full overflow-hidden">
                            <div
                                className={`h-full rounded-full ${val.score >= 70 ? 'bg-emerald-500' : val.score >= 40 ? 'bg-amber-400' : 'bg-red-400'}`}
                                style={{ width: `${val.score}%` }}
                            />
                        </div>
                        <span className="text-xs font-bold text-slate-700 min-w-[28px]">{val.score}%</span>
                        <span className="text-[0.65rem] text-slate-400">({val.weight}%)</span>
                    </div>
                </div>
            ))}
            {canRescoreAts && (
                <button className={`${btnSecondary} mt-2`} onClick={onRescore} disabled={rescoring} aria-busy={rescoring}>
                    {rescoring
                        ? <><FontAwesomeIcon icon={faSpinner} spin /> Re-scoring… this reads the resume again (10–25s)</>
                        : (atsReviewDisplay.needsDetailedReview ? 'Re-score for Full Review' : 'Re-score')}
                </button>
            )}
        </Section>
    );
}

// The resumeLens.js narrative — ownership arc, domain proximity, craft signals,
// experience profile, trajectory, the one thing to probe in an interview. Computed
// for every advanced-engine score, previously discarded (see CandidateScore.lensJson
// / advancedAtsDisplay.js's recruiterRead). Every line is grounded in the candidate's
// own resume text, not a restated score — that's the point of showing it separately
// from the pass/fail cards above.
const LENS_TILES = [
    { key: 'domainProximity', label: 'Domain Proximity', tone: 'purple', hint: 'How close their background actually is to this role’s problem space.' },
    { key: 'ownershipArc', label: 'Ownership Arc', tone: 'indigo', hint: 'What they owned vs. what they contributed to.' },
    { key: 'trajectory', label: 'Trajectory', tone: 'amber', hint: 'Growth pattern — promotions, scope, or stagnation.' },
    { key: 'craftSignals', label: 'Craft Signals', tone: 'teal', hint: 'Concrete deliverables, in their own resume’s language.' },
    { key: 'experienceProfile', label: 'Experience Profile', tone: 'slate', hint: 'Professional vs. academic, tenure pattern.' },
];

const LENS_TONES = {
    purple: { bg: 'bg-purple-50/70', border: 'border-purple-100', label: 'text-purple-700' },
    indigo: { bg: 'bg-indigo-50/70', border: 'border-indigo-100', label: 'text-indigo-700' },
    amber: { bg: 'bg-amber-50/70', border: 'border-amber-100', label: 'text-amber-700' },
    teal: { bg: 'bg-teal-50/70', border: 'border-teal-100', label: 'text-teal-700' },
    slate: { bg: 'bg-slate-50', border: 'border-slate-200', label: 'text-slate-600' },
};

// ── Score audit: the arithmetic behind the number ──────────────────────────
//
// Loaded on demand: it is the second step, for when a recruiter asks "why this number".
// Each rule's stored verdict (pass / partial / fail / needs_review) is shown in the three states a
// recruiter reads everywhere, Met, Partly met and Not met, plus Not assessed for an undecided one
// (atsDisplay.js verdictStateOf; docs/ATS_SCORING_STRATEGY.md §3). Never the engine's raw word.
const VERIFICATION_TEXT = {
    exact: 'quoted', strong: 'quoted', near: 'quoted (word form differs)', multi: 'quoted (excerpts)',
    weak: 'loosely traced', computed: 'calculated', unchecked: 'too short to check', none: 'not found',
};
// A compiled check carries PASSES/FAILS-if guidance written for the model.
// The row shows the requirement; the full text is on hover.
const requirementOnly = (text) => String(text || '')
    .replace(/^\s*[a-z_]+(?:\s+or\s+[a-z_]+)*\s+(?:contains|shows|includes|lists|has|describes|demonstrates|names|reflects|indicates|evidences|documents|mentions)\s+/i, '')
    .replace(/\.\s*(?:PASSES?|FAILS?\s+if)\s*:.*$/is, '.')
    .replace(/^./, (c) => c.toUpperCase());

const CAP_TEXT = {
    cleared_every_gate: 'cleared every gate',
    hard_requirement_failed: 'a hard requirement was not met',
    // "Must-have" is retired: it named graded Essentials and hard requirements alike. These are the
    // recruiter card's own sentences in short (recruiterSummary.js REASON_SENTENCE).
    stated_must_have_missing: 'something the job description lists as required is missing',
    must_have_credit_below_floor: 'the essential requirements are only partly met',
    coverage_below_minimum: 'too little of the rubric was evaluated',
    red_flag_penalty: 'a red-flag penalty took it below the strong-match threshold',
    score_below_threshold: 'score below the strong-match threshold',
    empty_rubric: 'the rubric had no rules',
};

// A stored rule type as the words the report uses. The audit's own 'hard_filter' is a tier, not a rule
// type, so it reads through TIER_LABELS directly.
const auditTierLabel = (type) => (type === 'hard_filter' ? TIER_LABELS.hard_filter : TIER_LABELS[tierOfRule({ type })]);

export function ScoreAuditSection({ scoreId }) {
    const [open, setOpen] = useState(false);
    const [audit, setAudit] = useState(null);
    const [error, setError] = useState('');

    useEffect(() => {
        if (!open || audit || !scoreId) return undefined;
        let cancelled = false;
        apiClient.get(`/screening/scores/${scoreId}/audit`)
            .then(({ data }) => { if (!cancelled) setAudit(data); })
            .catch((err) => { if (!cancelled) setError(err.response?.data?.error || 'Could not load the audit view.'); });
        return () => { cancelled = true; };
    }, [open, audit, scoreId]);

    const pct = (v) => (v === null || v === undefined ? '—' : `${Math.round(Number(v) * 100)}%`);
    const num = (v) => (v === null || v === undefined ? '—' : v);

    return (
        <Section title="How this score was computed">
            {!open ? (
                <button type="button" onClick={() => setOpen(true)} className="text-xs font-semibold text-indigo-700 hover:text-indigo-900">
                    Show the arithmetic — every rule, its weight, verdict and evidence
                </button>
            ) : error ? (
                <p className="text-xs text-rose-700">{error}</p>
            ) : !audit ? (
                <p className="text-xs text-slate-400">Loading…</p>
            ) : (
                <div className="space-y-4">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                        <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                            <div className="text-[0.65rem] uppercase tracking-wider text-slate-500 font-bold">Computed</div>
                            {/* The headline (p0Score, the number every screen shows) and its band in words, not overallScore, the
                                banded 30-100 sort value. */}
                            <div className="text-slate-900 font-bold text-base">{num(audit.computed.p0Score)} <span className="text-xs font-semibold text-slate-500">{bandLabelFor(audit.computed.classification, audit.computed.bandLabel, audit.computed.p0Score, audit.computed.thresholds?.p0_threshold) || '—'}</span></div>
                            <div className="text-slate-500">{audit.computed.classification === 'Reject' ? 'Rubric score before the requirement' : 'realised'} {num(audit.computed.realizedScore)} · evaluated {num(audit.computed.evaluatedScore)}</div>
                        </div>
                        <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                            <div className="text-[0.65rem] uppercase tracking-wider text-slate-500 font-bold">Model said</div>
                            {audit.modelReported ? (
                                <>
                                    {/* Same basis as the tile beside it: the model's own P0 score, so the two
                                        numbers can be compared (its overall is a different, banded value). */}
                                    <div className="text-slate-900 font-bold text-base">{num(audit.modelReported.p0Score ?? audit.modelReported.overallScore)} <span className="text-xs font-semibold text-slate-500">{bandLabelFor(audit.modelReported.classification) || '—'}</span></div>
                                    <div className={`${audit.drift?.classificationDiffers ? 'text-amber-700 font-semibold' : 'text-slate-500'}`}>
                                        drift {(audit.drift?.p0Delta ?? audit.drift?.overallDelta) > 0 ? '+' : ''}{num(audit.drift?.p0Delta ?? audit.drift?.overallDelta)} vs the headline{audit.drift?.classificationDiffers ? ' · band differs' : ''}
                                    </div>
                                </>
                            ) : <div className="text-slate-400">not recorded</div>}
                        </div>
                        <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                            <div className="text-[0.65rem] uppercase tracking-wider text-slate-500 font-bold">Evidence</div>
                            <div className="text-slate-900 font-bold text-base">{pct(audit.computed.verifiedQuoteRate)} <span className="text-xs font-semibold text-slate-500">quotes verified</span></div>
                            <div className="text-slate-500">coverage {pct(audit.computed.coverage)} · {num(audit.computed.quotesVerified)}/{num(audit.computed.quotesChecked)} checked</div>
                        </div>
                        <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                            <div className="text-[0.65rem] uppercase tracking-wider text-slate-500 font-bold">Band decided by</div>
                            <div className="text-slate-900 font-semibold">{CAP_TEXT[audit.computed.capReason] || audit.computed.capReason || '—'}</div>
                            <div className="text-slate-500">{audit.model?.model || '—'} · {audit.model?.latency_ms ? `${(audit.model.latency_ms / 1000).toFixed(1)}s` : '—'} · {audit.computed.confidence} confidence</div>
                        </div>
                    </div>

                    <div className="overflow-x-auto rounded-xl border border-slate-200">
                        <table className="w-full text-xs">
                            <thead className="bg-slate-50 text-[0.65rem] uppercase tracking-wider text-slate-500">
                                <tr>
                                    <th className="text-left px-3 py-2 font-bold">Rule</th>
                                    <th className="text-right px-3 py-2 font-bold">Weight</th>
                                    <th className="text-left px-3 py-2 font-bold">Verdict</th>
                                    <th className="text-right px-3 py-2 font-bold">Earned</th>
                                    <th className="text-left px-3 py-2 font-bold">Evidence</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                                {audit.rules.map((r) => {
                                    // Years is Met or Not met, never partial: a computed years rule's text is shown without the PARTIAL
                                    // clause older stored text may still carry.
                                    const yearsRule = isYearsCriterion(r.criteria, r.evaluator);
                                    const criteria = yearsCriterionText(r.criteria, yearsRule);
                                    const risk = r.type === 'red_flag';
                                    return (
                                    <tr key={r.ruleId} className="align-top">
                                        <td className="px-3 py-2 min-w-[220px]">
                                            <div className="text-slate-800 leading-snug" title={criteria}>{requirementOnly(criteria) || r.ruleId}</div>
                                            <div className="text-[0.65rem] text-slate-400 font-mono mt-0.5">{r.ruleId} · {auditTierLabel(r.type)}{r.evaluator === 'deterministic' ? ' · calculated by rule' : ''}</div>
                                        </td>
                                        <td className="px-3 py-2 text-right text-slate-600 whitespace-nowrap">{r.weight === null ? 'gate' : Number(r.weight).toFixed(1)}</td>
                                        <td className="px-3 py-2 whitespace-nowrap">
                                            {(() => {
                                                // A risk check answers "did the pattern appear", so its stored fail is "Not found" - a clean result,
                                                // never "Not met".
                                                if (risk) {
                                                    const found = riskVerdictOf(r.verdict);
                                                    return <span className={`inline-block px-1.5 py-0.5 rounded-md border text-[0.7rem] font-bold ${RISK_VERDICT_TONE[found.key]}`}>{found.label}</span>;
                                                }
                                                const state = verdictStateOf(r.verdict);
                                                return (
                                                    <>
                                                        <span className={`inline-block px-1.5 py-0.5 rounded-md border text-[0.7rem] font-bold ${VERDICT_TONE[state.key]}`}>{state.label}</span>
                                                        {yearsRule && state.key === 'partial' && (
                                                            <div className="text-[0.62rem] text-slate-400 mt-0.5 whitespace-normal max-w-[150px] leading-snug">Scored before years became Met or Not met; re-score to update.</div>
                                                        )}
                                                    </>
                                                );
                                            })()}
                                        </td>
                                        <td className="px-3 py-2 text-right text-slate-600 whitespace-nowrap">{r.weight === null ? '—' : Number(r.earned).toFixed(1)}</td>
                                        <td className="px-3 py-2 min-w-[240px]">
                                            {r.quote ? <div className="text-slate-700 italic leading-snug">“{r.quote}”</div> : <div className="text-slate-400">no quote</div>}
                                            <div className="text-[0.65rem] text-slate-500 mt-0.5">
                                                {VERIFICATION_TEXT[r.verificationLevel] || (r.quoteVerified === true ? 'verified' : r.quoteVerified === false ? 'not found' : 'not checked')}
                                                {r.reviewReasons.length > 0 ? ` · ${[...new Set(r.reviewReasons.map(reasonCodeWords))].join(', ')}` : ''}
                                            </div>
                                        </td>
                                    </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>

                    {/* Interview probes: questions a resume cannot answer, kept for the interviewer. Unscored, so they sit
                        beside the table, never in it, and carry no verdict word. The line is the server's own words. */}
                    {Array.isArray(audit.probes) && audit.probes.length > 0 && (
                        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                            <div className="text-[0.68rem] font-bold uppercase tracking-wider text-slate-500 mb-1.5">Interview probes</div>
                            <div className="text-[0.68rem] text-slate-400 mb-2">Not scored — they never change the number above.</div>
                            <ul className="space-y-1.5">
                                {audit.probes.map((probe) => (
                                    <li key={probe.ruleId} className="text-xs text-slate-700 leading-relaxed">{probe.text}</li>
                                ))}
                            </ul>
                        </div>
                    )}

                    {audit.secondOpinion?.ran && (
                        <p className="text-xs text-slate-600">
                            Second opinion ran ({secondOpinionReasonText(audit.secondOpinion.reason)}) — {audit.secondOpinion.agreed ? 'the two passes agreed' : `${audit.secondOpinion.rules_disagreed} rule(s) disagreed`}{audit.secondOpinion.rules_softened ? `, ${audit.secondOpinion.rules_softened} shaded differently` : ''}.
                        </p>
                    )}
                    <p className="text-[0.65rem] text-slate-400">
                        prompt {audit.promptHash || '—'} · {num(audit.promptTokens)} tokens · rubric {String(audit.rubricVersionId || '').slice(0, 8)}
                    </p>
                </div>
            )}
        </Section>
    );
}

// The chip beside each mandatory requirement, by verdict state (Met / Partly met /
// Not met, then Not assessed for a verdict nobody decided).
const MUST_HAVE_TONE = {
    met: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
    partial: 'bg-amber-50 text-amber-700 border border-amber-200',
    not_met: 'bg-red-100 text-red-700 border border-red-300',
    not_assessed: 'bg-slate-50 text-slate-500 border border-slate-200',
};

export function RecruiterReadSection({ atsBreakdown }) {
    const lens = atsBreakdown?.recruiterRead;
    const keyPoints = Array.isArray(atsBreakdown?.keyPoints) ? atsBreakdown.keyPoints : [];
    const mustHaves = Array.isArray(atsBreakdown?.mustHaves) ? atsBreakdown.mustHaves : [];
    const mustHaveCount = (key) => mustHaves.filter((m) => verdictStateOf(m.status).key === key).length;
    if (!lens && keyPoints.length === 0 && mustHaves.length === 0) return null;

    return (
        <Section title="Recruiter's Read">
            {keyPoints.length > 0 && (
                <ul className="mb-4 space-y-1.5">
                    {keyPoints.map((point, i) => (
                        <li key={i} className="text-sm text-slate-700 leading-relaxed flex gap-2">
                            <span className="text-slate-300 select-none">—</span>
                            <span>{point}</span>
                        </li>
                    ))}
                </ul>
            )}

            {lens && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
                    {LENS_TILES.map(({ key, label, tone, hint }) => {
                        const value = lens[key];
                        if (!value) return null;
                        const c = LENS_TONES[tone];
                        return (
                            <div key={key} className={`rounded-xl border ${c.border} ${c.bg} p-3.5`}>
                                <div className={`text-[0.68rem] font-bold uppercase tracking-wider mb-1 ${c.label}`}>{label}</div>
                                <div className="text-[0.68rem] text-slate-400 mb-1.5 italic">{hint}</div>
                                <div className="text-xs text-slate-700 leading-relaxed">{value}</div>
                            </div>
                        );
                    })}
                </div>
            )}

            {lens?.hmFlag && (
                <div className="rounded-xl border border-rose-100 bg-rose-50/70 p-3.5 mb-3">
                    <div className="text-[0.68rem] font-bold uppercase tracking-wider mb-1.5 text-rose-700">Worth Probing in the Interview</div>
                    <div className="text-xs text-slate-700 leading-relaxed">{lens.hmFlag}</div>
                </div>
            )}

            {/* Mandatory requirements: the only checks whose miss cuts a score (only that rule's own marks; the ATS
                recommends, a person decides), so a miss is stated as a flag rather than left as one quiet row among
                several. Each row is one of three states, Met, Partly met or Not met, as the gate decided it. When a
                role has none, that is itself worth saying: nothing in this rubric can lower anyone's score that
                way, and the person reading this is the one who can go add one. */}
            {mustHaves.length > 0 ? (
                <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                    <div className="flex items-center justify-between mb-2 gap-3">
                        <div className="text-[0.68rem] font-bold uppercase tracking-wider text-slate-500">
                            Hard requirements for this role
                        </div>
                        <div className="flex items-center gap-1.5">
                            {mustHaveCount('not_met') > 0 && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-200 text-[0.62rem] font-bold whitespace-nowrap">
                                    {mustHaveCount('not_met')} not met
                                </span>
                            )}
                            {mustHaveCount('partial') > 0 && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 text-[0.62rem] font-bold whitespace-nowrap">
                                    {mustHaveCount('partial')} partly met
                                </span>
                            )}
                        </div>
                    </div>
                    <div className="space-y-1.5">
                        {mustHaves.map((m, i) => {
                            const state = verdictStateOf(m.status);
                            return (
                                <div key={i} className={`flex items-start gap-2 text-xs rounded-lg ${state.key === 'not_met' ? 'bg-red-50/60 -mx-1 px-1 py-1' : ''}`}>
                                    <span className={`inline-block px-1.5 py-0.5 rounded-full text-[0.62rem] font-bold flex-shrink-0 ${MUST_HAVE_TONE[state.key]}`}>{state.label}</span>
                                    <span className="text-slate-700 leading-relaxed">{m.label}{m.quote ? <span className="text-slate-400"> — "{m.quote}"</span> : null}</span>
                                </div>
                            );
                        })}
                    </div>
                </div>
            ) : (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5">
                    <div className="text-[0.68rem] font-bold uppercase tracking-wider mb-1.5 text-amber-700">
                        No hard requirement set for this role
                    </div>
                    <div className="text-xs text-amber-900 leading-relaxed">
                        No requirement on this rubric is marked as a hard requirement, so a missed requirement lowers
                        no candidate's score — every applicant is ranked on the scored checks and a person
                        makes the call. Mark the genuinely non-negotiable requirement on the rubric if a
                        miss should lower the score.
                    </div>
                </div>
            )}
        </Section>
    );
}

// ── Why the score is what it is ──────────────────────────────────────────────
//
// The number a recruiter sees is the computed score, and this block answers the two questions it
// raises: why it is not lower (every rule that earned marks, with the verbatim quote that earned them)
// and why it is not higher (every mark lost: what was missing or only partly shown, and the closest
// evidence). The server builds both lists from the stored per-rule marks, so they add up to the
// number; the line says so in one sentence. A row waiting for a person says why, and a resume whose
// own claim and dates disagree reads "Needs verification" with the figures: the number is unchanged
// and nothing is rejected.
const MARKS_STATE_TONE = {
    'Met': 'bg-emerald-50 text-emerald-700 border-emerald-200',
    'Partly met': 'bg-amber-50 text-amber-700 border-amber-200',
    'Not met': 'bg-red-50 text-red-700 border-red-200',
    'Not decided': 'bg-slate-50 text-slate-500 border-slate-200',
};
const markStr = (n) => { const r = Math.round(Number(n) * 10) / 10; return Number.isInteger(r) ? String(r) : r.toFixed(1); };

export function ScoreBreakdown({ atsBreakdown }) {
    const ex = scoreExplanationOf(atsBreakdown);
    const verification = verificationNotesOf(atsBreakdown);
    const freeNotes = redFlagNotesOf(atsBreakdown);
    const reasons = asArray(atsBreakdown?.reviewNeeded).map(reviewNoteText).filter(Boolean);
    // The "Needs verification" lines are shown in their own block, and a missed requirement under the headline; the review
    // list does not say either twice.
    const otherReasons = reasons.filter((r) => !verification.includes(r) && !/^requirement not met\b/i.test(r));
    if (!ex && verification.length === 0 && reasons.length === 0 && freeNotes.length === 0) return null;

    return (
        <div className="mb-4 space-y-3" data-testid="score-breakdown">
            {verification.length > 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5" data-testid="verification-block">
                    <div className="text-[0.68rem] font-bold uppercase tracking-wider mb-1.5 text-amber-800">Needs verification</div>
                    {verification.map((note) => (
                        <div key={note} className="text-xs text-amber-900 leading-relaxed mb-1 last:mb-0">{note.replace(/^Needs verification:\s*/i, '')}</div>
                    ))}
                </div>
            )}
            {otherReasons.length > 0 && (
                <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-3.5" data-testid="review-reasons">
                    <div className="text-[0.68rem] font-bold uppercase tracking-wider mb-1.5 text-indigo-800">Waiting for a person: why</div>
                    {otherReasons.map((r) => (
                        <div key={r} className="text-xs text-indigo-950 leading-relaxed mb-1 last:mb-0">{r}</div>
                    ))}
                </div>
            )}
            {freeNotes.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5" data-testid="free-notes">
                    <div className="text-[0.68rem] font-bold uppercase tracking-wider mb-1.5 text-slate-600">Notes: no marks taken</div>
                    {freeNotes.map((note) => (
                        <div key={note} className="text-xs text-slate-700 leading-relaxed mb-1 last:mb-0">{note}</div>
                    ))}
                </div>
            )}
            {ex && (
                <div className="rounded-xl border border-slate-200 bg-white p-3.5" data-testid="marks-breakdown">
                    <div className="text-sm font-bold text-slate-800 mb-3">{ex.line}</div>
                    <div className="grid grid-cols-1 gap-3">
                        <div>
                            <div className="text-[0.68rem] font-bold uppercase tracking-wider mb-1.5 text-emerald-700">Why it is not lower: what earned marks</div>
                            {asArray(ex.higher).length > 0 ? asArray(ex.higher).map((h) => (
                                <div key={h.ruleId} className="text-xs text-slate-700 leading-relaxed mb-1.5 last:mb-0">
                                    <span className="font-semibold">{h.label}</span>{' '}
                                    <span className={`inline-block px-1.5 py-0.5 rounded-full border text-[0.6rem] font-bold ${MARKS_STATE_TONE[h.status] || MARKS_STATE_TONE['Not decided']}`}>{h.status}</span>{' '}
                                    <span className="font-bold text-emerald-700">+{markStr(h.marks)}</span>
                                    {h.quote ? <span className="text-slate-500"> — {h.computed ? h.quote : `“${h.quote}”`}</span> : null}
                                </div>
                            )) : <div className="text-xs text-slate-500">{ex.higherEmptyText}</div>}
                        </div>
                        <div>
                            <div className="text-[0.68rem] font-bold uppercase tracking-wider mb-1.5 text-red-700">Why it is not higher: what lost marks</div>
                            {asArray(ex.lower).length + asArray(ex.penalties).length > 0 ? (
                                <>
                                    {asArray(ex.lower).map((l) => (
                                        <div key={l.ruleId} className="text-xs text-slate-700 leading-relaxed mb-1.5 last:mb-0">
                                            <span className="font-semibold">{l.label}</span>{' '}
                                            <span className={`inline-block px-1.5 py-0.5 rounded-full border text-[0.6rem] font-bold ${MARKS_STATE_TONE[l.status] || MARKS_STATE_TONE['Not decided']}`}>{l.status}</span>{' '}
                                            {l.marksLost > 0 && <span className="font-bold text-red-700">−{markStr(l.marksLost)}</span>}
                                            <span className="text-slate-600"> {l.missing}</span>
                                            {l.closest ? <span className="text-slate-500"> {l.closest}</span> : null}
                                        </div>
                                    ))}
                                    {asArray(ex.penalties).map((p, i) => (
                                        <div key={`penalty-${i}`} className="text-xs text-slate-700 leading-relaxed mb-1.5 last:mb-0">
                                            <span className="font-semibold">Risk signal</span>{' '}
                                            <span className="font-bold text-red-700">−{markStr(p.marks)}</span>
                                            <span className="text-slate-600"> {p.note}</span>
                                            {p.quote ? <span className="text-slate-500"> “{p.quote}”</span> : null}
                                        </div>
                                    ))}
                                </>
                            ) : <div className="text-xs text-slate-500">{ex.lowerEmptyText}</div>}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

export function ATSReviewCard({ title, score, scoreLabel, scoreHint, pros, concerns, details, prosEmptyText, concernsEmptyText }) {
    return (
        <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
            <div className="flex items-center justify-between mb-3">
                <div className="text-sm font-bold text-slate-800">{title}</div>
                {/* A bare percentage on a card invites the reader to guess what it
                    measures. Named, when the caller says what it is. */}
                <span
                    className="inline-flex items-center gap-1.5 text-xs font-bold px-2.5 py-0.5 rounded-full border bg-indigo-50 border-indigo-200 text-indigo-700"
                    title={scoreHint || undefined}
                >
                    {score != null ? `${score}%` : 'Pending'}
                    {scoreLabel && score != null && <span className="font-semibold text-indigo-500/80 normal-case">{scoreLabel}</span>}
                </span>
            </div>
            {details.filter(([, value]) => value).map(([label, value]) => (
                <div key={label} className="text-xs text-slate-600 mb-2">
                    <span className="font-bold text-slate-500">{label}: </span>{value}
                </div>
            ))}
            <div className="grid grid-cols-1 gap-2 mt-3">
                <FindingList title="Pros" findings={pros} emptyText={prosEmptyText || 'No verified strengths recorded.'} tone="positive" />
                <FindingList title="Concerns" findings={concerns} emptyText={concernsEmptyText || 'No flagged concerns.'} tone="negative" />
            </div>
        </div>
    );
}

// ── The second card, for the advanced engine: risk checks ──────────────────
//
// Shows what was checked and what it found, nothing else. No list of strengths here: its only possible
// content would be "no red flags", and an empty one beside a real concern would say the opposite of
// what the engine found.

// Default sentences written by older breakdowns before the structured fields
// existed. Read as "nothing found", never shown.
const LEGACY_CLEAN = new Set([
    'No inconsistencies flagged in the parsed resume.',
    'No education gaps detected.',
    'No gaps detected between roles.',
    'No red flags identified by the screening engine.',
]);

function riskViewOf(hr) {
    const h = hr && typeof hr === 'object' ? hr : {};
    const listOf = (v) => (Array.isArray(v) ? v.filter(Boolean) : []);
    if (h.timeline && typeof h.timeline === 'object') {
        return {
            flags: listOf(h.flags),
            flagsEmptyText: typeof h.concernsEmptyText === 'string' ? h.concernsEmptyText.trim() : '',
            careerGaps: listOf(h.timeline.careerGaps),
            educationGaps: listOf(h.timeline.educationGaps),
            ambiguities: listOf(h.timeline.ambiguities),
            mustHavePct: Number.isFinite(h.mustHavePct) ? h.mustHavePct : (Number.isFinite(h.score) ? h.score : null),
        };
    }
    // Older stored breakdown: the findings live in prose fields; a default
    // sentence means nothing was found.
    const prose = (v) => (typeof v === 'string' && v.trim() && !LEGACY_CLEAN.has(v.trim()) ? [v.trim()] : []);
    return {
        flags: listOf(h.concerns).filter((c) => !LEGACY_CLEAN.has(String(c).trim())),
        careerGaps: prose(h.careerGap),
        educationGaps: prose(h.educationGap),
        ambiguities: prose(h.consistency),
        mustHavePct: Number.isFinite(h.score) ? h.score : null,
    };
}

export function RiskChecksCard({ hr }) {
    const v = riskViewOf(hr);
    const timeline = [
        ...v.ambiguities.map((t) => ({ kind: 'Dates', text: t })),
        ...v.careerGaps.map((t) => ({ kind: 'Career gap', text: t })),
        ...v.educationGaps.map((t) => ({ kind: 'Education gap', text: t })),
    ];
    const total = v.flags.length + timeline.length;

    return (
        <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
            <div className="flex items-center justify-between mb-3">
                <div>
                    <div className="text-sm font-bold text-slate-800">Worth Checking</div>
                    <div className="text-[0.68rem] text-slate-500">Risk checks — each one verified against the resume, or computed from its dates.</div>
                </div>
                <span className={`inline-block text-xs font-bold px-2.5 py-0.5 rounded-full border whitespace-nowrap ${
                    total === 0 ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-amber-50 border-amber-200 text-amber-800'
                }`}>
                    {total === 0 ? 'Nothing flagged' : `${total} flagged`}
                </span>
            </div>

            {v.mustHavePct != null && (
                <div className="text-xs text-slate-600 mb-2" title="Share of the role's essential requirements that could be evidenced from this resume">
                    <span className="font-bold text-slate-500">Essentials evidenced:</span>{' '}{v.mustHavePct}%
                </div>
            )}

            <div className="grid grid-cols-1 gap-2 mt-3">
                <div className="bg-white border border-slate-100 rounded-lg p-2.5">
                    <div className="text-[0.68rem] font-bold uppercase tracking-wider mb-1.5 text-red-700">Risk signals</div>
                    {v.flags.length ? v.flags.map((f, i) => (
                        <div key={i} className="text-xs text-slate-600 leading-relaxed mb-1 last:mb-0">{f}</div>
                    )) : <div className="text-xs text-slate-400">{v.flagsEmptyText || "None of the rubric's risk checks matched this resume."}</div>}
                </div>
                <div className="bg-white border border-slate-100 rounded-lg p-2.5">
                    <div className="text-[0.68rem] font-bold uppercase tracking-wider mb-1.5 text-slate-500">Timeline checks</div>
                    {timeline.length ? timeline.map((t, i) => (
                        <div key={i} className="text-xs text-slate-600 leading-relaxed mb-1 last:mb-0">
                            <span className="font-bold text-slate-500">{t.kind}: </span>{t.text}
                        </div>
                    )) : <div className="text-xs text-slate-400">Dates are consistent; no career or education gaps in the dated history.</div>}
                </div>
            </div>
        </div>
    );
}

export function FindingList({ title, findings, emptyText, tone }) {
    const color = tone === 'positive' ? 'text-emerald-700' : 'text-red-700';
    return (
        <div className="bg-white border border-slate-100 rounded-lg p-2.5">
            <div className={`text-[0.68rem] font-bold uppercase tracking-wider mb-1.5 ${color}`}>{title}</div>
            {findings.length ? findings.map((finding, index) => (
                <div key={`${title}-${index}`} className="text-xs text-slate-600 leading-relaxed mb-1 last:mb-0">
                    {finding}
                </div>
            )) : <div className="text-xs text-slate-400">{emptyText}</div>}
        </div>
    );
}
