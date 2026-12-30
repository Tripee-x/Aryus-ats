/**
 * Pure helpers for the ATS assessment surface (components/ats/AtsAssessment.jsx):
 * the stored-JSON readers and the shaping of a stored breakdown into the two
 * review cards. Kept out of the component file so fast refresh keeps working.
 */

export function parseStoredJSON(value, fallback) {
    if (value == null || value === '') return fallback;
    let parsed = value;
    for (let i = 0; i < 3; i += 1) {
        if (typeof parsed !== 'string') return parsed;
        try { parsed = JSON.parse(parsed); } catch { return fallback; }
    }
    return parsed;
}
export function asArray(value) { return Array.isArray(value) ? value : []; }
export function asObject(value) { return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }

export function buildATSReviewDisplay(breakdown, matchedSkills, missingSkills, answers, overallScore) {
    const technical = asObject(breakdown.technical);
    const hr = asObject(breakdown.hr);
    const hasDetailedReview = (
        Array.isArray(technical.pros) &&
        Array.isArray(technical.concerns) &&
        typeof technical.mappingSummary === 'string' &&
        Array.isArray(hr.pros) &&
        Array.isArray(hr.concerns) &&
        typeof hr.consistency === 'string' &&
        typeof hr.educationGap === 'string' &&
        typeof hr.careerGap === 'string'
    );

    if (hasDetailedReview) {
        return {
            needsDetailedReview: false,
            technical,
            hr
        };
    }

    const jdRelevance = asObject(breakdown.jdRelevance);
    const skillMatch = asObject(breakdown.skillMatch);
    const questionnaireFit = asObject(breakdown.questionnaireFit);

    return {
        needsDetailedReview: true,
        technical: {
            score: technical.score ?? jdRelevance.score ?? skillMatch.score ?? overallScore,
            mappingSummary: technical.mappingSummary || jdRelevance.reasoning || 'Technical evidence shown from matched and missing JD skills in the saved ATS result.',
            pros: matchedSkills.length
                ? matchedSkills.map((skill) => `Matched JD / resume evidence: ${skill}.`)
                : [],
            concerns: missingSkills.length
                ? missingSkills.map((skill) => `Missing required JD evidence: ${skill}.`)
                : ['No explicit missing required skill was recorded in the saved ATS result.']
        },
        hr: {
            score: hr.score ?? questionnaireFit.score ?? overallScore,
            consistency: 'Re-score required for explicit consistency analysis',
            educationGap: 'Re-score required to evaluate education dates',
            careerGap: 'Re-score required to evaluate employment dates',
            pros: answers.length
                ? [`${answers.length} screening response(s) are available for HR review.`]
                : [],
            concerns: ['Detailed HR consistency and gap findings were not captured in this earlier ATS score.']
        }
    };
}

// ─── The headline score ───────────────────────────────────────────────────────
//
// ONE NUMBER. The score a recruiter sees is the computed score (`p0Score`, no banding, no cliff)
// everywhere: the ring, the applicants list, the summary text, the review queue, the PDF, and
// Application.atsScore itself, which the server writes from it. The banded `overallScore` (30-100 with
// a floor at 30) is internal: sorting and the second-opinion trigger. A band word is only ever printed
// beside the number, never instead of it.
// The headline is the fields the server defines once (server/services/screening/headlineScore.js) and
// ships on the stored atsBreakdown, the bulk-upload rows and the review queue. `source` is any of
// those: the stored breakdown (object or its JSON string) or a flat row. Only the advanced engine ever
// sets p0Score, so its presence is the test; a row without one (legacy engine, or an advanced copy
// written before these fields existed) keeps its old number, labelled as legacy.

// ── The words for a band (docs/ATS_SCORING_STRATEGY.md §1-2) ──
//
// `band` is the stored enum (P0 / Baseline / Reject): a CODE that filters, tones and old rows key on,
// never text to print. The ATS recommends and HR decides, so no screen says "Reject": a candidate who
// missed a hard requirement is a Low match with a lowered score. The server sends the words as
// `bandLabel`; this mirror is only the fallback for a payload written before that field existed, and
// bandLabels.test.js loads server/services/screening/displayVocabulary.js (the server's one vocabulary
// module) so it cannot drift.
export const BAND_LABELS = Object.freeze({
    P0: 'Strong match',
    Baseline: 'Partial match',
    Reject: 'Low match',
});

const REJECT_WORD = /\brejec/i;

// Where "Partial match" ends and "Low match" begins: a Baseline row whose headline is below this
// fraction of the rubric's strong-match bar. Mirrors server/services/screening/headlineScore.js
// LOW_MATCH_FRACTION; bandLowMatch.test.js reads that file and compares the two over a grid.
export const LOW_MATCH_FRACTION = 0.4;

const numberOrNull = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

// True when the numbers put a Baseline row below the low-match line. Never a guess: no score or no bar means false.
const belowLowMatchLine = (band, p0Score, p0Threshold) => {
    if (String(band || '').trim() !== 'Baseline') return false;
    const score = numberOrNull(p0Score);
    const bar = numberOrNull(p0Threshold);
    return score !== null && bar !== null && bar > 0 && score < LOW_MATCH_FRACTION * bar;
};

// `p0Score` and `p0Threshold` are optional. With both, the label is a function of the numbers (the server's bandLabelOf),
// so a stored "Partial match" on a row that scored 0 against a bar of 72 still reads "Low match".
export function bandLabelFor(band, serverLabel, p0Score, p0Threshold) {
    if (belowLowMatchLine(band, p0Score, p0Threshold)) return BAND_LABELS.Reject;
    const sent = typeof serverLabel === 'string' ? serverLabel.trim() : '';
    // A label that itself says "Reject" is a stale payload; the mirror's words win.
    if (sent && !REJECT_WORD.test(sent)) return sent;
    return BAND_LABELS[String(band || '').trim()] || null;
}

// The colour key for a headline: the stored code, except that a row whose WORDS are "Low match" is drawn as the low
// one (red), not the amber its Baseline code would give.
export function bandToneOf(headline) {
    const h = headline || {};
    return h.bandLabel === BAND_LABELS.Reject ? 'Reject' : h.band;
}

// The reason a low match is low, in the words the pipeline writes it (screeningPipeline.js
// requirementNotMetNote) and the reason label carries (reviewReasons.js REQUIREMENT_NOT_MET).
// Mirrored; bandLabels.test.js checks it. The tail is displayVocabulary.js REQUIREMENT_NOT_MET_TAIL:
// only the missed rule's marks are withheld. Older stored notes end "Score lowered; the recruiter
// decides." and are shown as stored.
export const REQUIREMENT_NOT_MET_TEXT = 'Requirement not met: a hard requirement was not met. Only its marks were withheld; the recruiter decides.';
const REQUIREMENT_NOT_MET_RE = /^requirement not met\b/i;
// Older decision-log and review-note rows say the engine "auto-rejected". The row is never rewritten;
// anything that SHOWS one reads it through here (the client twin of reviewReasons.js
// readStoredReason).
const LEGACY_REJECT_NOTE_RE = /automatic(?:ally)? reject|auto-?reject|machine[- ]generated reject|machine reject/i;

export function readReviewNote(text) {
    const t = String(text ?? '').trim();
    return LEGACY_REJECT_NOTE_RE.test(t) ? REQUIREMENT_NOT_MET_TEXT : t;
}

// One review note as text. The queue's reviewNeeded entries are strings today; a
// reason record ({code, label, detail}) reads through the alias so a stored
// 'machine_reject' is never shown as its code.
export function reviewNoteText(entry) {
    if (entry == null) return '';
    if (typeof entry === 'string') return readReviewNote(entry);
    const code = entry.code === 'machine_reject' ? 'requirement_not_met' : entry.code;
    if (code === 'requirement_not_met') return REQUIREMENT_NOT_MET_TEXT;
    return readReviewNote(entry.detail || entry.label || String(code || '').replace(/_/g, ' '));
}

// A stored review-reason CODE as words for the audit table ("hard_filter_failed" -> "hard filter
// failed"). The legacy machine_reject code reads as its successor, and unsubstantiated_reject (the
// model claimed a miss no gate found; overruled) never shows the word "reject".
export function reasonCodeWords(code) {
    const c = String(code ?? '');
    if (c === 'machine_reject' || c === 'requirement_not_met') return 'requirement not met';
    if (c === 'unsubstantiated_reject') return 'model claim of a missed requirement overruled';
    return c.replace(/_/g, ' ');
}

const finiteOrNull = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export function headlineScoreOf(source, legacyScore) {
    const s = asObject(parseStoredJSON(source, {}));
    if (typeof s.p0Score === 'number' && Number.isFinite(s.p0Score)) {
        const band = s.band || null;
        return {
            kind: 'p0',
            p0Score: s.p0Score,
            band,
            bandLabel: bandLabelFor(band, s.bandLabel, s.p0Score, s.p0Threshold),
            p0Threshold: typeof s.p0Threshold === 'number' && Number.isFinite(s.p0Threshold) ? s.p0Threshold : null,
            // The rubric score before a missed requirement lowered it
            // (scoreMetricsJson.realized_score), wherever this payload keeps it.
            realizedScore: finiteOrNull(
                s.realizedScore ?? s.scoreBasis?.realized ?? s.recruiterSummary?.scoreBasis?.realized ?? s.scoreMetricsJson?.realized_score
            ),
        };
    }
    const legacy = legacyScore == null || legacyScore === '' ? NaN : Number(legacyScore);
    if (Number.isFinite(legacy)) return { kind: 'legacy', score: legacy };
    return { kind: 'none' };
}

// Why a low match is low: the requirement it missed, worded as a note, "Requirement
// not met: <label> (<observed> vs <required>). Score lowered; the recruiter
// decides." Prefers the pipeline's own note (it carries
// observed vs required), then the mandatory checks the gate marked Not met, then
// the plain statement — a low match always says why.
export function requirementReasonsOf(source) {
    const s = asObject(parseStoredJSON(source, {}));
    // A missed requirement is banded by score like anyone else, so the note rides on ANY band and only the
    // pipeline's own note is shown; the fallbacks below (a Not-met must-have, the plain statement) are for
    // the legacy low band, where the note may be missing from an old row.
    const legacyLowBand = String(s.band || '').trim() === 'Reject';
    // The sentence is stated once on the recruiter card and not repeated in the review notes, so it is
    // read from its own field first. Rows stored before that field existed still carry the sentence in
    // reviewNeeded, which is read next.
    const notes = [
        ...asArray(s.requirementNotes),
        ...asArray(s.recruiterSummary?.requirementNotes),
        ...asArray(s.reviewNeeded),
        ...asArray(s.recruiterSummary?.reviewNeeded),
    ]
        .map(reviewNoteText)
        .filter((t) => REQUIREMENT_NOT_MET_RE.test(t));
    if (notes.length) return [...new Set(notes)];
    if (!legacyLowBand) return [];
    const missed = [...asArray(s.mustHaves), ...asArray(s.recruiterSummary?.mustHaves)]
        .filter((m) => m && verdictStateOf(m.status).key === 'not_met' && m.label)
        .map((m) => `Requirement not met: ${String(m.label).replace(/\.\s*$/, '')}`);
    if (missed.length) return [...new Set(missed)];
    return [REQUIREMENT_NOT_MET_TEXT];
}

// Where the resume's own claim and its dates disagree (years claimed against dated, two full-time
// roles that overlap), the server hands over a "Needs verification" note with the figures. The number
// is unchanged and nothing is rejected: the note only asks a person to confirm. Read from the
// breakdown (or a recruiter summary beside it).
export function verificationNotesOf(source) {
    const s = asObject(parseStoredJSON(source, {}));
    const notes = [...asArray(s.needsVerification), ...asArray(s.recruiterSummary?.verificationNotes), ...asArray(s.verificationNotes)]
        .map((n) => String(n ?? '').trim())
        .filter(Boolean);
    return [...new Set(notes)];
}

// Risk signals the score already carries (a scored rule on the same skill was marked down): free notes that say no marks
// were taken, so they are shown beside the marks and never as a lost mark. Read from the breakdown or the summary beside it.
export function redFlagNotesOf(source) {
    const s = asObject(parseStoredJSON(source, {}));
    const notes = [...asArray(s.redFlagNotes), ...asArray(s.recruiterSummary?.redFlagNotes)]
        .map((n) => String(typeof n === 'string' ? n : (asObject(n).text ?? '')).trim())
        .filter(Boolean);
    return [...new Set(notes)];
}

// Why the number is what it is, in marks. `line` reconciles them ("78 of 100: 22 marks lost, listed
// below"), `higher` is every rule that earned marks with its verified quote, `lower` every mark lost
// with what was missing and the closest evidence. null for a score stored before the explanation
// existed or by the legacy engine.
export function scoreExplanationOf(source) {
    const s = asObject(parseStoredJSON(source, {}));
    const ex = asObject(s.scoreExplanation ?? s.recruiterSummary?.scoreExplanation);
    return typeof ex.line === 'string' && ex.line.trim() ? ex : null;
}

// A per-criterion verdict, in the three states a recruiter reads everywhere
// (docs/ATS_SCORING_STRATEGY.md §3): Met, Partly met, Not met, and "Not assessed" for a verdict nobody
// decided. These are the server's displayVocabulary.js VERDICT_STATE_LABELS word for word
// (bandLabels.test.js loads that file), so the PDF, the recruiter card and this screen say one thing.
// The engine's stored words are pass / partial / fail / needs_review, and older recruiter summaries
// carry Partial / Needs checking / Not checked / Could not be checked; all read here. A partial is
// never collapsed into met or not met.
export const VERDICT_STATE_LABELS = Object.freeze({
    met: 'Met',
    partial: 'Partly met',
    not_met: 'Not met',
    not_assessed: 'Not assessed',
});
const VERDICT_BY_WORD = {
    pass: 'met', passed: 'met', met: 'met',
    partial: 'partial', 'partly met': 'partial', 'partially met': 'partial',
    fail: 'not_met', failed: 'not_met', 'not met': 'not_met',
};
export const VERDICT_STATES = Object.freeze(Object.fromEntries(
    Object.entries(VERDICT_STATE_LABELS).map(([key, label]) => [key, Object.freeze({ key, label })])
));
export function verdictStateOf(verdict) {
    const key = VERDICT_BY_WORD[String(verdict ?? '').trim().toLowerCase()] || 'not_assessed';
    return { ...VERDICT_STATES[key] };
}
// The score audit's second-opinion trigger, in display words. The pipeline stores the near-threshold
// trigger as "computed P0 score N sits within M points of the T threshold" and
// scripts/secondOpinionRates.js matches that prefix, so the stored text is kept and only the display
// changes: "P0" is a rubric tier name, never an outcome word (docs/ATS_SCORING_STRATEGY.md §2).
const NEAR_THRESHOLD_REASON = /^computed P0 score (\S+) sits within (\S+) points of the (\S+) threshold$/;
export function secondOpinionReasonText(reason) {
    const text = String(reason ?? '').trim();
    const m = text.match(NEAR_THRESHOLD_REASON);
    return m ? `computed match score ${m[1]} sits within ${m[2]} points of the ${m[3]} strong-match threshold` : text;
}

export const VERDICT_TONE = {
    met: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    partial: 'bg-amber-50 text-amber-800 border-amber-200',
    not_met: 'bg-rose-50 text-rose-800 border-rose-200',
    not_assessed: 'bg-slate-50 text-slate-500 border-slate-200',
};

// One wording for every place a headline is written out as text (the re-score
// toast); the ring (ScoreRing) shows the same percentage.
export const clampScore = (score) => {
    const n = Number(score);
    return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0;
};
const pct = (n) => `${Math.round(clampScore(n))}%`;
export function headlineText(headline) {
    if (!headline || headline.kind === 'none') return null;
    if (headline.kind === 'legacy') return `Legacy ATS ${pct(headline.score)}`;
    return `ATS ${pct(headline.p0Score)} · ${bandLabelFor(headline.band, headline.bandLabel, headline.p0Score, headline.p0Threshold) || 'Not assessed'}`;
}

// The candidate page's "ATS Screening" tab badge: the ring's own percentage, never a banded "N/100".
// 'Pending' while staff screening runs, 'ATS' when unscored.
export function atsTabBadge(source, legacyScore, pending = false) {
    if (pending) return 'Pending';
    const h = headlineScoreOf(source, legacyScore);
    if (h.kind === 'p0') return pct(h.p0Score);
    if (h.kind === 'legacy') return pct(h.score);
    return 'ATS';
}

// The ring's accessible name and tooltip: score, band and threshold in words,
// since the ring itself shows only the percentage.
export function headlineLabel(headline) {
    if (!headline || headline.kind === 'none') return null;
    if (headline.kind === 'legacy') return `Legacy ATS score ${pct(headline.score)}`;
    const parts = [`ATS score ${pct(headline.p0Score)}`, bandLabelFor(headline.band, headline.bandLabel, headline.p0Score, headline.p0Threshold) || 'not assessed'];
    if (headline.p0Threshold != null) parts.push(`threshold ${headline.p0Threshold}`);
    return parts.join(', ');
}

// What a band's colour says, keyed on the stored CODE (a tone is not a word, so
// keying it on the code is right): P0 is a genuine clear, Baseline a real match
// that did not clear the bar, Reject a missed hard requirement — shown in words
// as Strong / Partial / Low match. Never guessed at: null/unknown reads as
// neutral (slate).
export const BAND_TEXT_TONE = { P0: 'text-emerald-700', Baseline: 'text-amber-700', Reject: 'text-red-600' };
export const BAND_ARC_TONE = { P0: 'stroke-emerald-500', Baseline: 'stroke-amber-500', Reject: 'stroke-red-500' };

// ── The words for a rule tier ──
//
// Mirror of displayVocabulary.js TIER_LABELS and tierOfRule (bandLabels.test.js loads the server
// module and compares them, for every rule shape), so the rubric screen, the score card, the PDF and
// the recruiter card all say Core signal / Essential / Hard requirement for the same rule. "Must-have"
// is not used: it could mean a graded Essential or a hard requirement.
export const TIER_LABELS = Object.freeze({
    hard_filter: 'Hard requirement',
    baseline: 'Essential',
    p0: 'Core signal',
    red_flag: 'Risk check',
    interview_probe: 'Interview probe',
});

// A rule's tier. Accepts a DSL rule (hard_filter) and a RubricRule row (hardFilter). An unknown type is
// shown as the plainest tier rather than dropped.
export function tierOfRule(rule) {
    const r = asObject(rule);
    const type = String(r.type || '').trim().toLowerCase();
    const hardFilter = r.hard_filter !== undefined ? r.hard_filter : r.hardFilter;
    if (type === 'red_flag') return 'red_flag';
    if (type === 'interview_probe') return 'interview_probe';
    if (type === 'baseline' && hardFilter === true) return 'hard_filter';
    if (type === 'p0') return 'p0';
    return 'baseline';
}
export const tierLabelOfRule = (rule) => TIER_LABELS[tierOfRule(rule)];

// ── Interview probes ──
//
// A probe is a question a resume cannot answer, kept for the interviewer: never scored, so it has no
// weight, no verdict word and no share of the score. Mirror of displayVocabulary.js probeText /
// probeQuestionOf (drift-tested).
export const INTERVIEW_PROBE_PREFIX = 'Probe in interview:';
const PROBE_PREFIX_RE = /^\s*probe\s+in\s+(?:the\s+)?interview\s*[:\-–—]\s*/i;
// The PASSES / PARTIAL / FAILS-if scaffolding a rule may carry is written for the scorer.
const PROBE_SCAFFOLD_RE = /\s*\b(?:PARTIAL|FAILS?)\s+if\s*:.*$/is;
const cleanLine = (v) => String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim();

export function probeText(question) {
    const q = cleanLine(question).replace(PROBE_PREFIX_RE, '').trim();
    return q ? `${INTERVIEW_PROBE_PREFIX} ${q}` : '';
}
export function probeQuestionOf(rule) {
    const r = asObject(rule);
    for (const raw of [r.question, r.description, r.label]) {
        const text = cleanLine(raw).replace(PROBE_SCAFFOLD_RE, '').trim();
        if (text) return text;
    }
    return '';
}

// ── Years of experience: Met or Not met, never partial ──
//
// The engine gives no partial credit for a years requirement, and nothing on screen may offer it. An
// older compiled rule can still carry "PARTIAL if: 5-7 years" in its stored text, so a years rule's
// text is shown without that clause. The PASSES and FAILS-if anchors stay.
export function withoutPartialClause(text) {
    return String(text ?? '')
        // "(PARTIAL if 5-7 years)" written inline
        .replace(/\s*\(\s*PARTIAL\s+if\b[^)]*\)/gi, '')
        // "PARTIAL if: ..." up to the FAILS-if clause, or the end of the text
        .replace(/\s*\bPARTIAL\s+if\b\s*:?[\s\S]*?(?=\s*\bFAILS?\s+if\b|$)/gi, '')
        .replace(/\s+([.,;])/g, '$1')
        .trim();
}

const YEARS_FIELD = 'total_experience_years';
// A rule whose predicate measures years of experience (predicates.js min_years / range on the years field).
export function isYearsRule(rule) {
    const p = asObject(asObject(rule).predicate);
    const type = String(p.type || '');
    if (type !== 'min_years' && type !== 'range') return false;
    return String(p.field || YEARS_FIELD) === YEARS_FIELD;
}
// The audit table does not carry the predicate, only the criterion text and who evaluated it. A rule the
// engine computes (deterministic) whose criterion talks about years is a years rule.
export function isYearsCriterion(criteria, evaluator) {
    return evaluator === 'deterministic' && /\b(?:years?|yrs?)\b/i.test(String(criteria ?? ''));
}
export const yearsCriterionText = (text, isYears) => (isYears ? withoutPartialClause(text) : String(text ?? ''));

// ── A risk check's verdict, the right way round ──
//
// For a risk check the stored verdict answers "did the pattern appear": pass = found, fail = not
// found. Read as Met / Not met, "Not met" would say the resume failed a check it actually cleared. A
// flag that was not found is never a concern.
export function riskVerdictOf(verdict) {
    const word = String(verdict ?? '').trim().toLowerCase();
    if (word === 'pass' || word === 'met') return { key: 'found', label: 'Found' };
    if (word === 'fail' || word === 'not met') return { key: 'clear', label: 'Not found' };
    if (word === 'partial' || word === 'partly met') return { key: 'possible', label: 'Partly found' };
    return { key: 'not_assessed', label: VERDICT_STATE_LABELS.not_assessed };
}
export const RISK_VERDICT_TONE = {
    found: 'bg-rose-50 text-rose-800 border-rose-200',
    possible: 'bg-amber-50 text-amber-800 border-amber-200',
    clear: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    not_assessed: 'bg-slate-50 text-slate-500 border-slate-200',
};
