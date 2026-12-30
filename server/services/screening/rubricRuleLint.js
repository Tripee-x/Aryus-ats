/**
 * Rule lint: what a rule SAYS must be what the engine DOES.
 *
 * A compile can write a deterministic predicate whose text carries clauses the
 * predicate ignores:
 *
 *   corroborated any_of [Kafka, Pulsar, ...]     "PARTIAL if: ... only for simple queueing"
 *   corroborated any_of [Docker, Kubernetes]     "PARTIAL if: ... DevOps team owned deployment"
 *   range 7-10 on total_experience_years         "... hands-on BACKEND roles ..."
 *
 * The report prints those clauses as the criteria. If the predicate alone decided, a
 * "Kafka consumer only" resume would pass because the word Kafka appears in a role, no
 * role would be checked for being backend, and a recruiter reading the report would be
 * told a check had been made that nothing made.
 *
 * Three answers, one per shape of rule:
 *
 *   keyword gate (corroborated / recency) + clause  -> HYBRID. The predicate stays a gate:
 *       not corroborated is a fail and the model is never asked. Corroborated, and the
 *       clause is graded by the model INSIDE the existing scorer call. See
 *       deterministicRules.planRuleDispatch. Decided from the rule's own content at scoring
 *       time (evaluationModeOf), so an already frozen rubric is covered too.
 *   years check + a qualifier ("7+ years building backend services") -> SPLIT at compile
 *       time into a plain years rule and a separate model-graded rule for the qualifier.
 *   anything else that carries clause text its predicate cannot apply (n_of_m, a years check
 *       whose clause is about something other than years) -> a compile error. The rule falls
 *       back to model evaluation so the text is applied, and the freeze is blocked so a
 *       human reads it.
 *
 * Pure: no I/O, no model calls, never throws.
 */

'use strict';

const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const asArray = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (v === null || v === undefined ? '' : String(v).trim());

// Predicates that only test whether a term is present. A rule built on one is a gate: if
// the term is absent the answer is a fail and no model can change that; if it is present
// the predicate has said nothing about HOW WELL, which is the clause's job.
const GATE_TYPES = Object.freeze(new Set(['corroborated', 'recency']));
// Predicates that compare a computed number.
const NUMERIC_TYPES = Object.freeze(new Set(['min_years', 'range']));

const MODE = Object.freeze({ MODEL: 'model', CODE: 'code', HYBRID: 'hybrid' });

// A YEARS RULE is a numeric predicate on total_experience_years. The predicate answers pass or fail, so a years
// rule must never carry, show or be graded by "PARTIAL if" text. A shortfall is graded by its SIZE in code
// (yearsGap.js), not by a clause.
const isYearsRule = (rule) => {
    const p = asObject(asObject(rule).predicate);
    return NUMERIC_TYPES.has(p.type) && str(p.field || 'total_experience_years') === 'total_experience_years';
};

const yearsFloorOf = (predicate) => {
    const p = asObject(predicate);
    const n = p.type === 'min_years' ? Number(p.value ?? p.n ?? p.min) : Number(p.min);
    return p.type === 'min_years' || (p.min !== undefined && p.min !== null) ? (Number.isFinite(n) ? n : null) : null;
};
const yearsCeilingOf = (predicate) => {
    const p = asObject(predicate);
    return p.type === 'range' && p.max !== undefined && p.max !== null && Number.isFinite(Number(p.max)) ? Number(p.max) : null;
};

/**
 * What a years check DOES, in a recruiter's words, or null when the rule is not a years rule.
 * Shown instead of the stored text, because an older frozen rubric's text can still
 * advertise "PARTIAL if 5-7 years".
 */
const yearsRuleText = (rule) => {
    if (!isYearsRule(rule)) return null;
    const predicate = asObject(asObject(rule).predicate);
    const floor = yearsFloorOf(predicate);
    const ceiling = yearsCeilingOf(predicate);
    // The text a recruiter reads must say what the check DOES. At or above is met;
    // a shortfall is flagged and cuts part of this one rule's marks by its size (yearsGap.js), so it must not say a near miss is
    // "not met" flat. It promises no partial credit by a PARTIAL clause: the cut is arithmetic, not a clause anyone grades.
    // (No bare "and": rubricCompiler.isCompoundClaim reads this text as the claim and would refuse the rule as two things at once.)
    const ending = ', counted from role dates. Met at or above the requirement; a shortfall is flagged, with a cut to part of this rule\'s marks by its size.';
    if (floor !== null) {
        const band = ceiling !== null ? ` (a band of ${floor}-${ceiling} years: above ${ceiling} is still met)` : '';
        return `At least ${floor} years of experience${band}${ending}`;
    }
    return ceiling !== null ? `At most ${ceiling} years of experience${ending}` : null;
};

/** The short name of a years rule, or null. */
const yearsRuleLabel = (rule) => {
    if (!isYearsRule(rule)) return null;
    const predicate = asObject(asObject(rule).predicate);
    const floor = yearsFloorOf(predicate);
    const ceiling = yearsCeilingOf(predicate);
    // A band keeps its own name, so a hard floor and a band on the same page never share a label.
    if (floor !== null) return ceiling === null ? `${floor}+ years of experience` : `${floor}+ years of experience (band ${floor}-${ceiling})`;
    return ceiling !== null ? `At most ${ceiling} years of experience` : null;
};

/**
 * The requirement text to SHOW: a years rule says what it checks, every other rule its own text, with the skills-list
 * contradiction repaired so an older frozen rubric never displays it.
 */
const displayDescriptionOf = (rule) => yearsRuleText(rule) || repairSkillsListPartial(asObject(rule).description).description;
/** The name to SHOW: a years rule is named for the check it is, not for a qualifier it never applied. */
const displayLabelOf = (rule) => yearsRuleLabel(rule) || str(asObject(rule).label);

// ── Clause text ──────────────────────────────────────────────────────────────

/**
 * "<claim> PARTIAL if: <a>. FAILS if: <b>." -> its three parts.
 * `hasClause` is true only when at least one of PARTIAL / FAILS has a body, so a stray
 * "PARTIAL if:" with nothing after it is not text anybody needs applied.
 */
const parseClause = (description) => {
    const text = str(description);
    const marks = [...text.matchAll(/\b(PARTIAL|FAILS?)\s+if\s*:/gi)];
    if (marks.length === 0) return { claim: text, partial: '', fails: '', hasClause: false };
    let partial = '';
    let fails = '';
    marks.forEach((m, i) => {
        const start = m.index + m[0].length;
        const end = i + 1 < marks.length ? marks[i + 1].index : text.length;
        const body = text.slice(start, end).trim();
        if (/^partial/i.test(m[1])) partial = partial ? `${partial} ${body}` : body;
        else fails = fails ? `${fails} ${body}` : body;
    });
    return { claim: text.slice(0, marks[0].index).trim(), partial, fails, hasClause: Boolean(partial || fails) };
};

// ── A skill named only in the skills list ───────────────────────────────────
//
// A compile can write a keyword-gated skill rule whose PARTIAL clause says "appears in the skills list or in a peripheral
// capacity" and whose FAILS clause says "appears only as a listed skill that no role or project uses": one case, two outcomes.
// The keyword gate decides that case as a fail, so the report would then say the rule's PARTIAL/FAILS wording "was not
// graded", as if a gate had overridden the rubric's own PARTIAL outcome.
//
// The decision follows the gate and the FAILS clause: a skill named only in the
// skills list is a FAIL. PARTIAL is for a peripheral mention INSIDE a role or project description. So when both clauses match
// the skills-list case, the skills list is taken out of PARTIAL. Applied at compile (applyRuleLint) and, in memory, to a frozen
// rubric at load (repairRubricConfig) and at display (displayDescriptionOf), so the stored rubric never needs a recompile.

// The skills-list case in the ways a compile words it: "in the skills list", "in their skills section", "listed in skills",
// "listed as a skill", "only as a listed skill". The match INCLUDES the preposition, so removing it leaves a sentence.
const SKILLS_LIST_CASE = new RegExp([
    '\\b(?:in|on|from|under)\\s+(?:the\\s+|their\\s+|a\\s+)?(?:(?:technical|tech|key|core)\\s+)?skills?\\s+(?:list|section|line|summary)\\b',
    '\\b(?:listed|named|mentioned)\\s+(?:only\\s+)?(?:in|under)\\s+(?:the\\s+|their\\s+)?skills?\\b(?:\\s+(?:list|section))?',
    '\\blisted\\s+(?:only\\s+)?as\\s+a\\s+(?:skill|tool)\\b',
    '\\b(?:only\\s+)?as\\s+a\\s+listed\\s+(?:skill|tool)\\b',
].join('|'), 'i');

// A use that is INSIDE a role or project: the sentence the repair writes, and what an author writes for the same idea.
const INSIDE_ROLE = /\b(?:inside|within)\s+(?:a|an|the|one|any)\s+(?:\w+\s+){0,3}?(?:role|project|job|internship)\b/i;
const PERIPHERAL_USE = /\b(?:peripheral\s+(?:capacity|use|role|mention)|in\s+passing)\b/i;
const INSIDE_ROLE_TEXT = 'inside a role or project';
const GENERIC_PERIPHERAL_PARTIAL = `the skill is mentioned in passing ${INSIDE_ROLE_TEXT} description, with no substantive use`;

// Take the skills-list alternative out of one PARTIAL body and say the use is inside a role or project.
const partialWithoutSkillsList = (body) => {
    const m = SKILLS_LIST_CASE.exec(body);
    if (!m) return body;
    const before = body.slice(0, m.index);
    const after = body.slice(m.index + m[0].length);
    const trailing = (/[.\s]*$/.exec(body) || [''])[0];
    let out;
    if (/^\s*,?\s*(?:or|and\/or)\s+/i.test(after)) {
        out = `${before}${after.replace(/^\s*,?\s*(?:or|and\/or)\s+/i, '')}`;
    } else if (/,?\s*(?:or|and\/or)\s+$/i.test(before)) {
        out = `${before.replace(/,?\s*(?:or|and\/or)\s+$/i, '')}${after}`;
    } else {
        // Nothing else was said: the PARTIAL WAS the skills list. Say the peripheral case instead.
        return `${GENERIC_PERIPHERAL_PARTIAL[0].toUpperCase()}${GENERIC_PERIPHERAL_PARTIAL.slice(1)}${trailing}`;
    }
    out = out.replace(/\s+/g, ' ').replace(/[.\s]+$/, '').trim();
    if (SKILLS_LIST_CASE.test(out)) return `${GENERIC_PERIPHERAL_PARTIAL[0].toUpperCase()}${GENERIC_PERIPHERAL_PARTIAL.slice(1)}${trailing}`;
    if (!INSIDE_ROLE.test(out)) {
        // "... in a peripheral capacity, with no role showing substantive use" -> "... in a peripheral capacity inside a role or project, with ..."
        const comma = out.indexOf(',');
        out = comma >= 0 ? `${out.slice(0, comma)} ${INSIDE_ROLE_TEXT}${out.slice(comma)}` : `${out} ${INSIDE_ROLE_TEXT}`;
    }
    return `${out}${trailing}`;
};

/**
 * A rule text whose PARTIAL and FAILS clauses both describe "the skill is only in the skills list", with the skills list
 * taken out of PARTIAL. FAILS is the decision and is never touched. Idempotent; a text with nothing to repair comes back
 * as the same string.
 *
 * @returns {{description: string, changed: boolean}}
 */
const repairSkillsListPartial = (description) => {
    const text = str(description);
    const marks = [...text.matchAll(/\b(PARTIAL|FAILS?)\s+if\s*:/gi)];
    if (marks.length === 0) return { description: text, changed: false };
    const { partial, fails } = parseClause(text);
    if (!partial || !fails || !SKILLS_LIST_CASE.test(partial) || !SKILLS_LIST_CASE.test(fails)) return { description: text, changed: false };

    let out = '';
    let cursor = 0;
    marks.forEach((m, i) => {
        if (!/^partial/i.test(m[1])) return;
        const start = m.index + m[0].length;
        const end = i + 1 < marks.length ? marks[i + 1].index : text.length;
        const raw = text.slice(start, end);
        const lead = (/^\s*/.exec(raw) || [''])[0];
        const tail = (/\s*$/.exec(raw) || [''])[0];
        const body = raw.trim();
        out += text.slice(cursor, start) + lead + partialWithoutSkillsList(body) + tail;
        cursor = end;
    });
    out += text.slice(cursor);
    return { description: out, changed: out !== text };
};

/** The advisory sentence for a rule the repair changed. */
const skillsListWarning = (ruleId) => `Rule ${ruleId} had a PARTIAL clause and a FAILS clause that both described a skill named only in the skills list; a skill named only in the skills list is Not met, so the skills list was taken out of the PARTIAL wording (PARTIAL is a peripheral use inside a role or project).`;

/**
 * True when this rule carries PARTIAL wording that a failed keyword gate SKIPPED: a PARTIAL clause, distinct from FAILS, that does
 * not itself presuppose the term is used inside a role or project. The rule that says "peripheral capacity inside a role or project"
 * cannot apply once the keyword check found the term in no role or project, so nothing was skipped and nothing is disclosed.
 * A rule with no PARTIAL clause has nothing to skip either.
 */
const partialWordingSkipped = (rule) => {
    const { partial, fails } = parseClause(repairSkillsListPartial(asObject(rule).description).description);
    if (!partial) return false;
    const norm = (s) => str(s).toLowerCase().replace(/[.\s]+$/, '');
    if (norm(partial) === norm(fails)) return false;
    return !INSIDE_ROLE.test(partial);
};

/**
 * A frozen rubric, repaired in memory (no recompile, no write). Copies only what it changes: a rubric with nothing to repair is
 * handed back as the same object, so a caller can compare identity. The repaired text goes to BOTH places the engine reads a rule
 * from, rubric_dsl.rules[].description and the scorer's scoring_rubric check/signal text.
 */
const repairRubricConfig = (rubricConfig) => {
    const cfg = asObject(rubricConfig);
    const rules = asArray(asObject(cfg.rubric_dsl).rules);
    const fixed = new Map();
    for (const rule of rules) {
        const r = asObject(rule);
        if (!r.rule_id || str(r.status || 'active') !== 'active' || !r.description) continue;
        const out = repairSkillsListPartial(r.description);
        if (out.changed) fixed.set(String(r.rule_id).trim(), out.description);
    }
    if (fixed.size === 0) return rubricConfig;

    const patch = (list, textKey) => (list === undefined ? undefined : asArray(list).map((item) => {
        const it = asObject(item);
        const id = String(it.rule_id || '').trim();
        return fixed.has(id) && typeof it[textKey] === 'string' ? { ...it, [textKey]: repairSkillsListPartial(it[textKey]).description } : item;
    }));
    const rubric = asObject(cfg.scoring_rubric);
    const nextRubric = { ...rubric };
    for (const [key, textKey] of [['baseline_checks', 'check'], ['p0_weights', 'signal']]) {
        if (rubric[key] !== undefined) nextRubric[key] = patch(rubric[key], textKey);
    }
    return {
        ...cfg,
        rubric_dsl: {
            ...asObject(cfg.rubric_dsl),
            rules: rules.map((rule) => (fixed.has(String(asObject(rule).rule_id || '').trim()) ? { ...rule, description: fixed.get(String(rule.rule_id).trim()) } : rule)),
        },
        ...(cfg.scoring_rubric !== undefined ? { scoring_rubric: nextRubric } : {}),
    };
};

// ── How a rule is evaluated ──────────────────────────────────────────────────

/**
 * Who decides this rule: 'model' (an llm rule), 'code' (a predicate that says everything
 * the rule says) or 'hybrid' (a keyword gate whose PARTIAL/FAILS text the model grades).
 *
 * Derived from the rule itself, never stored, so the answer is the same for a rubric
 * compiled last month and one compiled today.
 */
const evaluationModeOf = (rule) => {
    const r = asObject(rule);
    if (r.evaluator !== 'deterministic' || !asObject(r.predicate).type) return MODE.MODEL;
    if (GATE_TYPES.has(asObject(r.predicate).type) && parseClause(r.description).hasClause) return MODE.HYBRID;
    return MODE.CODE;
};

// ── Years vs qualifier ───────────────────────────────────────────────────────

const YEARS_UNIT = '(?:years?|yrs?)';
const EXPERIENCE_TAIL = '(?:\\s+of(?:\\s+(?:professional|relevant|hands-on|total|commercial|industry))*\\s+experience)?';
const LEAD = '(?:(?:at least|minimum of|min\\.?|over|more than|up to|under|fewer than|less than)\\s+)?';
const NUM = '\\d+(?:\\.\\d+)?';

// The field's own name, and everything after it in the sentence: "with total_experience_years
// in the 7-10 band" / "total_experience_years is at least 4".
const FIELD_PHRASE = /(?:\b(?:with|and)\s+)?\btotal_experience_years\b[^,;]*?(?=[,;]|\.\s|\.$|$)/gi;
const NUMERIC_PHRASES = [
    new RegExp(`\\b${LEAD}${NUM}\\s*(?:[-–—]|to)\\s*${NUM}\\s*\\+?\\s*${YEARS_UNIT}\\b${EXPERIENCE_TAIL}`, 'gi'),
    new RegExp(`\\b${LEAD}${NUM}\\s*\\+?\\s*${YEARS_UNIT}\\b(?:\\s+or\\s+more)?${EXPERIENCE_TAIL}`, 'gi'),
];

// A clause item that speaks only about years.
const YEARS_ITEM = new RegExp(
    `total_experience_years|\\b${NUM}\\s*(?:[-–—]|to)\\s*${NUM}\\b|\\b(?:under|below|over|above|fewer than|less than|more than|at least)\\s+${NUM}\\b|\\b${YEARS_UNIT}\\b`,
    'i'
);

// Words that carry no qualifier: the boilerplate around a years band.
const FILLER = new Set(('candidate candidates has have had shows show showing work_experience work experience experienced of in the a an with and or '
    + 'total years year minimum min at least more than over professional professionally relevant from job jobs field band range is are be to for on '
    + 'as their his her its that this by industry commercial hands-on up under').split(/\s+/));

const contentWords = (text) => str(text)
    .replace(/\([^)]*\)/g, ' ')
    .toLowerCase()
    .match(/[a-z][a-z\-/_]*/g)
    ?.filter((w) => !FILLER.has(w)) || [];

/** The claim with its years expressions removed, and whether what is left is a real qualifier. */
const stripYears = (claim) => {
    let rest = str(claim);
    let found = false;
    for (const re of [FIELD_PHRASE, ...NUMERIC_PHRASES]) {
        const next = rest.replace(re, ' ');
        if (next !== rest) found = true;
        rest = next;
    }
    rest = rest
        .replace(/\(\s*\)/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/^[\s,;:.\-–]+|[\s,;:.\-–]+$/g, '')
        .replace(/\s+([,;.])/g, '$1')
        .replace(/^(?:with|and|of|in|as|for)\s+/i, '')
        .replace(/[\s,;:]+(?:with|and|of|in)$/i, '');
    return { found, remainder: rest, hasQualifier: contentWords(rest).length > 0 };
};

// A PARTIAL / FAILS body, cut into its separate conditions, each remembering the separator
// that came before it so the kept ones can be put back together in the author's own words
// ("product management, QA, support, or another function" is one list, not two conditions).
const clauseItems = (body) => {
    const items = [];
    const re = /;\s*(?:or\s+)?|,\s+or\s+/gi;
    const text = str(body);
    let last = 0;
    let sep = '';
    for (let m = re.exec(text); m; m = re.exec(text)) {
        items.push({ text: text.slice(last, m.index), sep });
        sep = m[0];
        last = m.index + m[0].length;
    }
    items.push({ text: text.slice(last), sep });
    return items
        .map((i) => ({ text: i.text.replace(/^\s*or\s+/i, '').replace(/[.\s]+$/, '').trim(), sep: i.sep }))
        .filter((i) => i.text);
};
const joinItems = (items) => items.map((i, n) => (n === 0 ? i.text : `${i.sep.replace(/\s*$/, ' ')}${i.text}`)).join('');

const yearsBand = (predicate) => {
    const p = asObject(predicate);
    if (p.type === 'min_years') {
        const n = Number(p.value ?? p.n ?? p.min);
        return Number.isFinite(n) ? `total_experience_years is at least ${n}` : null;
    }
    const min = Number(p.min);
    const max = Number(p.max);
    const hasMin = p.min !== undefined && p.min !== null && Number.isFinite(min);
    const hasMax = p.max !== undefined && p.max !== null && Number.isFinite(max);
    if (hasMin && hasMax) return `total_experience_years in the ${min}-${max} band`;
    if (hasMin) return `total_experience_years is at least ${min}`;
    if (hasMax) return `total_experience_years is at most ${max}`;
    return null;
};

const GENERIC_PARTIAL = 'the work is real but only part of it matches, or it is described without the specifics named above';
const GENERIC_FAILS = 'no role the candidate has held shows it';

/**
 * Pulls the qualifier out of a compound years rule.
 *
 * @param {{description: string, predicate: object}} rule  a numeric-predicate rule
 * @returns {{yearsText: string, qualifierText: string} | null} null when the rule is not
 *   compound (nothing to split), is not numeric, or its years cannot be found in its claim.
 */
const splitCompoundYears = (rule) => {
    const r = asObject(rule);
    const predicate = asObject(r.predicate);
    if (!NUMERIC_TYPES.has(predicate.type)) return null;
    const yearsText = yearsBand(predicate);
    if (!yearsText) return null;

    const { claim, partial, fails } = parseClause(r.description);
    const { found, remainder, hasQualifier } = stripYears(claim);
    if (!found || !hasQualifier) return null;

    const sentence = /\b(?:shows?|has|have|held|contains?|describes?|includes?)\b/i.test(remainder)
        ? remainder
        // "backend experience" reads as its own noun phrase; "has experience in backend experience" does not.
        : /\bexperience\s*$/i.test(remainder)
            ? `work_experience shows ${remainder.replace(/^(?:of|in|as)\s+/i, '')}`
            : `work_experience shows the candidate has experience in ${remainder.replace(/^(?:of|in|as)\s+/i, '')}`;

    const keep = (body, generic) => {
        const items = clauseItems(body).filter((item) => !YEARS_ITEM.test(item.text));
        return items.length > 0 ? joinItems(items) : generic;
    };
    const qualifierText = `${sentence.replace(/[.\s]+$/, '')}. PARTIAL if: ${keep(partial, GENERIC_PARTIAL).replace(/[.\s]+$/, '')}. FAILS if: ${keep(fails, GENERIC_FAILS).replace(/[.\s]+$/, '')}.`;
    return { yearsText, qualifierText };
};

// ── A years claim written as prose ───────────────────────────────────────────
//
// A prose rule that says "at least 3 years backend experience" would be graded by a model from the resume's own sentence, with
// partial credit, while years are computed from role dates and are Met or Not met. The build prompt tells the model to write
// exactly one min_years rule and no other years; this is the backstop for the compile that wrote one anyway. Conservative on
// purpose: a phrase is promoted only when it is a FLOOR of TOTAL experience. "3 years of Kafka" is a skill duration (only total
// years are computed), "within the last 3 years" is a recency window and "at most 4 years" is an upper limit (an age proxy):
// none of them is promoted.
const YEARS_PHRASE = /(?<![\w.])(\d+(?:\.\d+)?)\s*(\+)?\s*(?:(?:[-–—]|to)\s*(\d+(?:\.\d+)?)\s*\+?\s*)?(?:years?|yrs?)\b/i;
const WINDOW_BEFORE = /(?:last|past|previous|recent)\s*$/i;
const CEILING_BEFORE = /(?:at most|no more than|not more than|up to|under|fewer than|less than|maximum(?: of)?|max\.?|below|within)\s*$/i;
const TOTAL_AFTER_OF = /^of\s+(?:(?:professional|relevant|hands-on|total|commercial|industry|overall|proven|solid|practical|prior)\s+)*(?:experience|work(?:ing)?|software|backend|back-end|front-end|frontend|full[- ]stack|engineering|development|industry|professional)\b/i;
const EXPERIENCE_NOUN = /\b(?:experience|engineering|development|roles?|career|industry|software|backend|back-end|work)\b/i;

/**
 * What a years phrase in a rule's claim is: { kind: 'total', floor } | { kind: 'skill' | 'window' | 'ceiling', phrase } | null.
 * Only the first years phrase is read (a claim asks for one thing).
 */
const proseYears = (claim) => {
    const text = str(claim);
    const m = YEARS_PHRASE.exec(text);
    if (!m) return null;
    const before = text.slice(0, m.index);
    const after = text.slice(m.index + m[0].length).replace(/^\s*\+?\s*/, '');
    const phrase = m[0].trim();
    if (WINDOW_BEFORE.test(before)) return { kind: 'window', phrase };
    if (CEILING_BEFORE.test(before)) return { kind: 'ceiling', phrase };
    const tail = after.split(/[.;]/)[0].trim();
    // "3 years" and nothing else is a claim about total experience. Otherwise: "of experience/backend/engineering..." is total;
    // "of Kafka", "with Kafka" or a tail that names no kind of experience at all is the duration of a skill.
    const isSkill = tail !== '' && (/^of\s+\S/i.test(tail) ? !TOTAL_AFTER_OF.test(tail) : /^with\b/i.test(tail) || !EXPERIENCE_NOUN.test(tail));
    if (isSkill) return { kind: 'skill', phrase: `${phrase} ${tail.split(',')[0]}`.trim().slice(0, 60) };
    return { kind: 'total', floor: Number(m[1]), phrase };
};

/**
 * Promote a prose baseline rule whose claim is a floor of total experience to a min_years rule. Mutates the rule and, when given,
 * the scorer's copy of it. A claim that says nothing else drops its clause (a years rule has none); a claim with a qualifier
 * keeps its text so the split below lifts the qualifier out as its own model-graded rule.
 */
const promoteProseYears = (rule, checks) => {
    const { claim } = parseClause(rule.description);
    const found = proseYears(claim);
    if (!found || found.kind !== 'total' || !Number.isFinite(found.floor) || found.floor <= 0) return false;
    rule.predicate = { type: 'min_years', field: 'total_experience_years', value: found.floor };
    rule.evaluator = 'deterministic';
    rule.predicate_error = undefined;
    rule.promoted_from_prose_years = true;
    const at = Array.isArray(checks) ? checks.findIndex((c) => c && c.rule_id === rule.rule_id) : -1;
    if (at >= 0) checks[at].predicate = rule.predicate;
    if (!stripYears(claim).hasQualifier) {
        rule.description = claim;
        if (at >= 0) checks[at].check = claim;
    }
    return true;
};

// ── Lint ─────────────────────────────────────────────────────────────────────

/**
 * Why this deterministic rule carries text its predicate cannot apply, or null.
 * The returned sentence is short enough to sit inside a predicate_error.
 */
const lintDeterministicRule = (rule) => {
    const r = asObject(rule);
    const predicate = asObject(r.predicate);
    if (r.evaluator !== 'deterministic' || !predicate.type) return null;
    const { claim, partial, fails, hasClause } = parseClause(r.description);
    if (!hasClause) return null;
    if (GATE_TYPES.has(predicate.type)) return null; // hybrid: the clause is graded

    const text = str(r.description);
    if (NUMERIC_TYPES.has(predicate.type)) {
        // Years-only wording is exactly what the predicate does.
        const claimIsYearsOnly = !stripYears(claim).hasQualifier;
        const itemsAreYearsOnly = [...clauseItems(partial), ...clauseItems(fails)].every((i) => YEARS_ITEM.test(i.text));
        if (claimIsYearsOnly && itemsAreYearsOnly) {
            // The predicate never grants partial credit, so text that says it does is a promise nothing keeps.
            // applyRuleLint strips it at compile.
            return partial
                ? `a ${predicate.type} predicate never grants partial credit (a years requirement is met or not met), so its "PARTIAL if" text ("${text.slice(0, 80)}...") is not applied`
                : null;
        }
        return `a ${predicate.type} predicate compares years and cannot apply the PARTIAL/FAILS text this rule carries ("${text.slice(0, 80)}...")`;
    }
    return `a ${predicate.type} predicate cannot apply the PARTIAL/FAILS text this rule carries ("${text.slice(0, 80)}...")`;
};

/** Every active rule's lint problem, as a sentence naming the rule. */
const lintRubricRules = (rules) => asArray(rules).flatMap((rule) => {
    const r = asObject(rule);
    if (str(r.status || 'active') !== 'active') return [];
    const problem = lintDeterministicRule(r);
    return problem ? [`Rule ${r.rule_id} ${problem}.`] : [];
});

// ── The compile hook ─────────────────────────────────────────────────────────

const qualifierIdFor = (ruleId) => `Q-${ruleId}`;

const halve = (weight) => {
    const n = Number(weight);
    return weight === null || weight === undefined || !Number.isFinite(n) ? null : Number((n / 2).toFixed(2));
};

/**
 * Runs at compile, on the rules compileRubric has just built (and on the scoring_rubric
 * the scorer reads). Mutates both in place; compileRubric works on a deep copy.
 *
 *   - splits every baseline years rule that carries a qualifier into two rules,
 *   - falls back to model evaluation, with a predicate_error the freeze gate blocks on,
 *     for every remaining deterministic rule whose clause its predicate cannot apply.
 *
 * @returns {{split: {rule_id: string, qualifier_id: string}[], fellBack: {rule_id: string, error: string}[], stripped: {rule_id: string, hadPartial: boolean}[], skillsListRepaired: {rule_id: string, warning: string}[]}}
 */
const applyRuleLint = ({ rules, rubric, promoteYears = false } = {}) => {
    const split = [];
    const fellBack = [];
    const stripped = [];
    const skillsListRepaired = [];
    if (!Array.isArray(rules)) return { split, fellBack, stripped };
    const checks = asObject(rubric).baseline_checks;
    const signals = asObject(rubric).p0_weights;

    for (const rule of [...rules]) {
        // A prose years floor becomes the predicate it says, then goes through the split below like any years rule.
        // Opt-in (the compile pipeline and synthesis ask for it): a caller that hands compileRubric a prose rule on purpose, as
        // most fixtures do, gets that rule back as written.
        if (promoteYears && rule && rule.type === 'baseline' && str(rule.status || 'active') === 'active'
            && !asObject(rule.predicate).type && rule.evaluator !== 'deterministic') {
            promoteProseYears(rule, checks);
        }
        // A skill named only in the skills list is a FAIL, so a PARTIAL clause must not describe it too.
        // Any active rule, gate or model-graded: the two clauses contradict each other whoever grades them.
        if (rule && rule.description && str(rule.status || 'active') === 'active') {
            const fixed = repairSkillsListPartial(rule.description);
            if (fixed.changed) {
                rule.description = fixed.description;
                rule.skills_list_repaired = true;
                const mirror = (list, key) => {
                    const at = Array.isArray(list) ? list.findIndex((c) => c && c.rule_id === rule.rule_id) : -1;
                    if (at >= 0 && typeof list[at][key] === 'string') list[at][key] = repairSkillsListPartial(list[at][key]).description;
                };
                mirror(checks, 'check');
                mirror(signals, 'signal');
                skillsListRepaired.push({ rule_id: rule.rule_id, warning: skillsListWarning(rule.rule_id) });
            }
        }
        if (!rule || rule.evaluator !== 'deterministic' || !asObject(rule.predicate).type) continue;
        // A disabled rule is never evaluated, so nothing about it can go unapplied (validateRubric skips it too).
        if (str(rule.status || 'active') !== 'active') continue;

        const parts = rule.type === 'baseline' ? splitCompoundYears(rule) : null;
        if (parts) {
            const qualifierId = qualifierIdFor(rule.rule_id);
            const originalWeight = rule.weight;
            const originalLabel = rule.label;
            rule.description = parts.yearsText;
            // The years rule now names its field; its targets must cover what its text names.
            if (asArray(rule.field_targets).length > 0 && !rule.field_targets.includes('total_experience_years')) {
                rule.field_targets.push('total_experience_years');
            }
            // The original label names the qualifier ("Hands-on backend engineering career");
            // the years rule only checks years, so it is relabelled for what it checks.
            rule.label = parts.yearsText;
            rule.weight = halve(originalWeight);

            // The qualifier reads what the original read, minus the number: compileRubric already
            // widened those targets to every section the full text named, so the qualifier's
            // text can never name a section its targets do not cover.
            const targets = asArray(rule.field_targets).filter((f) => f && f !== 'total_experience_years');
            if (!targets.includes('work_experience')) targets.push('work_experience');
            const qualifier = {
                rule_id: qualifierId,
                type: 'baseline',
                field_target: targets[0],
                field_targets: targets,
                description: parts.qualifierText,
                label: originalLabel,
                jd_quote: rule.jd_quote,
                evaluator: 'llm',
                predicate: null,
                // A model's judgement of a qualifier is a scored requirement, never a gate:
                // the years check keeps the hard filter if the original was one.
                weight: halve(originalWeight),
                hard_filter: false,
                status: rule.status,
                source: rule.source,
                provenance: { created_from: 'split_compound_years', split_from: rule.rule_id },
            };
            rules.splice(rules.indexOf(rule) + 1, 0, qualifier);

            if (Array.isArray(checks)) {
                const at = checks.findIndex((c) => c && c.rule_id === rule.rule_id);
                if (at >= 0) {
                    checks[at].check = parts.yearsText;
                    checks[at].predicate = rule.predicate;
                    checks.splice(at + 1, 0, {
                        rule_id: qualifierId,
                        check: parts.qualifierText,
                        resume_field: targets[0],
                        label: originalLabel,
                        weight: halve(originalWeight) ?? undefined,
                        reject_if_missing: false,
                        jd_quote: rule.jd_quote,
                        status: rule.status,
                        source: rule.source,
                        provenance: qualifier.provenance,
                    });
                }
            }
            split.push({ rule_id: rule.rule_id, qualifier_id: qualifierId });
            continue;
        }

        // A years rule whose clause only talks about years: the clause promises partial credit the
        // predicate never gives. The claim is all the rule says.
        if (isYearsRule(rule)) {
            const { claim, hasClause, partial, fails } = parseClause(rule.description);
            const yearsOnly = hasClause && !stripYears(claim).hasQualifier
                && [...clauseItems(partial), ...clauseItems(fails)].every((i) => YEARS_ITEM.test(i.text));
            if (yearsOnly) {
                const plain = claim || yearsBand(rule.predicate);
                rule.description = plain;
                if (Array.isArray(checks)) {
                    const at = checks.findIndex((c) => c && c.rule_id === rule.rule_id);
                    if (at >= 0) checks[at].check = plain;
                }
                stripped.push({ rule_id: rule.rule_id, hadPartial: Boolean(partial) });
                continue;
            }
        }

        const problem = lintDeterministicRule(rule);
        if (problem) {
            // The predicate stays on the rule as evidence of what was tried; the evaluator
            // does not, so nothing is decided without the text being read.
            rule.evaluator = 'llm';
            rule.predicate_error = problem;
            fellBack.push({ rule_id: rule.rule_id, error: problem });
        }
    }
    // The key appears only when a rule was repaired, so callers that do not know about it see an unchanged shape.
    return skillsListRepaired.length > 0 ? { split, fellBack, stripped, skillsListRepaired } : { split, fellBack, stripped };
};

module.exports = {
    MODE,
    GATE_TYPES,
    parseClause,
    evaluationModeOf,
    lintDeterministicRule,
    lintRubricRules,
    splitCompoundYears,
    isYearsRule,
    stripYears,
    yearsRuleText,
    yearsRuleLabel,
    displayDescriptionOf,
    displayLabelOf,
    applyRuleLint,
    repairSkillsListPartial,
    repairRubricConfig,
    partialWordingSkipped,
    skillsListWarning,
    qualifierIdFor,
    proseYears,
};
