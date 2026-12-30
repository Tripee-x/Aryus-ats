/**
 * Recruiter-readable profile summary.
 *
 * Derived deterministically from the already-gated engine result — no extra model
 * call, so it adds zero cost per candidate and cannot contradict the evidence,
 * because it is built out of that evidence.
 *
 * Internal vocabulary (P0 / Baseline / Reject / p0_score) never reaches this output.
 * A recruiter reads a verdict, a reason, and a checklist.
 */

// Every display word on this card - band, verdict state, rule tier - comes from
// displayVocabulary.js and nowhere else (docs/ATS_SCORING_STRATEGY.md), so the card and the PDF
// report never use two vocabularies for one candidate. The band words themselves are
// headlineScore.js's, re-exported by reference.
const { headlineScore } = require('./headlineScore');
const { guardYearsClaim, yearsFactsOf } = require('./yearsClaimGuard');
const {
    BAND_LABELS, TIER_LABELS, VERDICT_STATE_LABELS, tierLabelOfRule, REQUIREMENT_NOT_MET_TAIL, REQUIREMENT_TAIL_PATTERN,
} = require('./displayVocabulary');
const { pronounGuard } = require('./pronounGuard');
const { ruleWeightNote } = require('./ruleWeightNote');
const { REVIEW_REASON } = require('./reviewReasons');
const { displayDescriptionOf } = require('./rubricRuleLint');
const { hasYearsShortfall } = require('./yearsGap');
const {
    buildScoreExplanation, minorFindingSentences, reviewReasonSentences,
} = require('./scoreExplanation');

// "Hard requirement" / "hard requirements" as they sit inside a sentence. The card's must-have
// list IS the rubric's hard requirements (the checks that could once reject), so it is named with
// the PDF's tier word rather than "must-have", which the rubric also uses for graded Essentials.
const HARD_REQUIREMENT = TIER_LABELS.hard_filter;

// WHICH GENERATION OF THIS FILE WROTE A STORED SUMMARY. The summary is persisted as summaryJson on
// every score row, and older rows can carry sentences that contradict the
// score beside them ("meets the bar" under a low match, a red flag that did not fire listed as a
// missing skill). The candidate report prints the full recruiter's read only for a summary at this
// version or later, and falls back to the one point that adds facts for an older row. Bump it when
// a change to the card makes an older stored card untrustworthy to print.
//   1  (unmarked) the oldest stored rows
//   2  one vocabulary, three states, raw headline, one requirement sentence, "Needs review . <band>",
//      requirementNotes
//   3  a red flag that did not fire is never listed as Missing / Partly met / a strength
//   4  a low-scoring row reads "Low match", not "a maybe rather than a strong match"; a year-only gap and the
//      "Rubric score before the requirement" line appear only where they apply
//   5  the card leads with the computed number ("56/100", never a band word on its own),
//      and always explains it: scoreExplanation lists every rule that earned marks (with its quote) and every mark lost
//      (what was missing, the closest evidence), reconciled to the number in one line; the concerns list comes from the
//      rules that lost marks; every "Needs review" lists its reason sentences, "Needs verification" notes carry the
//      claimed-versus-dated evidence, and "Nothing flagged" is never printed beside a finding.
const SUMMARY_VERSION = 5;
const HARD_REQUIREMENTS = `${HARD_REQUIREMENT}s`;
const hardRequirementsInSentence = HARD_REQUIREMENTS.toLowerCase();

const CONFIDENCE_LABELS = {
    high: 'High confidence',
    medium: 'Moderate confidence',
    low: 'Low confidence',
};

// Three states, worded once: Met / Partly met / Not met, and "Not assessed" for
// a verdict nobody decided (needs_review, not_evaluated, no verdict at all) - the same reading
// displayVocabulary.stateOfVerdict gives the PDF.
const STATUS_BY_VERDICT = Object.freeze({
    pass: VERDICT_STATE_LABELS.met,
    partial: VERDICT_STATE_LABELS.partial,
    fail: VERDICT_STATE_LABELS.not_met,
});
const NOT_ASSESSED = VERDICT_STATE_LABELS.not_assessed;

// 3, not 4 — a recruiter card is read once per candidate across a whole queue,
// and a 4th bullet was usually the same strength restated from a different rule.
// Cut here, not by shortening the 3 that remain: the point is fewer things to
// read, not each thing said in fewer words.
const { ruleIsConsidered } = require('./ruleScope');

const MAX_BULLETS = 3;
// The case for and against a candidate are complete (every rule that earned or lost marks is in scoreExplanation),
// and the lists on the card are its first lines: the strongest few verified strengths the model wrote, then the rules
// that earned the most. The full lists are in scoreExplanation, never cut.
const MAX_STRENGTHS = 3;
const MAX_PROS = 6;
// Enough for "<verdict> — <the one fact that decided it>". A shorter limit cuts the
// reason off mid-phrase, and a verdict whose justification stops halfway is not a
// one-line read.
const ONE_LINE_LIMIT = 240;

// How a claim's evidence traced, in words a recruiter can act on. The engine's own
// vocabulary (exact / strong / weak / multi / computed) says how the check was done;
// this says how much weight to put on it.
const VERIFICATION_LABELS = {
    exact: 'Quoted from the resume',
    strong: 'Quoted from the resume',
    near: 'Quoted from the resume (a word or two differs in form)',
    multi: 'Quoted from the resume',
    weak: 'Loosely traced — reads as a summary, not a quote',
    computed: 'Calculated from the dates and fields on the resume',
    unchecked: 'Too short to check',
    none: 'Not found in the resume',
};

const verificationLabel = (item) => {
    const level = String(asObject(item).verification_level || '').toLowerCase();
    if (VERIFICATION_LABELS[level]) return VERIFICATION_LABELS[level];
    if (asObject(item).quote_verified === true) return 'Quoted from the resume';
    if (asObject(item).quote_verified === false) return 'Not found in the resume';
    return 'Not checked';
};

// Verdicts, in the words a person uses: the same table as the must-have statuses above.
const VERDICT_WORDS = STATUS_BY_VERDICT;

/**
 * One sentence saying what actually decided this.
 *
 * A count ("4 of 6 must-haves evidenced") is not a reason: it is true of a candidate
 * who is one requirement short and of one who is being held back by something else
 * entirely. A recruiter reading a queue needs the specific thing that capped or
 * carried THIS person, and they need it without opening anything.
 *
 * Built from `cap_reason`, which scoreModel emits at the point the classification is
 * actually decided, because it cannot be reconstructed afterwards from the numbers
 * alone. Deliberately free of internal vocabulary — no P0, no rule ids, no p0_score.
 */
const LOW_MATCH_ESSENTIALS_SENTENCE = "Meets few of the role's essential requirements.";

// "2 requirements partly met", "1 requirement not met": the shared wording of the reason sentences' shortfall counts.
const shortfallPhrases = ({ partlyMet = 0, notMet = 0, noun = 'criterion' }) => {
    const plural = (n) => `${n} ${noun}${n === 1 ? '' : 's'}`;
    return [
        partlyMet > 0 ? `${plural(partlyMet)} partly met` : '',
        notMet > 0 ? `${plural(notMet)} not met` : '',
    ].filter(Boolean);
};

/**
 * The rules the card COUNTS in its sentences: the requirements (hard and baseline kinds) when the rubric has any, otherwise the
 * core signals. The one-liner and the reason sentence both read this one set, so a card never says "1 partly" in one place
 * and "2 partly met" in another.
 */
const requirementPoolOf = (contributions) => {
    // A rule the description calls optional is scored but is not one of the requirements (scoreModel keeps it out of the credit floor).
    const requirements = contributions.filter((c) => (c.kind === TIER_LABELS.hard_filter || c.kind === TIER_LABELS.baseline) && !c.optional);
    const essentials = requirements.length > 0;
    return {
        essentials,
        rules: essentials ? requirements : contributions.filter((c) => c.kind === TIER_LABELS.p0),
        noun: essentials ? 'requirement' : 'core signal',
    };
};

const REASON_SENTENCE = {
    // "Cleared every requirement" above "2 partly met" would contradict itself, so the sentence says exactly
    // what is true: no hard requirement missed, and every requirement that was not fully met is counted beside it.
    // The one-liner ("meets 5 of 9 requirements, 1 partly") reads the same set of rules (requirementPoolOf), so
    // the two counts agree.
    cleared_every_gate: ({ partlyMet = 0, notMet = 0, noun = 'criterion', everyScoredRuleMet = false }) => {
        const shortfalls = shortfallPhrases({ partlyMet, notMet, noun });
        if (shortfalls.length > 0) return `No hard requirement missed; ${shortfalls.join(' and ')}.`;
        // Every requirement met; a core signal that was only partly shown is not a requirement and is in the marks list.
        return everyScoredRuleMet ? 'Met every criterion for this role.' : `Met every ${noun} for this role.`;
    },
    // Scale version 3: a candidate who misses a requirement the description itself lists is scored on their rule marks and
    // classified by the number alone, so cap_reason can read cleared_every_gate for them. The miss is
    // named from failed_stated_must_haves, in the employer's words, and says what it cost (that rule's marks); it never
    // speaks of a cap or a band, because none was applied.
    cleared_gates_stated_missing: ({ statedMustHaveText, partlyMet = 0, notMet = 0, noun = 'requirement' }) => {
        const others = shortfallPhrases({ partlyMet, notMet, noun });
        const miss = statedMustHaveText
            ? `The job description asks for this and the resume does not show it: ${statedMustHaveText}${/[.…]$/.test(statedMustHaveText) ? '' : '.'}`
            : 'Missing something the job description itself lists as a requirement.';
        return `${miss} That requirement's marks were not given${others.length ? `; ${others.join(' and ')}` : ''}.`;
    },
    // A missed hard requirement LOWERS the score; it ends nothing. Named with
    // its observed and required values, and on older rows the rubric score it was lowered from, because a
    // bare low number with no explanation tells a recruiter nothing.
    // The sentence itself is the pipeline's own (requirementNotMetNote), so the card and the
    // review note cannot say two different things about the same miss.
    hard_requirement_failed: ({ requirementNotes, failure, realised, legacyReject }) => {
        const notes = asArray(requirementNotes);
        const first = notes[0] || (failure
            ? `Requirement not met: ${String(failure).replace(/[.\s]+$/, '')}. ${REQUIREMENT_NOT_MET_TAIL}`
            : `Requirement not met: a hard requirement for this role. ${REQUIREMENT_NOT_MET_TAIL}`);
        const more = notes.length > 1
            ? ` ${notes.length - 1} more requirement${notes.length === 2 ? ' was' : 's were'} not met.`
            : '';
        // "Before the requirement" is true only of an older row stored with the low band (classification 'Reject'),
        // whose headline was round(realised x 29 / 100). On every other row the headline IS the rubric score less any
        // red-flag penalty, so the line would print a second, different number beside it (the same
        // condition as client HeadlineScore.jsx).
        const before = legacyReject && Number.isFinite(realised)
            ? ` Rubric score before the requirement: ${Math.round(realised)} out of 100.`
            : '';
        return `${first}${more}${before}`;
    },
    // The description's OWN word on it. This sits above the credit-fraction
    // sentence because when both apply, "they do not have the thing the description
    // called a must have" is what a recruiter can act on, and the fraction is the
    // abstract restatement of it.
    // "Must have" is deliberately NOT the word here. It would collide with the
    // must-haves bullet directly beneath it, which counts MANDATORY checks: a
    // candidate could read "the description calls this a must have" on one line
    // and "no must-have was marked mandatory for this role" on the next. These are
    // two different things: what the employer wrote down, and what was marked
    // mandatory.
    stated_must_have_missing: ({ statedMustHaveText }) => (statedMustHaveText
        ? `The job description asks for this and the resume does not show it: ${statedMustHaveText}`
        : 'Missing something the job description itself lists as a requirement.'),
    // A "Low match" row is not "a maybe": the label and the sentence beside it must agree, so a row
    // below the low-match line says it meets few of the essential requirements and prints no percentage (the score is
    // already the one number on the card). `mustHaveText` is '' when the credit share is 0 or absent.
    must_have_credit_below_floor: ({ mustHaveText, lowMatch }) => {
        if (lowMatch) return LOW_MATCH_ESSENTIALS_SENTENCE;
        return mustHaveText
            ? `Meets the role's essential requirements only partly (${mustHaveText}), so this is a maybe rather than a strong match.`
            : "Meets the role's essential requirements only partly, so this is a maybe rather than a strong match.";
    },
    coverage_below_minimum: ({ coveragePct, undecidedText }) => (
        `Only ${coveragePct}% of the checklist could be judged from this resume${undecidedText ? ` — ${undecidedText}` : ''}, so the score rests on too little to call it a strong match.`
    ),
    red_flag_penalty: ({ flagText }) => `Scored well, but held back by a risk signal in the resume: ${flagText}`,
    // `score` and `threshold` are both on the raw (P0) scale, read through headlineScore(): the banded overall
    // (30-100) must not be set beside a threshold that belongs to the raw score.
    // "a reasonable fit, not a standout" is only true of a Partial match; a Low match gets the same
    // numbers without the flattering half.
    // The number itself leads the reason line (reasonLead below), so the sentence does not repeat it.
    score_below_threshold: ({ threshold, lowMatch }) => {
        const tail = lowMatch ? '.' : ' — a reasonable fit, not a standout.';
        return threshold === null || threshold === undefined
            // The threshold is named as the other surfaces name it, never just "the bar".
            ? `Below the strong-match threshold${tail}`
            : `Below the strong-match bar of ${threshold}${tail}`;
    },
    empty_rubric: () => 'No requirements were defined for this role, so nothing could be assessed.',
};

// What a risk signal that costs nothing is introduced with: it says no marks were taken, so it cannot be read as a lost mark.
const FREE_NOTE_LEAD = 'Noted, no marks taken (the score already reflects it):';

const asArray = (value) => (Array.isArray(value) ? value : []);
const asObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

const clean = (value, limit = 180) => {
    const text = String(value === null || value === undefined ? '' : value).replace(/\s+/g, ' ').trim();
    if (text.length <= limit) return text;
    return `${text.slice(0, limit - 1).trimEnd()}…`;
};

// NEUTRAL LANGUAGE (docs/ATS_SCORING_STRATEGY.md). The card is built from text the
// engine wrote AND text a model wrote about the candidate. Ours never says "reject"; a model's
// can ("Automatically rejected", "reject_if_missing", "he never ran on-call"). Model prose is
// passed through here before it reaches a recruiter. Resume quotes and the employer's own
// requirement wording are NOT — they are evidence and must stay verbatim — and only the
// decision idioms are rewritten, so "rejects malformed messages" in a description of the
// candidate's work is left alone rather than mangled.
const NEUTRAL_WORDING = [
    [/\breject_if_missing\b/gi, 'required'],
    [/\bauto(?:matic(?:ally)?)?[\s-]+rejected?\b/gi, 'scored low'],
    [/\bauto(?:matic(?:ally)?)?[\s-]+rejection\b/gi, 'a low score'],
    [/\b(be|been|being|was|were|is|are|get|gets|got)\s+rejected\b/gi, '$1 ranked low'],
    [/\brejection\b/gi, 'low ranking'],
    [/\bReject\b/g, 'Low match'],
];

const neutral = (text) => {
    let out = String(text === null || text === undefined ? '' : text);
    out = pronounGuard(out).text;
    for (const [pattern, replacement] of NEUTRAL_WORDING) out = out.replace(pattern, replacement);
    return out;
};

// clean() for prose a model wrote about the candidate (notes, claims, gate lines).
const prose = (value, limit = 180) => neutral(clean(value, limit));

// Normalised form for comparing evidence across bullets: lowercase, punctuation
// stripped, whitespace collapsed — so near-duplicate phrasing of the same fact
// is caught even when the surrounding words differ.
const normaliseForComparison = (value) => (
    String(value === null || value === undefined ? '' : value)
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
);

// True when `quote` (already normalised evidence) is substantially the same
// fact as something already captured in `seenNormalised`.
const isRepeatedEvidence = (quote, seenNormalised) => {
    const norm = normaliseForComparison(quote);
    if (!norm) return false;
    return seenNormalised.some((seen) => seen && (seen.includes(norm) || norm.includes(seen)));
};

/**
 * Turn a gate string like "X -> FAILED because Y" into recruiter prose.
 *
 * Two things here are not cosmetic.
 *
 * ARROWS. The gate writes ASCII "->", but these strings are not all written by the
 * gate: `baseline_failures` also carries entries the MODEL wrote, and the model
 * writes a Unicode arrow. Matching only "->" would let those through unparsed, and a
 * raw machine string would reach the recruiter's reason line.
 *
 * RULE IDS. For the same reason, a model-written failure line commonly opens with
 * "[R1-work-experience-shows-at-0b3972]". Internal vocabulary must never reach
 * recruiter-facing text, so it is stripped here.
 */
const RULE_ID_PREFIX = /^\s*[[(]?\s*(?:R|P|RF)\d*[-\w]*-[0-9a-f]{6}\s*[\])]?\s*[:—-]?\s*/i;

// A compiled rule's `check` is written FOR THE MODEL. It opens with the resume
// field it interrogates ("work_experience contains …") and closes with a
// "FAILS if:" clause instructing the model when to fail — neither of which is a
// description of the requirement, and both of which are exactly the internal
// vocabulary the note above says must never reach recruiter-facing text.
//
// It has to be stripped here, not in the client: the five-point summary embeds the
// label INSIDE a sentence built in this file, so by the time it reaches the browser
// there is nothing left to strip.
// The verb list has to cover what the compiler actually writes, including
// "work_experience describes …" and "work_experience demonstrates …". A verb it
// misses leaves the recruiter reading "Work_experience describes owning a
// PostgreSQL schema at production scale".
const FIELD_CLAUSE = /^\s*(?:[a-z][a-z0-9_]*(?:\s+or\s+[a-z][a-z0-9_]*)*)\s+(?:contains|shows|includes|lists|has|describes|demonstrates|names|reflects|indicates|evidences|documents|mentions)\s+/i;
const FAILS_IF_CLAUSE = /\.\s*FAILS?\s+if\s*:.*$/is;

const humaniseRequirement = (check, limit = 220) => {
    let text = String(check || '').trim().replace(RULE_ID_PREFIX, '');
    text = text.replace(FAILS_IF_CLAUSE, '.');
    text = text.replace(FIELD_CLAUSE, '');
    // The field clause carried the sentence's capital letter with it.
    if (text) text = text[0].toUpperCase() + text.slice(1);
    return clean(text, limit);
};

// The compiled check also carries a "PASSES: ..." clause after the requirement
// proper. It is guidance for the model and read as noise in a bullet.
const PASSES_CLAUSE = /\.\s*PASSES?\s*:.*$/is;

// A requirement as a LABEL: the first clause of the humanised check, cut at a
// word boundary with no ellipsis, so it reads as a heading rather than a
// truncated sentence. A rubric rule may carry its own `label` (rubricBuild asks
// for one); that always wins — it was written to be read.
const SHORT_LABEL_LIMIT = 110;
const shortRequirement = (check, limit = SHORT_LABEL_LIMIT) => {
    let text = humaniseRequirement(String(check || '').replace(PASSES_CLAUSE, '.'), 400);
    const cut = text.search(/\s—\s|\.\s|;\s/);
    if (cut > 0) text = text.slice(0, cut);
    text = text.replace(/[\s.,;:—-]+$/, '').trim();
    if (text.length > limit) {
        const head = text.slice(0, limit);
        const space = head.lastIndexOf(' ');
        text = (space > limit * 0.6 ? head.slice(0, space) : head).replace(/[\s.,;:—-]+$/, '');
    }
    return text;
};

// The rule's own wording for what a PARTIAL (or FAILS) verdict means for this requirement, from its "PARTIAL if: ... FAILS if: ..."
// anchors. It is the rubric's text, not the model's: it says what "only partly shown" or "not shown" is, for this one rule.
const PARTIAL_CLAUSE = /\bPARTIAL\s+if\s*:\s*(.*?)(?=\s*\bFAILS?\s+if\s*:|\s*\bPASSES?\s*:|$)/is;
const FAIL_CLAUSE = /\bFAILS?\s+if\s*:\s*(.*?)(?=\s*\bPASSES?\s*:|$)/is;
const clauseOf = (description, which) => {
    const m = String(description || '').match(which === 'partial' ? PARTIAL_CLAUSE : FAIL_CLAUSE);
    return m ? m[1].replace(/\s+/g, ' ').trim().replace(/[\s;]+$/, '') : '';
};

const ensureSentence = (text) => {
    const t = String(text || '').trim();
    if (!t) return '';
    return /[.!?…”"]$/.test(t) ? t : `${t}.`;
};

const humaniseGateNote = (note) => {
    const text = clean(String(note || '').replace(/[→⟶➔➜]/g, '->'), 200).replace(RULE_ID_PREFIX, '');
    const failed = text.match(/^(.*?)\s*->\s*FAILED because\s*(.*)$/i);
    if (failed) return neutral(`${clean(failed[1].replace(RULE_ID_PREFIX, ''), 90)} — ${clean(failed[2], 90)}`);
    const arrow = text.match(/^(.*?)\s*->\s*(.*)$/);
    if (arrow) return neutral(`${clean(arrow[1].replace(RULE_ID_PREFIX, ''), 90)} — ${clean(arrow[2], 90)}`);
    return neutral(text);
};

// A years figure the way a person writes it: 10.2, 9, never 9.000000001 (the same rounding
// the pipeline's requirement sentence uses).
const fmtYears = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10));
const finiteOrNull = (value) => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))
    ? null
    : Number(value));

// The pipeline's own sentence for a missed hard requirement (screeningPipeline.requirementNotMetNote).
// Matches the tail of either wording: older stored rows end "Score lowered; ...".
const REQUIREMENT_SENTENCE = new RegExp(`^\\s*Requirement not met:.*?${REQUIREMENT_TAIL_PATTERN}\\s*`, 's');

/**
 * A review note without the missed-requirement sentence it opens with, when that sentence is one
 * the card states itself (the reason, the experience line, or the concerns list: `knownNotes`).
 * What is left ("Sent for review: the shortfall is narrow.") is returned as it is; a note that was
 * only the sentence becomes ''. A sentence the card does not carry (not in `knownNotes`) is kept
 * whole, so a note is never emptied of a fact.
 */
function withoutRequirementSentence(note, knownNotes) {
    const text = String(note === null || note === undefined ? '' : note);
    const m = text.match(REQUIREMENT_SENTENCE);
    if (!m) return text;
    const sentence = normaliseForComparison(m[0]);
    return asArray(knownNotes).some((n) => normaliseForComparison(n) === sentence) ? text.slice(m[0].length) : text;
}

// `integrityFindings` (integrityScanner findings), `runDriftNote` (the runner's note when this run disagrees with the
// previous one) and `needsReview` (the runner's final routing, which also counts integrity and drift) are what only the
// caller knows: the engine result carries none of them. All three are optional, so a caller that has none builds the
// card it always built.
const buildRecruiterSummary = (result, {
    candidateName, rubricConfig, facts, integrityFindings, runDriftNote, needsReview: routedToReview,
} = {}) => {
    const r = asObject(result);
    const timelineFacts = asObject(facts);
    const name = clean(candidateName || r.candidate_name || 'This candidate', 60);

    // Rule text by id, for labels. A rule the rubric no longer has (or never had)
    // falls back to the criteria the model echoed.
    const labelRules = new Map(
        asArray(asObject(asObject(rubricConfig).rubric_dsl).rules)
            .filter((rule) => rule && rule.rule_id)
            .map((rule) => [String(rule.rule_id), rule])
    );
    // A verdict counts only on a rule that COUNTS (ruleScope.js). A rule the DSL
    // does not have (v1, or one removed since) is still counted; one it
    // has but the recruiter zeroed or disabled is not a strength or a concern.
    const verdictCounts = (ruleId) => {
        const rule = labelRules.get(String(ruleId || '').trim());
        return !rule || ruleIsConsidered(rule);
    };
    // RISK CHECKS ARE NOT REQUIREMENTS. A red-flag rule's own
    // verdict row is ambiguous ("the pattern check failed" reads as "this candidate is clean", and the
    // model answers risk rules inconsistently), so it is never a strength and never a concern: a flag that
    // never fired must not read "Missing: Same scope repeated across all roles". A risk
    // reaches the card only through r.red_flags: fired, quote-verified, with its evidence.
    const riskRuleIds = new Set([
        ...asArray(asObject(asObject(rubricConfig).rubric_dsl).rules)
            .filter((rule) => rule && rule.type === 'red_flag' && rule.rule_id)
            .map((rule) => String(rule.rule_id).trim()),
        ...asArray(asObject(asObject(rubricConfig).scoring_rubric).red_flag_checks)
            .filter((check) => check && check.rule_id)
            .map((check) => String(check.rule_id).trim()),
    ]);
    const isRiskRule = (ruleId) => riskRuleIds.has(String(ruleId || '').trim());
    const labelFor = (ruleId, criteria) => {
        const rule = labelRules.get(String(ruleId || '').trim());
        const own = clean(rule && rule.label, SHORT_LABEL_LIMIT);
        if (own) return own;
        return shortRequirement((rule && (rule.check || rule.description)) || criteria);
    };

    const classification = String(r.classification || '').trim();
    // A person is asked to look when the engine says so, when the integrity scanner found something a person should
    // read (any HIGH or MEDIUM finding: the runner routes on it), or when this run disagreed with the previous one.
    // The card has to agree with the row it sits on, so it counts all three.
    const findings = asArray(integrityFindings).map(asObject);
    const needsReview = Boolean(r.needs_human_review) || routedToReview === true
        || Boolean(String(runDriftNote || '').trim())
        || findings.some((f) => ['high', 'medium'].includes(String(f.severity || '').toLowerCase()));
    // The assessment the engine actually reached, regardless of whether a human
    // still needs to confirm it.
    // The headline (raw score, bar and band label) is read here, ahead of the badge, because the label depends on
    // the score: a Baseline row far below the bar reads "Low match" (headlineScore.js bandLabelOf).
    const metrics = asObject(r.score_metrics);
    const headline = headlineScore({ p0Score: r.p0_score, classification, scoreMetricsJson: metrics });
    const bandWord = headline.bandLabel || 'Not yet assessed';
    const lowMatch = bandWord === BAND_LABELS.Reject;
    // One number, and it is never replaced by a word. The computed score is the number every screen
    // shows, and a band word ("Partial match") is only ever printed beside it, never instead of it.
    const shownScore = headline.p0Score;
    const numberText = shownScore !== null ? `${shownScore}/100` : '';
    const provisionalVerdict = headline.bandLabel && numberText ? `${numberText} · ${bandWord}` : bandWord;
    // The badge a recruiter should read as settled: once flagged for review, the
    // verdict is explicitly not settled, so the label must say so rather than
    // presenting the un-overridden assessment as final.
    //
    // Both, not one: "Needs review" alone would hide the band the assessment reached, so a
    // recruiter could not tell a strong match awaiting a look from a low one. Nothing to
    // add when the row carries no band at all.
    const verdictLabel = needsReview
        ? (headline.bandLabel ? `Needs review · ${provisionalVerdict}` : (numberText ? `Needs review · ${numberText}` : 'Needs review'))
        : provisionalVerdict;
    const confidenceLabel = CONFIDENCE_LABELS[String(r.confidence || '').toLowerCase()] || 'Confidence unknown';

    // Index the model's per-rule verdicts so each hard requirement can be reported.
    const matchesByRule = {};
    for (const match of asArray(r.field_matches)) {
        const m = asObject(match);
        const ruleId = String(m.rule_id || '').trim();
        if (ruleId) matchesByRule[ruleId] = m;
    }

    // What the engine decided for each rule, by rule id: the gated evidence items, which carry
    // `observed` for a computed rule. Read early because the requirement sentences below need it.
    const evidenceByRule = {};
    for (const item of asArray(r.evidence_items)) {
        const e = asObject(item);
        if (e.rule_id) evidenceByRule[e.rule_id] = e;
    }
    const storedVerdictByRule = {};
    for (const entry of asArray(asObject(r.score_metrics).per_rule)) {
        const p = asObject(entry);
        if (p.rule_id) storedVerdictByRule[p.rule_id] = String(p.verdict || '').toLowerCase();
    }
    // The stored per_rule row of each rule, for the years shortfall a stored score carries (`years_gap`).
    const perRuleByRule = {};
    for (const entry of asArray(asObject(r.score_metrics).per_rule)) {
        const p = asObject(entry);
        if (p.rule_id) perRuleByRule[p.rule_id] = p;
    }
    // The verdict the engine stored for a rule, in the order it is most exact: the gated
    // evidence item, then the score's own per-rule record.
    const verdictOfRule = (ruleId) => String(
        asObject(evidenceByRule[ruleId]).verdict || storedVerdictByRule[ruleId] || ''
    ).toLowerCase();

    // The sentence a recruiter reads for one missed hard requirement is the PIPELINE's
    // (requirementNotMetNote): the same words the review note carries, with the observed and
    // required values read structurally off the evidence and the rule's own predicate.
    // Loaded here, not at the top: screeningPipeline requires this file, so a top-level
    // require would see a half-built module when the pipeline is the entry point.
    const requirementNoteFor = (ruleId) => {
        try {
            const { requirementNotMetNote } = require('./screeningPipeline');
            const rulesById = new Map(asArray(asObject(asObject(rubricConfig).rubric_dsl).rules)
                .filter((rule) => rule && rule.rule_id)
                .map((rule) => [rule.rule_id, rule]));
            return requirementNotMetNote(ruleId, { rulesById, rubricConfig, evidenceItems: asArray(r.evidence_items) });
        } catch {
            // This file's contract is that it never throws on a malformed result. The card
            // can still name the miss; it just cannot add the numbers.
            const rule = labelRules.get(String(ruleId || '').trim());
            const label = clean(rule && (rule.label || rule.description), 160).replace(/\.$/, '') || 'a hard requirement for this role';
            return `Requirement not met: ${label}. ${REQUIREMENT_NOT_MET_TAIL}`;
        }
    };

    // Must-haves come from the DSL — what the review screen edits and the scorer
    // reads — not from scoring_rubric, the compiler's input, which still says a
    // check is mandatory after the recruiter made it a scored one. A bare
    // config with no DSL (v1, or a test fixture) falls back to the input.
    const dslRules = asArray(asObject(asObject(rubricConfig).rubric_dsl).rules).map(asObject);
    const hardChecks = dslRules.length > 0
        ? dslRules
            .filter((r) => r.type === 'baseline' && r.hard_filter === true && ruleIsConsidered(r))
            .map((r) => ({ rule_id: r.rule_id, check: r.description || r.check }))
        : asArray(asObject(asObject(rubricConfig).scoring_rubric).baseline_checks)
            .filter((item) => {
                const c = asObject(item);
                if ((c.status || 'active') !== 'active') return false;
                return c.reject_if_missing === undefined ? true : Boolean(c.reject_if_missing);
            });

    // Hard requirements the candidate did not meet, by the engine's own verdict. Each becomes
    // one "Requirement not met: …" sentence; the gate's raw line for the same requirement is
    // dropped from the concerns below so the recruiter reads it once, in words.
    const failedHardRules = dslRules.filter((rule) => rule.rule_id
        && rule.hard_filter === true
        && ruleIsConsidered(rule)
        && (verdictOfRule(rule.rule_id) === 'fail'
            || String(asObject(matchesByRule[rule.rule_id]).match || '').toLowerCase() === 'fail'
            // A years shortfall reads Partly met up to 2 years short and is still a missed requirement.
            || hasYearsShortfall(evidenceByRule[rule.rule_id]) || hasYearsShortfall(matchesByRule[rule.rule_id])
            || hasYearsShortfall(perRuleByRule[rule.rule_id])));
    const requirementEntries = failedHardRules.map((rule) => ({
        ruleId: rule.rule_id,
        note: neutral(requirementNoteFor(rule.rule_id)),
    }));
    const requirementNotes = requirementEntries.map((e) => e.note);

    // The sentence for a missed requirement stands in the reason (when the score was lowered for it), on the experience
    // line (the years rule) and in the concerns list too: the case against a candidate is never
    // incomplete because a sentence was filed under another heading. It is not repeated in the review notes.
    const experienceRule = dslRules.filter(ruleIsConsidered)
        .find((rule) => asObject(rule.predicate).type === 'min_years' && rule.hard_filter === true)
        || dslRules.filter(ruleIsConsidered).find((rule) => asObject(rule.predicate).type === 'min_years');
    const experienceRequired = experienceRule
        ? Number(asObject(experienceRule.predicate).value ?? asObject(experienceRule.predicate).n ?? asObject(experienceRule.predicate).min)
        : NaN;
    const experienceObserved = experienceRule ? finiteOrNull(asObject(evidenceByRule[experienceRule.rule_id]).observed) : null;
    // (A years shortfall that reads Partly met is a miss too.)
    const experienceShort = Boolean(experienceRule
        && (hasYearsShortfall(evidenceByRule[experienceRule.rule_id]) || hasYearsShortfall(perRuleByRule[experienceRule.rule_id])));
    const gateLineStarts = failedHardRules
        .map((rule) => normaliseForComparison(rule.description || rule.check))
        .filter(Boolean);

    const mustHaves = hardChecks.map((item) => {
        const c = asObject(item);
        const match = matchesByRule[String(c.rule_id || '').trim()];
        const verdict = match ? String(match.match || '').trim().toLowerCase() : '';
        // The rule's own label when it has one ("7+ years of experience"); the humanised
        // description only as the fallback. Its description is written for the checker
        // ("total_experience_years >= 7 (from the job's minimum experience field)").
        const ownLabel = clean(asObject(labelRules.get(String(c.rule_id || '').trim())).label, SHORT_LABEL_LIMIT);
        return {
            // Humanised HERE, not in the client. The client cannot do it: point 2
            // of the five-point summary embeds this label inside a sentence built
            // in this file, so it arrives already welded into recruiter-facing
            // prose. The raw text is still available on the evidence trail for
            // anyone who wants to see what was actually asked.
            label: ownLabel || humaniseRequirement(c.check, 220),
            status: (match && STATUS_BY_VERDICT[verdict]) || NOT_ASSESSED,
            quote: match ? clean(match.value_from_resume || match.evidence_quote || '', 160) : '',
            // A computed years shortfall: kept structured so the report names the gap in years without parsing the quote.
            // A rubric whose years gate carries no weight has no per_rule row to hold it, so the card is where it travels.
            ...(match && hasYearsShortfall(match) ? { yearsGap: match.years_gap } : {}),
        };
    });

    const metCount = mustHaves.filter((m) => m.status === 'Met').length;

    // Every rule the number is actually made of, with its own contribution, so a
    // recruiter who sees 58 can find out which rules produced it.
    const ruleText = {};
    for (const item of asArray(asObject(asObject(rubricConfig).rubric_dsl).rules)) {
        const rule = asObject(item);
        if (rule.rule_id) ruleText[rule.rule_id] = rule;
    }

    const contributions = asArray(metrics.per_rule).map((entry) => {
        const p = asObject(entry);
        const rule = asObject(ruleText[p.rule_id]);
        const evidence = asObject(evidenceByRule[p.rule_id]);
        const computed = evidence.evaluator === 'deterministic';
        const weightNotes = ruleWeightNote(rule, (id) => labelFor(id, asObject(ruleText[id]).description || ''));
        const isOptional = Boolean(rule.demoted_as_optional) && String(rule.type || p.rule_type) === 'baseline';
        const optionalBecause = clean(asObject(rule.demoted_as_optional).because, 120);
        const optionalNote = isOptional
            ? `The job description calls this optional${optionalBecause ? ` (“${optionalBecause}”)` : ''}, so it is not counted as a requirement.`
            : '';
        const splitNote = String(p.verdict || '').toLowerCase() === 'partial' && Boolean(p.counted)
            && asArray(evidence.review_reasons).includes(REVIEW_REASON.PASSES_DISAGREED)
            ? 'The scoring passes split on this rule (one met, one partly met, one not met), so the middle reading, partly met, was taken.'
            : '';

        // A QUOTE IS ONLY PRINTED WHEN IT IS SAFE TO STATE.
        //
        // `quote_verified === true` means the words were traced back to the
        // candidate's own document. `false` means the gate looked and did not find
        // them; `null` means nothing was ever checked (a `partial` verdict is never
        // quote-checked at all). Printing either of the latter two beside a
        // requirement presents the model's raw text as evidence a recruiter can act
        // on, which is the one thing this product must never do. The row still
        // appears, and `verification` says plainly why there is nothing to show.
        //
        // A computed row is the exception, and not really an exception: its
        // "quote" is the arithmetic written out, not a claim about what the resume
        // says, so there is nothing to trace and nothing to fake.
        const statable = computed || evidence.quote_verified === true;

        return {
            // Carried so the panel can render ONE requirements block instead of two: an
            // evidence trail keyed by rule would be a second printing of this same join,
            // and a less legible one.
            ruleId: p.rule_id || null,
            // The rule's own short label ("Event-driven architecture with Kafka"), which is what every list below names it by.
            label: labelFor(p.rule_id, rule.description || ''),
            verificationLevel: String(evidence.verification_level || '') || null,
            evaluator: computed ? 'deterministic' : 'model',
            // A years rule shows what it checks, not stored "PARTIAL if 5-7 years" wording.
            requirement: clean(displayDescriptionOf(rule), 160) || 'Requirement',
            // Why this rule's weight is what it is, when the compile post-step moved it or marked it; '' for every other rule.
            weightNote: weightNotes.text,
            // The description calls this rule optional ("X or willingness to learn X", "a plus"): it earns marks but is not one of the
            // requirements, so the card does not count it as one and says why it is not.
            optional: isOptional,
            optionalNote,
            // A three-way split between the scoring passes that scale version 3 resolves to its middle reading: a note on the rule, never
            // a review of its own.
            splitNote,
            // What the marks line adds for this rule: only a LOWERED weight, the optional reading and a resolved split.
            marksNote: [weightNotes.reducedText, optionalNote, splitNote].filter(Boolean).join(' '),
            kind: tierLabelOfRule({ type: p.rule_type || rule.type, hard_filter: rule.hard_filter }),
            status: VERDICT_WORDS[String(p.verdict || '').toLowerCase()] || NOT_ASSESSED,
            weight: Number(p.weight),
            pointsEarned: Number(p.earned || 0),
            counted: Boolean(p.counted),
            quote: statable ? clean(evidence.evidence_quote, 200) : '',
            verification: verificationLabel(evidence),
            computed,
        };
    }).sort((a, b) => b.weight - a.weight);

    const undecided = contributions.filter((c) => !c.counted);
    const undecidedText = undecided.length > 0
        ? `${undecided.length} requirement${undecided.length === 1 ? '' : 's'} could not be judged from this document`
        : '';

    // The employer's own phrase, not a paraphrase of it. Trimmed of the leading
    // "skills:" the marker leaves behind, because the sentence already supplies that
    // framing and "must have: skills: O2C, ERP" reads as a bug.
    // The limit is generous because a requirement cut mid-phrase is not the
    // employer's words, it is a fragment of them.
    // One requirement, whole, and a count for the rest: several joined with "; "
    // make a run that is then cut at the sentence limit and names nothing usable.
    // The full list is on the must-haves line and in the audit.
    const failedStatedPhrases = asArray(metrics.failed_stated_must_haves)
        .map((m) => clean(String(asObject(m).phrase || '').replace(/^skills\s*:\s*/i, '').replace(/[.;\s]+$/, ''), 120))
        .filter(Boolean);
    const statedMustHaveText = failedStatedPhrases.length === 0
        ? ''
        : failedStatedPhrases.length === 1
            ? failedStatedPhrases[0]
            : `${failedStatedPhrases[0]} (and ${failedStatedPhrases.length - 1} more listed requirement${failedStatedPhrases.length - 1 === 1 ? '' : 's'})`;

    // The concern for a requirement the description itself calls mandatory, in the employer's words.
    const statedMustHaveLine = failedStatedPhrases.length === 0
        ? ''
        : `The job description asks for “${failedStatedPhrases[0]}” and the resume does not show it${failedStatedPhrases.length > 1
            ? ` (and ${failedStatedPhrases.length - 1} more listed requirement${failedStatedPhrases.length - 1 === 1 ? '' : 's'})`
            : ''}.`;

    // Why the number is what it is: every rule that earned marks, every mark lost and why, on the 100-point
    // scale, reconciled to the shown number in one line. Built from the stored per-rule marks and the gated evidence, so it
    // cannot disagree with the score. null for a score that stored no per-rule marks (the legacy engine).
    const contributionByRule = Object.fromEntries(contributions.filter((c) => c.ruleId).map((c) => [c.ruleId, c]));
    const explanation = headline.p0Score !== null
        ? buildScoreExplanation({
            metrics,
            shown: headline.p0Score,
            ruleInfo: (ruleId) => {
                const c = asObject(contributionByRule[ruleId]);
                const description = asObject(ruleText[ruleId]).description;
                return {
                    partialClause: clauseOf(description, 'partial'),
                    failClause: clauseOf(description, 'fail'),
                    requirement: c.requirement,
                    label: c.label, kind: c.kind, quote: c.quote, computed: c.computed, verification: c.verification,
                    marksNote: c.marksNote,
                    // The model's own sentence about what the check wanted and what the resume shows instead; a replay
                    // of a stored score has none, and the line then says what follows from the verdict.
                    note: prose(asObject(matchesByRule[ruleId]).note, 220),
                    reasonCodes: asObject(evidenceByRule[ruleId]).review_reasons,
                };
            },
            redFlags: asArray(r.red_flags).filter((f) => f && typeof f === 'object').map((f) => ({
                note: prose(f.note, 200), quote: clean(f.evidence_quote, 200), penalty: f.score_penalty,
            })),
        })
        : null;

    // Positives are quotes from the resume, not restated scores — a recruiter can act
    // on "owned the payments service", not on "87%".
    const whyStrong = [];
    const whyStrongQuotesSeen = [];

    // Verified strengths lead, because they are the only positives written FOR a
    // person to read: "led the migration off the legacy ledger" rather than a rule
    // label followed by a raw quote. They arrive already quote-verified by the
    // pipeline — an unevidenced one never reaches here.
    for (const strength of asArray(r.strengths)) {
        const s = asObject(strength);
        const claim = prose(s.claim, 150);
        if (!claim) continue;
        const quote = clean(s.evidence_quote || s.value_from_resume || '', 150);
        if (quote && isRepeatedEvidence(quote, whyStrongQuotesSeen)) continue;
        const bullet = quote ? `${claim} — “${quote}”` : claim;
        if (whyStrong.includes(bullet)) continue;
        whyStrong.push(bullet);
        if (quote) whyStrongQuotesSeen.push(normaliseForComparison(quote));
        if (whyStrong.length >= MAX_STRENGTHS) break;
    }

    if (explanation) {
        // Every rule that earned marks, most marks first, each with its verbatim verified quote. A strength the model wrote
        // about the same passage is not said twice.
        for (const h of explanation.higher) {
            if (whyStrong.length >= MAX_PROS) break;
            if (h.quote && !h.computed && isRepeatedEvidence(h.quote, whyStrongQuotesSeen)) continue;
            whyStrong.push(h.text);
            if (h.quote && !h.computed) whyStrongQuotesSeen.push(normaliseForComparison(h.quote));
        }
    } else {
        for (const match of asArray(r.field_matches)) {
            const m = asObject(match);
            const verdict = String(m.match || '').trim().toLowerCase();
            if (verdict !== 'pass') continue;
            if (!verdictCounts(m.rule_id) || isRiskRule(m.rule_id)) continue;
            const quote = clean(m.value_from_resume || m.evidence_quote || '', 150);
            if (!quote) continue;
            if (isRepeatedEvidence(quote, whyStrongQuotesSeen)) continue;
            // criteria_checked is the RULE, written for the scoring model — it opens
            // "work_experience describes …" and carries PASSES/FAILS clauses. As a
            // label it is the first clause only, then the candidate's own words.
            const label = labelFor(m.rule_id, m.criteria_checked);
            const bullet = label ? `${label} — “${quote}”` : `“${quote}”`;
            if (whyStrong.includes(bullet)) continue;
            whyStrong.push(bullet);
            whyStrongQuotesSeen.push(normaliseForComparison(quote));
            if (whyStrong.length >= MAX_BULLETS) break;
        }
    }

    // The case against comes from the rules that lost marks, so a candidate who failed a stated must-have never reads
    // "No concerns recorded".
    const whyCautious = [];
    const whyCautiousQuotesSeen = [];
    const pushConcern = (bullet) => {
        if (bullet && !whyCautious.includes(bullet)) {
            whyCautious.push(bullet);
            whyCautiousQuotesSeen.push(normaliseForComparison(bullet));
        }
    };
    // The requirement(s) the score was lowered for lead the concerns, in the pipeline's words.
    for (const note of requirementNotes) pushConcern(note);
    if (explanation) {
        // A requirement the description itself calls mandatory, with the employer's own phrase.
        if (statedMustHaveLine) pushConcern(statedMustHaveLine);
        for (const l of explanation.lower) pushConcern(l.text);
    } else {
        for (const failure of asArray(r.baseline_failures)) {
            // The gate's own line for a requirement already stated above is the same fact in
            // the checker's vocabulary; skip it.
            const rawLine = normaliseForComparison(String(failure || '').replace(RULE_ID_PREFIX, ''));
            if (gateLineStarts.some((start) => rawLine.startsWith(start))) continue;
            pushConcern(humaniseGateNote(failure));
        }
        for (const match of asArray(r.field_matches)) {
            if (whyCautious.length >= MAX_BULLETS) break;
            const m = asObject(match);
            const verdict = String(m.match || '').trim().toLowerCase();
            if (verdict !== 'fail' && verdict !== 'partial') continue;
            if (!verdictCounts(m.rule_id) || isRiskRule(m.rule_id)) continue;
            const quote = clean(m.value_from_resume || m.evidence_quote || '', 130);
            if (quote && isRepeatedEvidence(quote, whyCautiousQuotesSeen)) continue;
            // What is missing, then why. The model's `note` is written for exactly
            // this line (candidateScore prompt: "one plain sentence naming what the
            // check wanted and what the resume shows instead"); the closest quote is
            // the fallback, and "not found" the honest last resort.
            const label = labelFor(m.rule_id, m.criteria_checked);
            const note = prose(m.note, 180);
            const why = note
                ? ensureSentence(note)
                : (quote ? `Closest: “${quote}”` : 'Not found in the resume.');
            pushConcern(`${verdict === 'partial' ? 'Partly met' : 'Missing'}: ${ensureSentence(label)} ${why}`.trim());
        }
    }
    // r.red_flags — the GATED array — not r.red_flags_found, which is the model's
    // raw claim.
    //
    // verifiedRedFlags is what survives classifyQuote; a flag whose quote could not be
    // traced to the resume is counted into red_flags_dropped and deliberately withheld.
    // Reading the raw claim here would re-admit exactly those and print an unevidenced
    // assertion about a person as a finding. red_flags_found is also an array of objects
    // ({rule_id, value_from_resume, note}), which String() would render as
    // "[object Object]".
    //
    // Every other consumer of red flags in this file (the cap-reason sentence, the
    // risk-note list, the redFlags block) reads the gated array too.
    for (const flag of asArray(r.red_flags)) {
        const f = asObject(flag);
        // The note is the human sentence; the quote is the evidence behind it. Fall
        // back to the quote when a flag arrived with no note, and tolerate a plain
        // string in case a provider ever returns the looser shape.
        const bullet = typeof flag === 'string'
            ? prose(flag, 150)
            : (prose(f.note, 150) || clean(f.evidence_quote, 150));
        pushConcern(bullet);
    }

    // Everything a human must personally resolve, in one place. The gate's own notes first, then every reason
    // the engine has for asking (integrity findings, the run-drift note, a missed stated requirement, each review
    // reason that forced the routing): a row sent for review always says why.
    const gateNotes = [];
    for (const note of [...asArray(r.baseline_review_notes), ...asArray(r.evidence_warnings)]) {
        // The pipeline writes a missed requirement into the review notes as its own sentence, then
        // "Sent for review: <why a person is asked>" when the miss was uncertain. The sentence is on
        // the card already (reason / experience line); what only this note says is why it was queued.
        const bullet = humaniseGateNote(withoutRequirementSentence(note, requirementNotes));
        if (bullet && !gateNotes.includes(bullet)) gateNotes.push(bullet);
    }
    if (r.lens_degraded) {
        gateNotes.push('Automated reading of this resume was incomplete — assessed on verifiable fields only.');
    }
    const reviewList = reviewReasonSentences({
        needsReview,
        integrityFindings: findings,
        reviewReasons: r.review_reasons,
        runDriftNote,
        failedStatedPhrases,
        existing: gateNotes,
    });
    const reviewNeeded = reviewList.sentences;
    const verificationNotes = reviewList.verificationNotes;
    // The verification note is a concern as well, in the same words: the recruiter sees the claimed and the dated figures beside
    // the score, which stays the evidence-based one.
    for (const note of verificationNotes) pushConcern(note);

    // A FACT ABOUT THE RUBRIC IS NOT A FACT ABOUT THE PERSON.
    //
    // "No hard requirements defined for this role" describes how the job was
    // configured and is identical on every card, so it is not appended to a
    // candidate's headline: it tells a recruiter nothing they can use while
    // reading a person. The rubric page states it once, where it can be acted on.
    const hasMustHaves = mustHaves.length > 0;
    const mustHaveClause = hasMustHaves
        ? `${metCount} of ${mustHaves.length} ${hardRequirementsInSentence} met`
        : '';
    /** Appends the clause only when there is one, with its own separator. */
    const withMustHaves = (lead) => (mustHaveClause ? `${lead} — ${mustHaveClause}` : lead);

    // ── The headline block: score, verdict, coverage, and WHY ────────────────
    // One headline number: the raw score headlineScore() defines (read above), on the same
    // scale as the threshold it is judged against. `overall_score` is the banded 30-100
    // number the list sorts by; it stays the fallback only for a row that has no raw score.
    const overall = Number.isFinite(Number(r.overall_score)) ? Number(r.overall_score) : null;
    const score = headline.p0Score !== null ? headline.p0Score : overall;
    const coverage = Number.isFinite(Number(metrics.coverage)) ? Number(metrics.coverage) : null;
    const coveragePct = coverage === null ? null : Math.round(coverage * 100);

    const firstFailure = asArray(r.baseline_failures)
        .map((f) => humaniseGateNote(f))
        .find(Boolean);

    const flagText = asArray(r.red_flags)
        .map((f) => prose(asObject(f).note, 120))
        .filter(Boolean)[0] || '';

    // "N% of the role's must-have weight met": worded so it does not read as a
    // second score beside the headline. Left out when N rounds to 0, and never printed beside a Low match, where two
    // different percentages beside one score only confuse the reader.
    const mustHaveCredit = Number(metrics.must_have_credit);
    const mustHavePct = Number.isFinite(mustHaveCredit) ? Math.round(mustHaveCredit * 100) : null;
    const mustHaveText = lowMatch
        ? ''
        : mustHavePct === null
            ? mustHaveClause
            : mustHavePct > 0 ? `${mustHavePct}% of the role's must-have weight met` : '';

    // cleared_every_gate is the stored reason for a candidate whose number cleared the bar; when that candidate also missed a
    // requirement the description lists (on scale version 3 it costs its own marks, no band cap), the sentence that is true is
    // the miss, not "no hard requirement missed".
    const storedCapReason = String(metrics.cap_reason || '');
    const capReason = storedCapReason === 'cleared_every_gate' && failedStatedPhrases.length > 0
        ? 'cleared_gates_stated_missing'
        : storedCapReason;
    const reasonBuilder = REASON_SENTENCE[capReason];
    const countPool = requirementPoolOf(contributions);
    const countedStatus = (status) => countPool.rules.filter((c) => c.counted && c.status === status).length;
    const everyScoredRuleMet = contributions.every((c) => !c.counted || c.status === VERDICT_WORDS.pass);
    // The review lead, named once: on a stated miss the reason's own first sentence IS the miss, so the review sentence that
    // repeats it ("The job description lists a requirement this resume does not show: ...") is not read out a second time. The
    // review list still carries it whole; the lead says only what is left to do, or names the next reason.
    const normText = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const namesStatedMiss = (sentence) => capReason === 'cleared_gates_stated_missing'
        && (failedStatedPhrases.some((p) => normText(sentence).includes(normText(p)))
            || /^the job description lists a requirement this resume does not show/i.test(sentence));
    const leadCandidates = reviewNeeded.filter((sentence) => !namesStatedMiss(sentence));
    const reviewLead = reviewNeeded.length === 0
        ? ''
        : leadCandidates.length === 0
            ? ' only the marks of the requirement named above were withheld; please check it.'
            : ` ${leadCandidates[0]}${leadCandidates.length > 1 ? ` (and ${leadCandidates.length - 1} more reason${leadCandidates.length === 2 ? '' : 's'} under Needs review)` : ''}`;
    // A missed requirement's sentence carries its numbers and the pre-requirement score, so it is allowed more room than the other
    // reasons: cut mid-number it would say nothing. A review lead that is a "Needs verification" sentence (claimed vs dated years, or
    // two roles and their overlap) is as long as a stated miss, so it gets the same room.
    const leadIsVerification = /^\s*Needs verification:/i.test(reviewLead);
    const reasonLimit = capReason === 'hard_requirement_failed' || capReason === 'cleared_gates_stated_missing' || leadIsVerification ? 360 : 220;
    // The number leads the reason: "56/100. Below the strong-match bar of 72 - ...".
    const reasonLead = numberText ? `${numberText}. ` : '';
    const reason = reasonBuilder
        ? clean(reasonLead + reasonBuilder({
            score,
            threshold: headline.p0Threshold,
            coveragePct,
            undecidedText,
            failure: firstFailure,
            requirementNotes,
            realised: finiteOrNull(metrics.realized_score),
            flagText,
            mustHaveText,
            lowMatch,
            legacyReject: classification === 'Reject',
            statedMustHaveText,
            partlyMet: countedStatus(VERDICT_WORDS.partial),
            notMet: countedStatus(VERDICT_WORDS.fail),
            noun: countPool.noun,
            everyScoredRuleMet,
        }), reasonLimit + reasonLead.length)
        : clean(`${withMustHaves(verdictLabel)}.`, 220);

    // A pending human decision is itself the most important thing on the card, so it
    // leads — but it never replaces the reason, which is what the human needs. It says WHY a person is asked
    // (the first reason in words, the rest counted): a bare "Needs your review" tells nobody what to look at.
    const headlineReason = needsReview
        ? clean(`${reason} Needs your review:${reviewLead || ' a person should confirm this score.'}`, reasonLimit + 260)
        : reason;

    // The gap between the model's own number and the one computed from its verdicts.
    // Large drift is the clearest available signal that a run was unstable.
    // ── The 5-point summary ──────────────────────────────────────────────────
    //
    // Every point states requirement -> candidate's value -> judgement, so a
    // recruiter gets the reason a score is what it is without opening the
    // evidence panel. Deterministic, built from the same gated result and the
    // same evidenceByRule/ruleText maps as `contributions` above — zero added
    // cost, and it cannot contradict the evidence because it is made of it.
    // Only rules that COUNT (ruleScope.js): a check the recruiter zeroed or
    // disabled is not a check the candidate was screened on, so it is not one
    // the summary reports as met or missed.
    const allRules = asArray(asObject(asObject(rubricConfig).rubric_dsl).rules).map(asObject)
        .filter(ruleIsConsidered);

    // Point 3: experience, required vs actual. min_years is the only predicate
    // that names a plain number a recruiter can compare at a glance; a range or
    // compound predicate is left to the requirement list rather than forced into
    // one line.
    //
    // It reads the RESULT of the rule:
    //   - a hard requirement that was not met says so in the pipeline's own sentence,
    //     observed vs required, followed by where the years came from;
    //   - a years check that is only weighed says it lowers the score and nothing more;
    //   - the years are the ones counted from role dates, and a figure the resume merely
    //     states is named as its claim when it is more than a year away
    //     (docs/ATS_SCORING_STRATEGY.md). Older stored rows carry no source and no
    //     stated figure, and the line then names neither.
    // (`experienceRule`, its figures and whether the line names the miss are decided above, where the
    // concerns list needs them too.)
    let experiencePoint;
    if (experienceRule) {
        const p = asObject(experienceRule.predicate);
        const required = experienceRequired;
        const observed = experienceObserved;
        const plural = (n) => (n === 1 ? 'year' : 'years');
        const countsYears = String(p.field || 'total_experience_years') === 'total_experience_years';
        const source = String(timelineFacts.total_experience_source || '');
        const stated = finiteOrNull(timelineFacts.stated_experience_years);
        // Compared at one decimal, the precision both figures are printed at.
        const statedIsFar = countsYears && source !== 'stated' && stated !== null && observed !== null
            && Math.round(Math.abs(stated - observed) * 10) / 10 > 1;
        const statedClause = statedIsFar ? ` (resume states ${fmtYears(stated)})` : '';
        const provenance = !countsYears ? ''
            : source === 'role_dates' ? ' from role dates'
                : source === 'stated' ? ' as stated in the resume (no role dates)'
                    : '';
        const gated = experienceRule.hard_filter === true;
        const verdict = String(asObject(evidenceByRule[experienceRule.rule_id]).verdict || '').toLowerCase();
        if (!Number.isFinite(required)) {
            experiencePoint = null;
        } else if (observed === null) {
            experiencePoint = `Experience: this role asks for at least ${fmtYears(required)} ${plural(required)} `
                + `— could not be established from this resume.`;
        } else {
            const decided = ['pass', 'partial', 'fail'].includes(verdict)
                ? verdict
                : (observed >= required ? 'pass' : 'fail');
            // The dated total counts internship time; say how much of it, so
            // "5 years" never reads as 5 years of employment.
            const internshipMonths = finiteOrNull(timelineFacts.internship_months);
            const internshipClause = countsYears && source === 'role_dates' && internshipMonths !== null && internshipMonths > 0
                ? ` (includes ${internshipMonths} month${internshipMonths === 1 ? '' : 's'} of internship)`
                : '';
            const measured = `${fmtYears(observed)} ${plural(observed)}${provenance}${internshipClause}${provenance ? statedClause : ''}`;
            if (decided === 'pass') {
                // "— met", the state word the PDF prints for the same rule.
                experiencePoint = `Experience: ${measured} against ${fmtYears(required)} required — ${VERDICT_STATE_LABELS.met.toLowerCase()}.`;
            } else if (gated && (decided === 'fail' || experienceShort)) {
                const counted = source === 'role_dates'
                    ? ` Years counted from role dates${statedClause}.`
                    : (source === 'stated' && countsYears ? ' Years as stated in the resume (no role dates).' : '');
                experiencePoint = `Experience: ${neutral(requirementNoteFor(experienceRule.rule_id))}${counted}`;
            } else {
                const shortBy = Math.round((required - observed) * 10) / 10;
                // Partly met up to 2 years short, Not met beyond: the word is the rule's own verdict.
                experiencePoint = `Experience: ${measured} against ${fmtYears(required)} required `
                    + `— ${decided === 'partial' ? VERDICT_STATE_LABELS.partial.toLowerCase() : VERDICT_STATE_LABELS.not_met.toLowerCase()}, short by ${fmtYears(shortBy)}; this check costs its own points and nothing more.`;
            }
        }
    } else {
        experiencePoint = null;
    }

    // Point 4: skills. Rules are matched by field target rather than assumed to
    // exist: a rubric that never wrote a rule targeting the skills section, on a role
    // whose must-have is a named skill, should SAY SO, not silently omit the
    // point or pretend work-history rules cover it.
    //
    // A RED-FLAG rule that reads the skills section ("stack listed but never used in a
    // role") is not a skill check: a risk rule that did NOT fire has verdict fail, so a
    // clean candidate would read "Not evidenced: Stack listed but never used in a role".
    // Risk signals are reported as risks (line 5), never as skills. The line counts every
    // scored check in its own bucket: Met / Partly met /
    // Not met, with a fourth only when a check could not be judged.
    const skillsRules = allRules.filter((rule) => {
        if (rule.type === 'red_flag') return false;
        const targets = Array.isArray(rule.field_targets)
            ? rule.field_targets
            : [rule.field_target].filter(Boolean);
        return targets.includes('skills');
    });
    let skillsPoint;
    if (skillsRules.length > 0) {
        const buckets = { pass: [], partial: [], fail: [], unchecked: [] };
        for (const rule of skillsRules) {
            const verdict = verdictOfRule(rule.rule_id);
            // humaniseRequirement, NOT the raw description. The description is
            // written for the scoring model: it opens with the resume field it
            // interrogates ("work_experience describes …") and carries a FAILS-if
            // clause. Cut at 60 characters it would name nothing.
            const label = labelFor(rule.rule_id, rule.description || rule.check || '');
            (buckets[verdict] || buckets.unchecked).push(label);
        }
        const counts = [
            `${buckets.pass.length} met`,
            `${buckets.partial.length} partly met`,
            `${buckets.fail.length} not met`,
        ];
        if (buckets.unchecked.length > 0) counts.push(`${buckets.unchecked.length} ${NOT_ASSESSED.toLowerCase()}`);
        // Three names at most, and the rest COUNTED: "4 not met" beside three names would read as if the fourth
        // did not exist.
        const namedList = (labels) => `${labels.slice(0, 3).join('; ')}${labels.length > 3 ? `; and ${labels.length - 3} more` : ''}`;
        const named = [
            buckets.partial.length > 0 ? ` Partly met: ${namedList(buckets.partial)}.` : '',
            buckets.fail.length > 0 ? ` Not met: ${namedList(buckets.fail)}.` : '',
        ].join('');
        // "Skill checks", NOT "Skills". The applicants table shows a KEY SKILLS
        // column counting the job's named skills against the resume: a different
        // question with a different answer, so the two need different names. This
        // counts rubric CHECKS that read the skills section.
        skillsPoint = `Skill checks: ${counts.join(', ')}.${named}`;
    } else {
        // Terse on purpose: this fires on most rubrics, and all it has to say is
        // "read from work history, not a skills list".
        skillsPoint = 'Skill checks: read from work history, no dedicated skills-list rule.';
    }

    // Point 5: edge cases and risk flags, or an explicit, honest "nothing". An
    // edge case here never changed the score (see resumeQuality.js, timeline.js,
    // hardFilterGate.js) — this is purely naming it, which is the whole point:
    // uncertainty about the READ must be visible, not absorbed into a number.
    const edgeCaseNotes = [];
    const quality = asObject(r.resume_quality);
    if (quality.documentTooThin) {
        edgeCaseNotes.push(`Thin resume — only ${quality.wordCount} words could be read; scored on what is there.`);
    }
    const hardFilterCoverage = asObject(r.hard_filter_coverage);
    if (hardFilterCoverage.structurally_unprovable) {
        edgeCaseNotes.push('At least one essential requirement rests on data the parser could not establish.');
    }
    // A risk note is the one bullet a recruiter MUST read in full: it is the reason
    // the candidate is being held. A flag that ends mid-word tells the reader that
    // something is wrong and not what, so the limit is generous.
    // Model prose: a total-experience figure the role dates contradict is shown as the resume's claim
    // ("Resume states 4 years ..."), never as fact beside the computed total (yearsClaimGuard.js).
    const riskNotes = asArray(r.red_flags)
        .map((f) => guardYearsClaim(prose(asObject(f).note, 600), yearsFactsOf(timelineFacts)))
        .filter(Boolean);
    // What the deterministic read found and the card shows right above this
    // line: a date inconsistency (resumeQuality.js) or a gap (timeline.js).
    // Neither moves the score; both are named here so this line never says "the
    // resume read cleanly" beside a risk card that lists them.
    const dateNotes = asArray(quality.ambiguities).map((a) => clean(a, 200)).filter(Boolean);
    // A gap is printed only when a month the resume states backs BOTH ends: timeline.js flags each
    // entry `month_precise`, and a year-only end is left out here (the ambiguity stays in the timeline JSON). An
    // education-to-education gap is never printed: education dates carry a year only, so its month count is the
    // mid-year convention talking (2019 and 2020 become a "12-month gap"), and a study break is not the career
    // signal this line is for. Older stored facts carry no `month_precise` flag and are printed.
    const gapNotes = [
        ...asArray(timelineFacts.career_gaps_months).map((g) => {
            const o = asObject(g);
            if (o.month_precise === false) return '';
            return o.gap_months ? `${o.gap_months}-month gap between ${clean(o.after_role || 'a role', 60)} and ${clean(o.before_role || 'the next role', 60)}.` : '';
        }),
    ].filter(Boolean);
    // The scanner's LOW findings (a resume that claims fewer years than its dates show) are worth knowing and nothing more;
    // the HIGH and MEDIUM ones are review reasons and are listed under Needs review, said once.
    const minorFindings = minorFindingSentences(findings);
    // Risk signals the score already carries (a scored rule on the same skill was marked down): said once, as notes that cost
    // nothing. They are never in the marks list or the concerns, which are the places marks are lost.
    const freeNotes = asArray(r.red_flag_notes && r.red_flag_notes.length ? r.red_flag_notes : metrics.red_flag_notes)
        .map(asObject)
        .map((f) => {
            const note = guardYearsClaim(prose(f.note, 300), yearsFactsOf(timelineFacts));
            if (!note) return null;
            const quote = clean(f.evidence_quote, 160);
            return {
                note,
                quote,
                verification: verificationLabel(f),
                text: `${FREE_NOTE_LEAD} ${ensureSentence(note)}${quote ? ` “${quote}”` : ''}`,
            };
        })
        .filter(Boolean);
    const allNotes = [...edgeCaseNotes, ...riskNotes, ...freeNotes.map((n) => n.text), ...minorFindings, ...dateNotes, ...gapNotes];
    // "Nothing flagged" is said only when there is truly nothing: no finding of any severity, no risk flag, no review
    // reason, no missed requirement, no date or gap note. A finding that is not a note is pointed at, never hidden.
    const edgeCasePoint = allNotes.length > 0
        ? `Worth knowing: ${allNotes.join(' ')}`
        : reviewNeeded.length > 0
            ? 'Flagged for review: the reasons are listed under Needs review.'
            : (requirementNotes.length > 0 || failedStatedPhrases.length > 0)
                ? 'Worth knowing: a requirement for this role was not met, as stated above.'
                : 'Nothing flagged — no risk signal matched, the dates are consistent, and every claim above traces to a quote or a date calculation.';

    // Point 2 (must-haves), point 1 (verdict) reuse what is already computed
    // above — headlineReason and mustHaveClause — rather than restating them.
    const firstMissedMustHave = mustHaves.find((m) => m.status !== 'Met');
    // The label is a sentence and ends in a full stop; quoting it inside another
    // sentence would otherwise render `on fixes.".`
    const missedLabel = firstMissedMustHave ? firstMissedMustHave.label.replace(/\.\s*$/, '') : '';
    const mustHavePoint = hasMustHaves
        ? clean(
            `${HARD_REQUIREMENTS}: ${metCount} of ${mustHaves.length} met.`
                + (missedLabel ? ` The one not met is ${missedLabel}.` : ''),
            400
        )
        // One clause, not a paragraph: this fires on most rubrics, and the full
        // explanation belongs on the rubric screen, not on every candidate card.
        // It does not say "nothing here can rule a candidate out": nothing on ANY
        // role rules a candidate out, so the clause would imply the opposite.
        : `No ${HARD_REQUIREMENT.toLowerCase()} set for this role — every criterion is scored.`;

    const keyPoints = [
        clean(headlineReason, 600),
        mustHavePoint,
        // Terse for the same reason as mustHavePoint above — this is the common
        // case, not a finding, so it reads as one clause instead of a sentence
        // re-explaining what "no years check" means.
        experiencePoint || 'Experience: no years-based check on this role — tenure weighed in context.',
        skillsPoint,
        edgeCasePoint,
    ].filter(Boolean);

    // The one decisive fact a card with no rule marks falls back to: the lead verified strength, else the missed
    // requirement, else the top risk. All three are quote-gated upstream, so this states nothing the evidence does not.
    const reasonBecause = (colon) => {
        const leadStrength = prose(asObject(asArray(r.strengths)[0]).claim, 130);
        const missedMustHave = firstMissedMustHave
            ? clean(firstMissedMustHave.label.replace(/\.\s*$/, ''), 130)
            : '';
        const leadRisk = prose(asObject(asArray(r.red_flags)[0]).note, 130);
        const because = leadStrength || missedMustHave || leadRisk;
        return because ? (colon ? `: ${because}` : because) : '';
    };

    const drift = asObject(r.score_drift);
    const modelVsComputed = drift.overallDelta === null || drift.overallDelta === undefined
        ? null
        : {
            computed: score,
            modelClaimed: asObject(r.model_reported).overallScore ?? null,
            difference: Number(drift.overallDelta),
            classificationChanged: Boolean(drift.classificationChanged),
        };

    return {
        // Which generation of this file wrote the card (see SUMMARY_VERSION): the candidate
        // report reads it to decide whether the stored sentences can be printed as they are.
        summaryVersion: SUMMARY_VERSION,

        // ── Lead with these four. Everything else is detail. ──────────────────
        score,
        verdictLabel,
        coveragePercent: coveragePct,
        reason: headlineReason,

        // The 5-point summary: requirement -> value -> judgement, in the order a
        // recruiter reads a card — verdict, must-haves, experience, skills, then
        // whatever needs their own eyes. See its construction above for why each
        // point says what it says.
        keyPoints,

        // "<name>: 56/100, partial match." - the number first, a band word only beside it.
        headline: (() => {
            const fact = numberText
                ? (headline.bandLabel ? `${numberText}, ${bandWord.toLowerCase()}` : numberText)
                : (headline.bandLabel ? bandWord.toLowerCase() : '');
            return needsReview
                ? `${withMustHaves(`${name} needs your review${fact ? ` (${fact})` : ''}`)}.`
                : `${withMustHaves(`${name}: ${fact || verdictLabel.toLowerCase()}`)}.`;
        })(),
        provisionalVerdict,
        confidenceLabel,
        // One line that says something about this person, leading with the number.
        //
        // A verdict with no reason attached ("Needs review") cannot rank anyone: it reads the same on a score of 32
        // and one of 87. So the line is the computed number and the deterministic reason for it: "78/100: meets 5 of 6
        // requirements; missing Go". The count and the names come from the stored verdicts of the scored rules, so
        // it cannot say anything the evidence does not. A card with no rule marks (a legacy score) falls back to the
        // lead verified strength, the missed requirement or the top risk, all quote-gated upstream.
        oneLine: (() => {
            const { essentials, rules } = countPool;
            const short = (c) => clean(String(c.label || c.requirement).replace(/\.\s*$/, ''), 60);
            const decidedAs = (status) => rules.filter((c) => c.counted && c.status === status);
            let read = '';
            if (rules.length > 0) {
                const met = decidedAs(VERDICT_WORDS.pass).length;
                const partly = decidedAs(VERDICT_WORDS.partial);
                const missing = decidedAs(VERDICT_WORDS.fail);
                const undecidedHere = rules.filter((c) => !c.counted).length;
                const noun = essentials ? 'requirement' : 'core signal';
                read = `${essentials ? 'meets' : 'strong on'} ${met} of ${rules.length} ${noun}${rules.length === 1 ? '' : 's'}`;
                if (partly.length > 0) read += `, ${partly.length} partly`;
                if (missing.length > 0) {
                    read += `; missing ${missing.slice(0, 2).map(short).join(' and ')}${missing.length > 2 ? ` and ${missing.length - 2} more` : ''}`;
                } else if (partly.length > 0) read += `; partly shows ${short(partly[0])}`;
                else if (undecidedHere > 0) read += `; ${undecidedHere} not decided`;
            }
            if (numberText) {
                const lead = `${numberText}${needsReview ? ' (needs review)' : ''}`;
                return clean(read ? `${lead}: ${read}` : `${lead}${reasonBecause(true)}`, ONE_LINE_LIMIT);
            }
            const verdict = withMustHaves(verdictLabel);
            const because = reasonBecause(false);
            return clean(because ? `${verdict} — ${because}` : verdict, ONE_LINE_LIMIT);
        })(),

        whyStrong,
        whyCautious,
        mustHaves,
        reviewNeeded,
        // Why the number is what it is, in marks: every rule that earned marks with its quote, every mark lost with what
        // was missing and the closest evidence, and the one line that reconciles them to the shown score.
        // null for a score that stored no per-rule marks.
        scoreExplanation: explanation,
        scoreLine: explanation ? explanation.line : '',
        // A resume whose own claim and dates disagree is shown as "Needs verification", quoting the
        // evidence. The number stays evidence-based; nothing is rejected and no status changes.
        verificationNotes,
        // Risk signals the score already carries, as free notes: each says no marks were taken, with its quote. Never part of
        // scoreExplanation, whose penalties are only the flags that cost marks.
        redFlagNotes: freeNotes,
        // The sentence for each missed hard requirement, whole (observed vs required), so the list tooltip and the
        // review queue can read it from here.
        requirementNotes,

        // ── What the number is made of ───────────────────────────────────────
        contributions,
        undecided: undecided.map((c) => c.requirement),
        scoreBasis: {
            realized: metrics.realized_score ?? null,
            evaluated: metrics.evaluated_score ?? null,
            redFlagPenalty: metrics.red_flag_penalty ?? 0,
            evaluatedWeight: metrics.evaluated_weight ?? null,
            totalWeight: metrics.total_weight ?? null,
        },
        modelVsComputed,

        // ── Risks, as their own section, each with the quote behind it ───────
        redFlags: asArray(r.red_flags).map((flag) => {
            const f = asObject(flag);
            return {
                note: prose(f.note, 200),
                quote: clean(f.evidence_quote, 200),
                verification: verificationLabel(f),
            };
        }),

        // ── Audit material: kept, but out of the way ─────────────────────────
        //
        // Unverified strengths and unverified flags are dropped before they reach a
        // recruiter — an unevidenced claim about a named person must never be read
        // as a finding. They are still counted here, because "the engine asserted
        // three things it could not evidence" is a real fact about the run, and
        // silently discarding it hides a degraded result rather than reporting one.
        dropped: {
            strengths: Number(r.strengths_dropped || 0),
            redFlags: Number(r.red_flags_dropped || 0),
            evidenceCards: Number(r.evidence_cards_dropped || 0),
        },
    };
};


module.exports = {
    buildRecruiterSummary,
    SUMMARY_VERSION,
    shortRequirement,
    VERIFICATION_LABELS,
    VERDICT_WORDS,
};
