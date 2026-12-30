/**
 * Maps the screening engine's CandidateScore output into the atsBreakdown shape that
 * CandidateDetailPage.jsx's buildATSReviewDisplay reads (Technical Review / HR Review
 * cards, Pros/Concerns, the weighted-bars section), plus a `recruiterRead` block: the
 * resumeLens.js narrative (ownership arc, domain proximity, craft signals, trajectory)
 * stored in CandidateScore.lensJson.
 *
 * Pros and concerns are read from recruiterSummary.js
 * (whyStrong/whyCautious/mustHaves/keyPoints), never from RubricRule.description. A rule
 * description is the check text written for the scoring model, while recruiterSummary.js
 * writes for a recruiter: a verdict, a reason and a checklist, with no internal
 * vocabulary such as P0 or Baseline.
 */

'use strict';

const { ruleIsConsidered, isInterviewProbe } = require('../services/screening/ruleScope');
const { headlineScore } = require('../services/screening/headlineScore');
const { SUMMARY_VERSION, shortRequirement } = require('../services/screening/recruiterSummary');
const { REQUIREMENT_NOT_MET_TAIL } = require('../services/screening/displayVocabulary');
const { guardYearsClaim, yearsFactsOf } = require('../services/screening/yearsClaimGuard');
const { NO_FLAG_TEXT } = require('../services/screening/promptPayload');
const { ruleCoversItem } = require('../services/screening/jdCoverage');
const { withPlainWording } = require('../services/screening/storedWording');
const {
    buildScoreExplanation, integritySentences, minorFindingSentences, reviewReasonSentences,
} = require('../services/screening/scoreExplanation');

// One rule for which stored card lines are printed, shared by this screen and the PDF
// (candidateReportModel.js) so a candidate cannot read "meets the bar" on one and not the other.
//
// Only a card written by the current recruiterSummary (summaryVersion >= SUMMARY_VERSION) is built
// from the same stored decisions as the sections beside it: one vocabulary, three states, the raw
// headline, the requirement sentence. An older row carries a verdict sentence quoting the banded
// score and saying "meets the bar" / "not disqualifying on its own" beside a low match, and lists a
// red flag that did not fire as a missing skill. Its only point that adds facts the structured
// sections do not is "Worth knowing:" (risks and timeline notes), so that is all a stale row serves.
// A version marker rather than a phrase list: the stale wordings are many, while the marker is exact
// and is written by the code that writes the words.
const ADDED_FACTS_POINT = /^Worth knowing\b/i;

const isCurrentSummary = (summary) => {
    const version = Number(summary && summary.summaryVersion);
    return Number.isFinite(version) && version >= SUMMARY_VERSION;
};

/** The stored card's lines that may be printed, in order. */
function printableKeyPoints(summary, keyPoints) {
    const lines = Array.isArray(keyPoints) ? keyPoints : [];
    if (isCurrentSummary(summary)) return lines;
    return lines.filter((line) => ADDED_FACTS_POINT.test(String(line || '').trim()));
}

// Some older stored summaries end with "Nothing flagged — the resume read
// cleanly…" even when the parsed dates hold a gap that the card beside it
// lists. Stored text is not rewritten; this display adapter says what the same
// facts say. Newer summaries already carry the findings and are left alone.
function reconcileFlaggedLine(keyPoints, { careerGaps, eduGaps, ambiguities, findings = [], flagged = false }) {
    const idx = keyPoints.findIndex((k) => /^Nothing flagged/.test(String(k || '')));
    if (idx === -1) return keyPoints;
    // Everything the stored row itself holds that contradicts "Nothing flagged": the dated gaps and ambiguities,
    // then every integrity finding (kept in integrityJson) and a risk flag or a review the row was routed on.
    const notes = [
        ...ambiguities.map((a) => String(a)),
        ...careerGaps.map((g) => `${g.gap_months}-month gap between ${g.after_role || 'a role'} and ${g.before_role || 'the next role'}.`),
        ...eduGaps.map((g) => `${g.gap_months}-month gap between ${g.after || 'education'} and ${g.before || 'the next stage'}.`),
        ...integritySentences(findings, { minSeverity: 'medium' }).map((i) => i.sentence),
        ...minorFindingSentences(findings),
    ].filter(Boolean);
    const out = [...keyPoints];
    if (notes.length > 0) out[idx] = `Worth knowing: ${notes.join(' ')}`;
    else if (flagged) out[idx] = 'Flagged for review: the reasons are listed under Needs review.';
    return out;
}

// Stamped on every breakdown this file writes. A copy stored by older code (which can hold stale card
// lines, unguarded years prose and unquoted red flags) has a lower one or none, and the application
// row's self-heal (applicationController.isBreakdownCurrent) rebuilds it on the next read: no model
// call, only a re-shape of the stored CandidateScore. Bump it when what this file prints changes.
// 3: the number on the application row is the computed score and every list is complete. A lower version
// can hold the banded atsScore and a concerns list that is empty under a failed requirement.
// 5: a missed requirement is named by its own label when the stored job-description line is about something else.
const ATS_DISPLAY_VERSION = 5;

/**
 * @param {object} score            the persisted CandidateScore row (screeningRunner.scoreApplication's return)
 * @param {object[]} rubricRules    RubricRule rows for score.rubricVersionId — {ruleId, description, type, weight, hardFilter}
 * @param {object} parsedResumeJson the ingestion facts object (screeningBridge.runAdvancedScreening's other return value)
 * @param {{coverageNotice?: {text: string}|null}} [extra]  what only the caller can know: which of the job's
 *   required skills the rubric does not score (jdCoverage.uncheckedNoticeFor), since this file never reads the JD
 */
const finiteNumber = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const NUMBER_IN_TEXT = /(\d{1,3}(?:\.\d+)?)\s*(?:\/\s*100|out of 100|of 100)\b/g;

/** "N/100" in front of a stored sentence that does not state the score, so no line of an old card is a bare band word. */
function withNumberLead(text, p0) {
    const t = String(text || '').trim();
    if (!t || p0 === null) return t;
    const stated = [...t.matchAll(NUMBER_IN_TEXT)].map((m) => Number(m[1]));
    return stated.includes(p0) ? t : `${p0}/100: ${t}`;
}

/**
 * The explanation of the score (scoreExplanation.js), from the card that stored it or, for a card written before
 * summaryVersion 5, rebuilt from what that card did store: the per-rule marks (scoreMetricsJson), each rule's verified
 * quote and tier (summaryJson.contributions) and the gated risk flags. No model, no resume text. null when the row
 * stored no per-rule marks.
 */
function explanationOf(score, summary, ruleLabels = {}) {
    if (summary.scoreExplanation && typeof summary.scoreExplanation === 'object') return summary.scoreExplanation;
    const p0 = finiteNumber(score.p0Score);
    if (p0 === null) return null;
    const byRule = {};
    for (const c of Array.isArray(summary.contributions) ? summary.contributions : []) {
        if (c && c.ruleId) byRule[c.ruleId] = c;
    }
    return buildScoreExplanation({
        metrics: score.scoreMetricsJson,
        shown: p0,
        ruleInfo: (ruleId) => {
            const c = byRule[ruleId] || {};
            // A card that did not store the label names the rule by the rubric's own label, else by its requirement text
            // cut to a heading.
            const label = ruleLabels[ruleId] || c.label || shortRequirement(c.requirement || ruleId);
            return { label, kind: c.kind, quote: c.quote, computed: c.computed, verification: c.verification };
        },
        redFlags: (Array.isArray(summary.redFlags) ? summary.redFlags : []).map((f) => ({
            note: f && f.note, quote: f && (f.quote || f.evidence_quote), penalty: f && f.score_penalty,
        })),
    });
}

/**
 * @param {object} score            the persisted CandidateScore row (screeningRunner.scoreApplication's return)
 * @param {object[]} rubricRules    RubricRule rows for score.rubricVersionId — {ruleId, description, type, weight, hardFilter}
 * @param {object} parsedResumeJson the ingestion facts object (screeningBridge.runAdvancedScreening's other return value)
 * @param {{coverageNotice?: {text: string}|null}} [extra]  what only the caller can know: which of the job's
 *   required skills the rubric does not score (jdCoverage.uncheckedNoticeFor), since this file never reads the JD
 */
function buildAdvancedAtsBreakdown(storedScore, rubricRules, parsedResumeJson, extra = {}) {
    const score = withPlainWording(storedScore);
    const summary = score.summaryJson || {};
    const resumeQuality = score.resumeQualityJson || {};
    const facts = parsedResumeJson || {};
    const lens = (score.lensJson && typeof score.lensJson === 'object') ? score.lensJson : null;
    const p0 = finiteNumber(score.p0Score);
    const current = isCurrentSummary(summary);
    const findings = (Array.isArray(score.integrityJson) ? score.integrityJson : []).filter((f) => f && typeof f === 'object');
    const needsReview = Boolean(score.needsHumanReview);

    // The whole explanation. Why the number is not lower (every rule that earned marks, with its quote) and why it
    // is not higher (every mark lost, what was missing, the closest evidence), reconciled to the number in one line.
    const explanation = explanationOf(score, summary, (extra && extra.ruleLabels) || {});

    // whyStrong/whyCautious: recruiterSummary.js's own quote-verified, plain-
    // English strength/concern sentences, built from all field_matches (P0 and
    // baseline together), not only hard filters, so this covers a typical weighted
    // rubric even when it carries zero hard filters (the common case; see
    // rubricCompiler.js's own hard-filter budget).
    //
    // A card written before summaryVersion 5 is re-expressed from its stored marks: its concerns list can be empty
    // under a failed requirement and its strengths ignore the rules that earned most.
    const requirementNotes = (Array.isArray(summary.requirementNotes) ? summary.requirementNotes : []).filter((n) => typeof n === 'string' && n.trim());
    const technicalPros = current || !explanation
        ? (Array.isArray(summary.whyStrong) ? summary.whyStrong.filter(Boolean) : [])
        : explanation.higher.slice(0, 6).map((h) => h.text);
    // The page's concerns list is the first few lines; the whole list is explanation.lower.
    const MAX_CONCERNS = 8;
    let technicalConcerns = current || !explanation
        ? (Array.isArray(summary.whyCautious) ? summary.whyCautious.filter(Boolean) : [])
        : [...requirementNotes, ...explanation.lower.map((l) => l.text)];
    if (technicalConcerns.length > MAX_CONCERNS) {
        const rest = technicalConcerns.length - MAX_CONCERNS + 1;
        technicalConcerns = [...technicalConcerns.slice(0, MAX_CONCERNS - 1), `${rest} more are listed in the marks breakdown below.`];
    }

    // The Risk Checks card: the gated red flags (each with the words that show it) and everything the integrity scan
    // found (kept in integrityJson), in plain sentences.
    //
    // A flag is a concern only when it fired with the words that show it: the
    // gated array already holds only quoted flags, so this is the display-side invariant for a
    // stored row that predates the gate, not a second gate. An unquoted note is an allegation.
    // The note is model prose: a total-experience figure in it is relabelled if the dates disagree.
    const yearsFacts = yearsFactsOf(facts);
    const redFlagNotes = (Array.isArray(summary.redFlags) ? summary.redFlags : [])
        .filter((f) => f && typeof f === 'object' && String(f.quote || f.evidence_quote || '').trim())
        .map((f) => guardYearsClaim(f.note, yearsFacts))
        .filter(Boolean);
    const integrityNotes = [
        ...integritySentences(findings, { minSeverity: 'medium' }).map((i) => i.sentence),
        ...minorFindingSentences(findings),
    ];
    // Risk signals the score already carries are listed too, each saying no marks were taken (they are not lost marks).
    const freeNoteLines = (Array.isArray(summary.redFlagNotes) ? summary.redFlagNotes : [])
        .map((n) => (n && typeof n === 'object' ? String(n.text || '').trim() : ''))
        .filter(Boolean);
    const riskLines = [...redFlagNotes, ...freeNoteLines, ...integrityNotes];
    // The resume's own claim and its dates disagree (years claimed against dated, two full-time roles that overlap):
    // shown as "Needs verification" with the figures. The score is unchanged and nothing is rejected.
    const needsVerification = integritySentences(findings, { minSeverity: 'low' }).filter((i) => i.verification).map((i) => i.sentence);

    // mustHaves[] is {label, status, quote} for the rubric's hard filters only
    // (reject_if_missing:true). Frequently empty: a weighted rubric with no hard
    // filters at all is a legitimate rubric, not a missing value, so it's exposed
    // separately rather than forced into pros/concerns.
    const mustHaves = Array.isArray(summary.mustHaves) ? summary.mustHaves : [];

    // career_gaps_months / education_gap_months are deterministic: computed by
    // timeline.js from parsed dates, never guessed by a model. Real when present,
    // honestly empty when not.
    // Printed gaps are those a stated month backs at both ends (timeline.js `month_precise`), and never an
    // education-to-education gap: with only years given, its month count comes from the mid-year convention and is
    // not a fact. Both stay in the stored facts; only the display omits them.
    const careerGaps = (Array.isArray(facts.career_gaps_months) ? facts.career_gaps_months : [])
        .filter((g) => !(g && g.month_precise === false));
    const eduGaps = [];
    const ambiguities = Array.isArray(resumeQuality.ambiguities) ? resumeQuality.ambiguities : [];

    const careerGapText = careerGaps.length
        ? careerGaps.map((g) => `${g.gap_months} month gap between ${g.after_role || 'a role'} and ${g.before_role || 'the next role'}.`).join(' ')
        : 'No gaps detected between roles.';
    const eduGapText = eduGaps.length
        ? eduGaps.map((g) => `${g.gap_months} month gap between ${g.after || 'education'} and ${g.before || 'the next stage'}.`).join(' ')
        : 'No education gaps detected.';
    const consistencyText = ambiguities.length ? ambiguities.join(' ') : 'No inconsistencies flagged in the parsed resume.';

    const mustHavePct = Number.isFinite(score.mustHaveCredit) ? Math.round(score.mustHaveCredit * 100) : null;

    // Why a row is routed to a person. A card of the current version lists its reasons already; for an older one the
    // reasons are rebuilt from what the row stored (the integrity findings, the missed stated requirements).
    // An older note that says "auto-rejected" is shown in the current wording; the row is never rewritten.
    const LEGACY_REJECT_NOTE = /automatic(?:ally)? reject|auto-?reject|machine[- ]generated reject|machine reject/i;
    let reviewNeeded = (Array.isArray(summary.reviewNeeded) ? summary.reviewNeeded : [])
        .filter((n) => typeof n === 'string' && n.trim())
        .map((n) => (LEGACY_REJECT_NOTE.test(n) ? `Requirement not met: a hard requirement was not met. ${REQUIREMENT_NOT_MET_TAIL}` : n));
    if (!current || (needsReview && reviewNeeded.length === 0)) {
        const failedStated = (score.scoreMetricsJson && Array.isArray(score.scoreMetricsJson.failed_stated_must_haves)
            ? score.scoreMetricsJson.failed_stated_must_haves : [])
            .map((m) => String((m && m.phrase) || '').replace(/^skills\s*:\s*/i, '')).filter(Boolean);
        reviewNeeded = reviewReasonSentences({
            needsReview,
            integrityFindings: findings,
            failedStatedPhrases: failedStated,
            existing: reviewNeeded,
        }).sentences;
    }

    const lowerNone = explanation ? explanation.lowerEmptyText : '';
    return {
        technical: {
            score: p0,
            // The number leads: "56/100. Below the strong-match bar of 72 ...". A stored card whose reason does
            // not state the computed score has it put in front.
            mappingSummary: withNumberLead(summary.reason || summary.headline, p0)
                || 'Advanced engine evaluation — see the detail below.',
            // Never a synthesized sentence inside the list: it would render as a positive bullet beside a real concern.
            // An empty list is an empty array, and the sentence that says why it is empty travels beside it
            // (prosEmptyText / concernsEmptyText), so no section is ever just blank.
            pros: technicalPros,
            prosEmptyText: technicalPros.length ? '' : (explanation
                ? (explanation.higherEmptyText || 'No verified strength is shown in this card; the marks earned are listed in the breakdown.')
                : 'This score stored no per-rule marks, so no strengths could be listed. Re-score for the full breakdown.'),
            concerns: technicalConcerns,
            concernsEmptyText: technicalConcerns.length ? '' : (explanation
                ? (lowerNone || 'No concern is shown in this card; the marks lost are listed in the breakdown.')
                : 'This score stored no per-rule marks, so no concerns could be listed. Re-score for the full breakdown.'),
        },
        // The second card is Risk Checks, not an "HR review". The `hr` keys stay
        // (older readers and the applicants table read hr.score); the structured
        // fields beneath them are what the card actually renders. A risk card has no
        // strengths to list, and an empty pros list would render as "No verified
        // strengths recorded." under a real concern, so `pros` is always empty.
        hr: {
            score: mustHavePct,
            consistency: consistencyText,
            educationGap: eduGapText,
            careerGap: careerGapText,
            pros: [],
            concerns: riskLines,
            concernsEmptyText: riskLines.length ? '' : 'No risk signal fired: none of the rubric\'s risk checks matched the resume, and the integrity scan found nothing.',
            mustHavePct,
            // The risk signals that fired, each with the words that show it, then everything the integrity scan found.
            flags: riskLines,
            timeline: {
                careerGaps: careerGaps.map((g) => `${g.gap_months}-month gap between ${g.after_role || 'a role'} and ${g.before_role || 'the next role'}`),
                educationGaps: eduGaps.map((g) => `${g.gap_months}-month gap between ${g.after || 'education'} and ${g.before || 'the next stage'}`),
                ambiguities: ambiguities.map((a) => String(a)),
            },
        },
        // Distinguishes this engine's breakdown from a legacy one at read time;
        // the legacy path never sets it. CandidateDetailPage.jsx uses it to title
        // the cards: a legacy Technical/HR split is skill-match and
        // consistency-check, this one is P0 and must-have evidence.
        engine: 'advanced',
        displayVersion: ATS_DISPLAY_VERSION,
        // Which required skills no rule of this rubric scores (a rubric frozen without the coverage
        // check); null when none, or when the caller could not tell. Plain text, additive.
        coverageNotice: (extra && extra.coverageNotice && String(extra.coverageNotice.text || '').trim()) || null,
        // The raw P0 score and its band, at the top level, not the banded
        // `overallScore` compressed into 30-100 with a floor at 30 (scoreModel.js
        // bandedOverall). `technical.score` above carries this same number for its
        // card; it is repeated here, unnested, so a caller that only wants the
        // headline (the applicants table, the candidate page's own headline) does not
        // have to know the Technical-card shape to read it. `band` is the
        // classification code ('P0' / 'Baseline' / 'Reject') the score earned.
        // Application.atsScore carries this same computed number, and the banded
        // `overallScore` is internal (sorting, the second-opinion trigger).
        // A missed hard requirement cuts only that rule's marks, so `p0Score` is the
        // ordinary score and the band follows it; `bandLabel` reads "Low match" for a
        // score far below the bar and for older rows stored as 'Reject' (their stored
        // headline is round(realised x 29 / 100)). `band` stays the stored enum
        // ('Reject') for filters and old rows and is never printed
        // (docs/ATS_SCORING_STRATEGY.md §1-2).
        // p0Threshold is the bar this rubric's p0Score is judged against, so a
        // recruiter can read "78/100, needs 75" instead of a bare number. All
        // three come from services/screening/headlineScore.js, the one
        // definition every headline serializer shares.
        ...headlineScore(score),
        // For a low match the client says which requirement was missed and, labelled,
        // the rubric score before that requirement lowered the headline. Both are
        // already stored (metrics.realized_score, the recruiter summary's review
        // notes); they are handed over as they are, so the client does not have to
        // guess. `realizedScore` is null when neither place has it; `reviewNeeded`
        // holds only strings.
        realizedScore: (() => {
            const fromMetrics = score.scoreMetricsJson && score.scoreMetricsJson.realized_score;
            const fromSummary = summary.scoreBasis && summary.scoreBasis.realized;
            for (const v of [fromMetrics, fromSummary]) {
                if (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v))) return Number(v);
            }
            return null;
        })(),
        reviewNeeded,
        // Why the number is what it is, in marks: `line` is "78 of 100: 22 marks lost, listed below"; `higher` is every
        // rule that earned marks with its verbatim verified quote; `lower` every mark lost with what was missing and the
        // closest evidence; `penalties` the risk checks that took marks off. null for a legacy score with no per-rule marks.
        scoreExplanation: explanation,
        // The resume's claim and its dates disagree. Shown beside the score as "Needs verification" with the figures;
        // the score is not changed and nothing is rejected. Empty when nothing disagrees.
        needsVerification,
        // Risk signals the score already carries, as free notes that say no marks were taken. Beside the marks, never in them.
        redFlagNotes: freeNoteLines,
        // The card says a missed requirement once (the reason and the experience line), so the
        // review notes do not carry the sentence; it is handed over whole here for the list
        // tooltip. Rows stored without the field have none: the client falls back to
        // reviewNeeded, which on those rows holds the sentence.
        requirementNotes,
        // The CandidateScore row behind this breakdown, so the page can fetch the
        // audit view (GET /api/screening/scores/:scoreId/audit) on demand.
        scoreId: score.id || null,
        // Not part of the legacy shape.
        mustHaves,
        // Reconciled first (a stale "Nothing flagged" beside a listed gap becomes "Worth knowing"), then
        // filtered by the shared rule above.
        keyPoints: printableKeyPoints(summary, reconcileFlaggedLine(Array.isArray(summary.keyPoints) ? summary.keyPoints : [], {
            careerGaps, eduGaps, ambiguities, findings, flagged: needsReview || reviewNeeded.length > 0,
        })),
        // The lens is model prose: the resume's own "N years" is the loudest number in what it read, so
        // a statement of total experience that the role dates contradict is shown as a labelled claim
        // (yearsClaimGuard.js), never as fact beside the computed figure.
        recruiterRead: lens ? {
            ownershipArc: guardYearsClaim(lens.ownership_arc || null, yearsFacts),
            domainProximity: guardYearsClaim(lens.domain_proximity || null, yearsFacts),
            craftSignals: guardYearsClaim(lens.craft_signals || null, yearsFacts),
            experienceProfile: guardYearsClaim(lens.experience_profile || null, yearsFacts),
            trajectory: guardYearsClaim(lens.trajectory || null, yearsFacts),
            // The stock line "No obvious flag - strong fit ..." on an older row is a verdict, not a probe, so it is not
            // shown under "Worth Probing in the Interview".
            hmFlag: lens.hm_flag && !NO_FLAG_TEXT.test(String(lens.hm_flag)) ? guardYearsClaim(lens.hm_flag, yearsFacts) : null,
            redFlagNotes: guardYearsClaim(lens.red_flag_notes || null, yearsFacts),
        } : null,
    };
}

// Everyday names for the same thing. A resume saying "Postgres" against a job
// asking for "PostgreSQL" must not be reported as a missing skill. Only
// unambiguous aliases: nothing here makes a judgement call about whether two
// technologies are equivalent.
const ALIASES = [
    ['postgresql', 'postgres', 'psql'],
    ['javascript', 'js', 'node.js', 'nodejs', 'node'],
    ['typescript', 'ts'],
    ['kubernetes', 'k8s'],
    ['golang', 'go'],
    ['amazon web services', 'aws'],
    ['google cloud platform', 'gcp'],
    ['postgres sql', 'postgresql'],
    ['c#', 'csharp', '.net'],
    ['ci/cd', 'cicd', 'continuous integration'],
];
const variantsOf = (skill) => {
    const s = String(skill).trim().toLowerCase();
    const group = ALIASES.find((g) => g.includes(s));
    return group ? [...new Set([s, ...group])] : [s];
};

// Word-boundary match so "Go" does not match "Django" or "Mongo".
const mentions = (text, s) => new RegExp(`(^|[^a-z0-9+#.])${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9+#.]|$)`, 'i').test(text);

/**
 * matchedSkills/missingSkills: the KEY SKILLS pills on the applicants table and
 * the Skills Analysis section of the candidate page.
 *
 * These must be skill names (Go, PostgreSQL, Kafka), never rule descriptions. A compiled
 * rule description opens with the resume field it interrogates, so truncated to fit a
 * pill it reads "work_experien" and names nothing.
 *
 * The rules decide, the text only fills gaps. A plain text match of the job's skills against the whole resume would show
 * a skill as matched beside a rule that failed it for appearing only in the skills list, and as missing beside a rule that
 * passed it with a quote from a role the parser filed under another heading. So, for each job skill:
 *   - a scored rule that names it (an Essential or Hard requirement whose label or claim names it, or any rule whose
 *     predicate lists it) decides it: MATCHED when the rule passed, or partly passed with a role passage that shows the
 *     skill; MISSING when the rule failed, which includes "only in the skills list" for a rule that required role evidence;
 *   - a skill no scored rule checks falls back to the text match, which can fill a gap and never contradicts a verdict.
 * A rule that could not decide (not evaluated, needs review) does not decide the skill either.
 *
 * Source of truth for which skills is the job's stated list, never the rubric's internal prose.
 *
 * @param {object} score  the CandidateScore row (its scoreMetricsJson.per_rule verdicts and summaryJson.contributions quotes)
 * @param {object[]} rubricRules  RubricRule rows (ruleId, type, description, status, weight)
 * @param {string[]} jobSkills   required + preferred skills named on the Job row
 * @param {object} parsedResumeJson  ingestion facts (skills[], plus text fields)
 * @param {object[]} [rubricDslRules]  the frozen rubric's DSL rules (label, predicate, evaluator); the RubricRule rows are
 *   read in their place when the caller has not loaded the rubric version
 */
function buildAdvancedSkillLists(score, rubricRules, jobSkills = [], parsedResumeJson = null, rubricDslRules = null) {
    const facts = parsedResumeJson || {};
    const resumeSkills = Array.isArray(facts.skills) ? facts.skills.filter(Boolean).map(String) : [];

    // The work history and projects the parser extracted, apart from the skills list: "built the pipeline in Go" is
    // evidence of Go, a bare SKILLS line is not.
    const rolesHaystack = [
        JSON.stringify(facts.work_experience || []),
        JSON.stringify(facts.projects || []),
    ].join(' ').toLowerCase();
    // A skill counts as held if the candidate lists it, or if it appears in the
    // work history the parser extracted — "built the pipeline in Go" is evidence of
    // Go whether or not a SKILLS line repeats it.
    const haystack = `${resumeSkills.join(' ')} ${rolesHaystack}`.toLowerCase();

    const holds = (skill) => variantsOf(skill).some((s) => {
        if (!s) return false;
        if (resumeSkills.some((r) => r.trim().toLowerCase() === s)) return true;
        return mentions(haystack, s);
    });
    const shownInRoles = (skill) => variantsOf(skill).some((s) => s && mentions(rolesHaystack, s));

    // Weight 0 means ignored everywhere. A job skill that the
    // rubric names only in rules the recruiter zeroed or disabled is not a skill
    // this candidate was screened on, so it is neither a pill nor part of the
    // count. A skill no rule names keeps showing: the job's list is the source.
    // An interview probe is never considered (ruleScope.js) because it is never scored, which is not
    // the recruiter zeroing anything. Reading it as "named but none counts" would remove a required
    // skill the resume lacks from both matched and missing, so a probe is not a rule here at all.
    const rules = (Array.isArray(rubricRules) ? rubricRules : []).filter((r) => r && typeof r === 'object' && !isInterviewProbe(r));
    const outOfPlay = (skill) => {
        const naming = rules.filter((r) => variantsOf(skill).some((v) => v && mentions(String(r.description || ''), v)));
        return naming.length > 0 && !naming.some(ruleIsConsidered);
    };

    // What the stored score says about each rule: its verdict, and the verified passage behind it when there is one.
    const verdictByRule = new Map();
    const metrics = score && typeof score.scoreMetricsJson === 'object' && score.scoreMetricsJson ? score.scoreMetricsJson : {};
    for (const p of Array.isArray(metrics.per_rule) ? metrics.per_rule : []) {
        if (p && p.rule_id && p.counted !== false) verdictByRule.set(String(p.rule_id), String(p.verdict || '').toLowerCase());
    }
    const quoteByRule = new Map();
    const stored = score && typeof score.summaryJson === 'object' && score.summaryJson ? score.summaryJson : {};
    for (const c of Array.isArray(stored.contributions) ? stored.contributions : []) {
        if (c && c.ruleId && c.quote && !c.computed) quoteByRule.set(String(c.ruleId), String(c.quote).toLowerCase());
    }
    // The DSL rules carry the label and predicate that say which skills a rule checks; a RubricRule row carries only the
    // description, which is read as the claim.
    const dslRules = (Array.isArray(rubricDslRules) && rubricDslRules.length ? rubricDslRules : rules.map((r) => ({
        rule_id: r.ruleId || r.rule_id, type: r.type, description: r.description, label: r.label, status: r.status,
        weight: r.weight, hard_filter: r.hardFilter ?? r.hard_filter, evaluator: r.evaluator, predicate: r.predicate,
    }))).filter((r) => r && typeof r === 'object' && r.rule_id && verdictByRule.has(String(r.rule_id)));

    // The rules that name this skill (jdCoverage's own definition of "a rule covers a skill": its label, its claim and its
    // predicate). A rule that PASSES with the skill named is evidence of it, whatever its tier. A rule that FAILS is a verdict on
    // the skill only when the rule is a check of skills (an Essential or Hard requirement, or any rule with a predicate): a
    // core signal's prose that happens to mention a technology fails for the ownership it describes, not for the technology.
    const isSkillCheck = (rule) => rule.type === 'baseline' || Boolean(rule.predicate && typeof rule.predicate === 'object');
    // A rule named after the one skill ("Distributed systems work"), with no list of tools and no alternative in its name: its
    // pass is a verdict on that skill, even when the quoted work never uses the skill's own words.
    const isAbout = (rule, skill) => !rule.predicate && !/\bor\b|[,/]/i.test(String(rule.label || ''))
        && variantsOf(skill).some((s) => s && mentions(String(rule.label || ''), s));
    const coveringOf = (skill) => dslRules.filter((rule) => rule.type !== 'red_flag' && ruleCoversItem(rule, { kind: 'skill', text: skill }));
    const decidedBy = (skill) => {
        const covering = coveringOf(skill);
        if (covering.length === 0) return null;
        const votes = covering.map((rule) => ({
            verdict: verdictByRule.get(String(rule.rule_id)),
            quote: quoteByRule.get(String(rule.rule_id)) || '',
            check: isSkillCheck(rule),
            about: isAbout(rule, skill),
        }));
        if (votes.some((v) => v.about && v.check && v.verdict === 'pass')) return true;
        // Otherwise, passed or partly passed: the skill is matched only when it is evidenced, so a rule that passed on one alternative
        // ("React or Svelte") does not vouch for the one the resume never mentions. Otherwise the text match decides.
        const passed = votes.filter((v) => v.verdict === 'pass' || v.verdict === 'partial');
        if (passed.length > 0) {
            const evidenced = passed.some((v) => variantsOf(skill).some((s) => s && mentions(v.quote, s))) || shownInRoles(skill) || holds(skill);
            if (evidenced) return true;
            return passed.some((v) => v.verdict === 'partial') && !passed.some((v) => v.verdict === 'pass') ? false : null;
        }
        // Failed: a missing skill only on the word of a rule that checks skills; otherwise the text decides.
        return votes.some((v) => v.check) ? false : null;
    };

    const wanted = (Array.isArray(jobSkills) ? jobSkills : []).map((s) => String(s || '').trim()).filter(Boolean)
        .filter((s) => !outOfPlay(s));

    if (wanted.length > 0) {
        const verdictOf = new Map(wanted.map((skill) => {
            const decided = decidedBy(skill);
            return [skill, decided === null ? holds(skill) : decided];
        }));
        return {
            matched: wanted.filter((s) => verdictOf.get(s)),
            missing: wanted.filter((s) => !verdictOf.get(s)),
        };
    }

    // No skills named on the job: show what the candidate brings rather than an
    // empty column, and claim nothing about what is missing — with no required
    // list there is no honest way to say a skill is absent.
    return { matched: resumeSkills.slice(0, 12), missing: [] };
}

/**
 * What the application row stores for a score, built from the score alone (no database, no model): the one shape the
 * candidate page, the applicants list and the PDF read. `writeScoreToApplication` writes exactly this.
 *
 * `atsScore` is the computed score, the same number as the ring (`atsBreakdown.p0Score`), the
 * review queue and the report. The banded `overallScore` (30-100) is internal: the second-opinion trigger and the classifier read
 * it. A score with no computed number (the legacy engine) keeps its banded one, labelled legacy on screen.
 */
function buildApplicationScoreCopy({ score: storedScore, rubricRules = [], rubricDslRules = null, parsedResumeJson = null, jobSkills = [], coverageNotice = null }) {
    const score = withPlainWording(storedScore);
    // Each rule's own short name (the DSL's label, else the head of its requirement), for a card that did not store them.
    const ruleLabels = {};
    for (const r of (Array.isArray(rubricDslRules) && rubricDslRules.length ? rubricDslRules : rubricRules)) {
        const id = r && (r.rule_id || r.ruleId);
        if (id) ruleLabels[id] = (r.label && String(r.label).trim()) || shortRequirement(r.description || r.check || '');
    }
    const atsBreakdown = buildAdvancedAtsBreakdown(score, rubricRules, parsedResumeJson, { coverageNotice, ruleLabels });
    const { matched, missing } = buildAdvancedSkillLists(score, rubricRules, jobSkills, parsedResumeJson, rubricDslRules);
    const summary = score.summaryJson || {};
    // The one-sentence read under the candidate's name in the applicants list. An older card can read
    // "Partial match — ..." with no figure, so the figure is put in front.
    const oneLine = summary.oneLine || summary.headline || '';
    const p0 = finiteNumber(score.p0Score);
    return {
        atsScore: p0 !== null ? p0 : score.overallScore,
        atsBreakdown,
        matched,
        missing,
        aiSummary: isCurrentSummary(summary) ? oneLine : withNumberLead(oneLine, p0),
    };
}

module.exports = {
    buildAdvancedAtsBreakdown, buildAdvancedSkillLists, buildApplicationScoreCopy, skillVariants: variantsOf,
    isCurrentSummary, printableKeyPoints, ATS_DISPLAY_VERSION,
};
