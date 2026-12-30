/**
 * Deterministic rule predicates — the half of the rubric that is arithmetic, not
 * judgement.
 *
 * WHY THIS FILE EXISTS
 *
 * Some rules are not opinions at all. "At least 4 years of total professional
 * experience (total_experience_years >= 4)" is a numeric comparison against a field
 * the parser already computed in code. Routed through a model, the model may quote
 * the computed field ("… (2019-06–present, 86 mo)") rather than the resume, the
 * quote then fails the fabrication trace, and a settled fact becomes an unproven
 * hard filter that forces a human review. Prose also cannot reliably express a band,
 * only a floor.
 *
 * So: rules whose truth is computable are computed. No model call, no quote
 * required, same answer every run.
 *
 * THE ONE INVARIANT THAT MATTERS MORE THAN DETERMINISM
 *
 * A missing field is never a failure. If the parser could not establish
 * total_experience_years, the honest verdict is `needs_review` — not `fail`. A
 * deterministic predicate is allowed to be certain only about what it can actually
 * see, and the whole product rests on never rejecting someone for the engine's own
 * blind spot.
 *
 * Pure: no I/O, no model calls, never throws.
 */

'use strict';

const {
    termsFor, isAmbiguous, losesPunctuation, exactSpellings, allowsWordForms, WORD_FORM_SUFFIXES,
} = require('./skillFamilies');
const { isTechnologyName } = require('../ingestion/techLexicon');

const PREDICATE_TYPES = Object.freeze({
    MIN_YEARS: 'min_years',
    RANGE: 'range',
    RECENCY: 'recency',
    N_OF_M: 'n_of_m',
    CORROBORATED: 'corroborated',
});

// Fields a numeric predicate may compare against — the deterministic ones the
// timeline enrichment computes, plus nothing else. A predicate pointed at prose
// would silently become a string comparison, which is exactly the confusion this
// module exists to remove.
const NUMERIC_FIELDS = Object.freeze(new Set([
    'total_experience_years',
    'education_to_career_gap_months',
]));

const asArray = (v) => (Array.isArray(v) ? v : []);
const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

/**
 * Say what was actually measured.
 *
 * total_experience_years is every role on the resume added up. It knows nothing
 * about discipline. So when a rule reads "5-9 years of professional BACKEND
 * ENGINEERING, with at least 3 years in financial infrastructure" and hands that
 * rule this predicate, a clean `pass` is produced by any six-year career at all,
 * including a product manager's with no engineering history.
 *
 * The predicate cannot tell disciplines apart and must not pretend to. What it can
 * do is describe its own measurement honestly, so the gap between what the rule
 * asked and what was checked is visible on the line itself rather than inferred.
 */
const FIELD_PHRASE = {
    total_experience_years: 'total time worked across every role',
    education_to_career_gap_months: 'months between finishing education and the first role',
};
const CAVEATED_FIELDS = new Set(['total_experience_years']);
const describeField = (field) => FIELD_PHRASE[field] || field;

// Say where the number came from.
//
// The timeline computes the total from the role dates whenever any role is dated,
// and records which source it used (total_experience_source). The line names it, so
// a recruiter can tell a measurement ("from role dates") from the candidate's own
// claim ("as stated in the resume"), and the discipline caveat above rides along
// with the dated figure it applies to. Facts with no recorded source (older callers,
// hand-built facts) keep the plain wording rather than asserting a provenance nobody
// established.
const SOURCE_PHRASE = {
    role_dates: ' from role dates (all roles, not one discipline)',
    stated: ' as stated in the resume (no role dates)',
};
const sourcePhrase = (field, facts) => (CAVEATED_FIELDS.has(field)
    ? SOURCE_PHRASE[asObject(facts).total_experience_source] || ''
    : '');
// "<field> = <value><where it came from>" — one phrasing for every min_years/range line.
const measured = (field, value, facts) => `${describeField(field)} = ${value}${sourcePhrase(field, facts)}`;
// The trailing caveat, only when no source phrase has already said it.
const caveat = (field, facts) => (CAVEATED_FIELDS.has(field) && !sourcePhrase(field, facts)
    ? ' — this counts every role, not time in any particular discipline'
    : '');

// Same folding discipline as the evidence gate: lowercase, strip punctuation,
// collapse whitespace — so "Node.js" in a skills list matches "node js" in a role
// description, and a token can only match on a whole-word boundary.
const fold = (text) => String(text === null || text === undefined ? '' : text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const containsTerm = (haystack, term) => {
    const h = fold(haystack);
    const t = fold(term);
    if (!h || !t) return false;
    return ` ${h} `.includes(` ${t} `);
};

const escapeRegExp = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A spelling matched on the UNFOLDED text, not glued to a neighbouring word: "Go"
// but not "go-live" or "Go-to-market", "R" but not "R&D", "C" but not "C++" or
// "C-level", "Node" but not "Node.js". A spelling that starts with a dot (".NET")
// needs no left boundary, so "ASP.NET" still counts. Case-sensitive unless told.
const exactPattern = (spelling, flags = '') => new RegExp(
    `${/^\w/.test(spelling) ? '(?<![\\w.])' : ''}${escapeRegExp(spelling)}(?![\\w&+#-])(?!\\.\\w)`,
    flags
);

/** YYYY-MM (or 'present') to a month index, for date arithmetic without Date maths. */
const monthIndex = (value, now) => {
    const text = String(value || '').trim().toLowerCase();
    if (!text) return null;
    if (['present', 'current', 'now', 'ongoing'].includes(text)) {
        return now.getUTCFullYear() * 12 + now.getUTCMonth();
    }
    const m = text.match(/^(\d{4})-(\d{1,2})$/);
    if (m) return Number(m[1]) * 12 + (Number(m[2]) - 1);
    const y = text.match(/^(\d{4})$/);
    // A bare year is pinned to mid-year, matching the timeline enrichment's own
    // convention, so the two never disagree about the same date.
    if (y) return Number(y[1]) * 12 + 5;
    return null;
};

const result = (verdict, detail, observed = null) => ({ verdict, detail, observed });

/**
 * A numeric field's value, or null when the parser never established it.
 *
 * `Number(null)` is 0 and `Number('')` is 0, both finite — so reading a missing
 * field through a bare Number() turns "we could not work out how much experience
 * this person has" into "this person has zero years", and a min_years floor then
 * FAILS them. That is the exact false negative this module's header promises never
 * to produce, arriving through a JavaScript coercion rather than a decision.
 */
const numericFieldValue = (facts, field) => {
    const raw = asObject(facts)[field];
    if (raw === null || raw === undefined || raw === '') return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
};

const NEEDS_FIELD = (field) => result(
    'needs_review',
    `${field} could not be established from this resume, so this rule was left for a human rather than failed.`
);

// ── min_years ─────────────────────────────────────────────────────────────────
//
// Years are binary here: this predicate answers "is the requirement met" (pass / fail, at any
// distance) and never returns `partial`. A recruiter who wrote "7+ years" did not write "half
// of 7+", and a partial on a hard filter would let the candidate through the gate.
//
// What a fail COSTS is decided one layer up, in code, by
// yearsGap.js (deterministicRules.js applies it): <= 2 years short reads Partly met, beyond Not met, and the rule's marks scale
// x0.9 / 0.8 / 0.5 / 0.25 / 0 by the gap. The predicate stays the one place that says met or not.

const minYears = (predicate, facts) => {
    const field = String(predicate.field || 'total_experience_years');
    const floor = Number(predicate.value ?? predicate.n ?? predicate.min);
    if (!Number.isFinite(floor)) return result('needs_review', `min_years has no usable threshold.`);
    if (!NUMERIC_FIELDS.has(field)) return result('needs_review', `min_years cannot read "${field}".`);

    const value = numericFieldValue(facts, field);
    if (value === null) return NEEDS_FIELD(field);

    const said = measured(field, value, facts);
    const tail = caveat(field, facts);
    if (value >= floor) {
        return result('pass', `${said}, at or above the required ${floor}${tail}.`, value);
    }
    return result('fail', `${said}, below the required ${floor}${tail}.`, value);
};

// ── range ─────────────────────────────────────────────────────────────────────
//
// A band. Binary like min_years.
//
//   below the minimum     -> fail, at any distance (no near-miss partial: 6.9 against 7 is a miss)
//   inside the band       -> pass
//   above the maximum     -> pass when the band has a minimum: the requirement the employer
//                            wrote is "at least <min> years", and a machine must not treat
//                            "too experienced" as a miss (that is a conversation, not a
//                            rejection). The detail still says the
//                            candidate is above the band, so the recruiter sees it.
//   a band with ONLY a maximum -> the maximum is the requirement, so above it is a fail.
const range = (predicate, facts) => {
    const field = String(predicate.field || 'total_experience_years');
    const min = Number(predicate.min);
    const max = Number(predicate.max);
    if (!NUMERIC_FIELDS.has(field)) return result('needs_review', `range cannot read "${field}".`);
    if (!Number.isFinite(min) && !Number.isFinite(max)) {
        return result('needs_review', 'range has neither a minimum nor a maximum.');
    }

    const value = numericFieldValue(facts, field);
    if (value === null) return NEEDS_FIELD(field);

    const said = measured(field, value, facts);
    const tail = caveat(field, facts);
    const band = Number.isFinite(min) && Number.isFinite(max) ? `${min}–${max}` : (Number.isFinite(min) ? `${min}+` : `up to ${max}`);
    if (Number.isFinite(min) && value < min) {
        return result('fail', `${said}, below the ${band} band${tail}.`, value);
    }
    if (Number.isFinite(max) && value > max) {
        if (!Number.isFinite(min)) return result('fail', `${said}, above the ${band} band${tail}.`, value);
        return result('pass', `${said}, above the ${band} band (the minimum is what is required, so this is met)${tail}.`, value);
    }
    return result('pass', `${said}, inside the ${band} band${tail}.`, value);
};

// ── recency ───────────────────────────────────────────────────────────────────
//
// "Used it recently" and "used it once, years ago" are different claims about the
// same skill, and prose could only ever ask for the first and get the second.
const recency = (predicate, facts, now) => {
    const term = String(predicate.evidence || predicate.skill || '').trim();
    const within = Number(predicate.within_months);
    if (!term) return result('needs_review', 'recency has no evidence term to look for.');
    if (!Number.isFinite(within) || within <= 0) return result('needs_review', 'recency has no usable window.');

    const roles = [...asArray(facts.work_experience), ...asArray(facts.projects)]
        .map(asObject)
        .filter((r) => Object.keys(r).length > 0);
    if (roles.length === 0) return NEEDS_FIELD('work_experience');

    const nowIndex = now.getUTCFullYear() * 12 + now.getUTCMonth();
    let mostRecent = null;
    let sawTermWithoutDate = false;

    for (const role of roles) {
        const haystack = [role.description, Array.isArray(role.stack) ? role.stack.join(' ') : null, role.role, role.title, role.company, role.name]
            .filter(Boolean)
            .join(' ');
        if (!containsTerm(haystack, term)) continue;

        const end = monthIndex(role.end_date ?? role.end_year, now);
        if (end === null) { sawTermWithoutDate = true; continue; }
        if (mostRecent === null || end > mostRecent) mostRecent = end;
    }

    if (mostRecent === null) {
        // The term appears but nothing dates it — that is unknown, not stale.
        if (sawTermWithoutDate) {
            return result('needs_review', `"${term}" appears but no role carrying it has a usable end date.`);
        }
        return result('fail', `No role or project mentions "${term}".`);
    }

    const monthsAgo = Math.max(0, nowIndex - mostRecent);
    return monthsAgo <= within
        ? result('pass', `"${term}" last used ${monthsAgo} month(s) ago, inside the ${within}-month window.`, monthsAgo)
        : result('fail', `"${term}" last used ${monthsAgo} month(s) ago, outside the ${within}-month window.`, monthsAgo);
};

// ── corroborated ──────────────────────────────────────────────────────────────
//
// A skills list is a claim; a role description is evidence for it. This is the
// predicate that separates the two. Without it a keyword-stuffed line such as
// "Java, Go, Kotlin, PostgreSQL, Kafka, Pulsar, PCI-DSS, RBI, SOX" earns credit on
// several rules, because a skills line is, verbatim, in the resume.
//
// A skill counts when a role (or project) describes DOING it. Demonstrated-but-
// undeclared therefore passes, and declared-but-undemonstrated fails. `any_of` lists
// alternatives the JD accepts ("Go, Java or Node.js").
//
// Without the claim, a folded match on an AMBIGUOUS term is not evidence: "Go" in
// "go-live", "C#" in "C-level", "Node.js" via "American Express". So an
// ambiguous term counts on the base rule (claimed in skills, then described), or
// when a role spells it exactly (skillFamilies.EXACT_SPELLINGS).
//
// That anchor needs a skills list to look at. With none, a folded hit on an
// ambiguous term ("built services in go") is undecidable, not absent: the engine
// cannot see whether it was claimed. If no alternative passes outright, that is
// NEEDS_FIELD('skills'), never a fail.

/** Does this skills-list entry claim the term? Punctuation-aware where the fold loses it. */
const claims = (entry, term) => (losesPunctuation(term)
    ? exactPattern(term, 'i').test(String(entry))
    : containsTerm(entry, term));

// Word forms. "Dockerized services" describes doing Docker, and a whole-word match
// alone would refuse it. A term also matches when a
// whitelisted suffix follows it (skillFamilies.WORD_FORM_SUFFIXES), but only for a
// term skillFamilies says may take one: never an ambiguous name ("Go" is not "goes"),
// never one under four letters, never an ordinary English word ("React" is not
// "reacted"). "-based" / "-driven" already match: the fold makes the hyphen a space.
const wordFormPattern = (folded) => new RegExp(
    `(?:^| )(${escapeRegExp(folded)}(?:${WORD_FORM_SUFFIXES.join('|')}))(?= |$)`
);

/**
 * The folded form of `term` found in `haystack` (the term itself, or the term plus a
 * whitelisted suffix), or null. Same fold and boundaries as containsTerm.
 */
const findTermForm = (haystack, term) => {
    const h = fold(haystack);
    const t = fold(term);
    if (!h || !t) return null;
    if (` ${h} `.includes(` ${t} `)) return t;
    if (!allowsWordForms(term)) return null;
    const m = wordFormPattern(t).exec(h);
    return m ? m[1] : null;
};

/** The term as found in the role text (as written, or as the word form), or null. */
const evidenceFor = (term, requested, text, skills) => {
    if (!isAmbiguous(term) || skills.some((s) => claims(s, term))) {
        const form = findTermForm(text, term);
        if (form === null) return null;
        return form === fold(term) ? term : form;
    }
    return exactSpellings(term, requested).find((spelling) => exactPattern(spelling).test(text)) || null;
};

/** The skills a corroborated predicate asks about, as the rubric wrote them. */
const corroboratedTerms = (predicate) => (Array.isArray(predicate && predicate.any_of) && predicate.any_of.length
    ? predicate.any_of : [predicate && (predicate.skill || predicate.evidence)])
    .map((s) => String(s || '').trim()).filter(Boolean);

/** The first requested skill the text describes, as `{ skill, hit }`, plus whether an ambiguous term could not be anchored. */
const firstHit = (wanted, text, skills) => {
    const noSkillsList = !skills.some((s) => fold(s));
    let unanchored = false;
    for (const skill of wanted) {
        let hit = null;
        for (const term of termsFor(skill)) {
            hit = evidenceFor(term, skill, text, skills);
            if (hit) break;
            if (noSkillsList && isAmbiguous(term) && containsTerm(text, term)) unanchored = true;
        }
        if (hit) return { skill, hit, unanchored };
    }
    return { skill: null, hit: null, unanchored };
};

// A line that only LISTS technologies ("Tech: React, Node, Redis", "Built with Go, Kafka, Redis") is the skills list again, in
// a project's clothes: it says the name was written down, not that the work was done. Stricter than the parser's stack line
// (resumeParser.stackItems, which only needs 60% known technologies) in the safe direction: here EVERY item must be a
// technology name (techLexicon.isTechnologyName), because a false "list" costs a real project line its credit.
// "Built REST APIs, integrated Kafka, deployed on AWS" is use; "Spring Boot, Kafka, Redis" is a list.
const STACK_LABEL = /^\s*(?:tech(?:nologies)?(?:\s+stack)?|stack|tools?|built\s+with|skills?)\s*[:\-\u2013\u2014]/i;
const BUILT_WITH = /^\s*(?:built|developed|made|powered)\s+(?:with|using)\s+(.+)$/i;
const LIST_SPLIT = /[,;|\u2022\u00b7]|\s+and\s+|\s*&\s*|\s*\/\s*/i;
const isBareList = (line) => {
    if (STACK_LABEL.test(line)) return true;
    const text = String(line).trim();
    if (/[.!?]\s*$/.test(text)) return false;
    const names = (parts) => parts.map((x) => x.trim()).filter(Boolean);
    // "Built with Kafka, Redis and Go": a short line whose whole tail is technology names.
    const builtWith = BUILT_WITH.exec(text);
    if (builtWith && text.split(/\s+/).length <= 10) {
        const tail = names(builtWith[1].split(LIST_SPLIT));
        if (tail.length > 0 && tail.every(isTechnologyName)) return true;
    }
    const items = names(text.split(/[,;|\u2022\u00b7]/));
    return items.length >= 3 && items.every((x) => x.split(/\s+/).length <= 4 && isTechnologyName(x));
};

/** What the candidate's projects say about doing things: descriptions and names, minus the lines that are only a technology list. */
const projectProseOf = (facts) => asArray(facts.projects).map(asObject).map((e) => [
    ...String(e.description || '').split(/[\n\r]+/).filter((line) => line.trim() && !isBareList(line)),
    e.role, e.title, e.name,
].filter(Boolean).join(' ')).join(' \n ');

const corroborated = (predicate, facts, _now, _verdictByRule, { projectsPartial = false } = {}) => {
    const wanted = corroboratedTerms(predicate);
    const where = String(predicate.in || 'work_experience');
    if (wanted.length === 0) return result('needs_review', 'corroborated has no skill to check.');
    const sources = where === 'projects' ? asArray(facts.projects) : asArray(facts.work_experience);
    if (sources.length === 0) return NEEDS_FIELD(where);
    const text = sources.map(asObject).map((e) => [e.description, e.role, e.title, e.name].filter(Boolean).join(' ')).join(' \n ');
    const skills = asArray(facts.skills);
    const found = firstHit(wanted, text, skills);
    if (found.hit) return result('pass', `"${found.skill}" is described in ${where}${fold(found.hit) !== fold(found.skill) ? ` (as "${found.hit}")` : ''}.`);
    if (found.unanchored) return NEEDS_FIELD('skills');
    // Non-entry roles on scale_version 3 (the caller decides): a skill DONE in a project but in no role is evidence short of a
    // role's, so partial rather than fail. A bare technology list, in the skills section or inside a project, is not.
    if (projectsPartial && where === 'work_experience') {
        const inProject = firstHit(wanted, projectProseOf(facts), skills);
        if (inProject.hit) {
            return result('partial', `"${inProject.skill}" is described in a project${fold(inProject.hit) !== fold(inProject.skill) ? ` (as "${inProject.hit}")` : ''}, but in no work_experience role.`);
        }
    }
    const declared = skills.some((s) => wanted.some((w) => termsFor(w).some((t) => claims(s, t))));
    return result('fail', declared
        ? `${wanted.join(' / ')} appears only in the skills list; no ${where} entry describes doing it.`
        : `No ${where} entry describes ${wanted.join(' / ')}.`);
};

// ── n_of_m ────────────────────────────────────────────────────────────────────
//
// "Any 2 of these 3". Without it a role that genuinely wants breadth has to be
// written as three separate rules that each look mandatory.
//
// Evaluated LAST, over verdicts the other rules already produced. An undecided
// input is only fatal when it could still change the answer — if two of three have
// already passed and the third is unknown, "at least 2" is settled.
const nOfM = (predicate, _facts, _now, verdictByRule) => {
    const need = Number(predicate.n);
    const ruleIds = asArray(predicate.rule_ids).map((x) => String(x || '').trim()).filter(Boolean);
    if (!Number.isFinite(need) || need <= 0) return result('needs_review', 'n_of_m has no usable n.');
    if (ruleIds.length === 0) return result('needs_review', 'n_of_m references no rules.');

    const credit = { pass: 1, partial: 0.5, fail: 0 };
    let earned = 0;
    let unknown = 0;
    const parts = [];

    for (const id of ruleIds) {
        const verdict = String((verdictByRule && verdictByRule.get(id)) || '').toLowerCase();
        if (Object.prototype.hasOwnProperty.call(credit, verdict)) {
            earned += credit[verdict];
            parts.push(`${id}=${verdict}`);
        } else {
            unknown += 1;
            parts.push(`${id}=undecided`);
        }
    }

    const detail = `${earned} of ${need} required, across ${ruleIds.length} rules (${parts.join(', ')}).`;
    if (earned >= need) return result('pass', detail, earned);
    // Could the undecided ones still get there? If so nothing is settled yet.
    if (earned + unknown >= need) return result('needs_review', `${detail} Undecided rules could still satisfy it.`, earned);
    return result('fail', detail, earned);
};

const EVALUATORS = {
    [PREDICATE_TYPES.MIN_YEARS]: minYears,
    [PREDICATE_TYPES.RANGE]: range,
    [PREDICATE_TYPES.RECENCY]: recency,
    [PREDICATE_TYPES.CORROBORATED]: corroborated,
    [PREDICATE_TYPES.N_OF_M]: nOfM,
};

/** Does this predicate depend on other rules' verdicts? Those run in a second pass. */
const isMetaPredicate = (predicate) => asObject(predicate).type === PREDICATE_TYPES.N_OF_M;

/**
 * Is this a predicate this engine can actually execute?
 *
 * Used by the compiler to refuse a rule marked deterministic that carries a
 * predicate nothing here implements — a rule like that would silently never be
 * evaluated, which is the worst of both worlds: no model call and no arithmetic.
 */
const validatePredicate = (predicate) => {
    const p = asObject(predicate);
    const type = String(p.type || '');
    if (!type) return 'predicate has no type';
    if (!EVALUATORS[type]) return `unknown predicate type "${type}"`;

    if (type === PREDICATE_TYPES.MIN_YEARS) {
        if (!NUMERIC_FIELDS.has(String(p.field || 'total_experience_years'))) {
            return `min_years cannot read "${p.field}" — it is not a computed numeric field`;
        }
        if (!Number.isFinite(Number(p.value ?? p.n ?? p.min))) return 'min_years has no numeric threshold';
    }
    if (type === PREDICATE_TYPES.RANGE) {
        if (!NUMERIC_FIELDS.has(String(p.field || 'total_experience_years'))) {
            return `range cannot read "${p.field}" — it is not a computed numeric field`;
        }
        if (!Number.isFinite(Number(p.min)) && !Number.isFinite(Number(p.max))) {
            return 'range needs at least one of min/max';
        }
    }
    if (type === PREDICATE_TYPES.RECENCY) {
        if (!String(p.evidence || p.skill || '').trim()) return 'recency has no evidence term';
        if (!Number.isFinite(Number(p.within_months)) || Number(p.within_months) <= 0) {
            return 'recency has no positive within_months window';
        }
    }
    if (type === PREDICATE_TYPES.CORROBORATED) {
        const any = Array.isArray(p.any_of) ? p.any_of.filter((s) => String(s || '').trim()) : [];
        if (any.length === 0 && !String(p.skill || p.evidence || '').trim()) return 'corroborated has no skill';
        const where = String(p.in || 'work_experience');
        if (where !== 'work_experience' && where !== 'projects') {
            return `corroborated "in" must be work_experience or projects, not "${where}"`;
        }
    }
    if (type === PREDICATE_TYPES.N_OF_M) {
        if (!Number.isFinite(Number(p.n)) || Number(p.n) <= 0) return 'n_of_m has no positive n';
        if (asArray(p.rule_ids).length === 0) return 'n_of_m references no rule_ids';
    }
    return null;
};

/**
 * Evaluate one predicate against the parsed resume facts.
 *
 * @param {object} predicate
 * @param {object} facts             the enriched, code-computed resume facts
 * @param {object} [options]
 * @param {Date}   [options.now]     injected so tests are not time-dependent
 * @param {Map}    [options.verdictByRule] other rules' verdicts, for n_of_m
 * @param {boolean} [options.projectsPartial] a skill done in a project but in no role is partial, not fail (corroborated only)
 * @returns {{verdict: string, detail: string, observed: *}}
 */
const evaluatePredicate = (predicate, facts, { now = new Date(), verdictByRule = new Map(), projectsPartial = false } = {}) => {
    const p = asObject(predicate);
    const fn = EVALUATORS[String(p.type || '')];
    if (!fn) return result('needs_review', `No deterministic evaluator for predicate type "${p.type}".`);
    try {
        return fn(p, asObject(facts), now, verdictByRule, { projectsPartial });
    } catch (err) {
        // A predicate must never take down a scoring run. An evaluator that throws
        // is a bug in this file, and the safe reading of a bug is "a human should
        // look", never "this candidate failed".
        return result('needs_review', `Predicate ${p.type} could not be evaluated: ${err.message}`);
    }
};

module.exports = {
    PREDICATE_TYPES,
    NUMERIC_FIELDS,
    evaluatePredicate,
    validatePredicate,
    isMetaPredicate,
    containsTerm,
    exactPattern,
    corroboratedTerms,
};
