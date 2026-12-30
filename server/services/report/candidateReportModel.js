/**
 * Shapes a downloadable candidate report's CONTENT — a pure view model, no PDF
 * rendering (that's candidateReportPdf.js) and no database access (callers pass
 * in the rows they already fetched).
 *
 * EXCLUSION POLICY — the whole point of this file: `application.job.description`
 * (the JD) and `application.resumeText` / `application.candidate.resumeText`
 * (the raw resume) are never read here, anywhere, not even in a comment that
 * might paste an example. A report that reprints a resume is not a report; it
 * is meant to be shareable with people who never had access to either source
 * document. Everything below is built only from the already-computed,
 * already-quote-gated fields on `score` and the requirement text on `rubric`.
 *
 * TWO SHAPES, EVERYWHERE BELOW. This file accepts two different inputs: a
 * simplified shape used by some test fixtures, and REAL `CandidateScore` /
 * `RubricVersion` rows out of the database. The real rows nest their rules under
 * `rubricDsl.rubric_dsl.rules` (not `rubricDsl.rules`) with the requirement text
 * on `description` (not `criteria`) — see rubricOverlay.js's applyRuleRowsToDsl.
 * The real narrative fields live on `CandidateScore.lensJson` in snake_case
 * (`ownership_arc`, `domain_proximity`, `craft_signals` — see schema.prisma and
 * prompts/resumeLens.js), not on `summaryJson` in camelCase. A real red flag
 * carries `quote`, not `evidence_quote`, and no per-item penalty field at all
 * (see recruiterSummary.js's buildRecruiterSummary) — the simplified shape's
 * `score_penalty` has no home on a real row. And the real score/model fields
 * are `CandidateScore.overallScore` / `CandidateScore.modelInfo.model`, not
 * the simplified flat `totalScore` / `modelUsed`. Every read below tries the
 * simplified shape first and falls back to the real one, so a real row never
 * silently produces an empty or wrong report.
 *
 * WHAT IS DISPLAYED IS WHAT WAS DECIDED. The model reads decisions; it never re-derives one:
 *
 *   verdict        headlineScore() only: the P0 score, the band's label and the threshold it
 *                  was judged against. `overallScore` (the banded 30-100 number) and
 *                  `totalScore` never reach the report, because two numbers for one decision
 *                  cannot be explained. The stored band enum is not carried at all (`tone`
 *                  draws it): nothing here may say "Reject".
 *   criteria       one row per scored rule, its state read from the STORED per_rule verdict
 *                  (pass / partial / fail) as Met / Partly met / Not met. "Not assessed" only
 *                  when the rule genuinely has no decided verdict.
 *   evidence       a quote, a calculation, or the plain statement that there is no quote.
 *                  A status word is never printed as evidence.
 *   hardRequirements  the gate's real result for each HF-* rule (per_rule, else the summary's
 *                  mustHaves entry, else gateJson) with observed vs required. Never "Unknown"
 *                  when the gate evaluated it.
 *   requirement    when a hard requirement was not met: the named sentence and the rubric score
 *                  before it. The ATS lowers the score; the recruiter decides.
 *   years          the total from role dates, and a stated figure that differs by more than a
 *                  year shown as a labelled claim. Old rows (no source recorded) fall back to
 *                  the bare number without claiming where it came from.
 *
 *   recruiterRead the recruiter card's five points, printed whole when the stored summary was written by
 *                  the current card (summaryVersion >= SUMMARY_VERSION); an older stored row keeps only the
 *                  point that adds facts (see buildRecruiterRead).
 *   probes         the rubric's interview probes: each an unscored question for the interviewer,
 *                  printed as "Probe in interview: <question>". Never a verdict, never counted
 *                  with the criteria, never in a number.
 *
 *   claimed years model prose (the narrative, a risk note, the "Worth knowing" line) that states the
 *                  resume's own "N years" as fact beside the total from the dates is relabelled
 *                  "Resume states N years" (services/screening/yearsClaimGuard.js). The
 *                  requirement sentence and every quote are left exactly as they are.
 *   years rules    the PARTIAL band and the "FAILS if under N" text of a years rule are not printed,
 *                  whatever an older stored rubric says.
 *   coverageNotice which of the JD's required skills no rule of this rubric scores (jdCoverage.uncheckedNotice),
 *                  handed in by the caller because this file never reads the JD; null when none.
 *
 * All display words come from services/screening/displayVocabulary.js. Generated narrative is
 * passed through pronounGuard at display time so rows stored before the guard existed are not
 * misgendered; quotes from the resume are left exactly as written.
 *
 * Inputs beyond `{ application, score, rubric }` are optional and additive:
 *   facts          the parsed-resume facts (or application.parsedResumeJson). Only three numbers
 *                  are read from it - total_experience_years, stated_experience_years,
 *                  total_experience_source - never resume text.
 *   reviewReasons  the stored review-reason records of the scoring run (the decision log's
 *                  candidate_scored entry), read through readStoredReason().
 */

'use strict';

const { buildAdvancedAtsBreakdown, printableKeyPoints } = require('../../utils/advancedAtsDisplay');
const { renderHigher, renderLower, renderPenalty, PARTIAL_FALLBACK, FAIL_FALLBACK } = require('../screening/scoreExplanation');
const { withPlainWording, wordingOf } = require('../screening/storedWording');
const { guardYearsClaim } = require('../screening/yearsClaimGuard');
const { ruleIsConsidered, isInterviewProbe } = require('../screening/ruleScope');
const { headlineScore } = require('../screening/headlineScore');
const { hasYearsShortfall } = require('../screening/yearsGap');
const { pronounGuard } = require('../screening/pronounGuard');
const { readStoredReason } = require('../screening/reviewReasons');
const vocab = require('../screening/displayVocabulary');
const {
    displayDescriptionOf, displayLabelOf, parseClause, stripYears, evaluationModeOf, MODE, isYearsRule: lintIsYearsRule,
} = require('../screening/rubricRuleLint');
const { SUMMARY_VERSION } = require('../screening/recruiterSummary');

const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const asArray = (v) => (Array.isArray(v) ? v : []);
const finiteOrNull = (v) => {
    if (v === null || v === undefined) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};
const cleanText = (v) => String(v || '').trim();

/**
 * The rubric's rule list, whichever of the two shapes it arrived in.
 * Real rows: rubricDsl.rubric_dsl.rules. The simplified shape: rubricDsl.rules.
 */
function resolveRules(rubric) {
    const dsl = asObject(rubric).rubricDsl;
    const nested = asObject(asObject(dsl).rubric_dsl).rules;
    if (Array.isArray(nested)) return nested;
    const flat = asObject(dsl).rules;
    if (Array.isArray(flat)) return flat;
    return [];
}


// The credit for a years requirement is decided in code, never by the wording stored on the rule.
// An older frozen rubric can still carry "PARTIAL if: total_experience_years is 5-7 or
// 10-13" and "FAILS if: ... total_experience_years is under 4" on its years rule, and printing them
// tells a recruiter that 5.2 years earns credit it does not earn. Only the years bands come
// out; the rest of the rule's text (the qualifier a model still grades) is kept as written.
const isYearsRule = (rule) => /years/i.test(String(asObject(rule.predicate).field || ''));
const NUM = String.raw`\d+(?:\.\d+)?`;
const YEARS_BAND = new RegExp(
    String.raw`\s*total_experience_years\s+(?:is|=)\s+(?:(?:under|below|less than|over|above|at least|at most)\s+)?${NUM}(?:\s*[-\u2013]\s*${NUM})?`
    + String.raw`(?:\s+or\s+(?:(?:under|below|over|above)\s+)?${NUM}(?:\s*[-\u2013]\s*${NUM})?)*`,
    'gi',
);
function withoutYearsBands(rule, text) {
    if (!text || !isYearsRule(rule) || !YEARS_BAND.test(text)) return text;
    YEARS_BAND.lastIndex = 0;
    return text
        .replace(YEARS_BAND, '')
        // what the removal leaves behind: "if: , or the..." / "; ." / an empty clause
        .replace(/((?:PARTIAL|FAILS)\s+if\s*:)\s*(?:[,;]\s*)?(?:or\s+)?/gi, '$1 ')
        .replace(/\s*;\s*(?=[.;]|$)/g, '')
        .replace(/\s*(?:PARTIAL|FAILS)\s+if\s*:\s*(?:[.;,]\s*)*(?=(?:PARTIAL|FAILS)\s+if\s*:|$)/gi, '')
        .replace(/\s+([.;,])/g, '$1')
        .replace(/\s{2,}/g, ' ')
        .trim();
}

// The human-readable requirement text, whichever field the rule carries it on.
// Real rows: description. The simplified shape: criteria.
// A years rule shows what it checks (from role dates), never a stored "PARTIAL if 5-7 years". Two cases:
//  - code decides a deterministic years rule, so any qualifier text still stored on a frozen one is applied by
//    nobody: the rule is restated in one sentence (displayDescriptionOf);
//  - a years rule a MODEL still grades (no deterministic evaluator) loses only its years bands, because the rest
//    of its text is what the model applies: a qualifier clause ("the backend work is real but mostly adjacent")
//    must stay readable. If nothing is left to grade (its text was only the band, or a lead-in and "if: none") it
//    is restated as above; bands stripped from a bare band sentence keep that sentence.
const NOTHING_CLAUSE = /\b(?:PARTIAL|FAILS)\s+if\s*:\s*(?:none|n\/a|nothing)\.?/gi;
const QUALIFIER_LEFT = /\b(?:PARTIAL|FAILS)\s+if\s*:/i;
function requirementTextOf(rule) {
    const stored = cleanText(rule.description || rule.criteria);
    const restated = cleanText(displayDescriptionOf(rule) || rule.criteria);
    if (!lintIsYearsRule(rule) || evaluationModeOf(rule) === MODE.CODE) return restated;
    const stripped = withoutYearsBands(rule, stored);
    const gradedClause = QUALIFIER_LEFT.test(stripped.replace(NOTHING_CLAUSE, ''));
    const bandOnlyLead = !stripYears(parseClause(stored).claim).hasQualifier;
    return gradedClause || (bandOnlyLead && stripped !== stored) ? stripped : restated;
}

const LABEL_LIMIT = 110;

// A rule's short name, for the one-page summary. A compiled rule carries its own `label`
// (written to be read); one without falls back to the start of its requirement, cut before the
// PARTIAL / FAILS clauses so the summary never carries the rubric's grading text. The full text
// lives once, in the appendix.
function labelOf(rule) {
    const own = cleanText(displayLabelOf(rule)).replace(/\s+/g, ' ');
    if (own) return own;
    let text = requirementTextOf(rule).replace(/\s+/g, ' ');
    const clause = text.search(/\s+(?:PARTIAL|FAILS)\s+if\s*:/i);
    if (clause > 0) text = text.slice(0, clause);
    text = text.replace(/[\s.,;:—-]+$/, '');
    if (text.length > LABEL_LIMIT) {
        const head = text.slice(0, LABEL_LIMIT);
        const space = head.lastIndexOf(' ');
        text = `${(space > LABEL_LIMIT * 0.6 ? head.slice(0, space) : head).replace(/[\s.,;:—-]+$/, '')}…`;
    }
    return text;
}

// "R4-work-experience-or-projects-223652" -> "R4"; "HF-MIN-YEARS-7" stays whole. The compiler's
// slugged ids are for the machine; the appendix shows the short one so a rule can still be named.
// A stored id that is only a letter-number pair plus a de-duplication number ("R5-2", the second rule
// the compiler numbered R5) stays whole: cut to "R5", two different rules could not be told apart.
function shortRuleId(ruleId) {
    const id = cleanText(ruleId);
    if (/^HF-/.test(id)) return id;
    if (/^[A-Z]+\d+-\d+$/.test(id)) return id;
    const m = id.match(/^([A-Z]+\d+)(?:-|$)/);
    return m ? m[1] : id;
}

const ruleIdOf = (rule) => cleanText(rule.rule_id || rule.ruleId);

// Generated prose from the model, at display time: rows stored before pronounGuard existed still
// carry "shows him owning". Quotes from the resume never pass through here.
const guarded = (v) => (typeof v === 'string' && v ? pronounGuard(v).text : v);

// Per-rule evidence, when the score carries it. Real rows: summaryJson.contributions
// (recruiterSummary.js's buildRecruiterSummary), keyed by ruleId, each with a verdict-derived
// status and (when it is safe to state) a verified quote or a calculation.
function contributionsByRuleId(summary) {
    const out = {};
    for (const entry of asArray(summary.contributions)) {
        const c = asObject(entry);
        const ruleId = cleanText(c.ruleId || c.rule_id);
        if (ruleId) out[ruleId] = c;
    }
    return out;
}

// The stored verdicts, keyed by rule id: scoreMetricsJson.per_rule is what scoreModel.js
// actually scored, plaintext, one entry per weighted rule.
function perRuleById(metrics) {
    const out = new Map();
    for (const entry of asArray(metrics.per_rule)) {
        const p = asObject(entry);
        const ruleId = cleanText(p.rule_id);
        if (ruleId) out.set(ruleId, p);
    }
    return out;
}

const NO_QUOTE = 'No quote recorded for this verdict.';
const NO_VERDICT = 'No verdict was recorded for this requirement.';

/**
 * What stands behind one verdict, in one of three honest kinds:
 *   quote     words from the resume the gate traced back to it
 *   computed  arithmetic or a template the engine wrote (a deterministic rule, shown as a "Rule check") - not a quote
 *   none      nothing to show, said plainly
 * Never the status word itself: "Not met" is a verdict, not evidence.
 */
function evidenceOf(state, contribution, decided) {
    const c = asObject(contribution);
    const quote = cleanText(c.quote);
    if (quote) {
        if (c.computed === true || c.evaluator === 'deterministic') {
            return { kind: 'computed', label: 'Rule check', text: quote };
        }
        return { kind: 'quote', label: state === 'not_met' ? 'Closest passage' : 'Evidence', text: quote };
    }
    if (!decided) return { kind: 'none', label: '', text: NO_VERDICT };
    if (state === 'not_assessed') {
        return { kind: 'none', label: '', text: 'This requirement could not be judged from the resume.' };
    }
    return { kind: 'none', label: '', text: NO_QUOTE };
}

// Scored tiers, in the order a recruiter reads them: the core signals decide the headline.
const CRITERION_TIER_ORDER = { p0: 0, baseline: 1 };

function buildCriteria({ rules, perRule, contributions }) {
    const rows = [];
    const seen = new Set();

    const rowFor = (rule, tier) => {
        const ruleId = ruleIdOf(rule);
        const stored = perRule.get(ruleId) || null;
        const contribution = contributions[ruleId] || null;
        // The stored verdict decides. A row with no per_rule entry falls back to the summary's
        // own status word (same three states); with neither it is genuinely not assessed.
        const verdict = stored ? cleanText(stored.verdict) || null : null;
        const state = vocab.stateOfVerdict(stored ? verdict : (contribution && contribution.status));
        const decided = Boolean(stored || (contribution && cleanText(contribution.status)));
        return {
            ruleId,
            shortId: shortRuleId(ruleId),
            label: labelOf(rule),
            requirement: requirementTextOf(rule),
            tier,
            tierLabel: vocab.TIER_LABELS[tier],
            weight: finiteOrNull(stored ? stored.weight : rule.weight),
            earned: stored ? finiteOrNull(stored.earned) : null,
            verdict,
            state,
            stateLabel: vocab.VERDICT_STATE_LABELS[state],
            evidence: evidenceOf(state, contribution, decided),
        };
    };

    for (const rule of rules) {
        const tier = vocab.tierOfRule(rule);
        if (!(tier in CRITERION_TIER_ORDER)) continue;
        if (!requirementTextOf(rule) && !cleanText(rule.label)) continue;
        seen.add(ruleIdOf(rule));
        rows.push(rowFor(rule, tier));
    }
    return { rows, seen };
}

// A rule the stored score judged but the rubric row no longer describes (a v1 rubric, or one
// removed since): still shown, named by the summary's own requirement text, never dropped.
function orphanCriteria({ perRule, contributions, knownIds, ruleIdsInRubric }) {
    const rows = [];
    for (const [ruleId, stored] of perRule) {
        if (knownIds.has(ruleId) || ruleIdsInRubric.has(ruleId)) continue;
        const contribution = contributions[ruleId] || null;
        const text = cleanText(asObject(contribution).requirement) || ruleId;
        const tier = String(stored.rule_type || '').toLowerCase() === 'p0' ? 'p0' : 'baseline';
        const state = vocab.stateOfVerdict(stored.verdict);
        rows.push({
            ruleId,
            shortId: shortRuleId(ruleId),
            label: labelOf({ description: text }),
            requirement: text,
            tier,
            tierLabel: vocab.TIER_LABELS[tier],
            weight: finiteOrNull(stored.weight),
            earned: finiteOrNull(stored.earned),
            verdict: cleanText(stored.verdict) || null,
            state,
            stateLabel: vocab.VERDICT_STATE_LABELS[state],
            evidence: evidenceOf(state, contribution, true),
        });
    }
    return rows;
}

function countStates(criteria) {
    const counts = { met: 0, partial: 0, notMet: 0, notAssessed: 0, total: criteria.length };
    for (const c of criteria) {
        if (c.state === 'met') counts.met += 1;
        else if (c.state === 'partial') counts.partial += 1;
        else if (c.state === 'not_met') counts.notMet += 1;
        else counts.notAssessed += 1;
    }
    return counts;
}

// ── Facts: the three experience figures, nothing else ────────────────────────

function pickFacts(input) {
    const f = asObject(input.facts !== undefined ? input.facts : asObject(input.application).parsedResumeJson);
    const source = ['role_dates', 'stated', 'model'].includes(f.total_experience_source) ? f.total_experience_source : null;
    return {
        total: finiteOrNull(f.total_experience_years),
        stated: finiteOrNull(f.stated_experience_years),
        source,
    };
}

const yearsPhrase = (n) => `${Number.isInteger(n) ? n : n.toFixed(1)} year${n === 1 ? '' : 's'}`;

// A stated figure that differs from the dates by no more than this is not worth a note.
const STATED_TOLERANCE_YEARS = 1;

function buildYears(facts) {
    if (facts.total === null) return null;
    const total = yearsPhrase(facts.total);
    let text;
    if (facts.source === 'role_dates') text = `Experience: ${total}, calculated from role dates.`;
    else if (facts.source === 'stated') text = `Experience: ${total}, as stated on the resume (no role has dates).`;
    else if (facts.source === 'model') text = `Experience: ${total}, estimated from the resume text.`;
    else text = `Experience: ${total} (how it was measured was not recorded).`;

    const statedDiffers = facts.stated !== null && Math.abs(facts.total - facts.stated) > STATED_TOLERANCE_YEARS;
    let claimText = null;
    if (statedDiffers) {
        const stated = yearsPhrase(facts.stated);
        claimText = facts.source === 'role_dates'
            ? `The resume states ${stated} of experience (a claim; role dates are what is scored).`
            : `The resume states ${stated} of experience (a claim).`;
    }
    return {
        total: facts.total, source: facts.source, stated: facts.stated, statedDiffers, text, claimText,
    };
}

// ── The gate: hard requirements ──────────────────────────────────────────────

// The gate's own answer when nothing per-rule was stored. gateJson is what screeningRunner.js
// persists (ceiling + coverage). With ONE hard requirement the ceiling names its result; with
// several, it cannot say which one failed, so it is not asked to.
function stateFromGate(score, hardCount) {
    const gate = asObject(score.gateJson);
    const coverage = asObject(gate.coverage);
    const metrics = asObject(score.scoreMetricsJson);
    const failed = gate.ceiling === 'Reject'
        || score.capReason === 'hard_requirement_failed'
        || metrics.cap_reason === 'hard_requirement_failed';
    if (hardCount === 1 && failed) return 'not_met';
    if (hardCount >= 1 && !failed && !gate.ceiling && finiteOrNull(coverage.total) > 0
        && finiteOrNull(coverage.proven) >= finiteOrNull(coverage.total)) return 'met';
    return 'not_assessed';
}

// A stored row from before the years figure recorded where it came from prints "total time worked
// across every role = 4" as if it were a measurement, while the Experience block beside it says the
// measurement was not recorded (and the dates may give 5.2). The figure is the resume's claim or an
// estimate there: said as what it is, not as a calculation.
function hardRequirementDetail(detail, isYears, facts) {
    if (!detail || !isYears || facts.source) return detail;
    return `Figure as recorded when scored (how it was measured was not recorded): ${detail}`;
}

function buildHardRequirements({ hardRules, perRule, summary, score, facts }) {
    const mustHaves = asArray(summary.mustHaves).map(asObject);
    // recruiterSummary builds mustHaves from the same filter, in rubric order: index-aligned only
    // when the counts agree, otherwise not matched at all rather than matched wrongly.
    const aligned = mustHaves.length === hardRules.length;
    return hardRules.map((rule, i) => {
        const ruleId = ruleIdOf(rule);
        const predicate = asObject(rule.predicate);
        const required = finiteOrNull(predicate.value ?? predicate.n ?? predicate.min);
        const isYears = /years/.test(String(predicate.field || ''));
        const stored = perRule.get(ruleId);
        const mustHave = aligned ? mustHaves[i] : null;

        let state;
        if (stored) state = vocab.stateOfVerdict(stored.verdict);
        else if (mustHave && cleanText(mustHave.status)) state = vocab.stateOfVerdict(mustHave.status);
        else state = stateFromGate(score, hardRules.length);

        return {
            ruleId,
            label: labelOf(rule),
            state,
            stateLabel: vocab.VERDICT_STATE_LABELS[state],
            observed: isYears ? facts.total : null,
            required,
            unit: isYears ? 'years' : '',
            // A computed years shortfall the score stored: Partly met up to 2 years short, and still a miss.
            yearsGap: (stored && stored.years_gap) || (mustHave && mustHave.yearsGap) || null,
            detail: hardRequirementDetail(mustHave ? cleanText(mustHave.quote) : '', isYears, facts),
        };
    });
}

function buildRequirement({ hardRequirements, score, summary }) {
    const metrics = asObject(score.scoreMetricsJson);
    const gate = asObject(score.gateJson);
    const failedByGate = gate.ceiling === 'Reject'
        || score.capReason === 'hard_requirement_failed'
        || metrics.cap_reason === 'hard_requirement_failed';
    const missed = hardRequirements.filter((h) => h.state === 'not_met' || hasYearsShortfall({ years_gap: h.yearsGap }));
    const notMet = missed.length > 0 || failedByGate;

    const notes = missed.map((h) => vocab.requirementNotMetSentence({
        label: h.label, observed: h.observed, required: h.required, unit: h.unit, yearsGap: h.yearsGap,
    }));
    // The gate says a requirement failed but no rule can be named (the rubric is gone, or several
    // hard requirements and no per-rule result): the miss is still stated, never dropped.
    if (notMet && notes.length === 0) notes.push(vocab.requirementNotMetSentence({}));

    // "Before the requirement" is true only of a row stored with the old low band (classification 'Reject'):
    // its headline was round(realised x 29 / 100). For any other row the headline IS the rubric score, so the
    // line would print a second, different number beside it (same condition as client HeadlineScore.jsx).
    const legacyLowBand = String(score.classification || '').trim() === 'Reject';
    const rubricScoreBefore = notMet && legacyLowBand
        ? finiteOrNull(metrics.realized_score ?? asObject(summary.scoreBasis).realized)
        : null;
    return { notMet, notes, rubricScoreBefore };
}

// The pipeline's sentence for a missed hard requirement (screeningPipeline.requirementNotMetNote).
// Either wording: older stored notes end "Score lowered; ..." (displayVocabulary.js).
const REQUIREMENT_SENTENCE = new RegExp(`Requirement not met:.*?${vocab.REQUIREMENT_TAIL_PATTERN}\\s*`, 'gs');
// A stored sentence and a freshly built one differ only in their tail; compared on the current tail so an
// older row and a summary rebuilt today are still the same sentence.
const OLD_OR_NEW_TAIL = new RegExp(`${vocab.REQUIREMENT_TAIL_PATTERN}\\s*$`);
const sameSentenceKey = (sentence) => cleanText(sentence).replace(OLD_OR_NEW_TAIL, vocab.REQUIREMENT_NOT_MET_TAIL);

// Stored review-reason records, read in today's words (a legacy 'machine_reject' becomes
// 'requirement_not_met'). Only the ones that send a person to look: informational codes such as
// pronoun_rewritten or lens_degraded are for the histogram, not for a recruiter's report.
//
// The requirement box above already states a missed requirement with its numbers, and the run's
// own requirement_not_met reason repeats that sentence (then adds "Sent for review: ..." when the
// miss was uncertain). So when the box states the miss, the reason keeps only what it adds and is
// dropped when that is nothing; a sentence the box does not carry is kept whole, so no fact is lost.
function buildReviewReasons(input, requirement) {
    const raw = input.reviewReasons !== undefined ? input.reviewReasons : asObject(input.score).reviewReasons;
    const stated = new Set(asArray(asObject(requirement).notes).map(sameSentenceKey));
    const out = [];
    const seen = new Set();
    for (const record of asArray(raw)) {
        const r = readStoredReason(record);
        if (!r || typeof r !== 'object' || !r.code || r.forces_review !== true) continue;
        const key = `${r.code}|${r.rule_id || ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        let detail = guarded(cleanText(r.detail));
        const label = cleanText(r.label) || String(r.code);
        if (r.code === 'requirement_not_met' && asObject(requirement).notMet) {
            const sentences = detail.match(REQUIREMENT_SENTENCE) || [];
            const allStated = sentences.length > 0 && sentences.every((sentence) => stated.has(sameSentenceKey(sentence)));
            if (allStated) detail = cleanText(detail.replace(REQUIREMENT_SENTENCE, ''));
            // Nothing beyond the box's own sentence, or only the generic line a legacy record is rewritten to.
            if (!detail || (!sentences.length && detail.toLowerCase() === `${label}.`.toLowerCase())) continue;
        }
        out.push({ code: String(r.code), label, detail });
    }
    return out;
}

// ── Header, verdict, narrative ───────────────────────────────────────────────

// A risk carries its own quote — an unquoted risk is an allegation. Real rows:
// { note, quote, verification } (recruiterSummary.js). The simplified shape:
// { note, evidence_quote, score_penalty }. There is no per-item penalty on a
// real row (only an aggregate across every flag), so a real risk's `penalty`
// is honestly null rather than invented from that aggregate.
//
// A flag that carries no quote did not fire with evidence, so it is not listed: the gated array a
// real row holds already has only quoted flags, and this keeps a stored row from before the gate
// from printing an allegation as a risk signal. Its note is model prose, so a statement of
// total experience the dates contradict is relabelled as the resume's claim.
function buildRisks(summary, facts) {
    return asArray(summary.redFlags)
        .map(asObject)
        .filter((f) => cleanText(f.quote || f.evidence_quote))
        .map((f) => ({
            note: guardYearsClaim(guarded(cleanText(f.note)), facts),
            quote: cleanText(f.quote || f.evidence_quote),
            penalty: f.score_penalty ?? f.penalty ?? null,
        }));
}

// The recruiter-voice notes. The simplified shape carries `recruiterSummary`, a list of free lines,
// and all of it is kept.
//
// A real row carries `summaryJson.keyPoints`, the five-point summary recruiterSummary.js writes for
// the screening panel: the verdict sentence, the hard-requirement count, the experience line, the
// skill-check line and "Worth knowing:". TWO CASES, told apart by `summaryVersion`:
//
//   written by the current card (summaryVersion >= SUMMARY_VERSION)  all five points are printed. The
//     card is built from the same stored decisions the structured sections show (one vocabulary,
//     three states, the raw headline, the requirement sentence from the pipeline), so the lines
//     agree with the sections beside them.
//   a stale stored row (no marker, or an older one)  only "Worth knowing:" (the risk and timeline
//     notes) is printed. Such rows can carry a verdict sentence that quotes the banded score and
//     says "meets the bar" / "not disqualifying on its own" beside a low match, and can list a red
//     flag that did not fire as a missing skill: printing those beside the structured decisions
//     would give two versions of one fact, and the stored one is the wrong one.
//
// A version marker rather than a forbidden-sentence check because the stale phrasings are many (a
// phrase list would miss some and could suppress a good line that merely quotes the resume), while
// the marker is exact, costs nothing and is written by the same code that writes the sentences.
const ADDED_FACTS_POINT = /^Worth knowing\b/i;

// The stored lines that may be printed follow one rule on the screen and the PDF
// (advancedAtsDisplay.printableKeyPoints). "Worth knowing" carries the model's risk notes, so a claimed
// years figure in it is relabelled; the other four points are the engine's own sentences (the
// requirement's number is the JD's) and are printed as stored.
function buildRecruiterRead(summary, facts) {
    const lines = summary.recruiterSummary !== undefined
        ? asArray(summary.recruiterSummary)
        : printableKeyPoints(summary, asArray(summary.keyPoints));
    return lines.map(cleanText).filter(Boolean).map(guarded)
        .map((line) => (ADDED_FACTS_POINT.test(line) ? guardYearsClaim(line, facts) : line));
}

// The ownership-arc / domain-proximity / craft-signals narrative.
// buildAdvancedAtsBreakdown already reads score.lensJson (the real home,
// snake_case) and maps it into recruiterRead — the breakdown is built once
// (buildCandidateReportModel) and this reads that mapping rather than
// re-implementing it.
function buildNarrative(breakdown) {
    const read = asObject(breakdown.recruiterRead);
    const g = (v) => (v === null || v === undefined ? null : guarded(String(v)));
    return {
        domainProximity: g(read.domainProximity),
        ownershipArc: g(read.ownershipArc),
        craftSignals: g(read.craftSignals),
    };
}

// WHY THE SCORE IS WHAT IT IS: the marks accounting from the same display adapter the candidate page
// reads, so the PDF and the screen give one explanation. Every line is a stored verdict, a mark figure and (for a rule that
// earned marks) a verbatim verified quote; none is written here. null for a legacy score that stored no per-rule marks.
function buildScoreExplanationView(breakdown, labels) {
    const ex = asObject(breakdown.scoreExplanation);
    if (!cleanText(ex.line)) return null;
    // Every rule is named as the criteria table names it, and the rubric's own grading wording (the PARTIAL / FAILS clauses)
    // is not repeated: the report prints a rule's text once, in the appendix.
    const named = (entry) => ({ ...asObject(entry), label: labels[cleanText(asObject(entry).ruleId)] || asObject(entry).label });
    const withoutRuleWording = (l) => (l.missingSource === 'rule' ? { ...l, missing: l.verdict === 'partial' ? PARTIAL_FALLBACK : FAIL_FALLBACK } : l);
    const lines = (list, render) => asArray(list).map(named).map(render).map(cleanText).filter(Boolean).map(guarded);
    return {
        line: cleanText(ex.line),
        higher: lines(ex.higher, renderHigher),
        lower: lines(ex.lower, (l) => renderLower(withoutRuleWording(l))),
        penalties: asArray(ex.penalties).map(asObject).map(renderPenalty).map(cleanText).filter(Boolean).map(guarded),
        higherEmptyText: cleanText(ex.higherEmptyText),
        lowerEmptyText: cleanText(ex.lowerEmptyText),
    };
}

// How a band is drawn (colour), decided here so the renderer never sees the stored enum: the
// enum value `Reject` is a code kept for old rows and filters, and no word of it may reach a
// report.
const TONE_BY_BAND = { P0: 'strong', Baseline: 'partial', Reject: 'low' };

// The ONE headline: headlineScore()'s P0 score, the band's label and the threshold it was judged
// against. The stored band code is deliberately not carried: `tone` is what draws it, `label` is
// what is printed.
function buildVerdict(score) {
    const headline = headlineScore(score);
    return {
        score: headline.p0Score,
        // The colour follows the WORDS: a Baseline row that reads "Low match" is drawn as a low
        // one, not as the amber "partial" its stored code would give.
        tone: headline.bandLabel === vocab.BAND_LABELS.Reject
            ? TONE_BY_BAND.Reject
            : (TONE_BY_BAND[cleanText(score.classification)] || 'unclassified'),
        bandLabel: headline.bandLabel,
        label: headline.bandLabel || 'Not yet assessed',
        threshold: headline.p0Threshold,
        needsReview: Boolean(score.needsHumanReview),
    };
}

function buildHeader({ application, score, rubric }) {
    const app = asObject(application);
    return {
        candidateName: cleanText(asObject(app.candidate).name) || 'Candidate',
        jobTitle: cleanText(asObject(app.job).title) || 'Untitled role',
        generatedAt: new Date().toISOString(),
        rubricVersion: asObject(rubric).version ?? null,
        modelUsed: cleanText(score.modelUsed || asObject(score.modelInfo).model) || null,
    };
}

// Every considered rule's full text, once, for the appendix. Hard requirements first (they can
// lower the score), then the core signals, the essentials and the risk checks.
const APPENDIX_ORDER = { hard_filter: 0, p0: 1, baseline: 2, red_flag: 3, interview_probe: 4 };

function buildAppendix(consideredRules, perRule) {
    const rules = consideredRules
        .map((rule, index) => ({ rule, index, tier: vocab.tierOfRule(rule) }))
        // A probe's text is its question (it may carry no description); every other rule's is
        // its requirement. Rules with nothing to print are not listed.
        .map((entry) => ({ ...entry, text: entry.tier === 'interview_probe' ? vocab.probeQuestionOf(entry.rule) : requirementTextOf(entry.rule) }))
        .filter(({ text }) => text)
        .sort((a, b) => (APPENDIX_ORDER[a.tier] - APPENDIX_ORDER[b.tier]) || (a.index - b.index))
        .map(({ rule, tier, text }) => {
            const ruleId = ruleIdOf(rule);
            const isProbe = tier === 'interview_probe';
            const stored = perRule.get(ruleId);
            return {
                ruleId,
                shortId: shortRuleId(ruleId),
                label: isProbe ? labelOf({ label: rule.label, description: text }) : labelOf(rule),
                tier,
                tierLabel: vocab.TIER_LABELS[tier],
                // A probe is never weighted, whatever its row says.
                weight: isProbe ? null : finiteOrNull(stored ? stored.weight : rule.weight),
                text,
            };
        });
    return { rules };
}

// The rubric's interview probes, in rubric order: an unscored question per rule, the way a person
// reads it. A disabled probe, or one with no question to ask, is not listed. ruleIsConsidered is
// false for every probe (ruleScope.js), so this is the one place they are gathered.
function buildProbes(allRules) {
    return allRules
        .filter((rule) => isInterviewProbe(rule) && String(rule.status || 'active') === 'active')
        .map((rule) => {
            const question = vocab.probeQuestionOf(rule);
            const ruleId = ruleIdOf(rule);
            return {
                ruleId,
                shortId: shortRuleId(ruleId),
                question,
                text: vocab.probeText(question),
                tier: 'interview_probe',
                tierLabel: vocab.TIER_LABELS.interview_probe,
            };
        })
        .filter((probe) => probe.question);
}

// Which of the JD's required skills this rubric does not score. Computed by the caller
// (jdCoverage.uncheckedNotice) because this file never reads the job description; only the finished
// sentence arrives here.
function buildCoverageNotice(input) {
    const text = cleanText(asObject(input.coverageNotice).text);
    return text || null;
}

function buildCandidateReportModel(storedInput = {}) {
    const plain = wordingOf(storedInput.score);
    const input = {
        ...storedInput,
        score: withPlainWording(storedInput.score),
        ...(storedInput.reviewReasons !== undefined ? { reviewReasons: plain(storedInput.reviewReasons) } : {}),
    };
    const { application, score, rubric } = input;
    const scoreRow = asObject(score);
    const summary = asObject(scoreRow.summaryJson);
    const metrics = asObject(scoreRow.scoreMetricsJson);
    const facts = pickFacts(input);
    // The breakdown relabels a claimed years figure in the lens against the dated total; it reads the three experience
    // figures under their parse-time names. The one adapter the candidate page reads, so the PDF cannot explain a score
    // differently from the screen (nothing here touches the JD or the raw resume).
    const allRules = resolveRules(rubric).map(asObject);
    // Each rule is named by the report's own label everywhere (the criteria table, the marks lines).
    const ruleLabels = Object.fromEntries(allRules.filter((r) => ruleIdOf(r)).map((r) => [ruleIdOf(r), labelOf(r)]));
    const breakdown = buildAdvancedAtsBreakdown(scoreRow, null, {
        total_experience_years: facts.total,
        stated_experience_years: facts.stated,
        total_experience_source: facts.source,
    }, { ruleLabels });

    const consideredRules = allRules.filter((r) => ruleIsConsidered(r));
    const perRule = perRuleById(metrics);
    const contributions = contributionsByRuleId(summary);

    // Probes are not "considered" (they are never scored), so they are gathered on their own.
    const probes = buildProbes(allRules);
    const probeRules = allRules.filter((r) => isInterviewProbe(r) && probes.some((p) => p.ruleId === ruleIdOf(r)));
    const hardRules = consideredRules.filter((r) => vocab.tierOfRule(r) === 'hard_filter');
    const { rows: ruleRows, seen } = buildCriteria({ rules: consideredRules, perRule, contributions });
    const orphans = orphanCriteria({
        perRule,
        contributions,
        knownIds: seen,
        ruleIdsInRubric: new Set(allRules.map(ruleIdOf)),
    });
    const criteria = [...ruleRows, ...orphans]
        .map((row, index) => ({ row, index }))
        .sort((a, b) => (CRITERION_TIER_ORDER[a.row.tier] - CRITERION_TIER_ORDER[b.row.tier]) || (a.index - b.index))
        .map(({ row }) => row);

    const hardRequirements = buildHardRequirements({ hardRules, perRule, summary, score: scoreRow, facts });
    const requirement = buildRequirement({ hardRequirements, score: scoreRow, summary });
    const scoreBasis = asObject(summary.scoreBasis);

    return {
        header: buildHeader({ application, score: scoreRow, rubric }),
        verdict: buildVerdict(scoreRow),
        requirement,
        hardRequirements,
        criteria,
        probes,
        counts: countStates(criteria),
        years: buildYears(facts),
        reviewReasons: buildReviewReasons(input, requirement),
        scores: {
            p0: finiteOrNull(scoreRow.p0Score),
            realised: finiteOrNull(scoreBasis.realized),
            evaluated: finiteOrNull(scoreBasis.evaluated),
        },
        narrative: buildNarrative(breakdown),
        scoreExplanation: buildScoreExplanationView(breakdown, ruleLabels),
        // The resume's claim and its dates disagree. The number is unchanged; a person confirms it.
        needsVerification: asArray(breakdown.needsVerification).map(cleanText).filter(Boolean),
        // Why a person is asked to look, in sentences (every reason the run had; never a bare "needs review").
        reviewNeeded: asArray(breakdown.reviewNeeded).map(cleanText).filter(Boolean).map(guarded),
        risks: buildRisks(summary, facts),
        recruiterRead: buildRecruiterRead(summary, facts),
        coverageNotice: buildCoverageNotice(input),
        appendix: buildAppendix([...consideredRules, ...probeRules], perRule),
    };
}

module.exports = { buildCandidateReportModel, shortRuleId };
