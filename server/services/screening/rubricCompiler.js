const crypto = require('crypto');
const { validatePredicate, isMetaPredicate } = require('./predicates');
const { applyRuleLint, proseYears, skillsListWarning } = require('./rubricRuleLint');
const { isInterviewProbe, isScoredRule } = require('./ruleScope');
const { SCORE_SCALE_VERSION } = require('./scoreModel');
const { buildFinalEvaluationPrompt } = require('./finalEvaluationPrompt');
const { jdCoverage, coverageMessages, parseRequiredSkills, COVERAGE_TAG } = require('./jdCoverage');

/**
 * Rubric compiler.
 *
 * Turns a model-authored rubric into one with stable, addressable rule IDs. Stable
 * IDs are what make evidence auditable: a verdict references a rule_id, so a score
 * can be replayed against the exact rule that produced it.
 */

const ACTIVE = 'active';
const DISABLED = 'disabled';

// Where the claim (the thing the scorer must evidence) ends and the edge-case
// guidance begins. The build prompt (rubricBuild.js) asks every scored rule for
// three anchors in order — "PASSES if: … PARTIAL if: … FAILS if: …" — so the
// claim ends at the FIRST of PARTIAL or FAILS. Splitting on FAILS alone would
// fold the PARTIAL clause into the claim, which makes a compliant rule read as
// two requirements and pushes it past LONG_RULE_CHARS. Shared with
// rubricConsensus.js's claimOf so the two never drift apart on this boundary.
const CLAIM_END_RE = /(?:PARTIAL|FAILS)\s+if\s*:/i;

/**
 * DSL version.
 *
 * v2 has three things v1 could not express, and every one of them changes how a
 * candidate is scored, so the version moves with them:
 *
 *   evaluator + predicate  — a rule may be arithmetic instead of prose (predicates.js)
 *   weighted must-haves    — non-knockout baseline rules carry weight and graded credit
 *   scoring_config         — the P0 threshold and coverage floor are per-rubric,
 *                            frozen with the rubric instead of global constants
 *
 * A frozen v1 rubric must keep scoring exactly as it did. That guarantee is
 * structural: a frozen rubric's stored config is never recompiled, it carries no
 * `scoring_config` and no rule carries a `predicate`, and every v2 code path below
 * is gated on those being present. See scoreModel.js's `scoringConfigOf`, which
 * returns the v1 constants when the block is absent.
 */
const DSL_VERSION = 'rubric-dsl-v2';

const EVALUATOR = Object.freeze({ DETERMINISTIC: 'deterministic', LLM: 'llm' });

// A validation error a human must resolve before this rubric may judge anyone.
// Advisory warnings still read as plain strings; these carry a prefix so the freeze
// gate can tell the two apart without re-deriving the analysis.
const BLOCKING = 'BLOCKING: ';
const isBlocking = (error) => String(error || '').startsWith(BLOCKING);
const blockingErrors = (errors) => (Array.isArray(errors) ? errors : []).filter(isBlocking);
// A gap between the job description and the rubric (jdCoverage.js), told apart from
// the defects above so the freeze gate can offer a named person the choice to accept
// it: a rule that cannot be evaluated cannot be accepted, a requirement nobody checks can.
const isCoverageError = (error) => String(error || '').startsWith(`${BLOCKING}${COVERAGE_TAG}`);
const coverageTextOf = (error) => String(error || '').slice(`${BLOCKING}${COVERAGE_TAG}`.length);

// How many hard filters a rubric may carry before it stops discriminating and
// starts merely excluding. Advisory — validateRubric reports, never repairs.
const HARD_FILTER_CAP = 5;
const EARLY_CAREER_HARD_FILTER_CAP = 3;

// A rule has to be evidenced by a quote from the resume. A rule that demands two
// unrelated things at once cannot be: no resume states both in one passage, so
// the scorer welds two excerpts together, and a welded quote fails verification.
// That loses evidence for a strong candidate purely because of how the rule was
// phrased.
//
// A case-sensitive /\bAND\b/ almost never matches, because rules are written in
// ordinary sentence case. A plain /\band\b/i over-corrects, because "and" also
// joins two NOUNS inside ONE requirement ("experience with React and Redux", "a
// degree in Computer Science and Engineering"), which one resume passage
// evidences perfectly well.
//
// The distinguishing signal is the noun-pair shape, not a verb: a genuine
// compound rule usually shares its verb across both halves ("work_experience
// SHOWS shipping in a typed language and production Postgres schema work" — the
// second half has no verb of its own), so requiring a requirement-verb on each
// side of "and" would miss exactly that shape. A noun pair is short and looks
// like a listing on BOTH sides: capitalised, or a short common field/degree
// noun. isCompoundClaim treats "and" as compound UNLESS the text immediately
// around it, on both sides, has that listing shape.
const SHORT_FIELD_NOUN = /^(science|engineering|arts|commerce|mathematics|statistics|technology|management|studies)$/i;
// The SINGLE word immediately touching "and" — not a window of two. A wider
// window pulls in whatever preposition happens to precede the actual noun
// ("with React" rather than "React"), which fails a from-both-sides
// capitalisation check for no reason connected to whether this is a listing.
function looksLikeListedNoun(word) {
    const clean = String(word || '').replace(/[^a-zA-Z]/g, '');
    if (!clean) return false;
    return /^[A-Z]/.test(word) || SHORT_FIELD_NOUN.test(clean);
}
// Known limitation: this detector over-reports. looksLikeListedNoun below spares
// a noun pair only when there is a CAPITALISED word (or one of nine short field
// nouns) on BOTH sides of the "and". Rubric descriptions are mostly lowercase
// prose -- "payments reconciliation and settlement", "accountable for uptime and
// correctness" -- so most noun pairs still count as compound. Measured on 53
// rules of four stored rubrics it flagged 20, the same ones as a plain /\band\b/i.
//
// That is accepted because the warning is advisory (no BLOCKING prefix at the
// call site): a false positive costs a reader's attention, not a candidate's
// application. Tightening it needs clause-level parsing, or two evidenceable
// predicates rather than a token scan, and the measurement above should be
// repeated with any change.
//
// A verb pair is one activity: "designed and built", "built and operated", "owned and shipped". "and" joins two
// words for one piece of work that a single passage evidences, and the build prompt says so ("and may join two
// words for one activity"). Both neighbours have to look like a past-tense verb (-ed or a common irregular one), so "ships in a typed
// language and does production Postgres work" (a verb phrase on each side) still counts as two things.
const IRREGULAR_PAST = new Set(['built', 'ran', 'wrote', 'led', 'made', 'kept', 'drove', 'grew', 'shipped', 'set', 'sold', 'taught', 'won', 'began', 'took', 'held', 'read', 'put', 'sent', 'spent']);
const looksLikeVerb = (word) => {
    const clean = String(word || '').toLowerCase().replace(/[^a-z]/g, '');
    return /^[a-z]{3,}ed$/.test(clean) || IRREGULAR_PAST.has(clean);
};
// The verb-pair rule has a small effect: on two sets of stored rubrics it took the flagged claims from 217 to 209 of 347,
// and from 97 to 89 of 184. It removes exactly the verb pairs; the lowercase noun pairs described above still fall
// through. The build prompt asks for one claim per rule ("An analysis signal that asks for several things becomes
// several checks"), which is what removes real compounds at the source.
function isCompoundClaim(claim) {
    const parts = String(claim || '').split(/\band\b/i);
    if (parts.length < 2) return false;
    for (let i = 0; i < parts.length - 1; i++) {
        const leftWords = parts[i].trim().split(/\s+/).filter(Boolean);
        const rightWords = parts[i + 1].trim().split(/\s+/).filter(Boolean);
        const leftWord = leftWords[leftWords.length - 1] || '';
        const rightWord = rightWords[0] || '';
        const isNounPair = looksLikeListedNoun(leftWord) && looksLikeListedNoun(rightWord);
        const isVerbPair = looksLikeVerb(leftWord) && looksLikeVerb(rightWord);
        if (!isNounPair && !isVerbPair) return true;
    }
    return false;
}
const LONG_RULE_CHARS = 300;

// The ONLY resume fields a rule may target — the exact shape the parser emits
// (post-timeline enrichment). A rule that references anything else can never be
// evaluated (the scorer has no such field) and is a rubric defect, so it is
// surfaced as an advisory warning.
const ALLOWED_FIELDS = new Set([
    'name',
    'work_experience',
    'total_experience_years',
    'education',
    'skills',
    'career_gaps_months',
    'education_gap_months',
    'education_to_career_gap_months',
    'certifications',
    'projects',
]);

const textOf = (value) => {
    if (typeof value === 'string') return value.trim();
    if (value && typeof value === 'object') {
        for (const key of ['check', 'signal', 'description', 'text', 'value', 'label']) {
            if (typeof value[key] === 'string' && value[key].trim()) return value[key].trim();
        }
    }
    return value === null || value === undefined ? '' : String(value).trim();
};

const slug = (text) => {
    const words = (text.toLowerCase().match(/[a-z0-9]+/g) || []).slice(0, 4);
    const digest = crypto.createHash('sha1').update(text, 'utf8').digest('hex').slice(0, 6);
    return `${words.join('-') || 'rule'}-${digest}`;
};

const ensureRuleId = (item, prefix, index) => {
    const existing = textOf(item.rule_id);
    if (existing) return existing;
    return `${prefix}${index + 1}-${slug(textOf(item.check || item.signal || item.description))}`;
};

// A rule's target fields, however the model expressed them. Accepts a string or an
// array, because a rule legitimately spans more than one section ("work_experience
// or skills shows a typed language") and forcing one label makes the payload
// allowlist wrong.
const fieldsOf = (value, fallback) => {
    const list = Array.isArray(value) ? value : [value];
    const cleaned = list.map((f) => textOf(f)).filter(Boolean);
    return cleaned.length > 0 ? cleaned : (fallback ? [fallback] : []);
};

// Which resume sections a rule's OWN TEXT names.
//
// 'name' is excluded deliberately: it is an ordinary English word and matching it
// would add the identity field to half the rubric for no reason. Every other
// allowed field is a term that only appears in a rule when the rule means it.
const MENTIONABLE_FIELDS = [...ALLOWED_FIELDS].filter((f) => f !== 'name');
const FIELD_MENTION = new RegExp(`\\b(${MENTIONABLE_FIELDS.join('|')})\\b`, 'gi');

const fieldsNamedIn = (text) => {
    const found = String(text || '').match(FIELD_MENTION) || [];
    return [...new Set(found.map((f) => f.toLowerCase()))].filter((f) => ALLOWED_FIELDS.has(f));
};

// ── Does a corroborated rule name alternatives its check does not accept? ────
//
// "Go, Java or Node.js" checked as `skill: 'Go'` fails every Java and Node.js
// engineer the JD asked for. But not every "or" or "/" names alternatives: the
// model's field-target boilerplate ("work_experience or skills shows…"), feature
// lists ("CTEs, or complex joins") and compounds ("CI/CD") do not. No recruiter
// edit can clear a BLOCKING warning on a predicate, so a false one means a paid
// recompile that would likely write the same text again.
//
// So: drop field-target phrases, treat the check's own skill as one word (so
// "CI/CD" does not count against itself, while "Go or Java" still does), and read
// "or" / "/" as naming alternatives only when a named technology sits on both sides.
const FIELD_NAMES = MENTIONABLE_FIELDS.join('|');
const FIELD_TARGET_PHRASE = new RegExp(
    `\\b(?:${FIELD_NAMES})\\b(?:\\s*(?:,|/|\\bor\\b|\\band\\b)\\s*\\b(?:${FIELD_NAMES})\\b)*`,
    'gi'
);
// Slash-joined names that are one thing, not a choice between two.
const SLASH_COMPOUNDS = /\b(?:CI\/CD|TCP\/IP|Pub\/Sub|PL\/SQL|I\/O|A\/B|UI\/UX|UX\/UI)\b/gi;
const OWN_SKILL = 'OWN_SKILL';
const escapeRegExp = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A named technology has a capital, a digit, # or +, or starts with a dot (".NET").
// Lowercase prose ("complex joins", "or equivalent", "or similar") never does.
const looksLikeName = (word) => typeof word === 'string' && word !== '/' && !/^or$/i.test(word)
    && /[A-Za-z]/.test(word) && /[A-Z0-9#+]|^\./.test(word);

// Compounds first, in the text and in the check's own skills alike, so a SQL
// rule that mentions "PL/SQL" does not become "PL/<own skill>".
const squashCompounds = (s) => String(s).replace(SLASH_COMPOUNDS, (m) => m.replace('/', ''));

const namesAlternatives = (text, ownSkills) => {
    let t = squashCompounds(String(text || '').replace(FIELD_TARGET_PHRASE, ' '));
    for (const own of ownSkills.map(squashCompounds).sort((a, b) => b.length - a.length)) {
        t = t.replace(new RegExp(`(?<![\\w.])${escapeRegExp(own)}(?!\\w)`, 'gi'), OWN_SKILL);
    }
    const words = (t.match(/\/|[A-Za-z0-9.#+_][A-Za-z0-9.#+_-]*/g) || [])
        .map((w) => (w === '/' ? w : w.replace(/\.+$/, '')))
        .filter(Boolean);
    return words.some((w, i) => (w === '/' || /^or$/i.test(w))
        && looksLikeName(words[i - 1]) && looksLikeName(words[i + 1])
        && !(words[i - 1] === OWN_SKILL && words[i + 1] === OWN_SKILL));
};

// A single skill value that is itself a choice ("Java/Kotlin", "Go or Java") is
// matched as one phrase, so it fails every candidate.
const skillValueNamesAlternatives = (value) => /\/|\s+or\s+/i.test(squashCompounds(value));

/**
 * The fields a rule is actually evaluated against, reconciled with what it SAYS.
 *
 * A rule whose text reads "work_experience or projects show deliverables like
 * reconciliation reports" while `resume_field` is just "work_experience" is a
 * defect with a silent consequence: `required_resume_fields` is derived from these
 * targets and decides which sections of the parsed resume are sent to the scorer,
 * so the scorer is asked a question about data it was never given. The only verdict
 * left to it is `needs_review`, and that is a false negative manufactured by
 * bookkeeping.
 *
 * The mismatch is REPAIRED here rather than merely reported, because widening the
 * target set is information-preserving in exactly one direction — it can only send
 * the scorer more of the resume, never less, and never changes what the rule asks.
 * A mismatch that CANNOT be repaired (the text names something the parser does not
 * emit) is a different thing entirely and becomes a blocking validation error, so
 * a human resolves it before the rubric is allowed to judge anyone.
 */
const reconcileFieldTargets = (declared, text) => {
    const stated = fieldsOf(declared, 'work_experience');
    const named = fieldsNamedIn(text);
    const merged = [...stated];
    const added = [];
    for (const field of named) {
        if (!merged.includes(field)) { merged.push(field); added.push(field); }
    }
    return { targets: merged, added };
};

/**
 * How a rule is decided: in code, or by a model.
 *
 * A rule is deterministic only if it carries a predicate this engine can actually
 * execute. A rule the model MARKED deterministic while handing over a predicate
 * nothing implements would otherwise be evaluated by nobody — no model call and no
 * arithmetic — so it falls back to `llm` here and validateRubric raises a blocking
 * error naming it. Falling back keeps the candidate scored; the blocking error
 * keeps the defective rubric out of production.
 */
const resolveEvaluator = (item) => {
    const predicate = item && typeof item.predicate === 'object' && !Array.isArray(item.predicate)
        ? item.predicate
        : null;
    if (!predicate) return { evaluator: EVALUATOR.LLM, predicate: null, predicateError: null };

    const predicateError = validatePredicate(predicate);
    if (predicateError) return { evaluator: EVALUATOR.LLM, predicate, predicateError };

    return { evaluator: EVALUATOR.DETERMINISTIC, predicate, predicateError: null };
};

const objectsOnly = (list) => (Array.isArray(list) ? list : []).filter(
    (x) => x && typeof x === 'object' && !Array.isArray(x)
);

const asPredicateType = (predicate) => (predicate && typeof predicate === 'object' && !Array.isArray(predicate)
    ? String(predicate.type || '')
    : '');

const numberOrNull = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
};

// How many points a single verified red flag may cost. Bounded because an
// unbounded penalty is a rejection in effect: at -100 a flag ends a candidacy
// without ever going through the hard-filter gate, the evidence rules or the
// human confirmation that a rejection requires.
//
// A rule's `label` is the heading a recruiter sees (rubricBuild asks for one
// under 8 words). Kept as written, trimmed and bounded; absent when the model
// gave none — readers fall back to the check text.
const MAX_LABEL_CHARS = 80;
const cleanLabel = (value) => {
    const text = String(value === null || value === undefined ? '' : value)
        .replace(/\s+/g, ' ').trim().replace(/[\s.,;:—-]+$/, '');
    if (!text) return undefined;
    return text.length > MAX_LABEL_CHARS ? text.slice(0, MAX_LABEL_CHARS).trim() : text;
};

const MAX_RED_FLAG_PENALTY = 15;
const clampPenalty = (value) => {
    const n = numberOrNull(value);
    if (n === null || n <= 0) return 0;
    return Math.min(MAX_RED_FLAG_PENALTY, Math.round(n));
};

// ── Per-rubric scoring configuration ─────────────────────────────────────────
//
// A graduate role and a staff role should not be held to the same P0 threshold
// and coverage floor, so these are compiled into the rubric, editable before the
// freeze and frozen with it. A score can then be explained years later by the
// rubric that produced it.
//
// The defaults equal the constants that rubrics without this block are scored with.
const SCORING_CONFIG_DEFAULTS = Object.freeze({
    // Computed 0-100 rubric score at or above which "P0" is available.
    p0_threshold: 75,
    // Share of the rubric's weight that must actually have been evaluated before
    // the top classification means anything.
    min_coverage: 0.6,
    // Graded must-have credit (0-1) below which a candidate cannot exceed Baseline,
    // however well they score elsewhere.
    must_have_credit_floor: 0.7,
    // How much of the 100 points the non-knockout baseline rules hold between them.
    // The rest belongs to the P0 signals.
    must_have_weight_share: 30,
});

// See the scaling comment at its use site below (must_have_credit_floor).
const MUST_HAVE_FLOOR_TARGET = 2 / 3;
const MIN_GRADED_MUST_HAVES_FOR_FLOOR = 2;

const clampNumber = (value, lo, hi, fallback) => {
    const n = numberOrNull(value);
    if (n === null) return fallback;
    return Math.min(hi, Math.max(lo, n));
};

// Thresholds by level. Entry-level resumes carry less decidable evidence, so less
// coverage is required and the P0 bar sits lower than for senior roles. Values are
// starting points, to be tuned on a labelled set.
//
// `senior` is SCORING_CONFIG_DEFAULTS itself — one copy of those numbers, so a
// caller that passes no level gets the defaults.
//
// Only p0_threshold and min_coverage actually differ by level in a compiled rubric.
// The must_have_credit_floor values here are replaced by the count-scaled floor in
// compileRubric unless a floor is explicitly supplied (see suppliedFloor below).
const LEVEL_DEFAULTS = Object.freeze({
    entry: Object.freeze({ p0_threshold: 65, min_coverage: 0.5, must_have_credit_floor: 0.6, must_have_weight_share: 30 }),
    mid: Object.freeze({ p0_threshold: 72, min_coverage: 0.6, must_have_credit_floor: 0.65, must_have_weight_share: 30 }),
    senior: SCORING_CONFIG_DEFAULTS,
    // Staff and above judge on the senior thresholds; the level exists for the requirements share below.
    staff: SCORING_CONFIG_DEFAULTS,
});

// What the requirements hold of the 100, by level, on the current scale only (scoreModel.SCORE_SCALE_VERSION). A flat 30 for every
// level would leave 70 of the 100 to the P0 signals, which the JD analysis defines as what separates the top 10%, so a
// candidate who met every stated requirement and was not exceptional would score about 65. The more senior the role, the more of the
// score is the judgement about what the person has shown beyond the requirements, so the share falls as the level rises: a fresher is
// mostly "meets what was asked", a staff engineer mostly "what they have done beyond it". Starting values, checked with
// evals/replayStored.js on stored jobs; a recruiter-supplied share (scoring_config.must_have_weight_share) wins over them.
const LEVEL_MUST_HAVE_SHARE = Object.freeze({ entry: 60, mid: 55, senior: 45, staff: 35 });
// A job asking for this many years or more is read as staff-and-above (levelOf).
const STAFF_MIN_YEARS = 10;

/**
 * The job's level, read from the structured experience fields a recruiter typed,
 * never from a model's reading of the JD.
 *
 * An empty field is unknown, not zero: Number(null) is 0, so without the guard a
 * job whose minimum was never filled in would be graded on the entry-level bar.
 * Unknown falls to `mid`.
 */
const levelOf = (jobFacts = {}) => {
    const raw = jobFacts && jobFacts.minExperience;
    const min = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
    if (Number.isFinite(min) && min <= 1) return 'entry';
    // 10 years asked for is a staff-and-above role. Read from the same recruiter-typed field as the other two cuts: the
    // job's title and the JD analysis's seniority_level are a model's or a free-text reading and reach neither the compile's
    // jobFacts nor this function, so they are deliberately not consulted (the same rule as the comment above).
    if (Number.isFinite(min) && min >= STAFF_MIN_YEARS) return 'staff';
    if (Number.isFinite(min) && min >= 7) return 'senior';
    return 'mid';
};

const buildScoringConfig = (supplied, level = 'senior', { scaleVersion = null } = {}) => {
    const d = LEVEL_DEFAULTS[level] || LEVEL_DEFAULTS.senior;
    const s = supplied && typeof supplied === 'object' && !Array.isArray(supplied) ? supplied : {};
    // On the current scale the share default is the level's (LEVEL_MUST_HAVE_SHARE); a caller that names no scale gets the flat default.
    const scaled = Number(scaleVersion) >= SCORE_SCALE_VERSION;
    const shareDefault = scaled ? (LEVEL_MUST_HAVE_SHARE[level] ?? LEVEL_MUST_HAVE_SHARE.senior) : d.must_have_weight_share;
    return {
        p0_threshold: clampNumber(s.p0_threshold, 0, 100, d.p0_threshold),
        min_coverage: clampNumber(s.min_coverage, 0, 1, d.min_coverage),
        must_have_credit_floor: clampNumber(s.must_have_credit_floor, 0, 1, d.must_have_credit_floor),
        must_have_weight_share: clampNumber(s.must_have_weight_share, 0, 100, shareDefault),
        // The marker is the compiler's to write, never taken from `supplied`: a compile is always the current scale, whatever a
        // carried config says. It is what scoreModel.scoringConfigOf reads to pick the headline and cap behaviour.
        ...(scaled ? { scale_version: Number(scaleVersion) } : {}),
    };
};

/**
 * The two scored pools, made to add up to the rubric: every non-knockout baseline
 * rule shares must_have_weight_share, and the P0 rules share what is left of 100.
 *
 * Mutates `rules` in place. Exported because a rule can stop being a knockout
 * AFTER compile (knockouts.js demotes model-judged knockouts), and a demoted rule
 * has to land in the pool exactly where it would have landed had the model never
 * marked it a knockout — one normalisation, not a second copy of it.
 */
const normalizeScoredWeights = (rules, scoringConfig) => {
    const mustHaves = rules.filter((r) => r.type === 'baseline' && !r.hard_filter);
    // The factor the must-haves' own weights were scaled by (their share of the 100 over what the compile stated), so a
    // knockout's PROPOSED weight, written in the same raw units, can be brought into the pool's units too (see compileRubric).
    let scale = null;
    if (mustHaves.length > 0) {
        const stated = mustHaves.filter((r) => Number.isFinite(r.weight) && r.weight > 0);
        const statedTotal = stated.reduce((a, r) => a + r.weight, 0);
        const share = scoringConfig.must_have_weight_share;

        if (stated.length === 0) {
            const each = share / mustHaves.length;
            for (const rule of mustHaves) rule.weight = Number(each.toFixed(4));
        } else {
            // Rules the model weighted keep their RELATIVE standing; unweighted ones
            // are given the average of the weighted ones so they are neither free
            // nor dominant, and then everything is rescaled together.
            const average = statedTotal / stated.length;
            for (const rule of mustHaves) {
                if (!Number.isFinite(rule.weight) || rule.weight <= 0) rule.weight = average;
            }
            const total = mustHaves.reduce((a, r) => a + r.weight, 0);
            scale = total > 0 ? share / total : null;
            for (const rule of mustHaves) {
                rule.weight = Number(((rule.weight / total) * share).toFixed(4));
            }
        }
    }

    // P0 weights are rescaled into what is left of the 100 once the must-haves have
    // taken their share, so the two pools together are exactly the rubric.
    const p0Rules = rules.filter((r) => r.type === 'p0');
    const p0Share = 100 - (mustHaves.length > 0 ? scoringConfig.must_have_weight_share : 0);
    const p0Total = p0Rules.reduce((a, r) => a + (Number.isFinite(Number(r.weight)) ? Number(r.weight) : 0), 0);
    if (p0Rules.length > 0 && p0Total > 0 && p0Share !== p0Total) {
        for (const rule of p0Rules) {
            rule.weight = Number(((Number(rule.weight) / p0Total) * p0Share).toFixed(4));
        }
    }
    return { mustHaves, scale };
};

/**
 * Rescales every still-scored rule so the weights sum to 100.
 *
 * normalizeScoredWeights above keeps two pools (graded must-haves, P0 signals) that
 * individually sum to must_have_weight_share and its complement. Every later change (a
 * demoted knockout folded back in by knockouts.js, an untraceable rule disabled, an
 * optional signal moved down toward the floor by demoteOptionalSignals) changes what
 * is still scored without touching the rest, so the total drifts away from 100.
 *
 * A recruiter and the scorer both have to be able to trust that whatever is left
 * standing sums to 100. So this drops the pool boundary and rescales every scored rule
 * against the current total in one flat pass, meant to run LAST — see compileRubric
 * (below) and screeningPipeline.js's compileRubricForJob, which calls it again
 * after knockouts, untraceable-disabling and optional-demotion have all run.
 *
 * A knockout carries no weight and a red flag is never part of the 100-point pool
 * (see compileRubric), so both are excluded here exactly as they are excluded from
 * every other weight sum in this file.
 *
 * Mutates `rules` in place and returns it. Exported so a later step that reshapes
 * the scored set can call it again instead of every caller re-deriving the filter.
 */
const normaliseWeights = (rules) => {
    // An interview probe is never part of the pool (ruleScope.js), whatever weight its row carries.
    // ruleScope.isScoredRule is the one definition of "holds marks": it also counts the weighted years floor, which is a hard
    // requirement AND a scored rule, and leaves out every other gate.
    const scored = rules.filter((r) => r && r.status !== DISABLED && isScoredRule(r));
    const sum = scored.reduce((a, r) => a + Number(r.weight), 0);
    if (sum > 0) for (const r of scored) r.weight = Math.round((Number(r.weight) / sum) * 1000) / 10;
    return rules;
};

// ── The build prompt's output contract, folded into the stored shape ──
//
// The build prompt asks for `claim` / `partial` / `fails` as three fields. In a single string with "PARTIAL if:" /
// "FAILS if:" anchors, a model that writes "Partial:" or "PARTIAL -" silently folds its clause into the claim (compound
// and length warnings, bad clustering). Separate fields make the claim length checkable and the clause optional by
// construction. The three are composed into the single string the rest of the engine stores, and removed from the item, or
// `slimRubricForScorer` (which strips keys by name) would let them reach the scorer. Both shapes are accepted, and a
// `check` / `signal` string wins when both are present: stored rows and the synthesis path arrive in that shape.
const clauseText = (value) => (Array.isArray(value) ? value.map(textOf).filter(Boolean).join('; ') : textOf(value));
const endWithStop = (text) => (/[.!?]$/.test(text) ? text : `${text}.`);
const composeClauseText = (item, textKey) => {
    if (!item || typeof item !== 'object') return;
    const claim = textOf(item.claim);
    const partial = clauseText(item.partial);
    const fails = clauseText(item.fails);
    if (!textOf(item[textKey]) && claim) {
        let composed = claim;
        if (partial) composed = `${endWithStop(composed)} PARTIAL if: ${partial}`;
        if (fails) composed = `${endWithStop(composed)} FAILS if: ${fails}`;
        item[textKey] = partial || fails ? endWithStop(composed) : composed;
    }
    delete item.claim;
    delete item.partial;
    delete item.fails;
};

// `promoteYears` (opt-in, the compile pipeline and synthesis pass it): a prose rule that says "at least N years of experience" is
// promoted to the min_years predicate it states (rubricRuleLint.promoteProseYears).
const compileRubric = (config, { jdAnalysis = null, level = 'senior', promoteYears = false } = {}) => {
    const normalized = JSON.parse(JSON.stringify(config || {}));
    if (!normalized.scoring_rubric || typeof normalized.scoring_rubric !== 'object') {
        normalized.scoring_rubric = {};
    }
    const rubric = normalized.scoring_rubric;
    const rules = [];

    // claim / partial / fails -> the stored check / signal string, before any rule is built.
    //
    // Model rule ids are kept as written. The build prompt tells the model to write R1.. / P1.. / RF1.., which is what lets
    // an n_of_m name the rules it counts. They are not rewritten to something more descriptive, because consumers and stored
    // verdicts address a rule by the id the model wrote, and consensus already makes ids unique across compiles and re-points
    // an n_of_m through its own table (rubricConsensus finalIds). A repeat inside one compile is a validateRubric error.
    for (const [items, textKey] of [
        [objectsOnly(rubric.baseline_checks), 'check'],
        [objectsOnly(rubric.p0_weights), 'signal'],
        [objectsOnly(rubric.red_flag_checks), 'check'],
    ]) {
        for (const item of items) composeClauseText(item, textKey);
    }

    const stamp = (item, ruleId, createdFrom) => {
        item.rule_id = ruleId;
        if (!item.status) item.status = ACTIVE;
        if (!item.source) item.source = 'model';
        // Where a rule's authority comes from (synthesis carries it: prompts/rubricSynthesize.js). A recruiter rule has no JD line to cite
        // and a job-record rule answers to the job's own fields; knockouts.disableUntraceable asks neither for a quote.
        if (!item.provenance) {
            item.provenance = { created_from: item.origin === 'recruiter' ? 'recruiter' : (item.origin === 'job' ? 'job_fields' : createdFrom) };
        }
    };

    objectsOnly(rubric.baseline_checks).forEach((item, index) => {
        const ruleId = ensureRuleId(item, 'R', index);
        stamp(item, ruleId, 'baseline_check');
        const text = textOf(item.check);
        const { targets, added } = reconcileFieldTargets(item.resume_field, text);
        if (added.length > 0) item.field_targets_repaired = added;
        const { evaluator, predicate, predicateError } = resolveEvaluator(item);
        const knockout = Boolean(item.reject_if_missing);
        rules.push({
            rule_id: ruleId,
            type: 'baseline',
            // Scalar for storage and for every existing consumer; the full list
            // beside it, because a rule may legitimately read more than one section.
            field_target: targets[0],
            field_targets: targets,
            field_targets_repaired: added.length > 0 ? added : undefined,
            description: text,
            label: cleanLabel(item.label),
            jd_quote: textOf(item.jd_quote) || undefined,
            origin: item.origin === 'recruiter' || item.origin === 'job' ? item.origin : undefined,
            evaluator,
            predicate,
            predicate_error: predicateError || undefined,
            // A knockout stays a pure gate. Giving a true hard filter a weight would
            // mean a candidate could buy their way past it with points earned
            // elsewhere, which is the one thing a knockout exists to prevent.
            //
            // Every OTHER baseline rule carries weight. If those were gates worth zero
            // points, a candidate who cleared every requirement strongly and one who
            // barely scraped past would score identically. Filled in below once the
            // whole set is known, so an absent weight becomes an equal share rather
            // than a silent zero.
            weight: knockout ? null : numberOrNull(item.weight),
            // What the compile proposed for a mandatory check, kept beside the gate's null weight. The build prompt asks for
            // a weight on every check, mandatory ones included, because
            // knockouts.js demotes every model-written hard filter except the years floor and a demoted rule should land at
            // the weight its compiles proposed, not at the pool average; and the one years rule takes the median of what its
            // compiles proposed. Never read as a weight: a knockout stays a pure gate until ensureOneYearsRule says otherwise.
            proposed_weight: knockout ? (numberOrNull(item.weight) || undefined) : undefined,
            // An absent reject_if_missing defaults to false: a scored requirement, not a
            // reject gate.
            //
            // Defaulting to true would make every baseline check the model emits without
            // an explicit stance a hard filter, six or seven of them for an ordinary role.
            // Each one demands a separately quoted, verified match from the scorer, and
            // any it does not produce demotes the candidate out of P0 and routes them to
            // human review, so almost nobody would clear screening and the review queue
            // would fill with candidates nobody had a reason to doubt.
            //
            // A hard filter is a claim that a human would refuse to even look at this
            // person. That is a strong claim, and it has to be made explicitly. A check
            // with no stated stance is still evaluated and still scored; it just cannot
            // silently reject anyone.
            hard_filter: Boolean(item.reject_if_missing),
            // How the independent compiles voted on making this mandatory. Carried
            // so the rubric screen can surface a check that one read thought was
            // non-negotiable and the majority overruled — see rubricConsensus.js.
            hard_filter_votes: item.hard_filter_votes && typeof item.hard_filter_votes === 'object'
                ? item.hard_filter_votes
                : undefined,
            status: item.status,
            source: item.source,
            provenance: item.provenance,
        });
    });

    objectsOnly(rubric.p0_weights).forEach((item, index) => {
        const ruleId = ensureRuleId(item, 'P', index);
        stamp(item, ruleId, 'p0_weight');
        const text = textOf(item.signal);
        const { targets, added } = reconcileFieldTargets(item.resume_field, text);
        if (added.length > 0) item.field_targets_repaired = added;
        const { evaluator, predicate, predicateError } = resolveEvaluator(item);
        rules.push({
            rule_id: ruleId,
            type: 'p0',
            // Scalar for storage and for every existing consumer; the full list
            // beside it, because a rule may legitimately read more than one section.
            field_target: targets[0],
            field_targets: targets,
            field_targets_repaired: added.length > 0 ? added : undefined,
            description: text,
            label: cleanLabel(item.label),
            jd_quote: textOf(item.jd_quote) || undefined,
            origin: item.origin === 'recruiter' || item.origin === 'job' ? item.origin : undefined,
            evaluator,
            predicate,
            predicate_error: predicateError || undefined,
            weight: item.weight === undefined ? 0 : item.weight,
            hard_filter: false,
            status: item.status,
            source: item.source,
            provenance: item.provenance,
        });
    });

    objectsOnly(rubric.red_flag_checks).forEach((item, index) => {
        const ruleId = ensureRuleId(item, 'RF', index);
        stamp(item, ruleId, 'red_flag');
        const text = textOf(item.check);
        const { targets, added } = reconcileFieldTargets(item.resume_field, text);
        if (added.length > 0) item.field_targets_repaired = added;
        rules.push({
            rule_id: ruleId,
            type: 'red_flag',
            // Scalar for storage and for every existing consumer; the full list
            // beside it, because a rule may legitimately read more than one section.
            field_target: targets[0],
            field_targets: targets,
            field_targets_repaired: added.length > 0 ? added : undefined,
            description: text,
            label: cleanLabel(item.label),
            evaluator: EVALUATOR.LLM,
            predicate: null,
            weight: null,
            // A verified red flag may cost points, capped, when the recruiter says it
            // should. Absent or zero means it only routes to a human.
            score_penalty: clampPenalty(item.score_penalty),
            hard_filter: false,
            status: item.status,
            source: item.source,
            provenance: item.provenance,
        });
    });

    // What the rubric displays must be what the engine applies: split years+qualifier rules, refuse clause text a predicate cannot apply.
    applyRuleLint({ rules, rubric, promoteYears });

    // ── Must-have weights: fill the gaps, then normalise the pool ─────────────
    //
    // Non-knockout baseline rules carry weight. The model is asked for one, but
    // an absent weight must not become a silent zero — a requirement worth nothing
    // is indistinguishable from a requirement that was never written down. Missing
    // weights become an equal share, and the whole pool is then normalised to
    // must_have_weight_share so the rubric's total stays 100 however many baseline
    // rules there happen to be.
    // Captured before buildScoringConfig fills in the default, so the scaling
    // below never overrides a floor someone actually asked for.
    const suppliedFloor = normalized.scoring_config
        && Number.isFinite(Number(normalized.scoring_config.must_have_credit_floor));

    // Every compile is on the current scale (scoreModel.SCORE_SCALE_VERSION): a rubric frozen without the marker keeps its
    // own maths, while a new compile, a rebuild and a resynthesis get the current one.
    const scoringConfig = buildScoringConfig(normalized.scoring_config, level, { scaleVersion: SCORE_SCALE_VERSION });
    const { mustHaves, scale } = normalizeScoredWeights(rules, scoringConfig);
    // A mandatory check's proposed weight (kept beside its gate's null weight) was written in the same raw units as the must-haves'
    // weights, which have just been rescaled into their share of the pool: bring it along, so the years rule and a demoted knockout
    // land at a weight comparable with theirs. One pass only: nothing rescales it again.
    for (const rule of rules) {
        if (rule.proposed_weight === undefined) continue;
        rule.proposed_weight = Number.isFinite(scale) ? Number((rule.proposed_weight * scale).toFixed(4)) : undefined;
    }

    // Scale the must-have credit floor to how many graded must-haves this rubric
    // actually has, computed ONCE and frozen with the rubric — not evaluated per
    // candidate. A fixed floor would be compared against a variable: each graded
    // must-have's finest achievable credit step is 1/(2N) (partial credit is 0.5 —
    // VERDICT_CREDIT in scoreModel.js), so with N=4 a candidate would need 0.75
    // (six of eight half-steps) to clear a 0.70 floor, and the floor would get
    // harsher as a rubric had FEWER must-haves. The floor is instead the largest
    // step this rubric can actually land on at or below a 2/3 target. Below
    // MIN_GRADED_MUST_HAVES_FOR_FLOOR a single rule cannot discriminate "capped"
    // from "not capped" at all, so the floor does not engage — the score threshold
    // governs instead. Skipped entirely when a floor was explicitly supplied: this
    // scales a default, it does not override a choice.
    if (!suppliedFloor) {
        if (mustHaves.length >= MIN_GRADED_MUST_HAVES_FOR_FLOOR) {
            const step = 1 / (2 * mustHaves.length);
            scoringConfig.must_have_credit_floor = Number(
                (Math.floor(MUST_HAVE_FLOOR_TARGET / step) * step).toFixed(4)
            );
        } else {
            scoringConfig.must_have_credit_floor = 0;
        }
    }

    normalized.scoring_config = scoringConfig;
    normalized.rubric_dsl = { version: DSL_VERSION, rules };

    // Run last, before the scorer instruction is assembled from these same rules
    // (below) — so the weight it tells the scorer about is the weight actually
    // stored, not a pre-rounding figure the two would otherwise disagree on.
    normaliseWeights(rules);

    // required_resume_fields decides which sections of the parsed resume the scorer
    // is actually sent. The model is asked to produce it, but when it gets that
    // wrong the scorer is asked about a field it was never given and the only honest
    // verdict left is needs_review — a false negative created by bookkeeping.
    //
    // So it is DERIVED here from the rules themselves and unioned with whatever the
    // model supplied. Deriving it cannot under-count; the model's own list can only
    // add to it.
    const derived = new Set(['name']);
    for (const rule of rules) {
        for (const field of rule.field_targets || []) {
            if (ALLOWED_FIELDS.has(field)) derived.add(field);
        }
    }
    for (const field of (Array.isArray(normalized.required_resume_fields) ? normalized.required_resume_fields : [])) {
        const f = textOf(field);
        if (ALLOWED_FIELDS.has(f)) derived.add(f);
    }
    normalized.required_resume_fields = [...derived];

    // The scorer's instruction is part of what a compiled rubric is, so it is
    // assembled here and a rubric never leaves this function without one. Two paths
    // depend on that: a consensus with a single surviving compile, and recruiter-
    // feedback synthesis (screeningPipeline synthesizeRubricForJob), which calls
    // this function directly. Without an instruction, candidates would be scored
    // against a blank SCREENING CRITERIA block.
    //
    // When several compiles are reconciled, consensus overwrites this with the
    // reconciled version, which is the one that must reach the scorer. The cost
    // here is string concatenation, not a model call.
    if (!textOf(normalized.final_evaluation_prompt)) {
        normalized.final_evaluation_prompt = buildFinalEvaluationPrompt({
            rubric: normalized,
            jdAnalysis,
            calibration: normalized.scoring_calibration,
        });
    }

    return normalized;
};

/**
 * Advisory validation. Returns error strings; it never repairs the rubric, because
 * silent repair of a scoring invariant (rescaling weights, say) is worse than a
 * surfaced error.
 */
const validateRubric = (config, context = {}) => {
    const errors = [];
    const rules = (config && config.rubric_dsl && config.rubric_dsl.rules) || [];
    const seen = new Set();
    let totalWeight = 0;
    let hasActiveP0 = false;
    let activeHardFilters = 0;

    for (const rule of rules) {
        if (!rule || typeof rule !== 'object') {
            errors.push('Rubric rule is not an object.');
            continue;
        }
        const ruleId = textOf(rule.rule_id);
        if (!ruleId) {
            errors.push('Rubric rule missing rule_id.');
        } else if (seen.has(ruleId)) {
            errors.push(`Duplicate rubric rule_id: ${ruleId}.`);
        }
        if (ruleId) seen.add(ruleId);

        if (rule.status === DISABLED && rule.hard_filter) {
            errors.push(`Disabled rule ${ruleId} cannot be an active hard filter.`);
        }

        // A disabled rule is never evaluated, so nothing about it can make the rubric
        // unevaluable. Checking it anyway would leave a recruiter who disabled the
        // broken rule still unable to freeze.
        if (rule.status === DISABLED) continue;

        // An interview probe is a question for the interviewer, not a check: it reads no
        // field, has no weight and asks the scorer nothing, so none of what follows applies.
        if (isInterviewProbe(rule)) continue;

        // Field-honesty: a rule that targets a field the parser never emits is
        // un-evaluable — the scorer is asked about data that does not exist, and the
        // only verdict left to it is needs_review. That is a false negative created
        // by bookkeeping, so it BLOCKS rather than warns.
        for (const field of (rule.field_targets || fieldsOf(rule.field_target))) {
            if (!ALLOWED_FIELDS.has(field)) {
                errors.push(`${BLOCKING}Rule ${ruleId} targets unknown resume_field "${field}" — not one the parser emits, so the rule can never be evaluated.`);
            }
        }

        // The same defect from the other direction: the rule's TEXT names a section
        // its targets do not cover. compileRubric repairs this by widening the
        // targets, so reaching here means the text named something outside the
        // allowed set — unrepairable, and a human has to reword the rule.
        for (const named of fieldsNamedIn(rule.description)) {
            if (!(rule.field_targets || []).includes(named)) {
                errors.push(`${BLOCKING}Rule ${ruleId} asks about "${named}" but is only evaluated against ${JSON.stringify(rule.field_targets || [])} — the scorer would never be sent that section.`);
            }
        }

        // A rule marked deterministic that carries a predicate this engine cannot
        // execute would be evaluated by nobody: no model call, no arithmetic.
        if (rule.predicate_error) {
            errors.push(`${BLOCKING}Rule ${ruleId} carries an unusable predicate (${rule.predicate_error}); it fell back to model evaluation.`);
        }
        // The compile repaired a PARTIAL/FAILS contradiction (a skill named only in the skills list is Not met): advisory, so the
        // recruiter reading the rubric knows the wording was changed and why.
        if (rule.skills_list_repaired) errors.push(skillsListWarning(ruleId));
        if (rule.evaluator === EVALUATOR.DETERMINISTIC && !rule.predicate) {
            errors.push(`${BLOCKING}Rule ${ruleId} is marked deterministic but carries no predicate.`);
        }

        // A band on a knockout is silently inert. `range` answers `partial` for a
        // candidate ABOVE the band, because being too experienced must never be a
        // machine rejection. But a knockout carries no weight by design, so that
        // `partial` is computed, displayed and worth exactly zero: the
        // over-qualification is visible on the screen and absent from the number.
        // On the golden set's K-overqualified fixture, 16.9 years against a 4-9 band
        // scored 89/100 as a knockout; as a scored must-have the same predicate gave
        // 75, and the credit floor then capped it at Baseline, which is what the rule
        // was written to express.
        if (rule.hard_filter && asPredicateType(rule.predicate) === 'range') {
            errors.push(
                `${BLOCKING}Rule ${ruleId} puts a range on a hard filter. A hard filter has no weight, so being `
                + 'outside the band would be computed and then cost nothing. Make it a scored requirement '
                + '(reject_if_missing: false) so the band actually moves the score, or use min_years if the '
                + 'intent really is a floor.'
            );
        }
        // An n_of_m rule that points at rules this rubric does not contain can never
        // resolve to anything but needs_review.
        if (rule.predicate && isMetaPredicate(rule.predicate)) {
            for (const referenced of (rule.predicate.rule_ids || [])) {
                if (!rules.some((r) => r && r.rule_id === referenced)) {
                    errors.push(`${BLOCKING}Rule ${ruleId} counts rule "${referenced}", which this rubric does not contain.`);
                }
            }
        }
        // A rule whose text accepts alternatives ("Go, Java or Node.js") but whose
        // check tests only one of them fails every candidate who has a different
        // alternative the JD named (see namesAlternatives).
        if (rule.predicate && rule.predicate.type === 'corroborated') {
            const p = rule.predicate;
            const own = [...new Set([p.skill, p.evidence, ...(Array.isArray(p.any_of) ? p.any_of : [])]
                .filter((s) => typeof s === 'string' && s.trim())
                .map((s) => s.trim()))];
            if (!(Array.isArray(p.any_of) && p.any_of.length > 1)
                && namesAlternatives(`${textOf(rule.label)} ${textOf(rule.description).split(CLAIM_END_RE)[0]}`, own)) {
                errors.push(`${BLOCKING}Rule ${ruleId} names alternatives but its check accepts only "${p.skill || p.evidence || (p.any_of || [])[0]}". Use any_of with every alternative the JD accepts.`);
            }
            for (const value of own.filter(skillValueNamesAlternatives)) {
                errors.push(`${BLOCKING}Rule ${ruleId} checks "${value}" as one skill, but it names alternatives. List each one as its own any_of entry.`);
            }
        }

        // Everything before "PARTIAL if:"/"FAILS if:" is the claim the scorer must
        // evidence; the edge-case list after it is guidance, and its length is not
        // the problem.
        const claim = textOf(rule.description).split(CLAIM_END_RE)[0];
        if (isCompoundClaim(claim)) {
            errors.push(`Rule ${ruleId} asks for two things at once ("AND") — no single resume passage can evidence it, so the evidence for it will not verify. Split it into two checks.`);
        }
        // Only TOTAL years are computed (from role dates). A duration for one skill ("3 years of Kafka") has no parser behind
        // it, so the model grades it from the resume's own words: said plainly, not hidden.
        if (!rule.predicate && (rule.type === 'baseline' || rule.type === 'p0')) {
            const years = proseYears(claim);
            if (years && years.kind === 'skill') {
                errors.push(`Rule ${ruleId} states a duration for a skill ("${years.phrase}"). Only total years of experience are computed from role dates, so this duration is judged from the resume's own words.`);
            }
        }
        if (claim.length > LONG_RULE_CHARS) {
            errors.push(`Rule ${ruleId} states a ${claim.length}-character requirement before its FAILS-if clause — too broad to evidence with one quote. Narrow or split it.`);
        }

        if (rule.hard_filter && (rule.status || ACTIVE) === ACTIVE) activeHardFilters += 1;

        if (rule.type === 'p0' && (rule.status || ACTIVE) === ACTIVE) {
            hasActiveP0 = true;
            const weight = Number(rule.weight);
            if (!Number.isFinite(weight)) {
                errors.push(`P0 rule ${ruleId} has non-numeric weight.`);
            } else {
                totalWeight += weight;
            }
        }

        // Non-knockout baseline rules are part of the same 100 points. A true
        // knockout carries no weight and is not counted here — it is a gate,
        // not a scored requirement.
        // (the weighted years floor is a hard requirement that holds marks: ruleScope.isScoredRule)
        if (rule.type === 'baseline' && (!rule.hard_filter || isScoredRule(rule)) && (rule.status || ACTIVE) === ACTIVE) {
            const weight = Number(rule.weight);
            if (Number.isFinite(weight)) totalWeight += weight;
        }

        // A verdict of "partial" is real credit, not a rounding artefact — the
        // scorer's generic PARTIAL CREDIT instruction (candidateScore.js) still
        // needs a per-rule anchor for what "weaker than the bar" means HERE, or a
        // partial verdict on this rule is not comparable to a partial verdict on
        // any other. Only a scored, prose-evaluated rule can carry that anchor: a
        // hard filter is pass/fail (no partial exists to anchor) and a deterministic
        // rule has no prose to anchor at all.
        if ((rule.type === 'baseline' || rule.type === 'p0') && !rule.hard_filter
            && rule.evaluator === EVALUATOR.LLM && (rule.status || ACTIVE) === ACTIVE
            && !/PARTIAL\s+if\s*:/i.test(textOf(rule.description))) {
            errors.push(`Rule ${ruleId} has no "PARTIAL if:" descriptor; partial verdicts will not be anchored.`);
        }
    }

    // A hard-filter-only rubric with zero scored weights is legitimate, not an error.
    if (hasActiveP0 && Math.abs(totalWeight - 100) > 1) {
        errors.push(`Active scored weights (P0 signals + graded must-haves) sum to ${Number(totalWeight.toFixed(2))}, expected 100.`);
    }

    // A rubric emptied by its own quotes. knockouts.js disables every rule whose
    // jd_quote is not in the JD and records the share of the scored weight it held.
    // A compile can lose every baseline and P0 rule that way without any other check
    // noticing: the renormalisation after it reads 100 whatever is left, and the
    // weight check above skips a rubric with no active P0. Blocking, because a rubric
    // scoring on none or under half of what the compile found is not the job's
    // rubric. Read from the rules as they are now, so a rule the recruiter turns back
    // on stops counting.
    const lostToQuotes = rules.filter((r) => r && r.untraceable && r.status === DISABLED);
    if (lostToQuotes.length > 0) {
        const liveScored = rules.filter((r) => r && (r.type === 'baseline' || r.type === 'p0') && !r.hard_filter
            && (r.status || ACTIVE) === ACTIVE && Number(r.weight) > 0);
        const lostShare = lostToQuotes.reduce((sum, r) => sum + (Number(r.untraceable_weight_share) || 0), 0);
        if (liveScored.length === 0 || lostShare > 0.5) {
            errors.push(
                `${BLOCKING}This rubric lost its rules because their quotes could not be found in the job description. `
                + `${lostToQuotes.length} rule${lostToQuotes.length === 1 ? ' was' : 's were'} turned off, taking `
                + `${Math.round(lostShare * 100)}% of the scored weight with them`
                + `${liveScored.length === 0 ? ', and nothing is left to score candidates on' : ''}. `
                + 'Please recompile the rubric.'
            );
        }
    }

    // Everything the description calls required has to be checked by some rule.
    // Blocking, because a requirement nothing checks is not a soft spot in the score,
    // it is a requirement the ATS does not apply. Only checked when the caller
    // supplies the description or the skills list (see jdCoverage.js).
    if (String(context.jdText || '').trim() || parseRequiredSkills(context.requiredSkills).length > 0) {
        const coverage = jdCoverage({ jdText: context.jdText, requiredSkills: context.requiredSkills, rules });
        for (const message of coverageMessages(coverage)) errors.push(`${BLOCKING}${message}`);
    }

    // Over-filtering a junior role at baseline defeats its purpose. Only checked
    // when the caller supplies seniority (the compiled rubric alone doesn't carry it).
    const seniority = String(context.seniority_level || '').toLowerCase();
    const isEarlyCareer = ['intern', 'junior', 'entry', 'entry-level', 'associate', 'trainee'].some(
        (s) => seniority.includes(s)
    );
    // Hard-filter budget. Every hard filter is a separate thing the scorer must
    // find, quote and have verified before a candidate can pass cleanly; the
    // probability of clearing all of them falls off fast with each one added, so an
    // over-filtered rubric does not screen strictly — it screens randomly, and
    // routes the survivors to human review anyway.
    //
    // Early-career roles get a tighter cap because they are the ones where an extra
    // filter most reliably excludes the exact people the role exists to hire.
    const hardFilterCap = isEarlyCareer ? EARLY_CAREER_HARD_FILTER_CAP : HARD_FILTER_CAP;
    if (activeHardFilters > hardFilterCap) {
        errors.push(
            isEarlyCareer
                ? `${activeHardFilters} hard filters on an early-career (${seniority}) role — cap is ${hardFilterCap}; over-filtering cuts the scores of fresh candidates the role is meant for.`
                : `${activeHardFilters} hard filters — cap is ${hardFilterCap}. Each one must be independently evidenced before a candidate can pass, so beyond this the rubric mostly produces human-review work rather than decisions. Make the least essential ones scored preferences (reject_if_missing: false).`
        );
    }

    // Calibration anchors are what keep P0 scores comparable across candidates. The
    // prompt is assembled in code and always carries the section, so this checks
    // the ANCHORS themselves: assembly falls back to generic wording when the model
    // returned none, which still scores but does not score against this role.
    const finalPrompt = textOf(config && config.final_evaluation_prompt);

    // Blocking, and checked before the two guarded checks below, because they are
    // written `if (finalPrompt && …)` and so cannot see a rubric with no scorer
    // instruction at all. Every candidate for such a job would be scored with '' in
    // the block the scoring prompt labels "SCREENING CRITERIA (source of truth)": no
    // hard-filter list, no WHAT COUNTS / WHAT DOES NOT COUNT, no calibration anchors,
    // and no ABSOLUTE EVALUATION RULE, the clause that stops the scorer grading a
    // batch on a curve.
    if (!finalPrompt) {
        errors.push(
            `${BLOCKING}This rubric has no scorer instruction (final_evaluation_prompt is empty). Every candidate `
            + 'would be scored with a blank SCREENING CRITERIA block — no hard-filter list, no calibration anchors, '
            + 'and no rule against grading the batch on a curve. Recompile the rubric.'
        );
    }

    if (finalPrompt && !/calibration/i.test(finalPrompt)) {
        errors.push('final_evaluation_prompt has no SCORING CALIBRATION section — P0 scores will not be anchored.');
    }
    const anchors = config && config.scoring_calibration;
    const hasAnchors = anchors && typeof anchors === 'object'
        && [anchors.top, anchors.mid, anchors.weak].some((a) => textOf(a));
    if (finalPrompt && !hasAnchors) {
        errors.push('No role-specific scoring anchors were produced — P0 bands fall back to generic wording, so scores are less comparable across candidates for this job.');
    }

    return errors;
};

const buildRuleLookup = (config) => {
    const rules = (config && config.rubric_dsl && config.rubric_dsl.rules) || [];
    const lookup = {};
    for (const rule of rules) {
        if (rule && rule.rule_id && (rule.status || ACTIVE) === ACTIVE) {
            lookup[rule.rule_id] = rule;
        }
    }
    return lookup;
};

const hardFilterRules = (config) => {
    const rubric = (config && config.scoring_rubric) || {};
    const rules = [];
    for (const item of objectsOnly(rubric.baseline_checks)) {
        if ((item.status || ACTIVE) !== ACTIVE) continue;
        // As in compileRubric, only an EXPLICIT reject_if_missing makes a check capable
        // of rejecting. These two must agree — a rule the compiler marks advisory but
        // this function still enforces would reject on a filter the recruiter was never
        // shown as a filter.
        if (!item.reject_if_missing) continue;
        const ruleId = textOf(item.rule_id);
        const check = textOf(item.check);
        if (ruleId || check) rules.push({ ruleId, check });
    }
    return rules;
};

/** Active hard filters, and the cap that applies to this role. Used by the freeze gate. */
const hardFilterBudget = (config, context = {}) => {
    const rules = (config && config.rubric_dsl && config.rubric_dsl.rules) || [];
    const active = rules.filter((r) => r && r.hard_filter && (r.status || ACTIVE) === ACTIVE);
    const seniority = String(context.seniority_level || '').toLowerCase();
    const isEarlyCareer = ['intern', 'junior', 'entry', 'entry-level', 'associate', 'trainee'].some(
        (s) => seniority.includes(s)
    );
    const cap = isEarlyCareer ? EARLY_CAREER_HARD_FILTER_CAP : HARD_FILTER_CAP;
    return { count: active.length, cap, isEarlyCareer, overCap: active.length > cap, ruleIds: active.map((r) => r.rule_id) };
};

const repairMetaPredicates = (config) => {
    const rules = (config && config.rubric_dsl && config.rubric_dsl.rules) || [];
    const ids = new Set(rules.map((r) => r && r.rule_id));
    const repaired = [];
    const converted = [];
    for (const rule of rules) {
        if (!rule || !rule.predicate || !isMetaPredicate(rule.predicate)) continue;
        const before = rule.predicate.rule_ids || [];
        const kept = before.filter((id) => ids.has(id));
        if (kept.length === before.length) continue;
        rule.predicate = { ...rule.predicate, rule_ids: kept };
        if (kept.length < Number(rule.predicate.n)) {
            // Never silently disabled. A rule that can no longer count its members is still a
            // requirement in the description, so it becomes the plain rule its own text already
            // is: the model grades the claim. It stays on, it is recorded, and consensus tries
            // to keep the members themselves before this point (rubricConsensus.js).
            if ((rule.status || ACTIVE) !== ACTIVE) { repaired.push(rule.rule_id); continue; }
            const missing = before.filter((id) => !ids.has(id));
            rule.predicate = null;
            rule.predicate_error = undefined;
            rule.evaluator = EVALUATOR.LLM;
            rule.converted_from = 'n_of_m';
            rule.conversion_note = `Was an n_of_m over rules the compile did not keep (${missing.join(', ')}); it is now an ordinary rule, graded on its own claim.`;
            converted.push(rule.rule_id);
        }
        repaired.push(rule.rule_id);
    }
    return { repaired, converted };
};

module.exports = {
    compileRubric,
    isCompoundClaim,
    validateRubric,
    repairMetaPredicates,
    normalizeScoredWeights,
    normaliseWeights,
    buildRuleLookup,
    hardFilterRules,
    hardFilterBudget,
    blockingErrors,
    isBlocking,
    isCoverageError,
    coverageTextOf,
    buildScoringConfig,
    SCORING_CONFIG_DEFAULTS,
    LEVEL_DEFAULTS,
    LEVEL_MUST_HAVE_SHARE,
    levelOf,
    MAX_RED_FLAG_PENALTY,
    clampPenalty,
    EVALUATOR,
    ACTIVE,
    DISABLED,
    CLAIM_END_RE,
    DSL_VERSION,
    HARD_FILTER_CAP,
    EARLY_CAREER_HARD_FILTER_CAP,
    // Exported so a contract test can hold this list against what the parser can
    // actually produce. A field that is legal to target but never emitted by the
    // parser makes every rule that uses it come back needs_review.
    ALLOWED_FIELDS,
};
