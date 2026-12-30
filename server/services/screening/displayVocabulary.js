'use strict';

/**
 * The words a recruiter reads, defined once (docs/ATS_SCORING_STRATEGY.md).
 *
 * The same fact is shown on several surfaces (the PDF report, the recruiter summary, the client), and
 * separate copies of one vocabulary drift apart. This module is the only place display words live.
 *
 * What is re-exported, not copied: BAND_LABELS and bandLabelOf belong to headlineScore.js; they are
 * re-exported by reference so there is exactly one copy of the band words. The stored band enum
 * (P0 / Baseline / Reject) is a code for filters and old rows and is never printed.
 *
 * The three states, plus one. A per-criterion verdict is shown as Met / Partly met / Not met, read from
 * the stored per_rule verdict (pass / partial / fail). "Not assessed" is only for a rule that was
 * genuinely not evaluated (needs_review, not_evaluated, no verdict at all) - it is never a synonym
 * for Not met, and a partial is never shown as Not met.
 *
 * The tier names, by how scoreModel.js and stored rubrics use rule types:
 *
 *   type 'p0'                          the rubric's P0 tier. The high-weight rules; the P0 score is the
 *                                      score on them and the strong-match threshold is judged against it.
 *                                      Shown as "Core signal".
 *   type 'baseline', hard_filter false  graded baseline checks. scoreModel counts them toward the must-have
 *                                      credit floor (`requirement`), so they are what the role asks for.
 *                                      Shown as "Essential".
 *   type 'baseline', hard_filter true   the hard requirements. On older stored rubrics the weight is null: a
 *                                      pure gate. Newer rubrics give the years floor (the one hard
 *                                      requirement) a real weight, and a miss costs only its marks; it never
 *                                      rejects. Shown as "Hard requirement".
 *   type 'red_flag'                     penalties, never weighted. Shown as "Risk check".
 *   type 'interview_probe'              reserved for the unscored "probe in interview" tier.
 *                                      Shown as "Interview probe".
 *
 * "P0" therefore survives only as TIER_NAMES.p0 - the name of a rubric tier - so a legend can say
 * which tier a Core signal belongs to. It is not in any label a recruiter reads as an outcome.
 * Nothing here says "Reject": the ATS recommends and a person decides.
 *
 * Pure and dependency-free apart from headlineScore.js. Never throws.
 */

const { BAND_LABELS, bandLabelOf } = require('./headlineScore');
const { hasYearsShortfall, gapClause } = require('./yearsGap');

/** Displayed verdict state -> the words on the page. */
const VERDICT_STATE_LABELS = Object.freeze({
    met: 'Met',
    partial: 'Partly met',
    not_met: 'Not met',
    not_assessed: 'Not assessed',
});

/** Rule tier -> the words on the page. Keys are what tierOfRule() returns. */
const TIER_LABELS = Object.freeze({
    hard_filter: 'Hard requirement',
    baseline: 'Essential',
    p0: 'Core signal',
    red_flag: 'Risk check',
    interview_probe: 'Interview probe',
});

/** The rubric's own tier names, for a legend only - never an outcome word. */
const TIER_NAMES = Object.freeze({
    p0: 'P0',
    baseline: 'Baseline',
});

const RUBRIC_SCORE_BEFORE_REQUIREMENT = 'Rubric score before the requirement';

// Stored words, lower-cased, to the displayed state. Three sources write these: scoreMetricsJson.per_rule
// (pass / partial / fail / needs_review / not_evaluated), the recruiter summary's status words
// (Met / Partly met / Partial / Not met / Needs checking / Not checked) and the model's own field
// (met / not_met).
const STATE_BY_WORD = Object.freeze({
    pass: 'met',
    met: 'met',
    partial: 'partial',
    'partly met': 'partial',
    'partially met': 'partial',
    fail: 'not_met',
    'not met': 'not_met',
    not_met: 'not_met',
});

/** A stored verdict (or status word) as one of 'met' | 'partial' | 'not_met' | 'not_assessed'. */
const stateOfVerdict = (verdict) => {
    const word = String(verdict === null || verdict === undefined ? '' : verdict).trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(STATE_BY_WORD, word) ? STATE_BY_WORD[word] : 'not_assessed';
};

const stateLabelOfVerdict = (verdict) => VERDICT_STATE_LABELS[stateOfVerdict(verdict)];

/**
 * A rule's tier. Accepts both shapes: a DSL rule (hard_filter) and a RubricRule row (hardFilter),
 * the same two ruleScope.js accepts. A type this file does not know is shown as the plainest tier
 * rather than dropped, so a future rule type never vanishes from a report.
 */
const tierOfRule = (rule) => {
    const r = rule && typeof rule === 'object' ? rule : {};
    const type = String(r.type || '').trim().toLowerCase();
    const hardFilter = r.hard_filter !== undefined ? r.hard_filter : r.hardFilter;
    if (type === 'red_flag') return 'red_flag';
    if (type === 'interview_probe') return 'interview_probe';
    if (type === 'baseline' && hardFilter === true) return 'hard_filter';
    if (type === 'p0') return 'p0';
    return 'baseline';
};

const tierLabelOfRule = (rule) => TIER_LABELS[tierOfRule(rule)];

const formatNumber = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/**
 * The words that close the sentence a recruiter reads for one missed hard requirement. One constant,
 * because the scoring pipeline writes the sentence, the recruiter card and the report re-state or strip
 * it, and the client mirrors it. A missed requirement costs only its own rule's marks, so the note says
 * exactly that.
 */
const REQUIREMENT_NOT_MET_TAIL = 'Only its marks were withheld; the recruiter decides.';

/**
 * Regex source that matches the tail of either wording. Older stored review notes and recruiter summaries
 * end "Score lowered; the recruiter decides.", and every place that strips or recognises the sentence has
 * to read those rows as well as new ones.
 */
const REQUIREMENT_TAIL_PATTERN = '(?:Only its marks were withheld|Score lowered); the recruiter decides\\.';

/**
 * The sentence a recruiter reads for one missed hard requirement. Same wording the scoring pipeline
 * writes into its review notes (screeningPipeline.js requirementNotMetNote), so a report and a review
 * queue say one thing:
 *
 *   "Requirement not met: 7+ years of experience (5.2 years vs 7 required). Only its marks were withheld; the recruiter decides."
 *
 * The miss is always named; the numbers are shown when both are known. `unit` is appended to the
 * observed figure only ('years').
 */
const requirementNotMetSentence = ({ label, observed, required, unit, yearsGap } = {}) => {
    const name = String(label || '').replace(/\s+/g, ' ').trim().replace(/\.$/, '') || 'a hard requirement for this role';
    const obs = observed === null || observed === undefined || observed === '' ? NaN : Number(observed);
    const req = required === null || required === undefined || required === '' ? NaN : Number(required);
    // A computed years shortfall names the gap in years, the same words the scoring note uses (yearsGap.gapClause).
    // An older stored row has no `years_gap` and keeps "(5.2 years vs 7 required)".
    const values = hasYearsShortfall({ years_gap: yearsGap })
        ? ` (${gapClause(yearsGap)})`
        : (Number.isFinite(obs) && Number.isFinite(req)
            ? ` (${formatNumber(obs)}${unit ? ` ${unit}` : ''} vs ${formatNumber(req)} required)`
            : '');
    return `Requirement not met: ${name}${values}. ${REQUIREMENT_NOT_MET_TAIL}`;
};

// ── The interview probe line ─────────────────────────────────────────────────
//
// A probe is a question a resume cannot answer, kept for the interviewer.
// It is unscored, so it carries no verdict word: the report and the client print it as one
// line, "Probe in interview: <question>".
const INTERVIEW_PROBE_PREFIX = 'Probe in interview:';
const PROBE_PREFIX_RE = /^\s*probe\s+in\s+(?:the\s+)?interview\s*[:\-\u2013\u2014]\s*/i;
// The PASSES / PARTIAL / FAILS-if scaffolding a rule may carry is written for the scorer.
const PROBE_SCAFFOLD_RE = /\s*\b(?:PARTIAL|FAILS?)\s+if\s*:.*$/is;

const cleanLine = (v) => String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim();

/** The line a person reads for one probe question; '' when there is no question to ask. */
const probeText = (question) => {
    const q = cleanLine(question).replace(PROBE_PREFIX_RE, '').trim();
    return q ? `${INTERVIEW_PROBE_PREFIX} ${q}` : '';
};

/**
 * The question of a probe rule, from either rule shape: `question` when the compiler wrote one,
 * else the rule's description (a RubricRule row has no question column), else its label.
 */
const probeQuestionOf = (rule) => {
    const r = rule && typeof rule === 'object' ? rule : {};
    for (const raw of [r.question, r.description, r.label]) {
        const text = cleanLine(raw).replace(PROBE_SCAFFOLD_RE, '').trim();
        if (text) return text;
    }
    return '';
};

module.exports = {
    INTERVIEW_PROBE_PREFIX,
    probeText,
    probeQuestionOf,
    BAND_LABELS,
    bandLabelOf,
    VERDICT_STATE_LABELS,
    TIER_LABELS,
    TIER_NAMES,
    RUBRIC_SCORE_BEFORE_REQUIREMENT,
    stateOfVerdict,
    stateLabelOfVerdict,
    tierOfRule,
    tierLabelOfRule,
    requirementNotMetSentence,
    REQUIREMENT_NOT_MET_TAIL,
    REQUIREMENT_TAIL_PATTERN,
};
