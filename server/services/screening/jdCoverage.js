/**
 * JD coverage: is everything the description calls REQUIRED checked by some rule?
 *
 * WHY THIS EXISTS. A compile can miss a requirement without anyone noticing. In a
 * recorded one the job listed Python as required twice (the Required section and
 * Job.requiredSkills) and no rule mentioned it; a datastore requirement was compiled
 * and then lost in consensus. Only a comparison of the rubric with the description it
 * was compiled from can show that.
 *
 * This is that comparison, and it is deliberately dumb: no model, no guess about what
 * the role "really" needs. Two lists come out of the job record and both must be
 * covered by at least one ACTIVE scoring rule:
 *
 *   1. every line under a Required / Must-have heading of the description, and
 *   2. every entry of Job.requiredSkills.
 *
 * ONE READER, NOT TWO. Which lines are required and which are optional is decided
 * once, in optionalSignals.js (the same reader markRequiredSignals and
 * demoteOptionalSignals use). This module asks it for `requiredFragments` and removes
 * the tails it reads as optional; it holds no list of headings or qualifiers of its
 * own. Whatever that reader gets wrong this check inherits, in the same direction, and
 * cannot disagree with the scorer about it.
 *
 * WHAT "COVERED" MEANS. A rule that PENALISES the skill does not check it: a red flag
 * ("skills lists Kafka but no role describes it") is not coverage, and neither is a
 * disabled rule or one the recruiter zeroed (ruleScope.ruleIsConsidered, the one
 * definition of "counts"). For a named skill the rule's own check text, label or
 * predicate has to NAME it: the jd_quote says where a rule came from, not what it
 * evaluates. For a Required line the rule is either quoted from that line or restates
 * enough of its distinctive words.
 *
 * Pure. No model call, no database.
 */

'use strict';

const {
    requiredFragments, optionalFragments, markedFragments, quoteLiesIn, significantTokens,
    OPTIONAL_MARKERS, OPTIONAL_HEADING_FORMS, SECTION_HEADINGS,
} = require('./optionalSignals');
const { termsFor, FAMILIES } = require('./skillFamilies');
const { canonicalSkill, skillSpellings, GENERIC_SPELLINGS } = require('../../utils/jobOptions');
const { ruleIsConsidered } = require('./ruleScope');
const { MODE, evaluationModeOf } = require('./rubricRuleLint');

/** Every message this module produces starts with this, so a gate can tell them apart. */
const COVERAGE_TAG = 'JD coverage: ';

// The claim a rule evaluates ends where its PARTIAL / FAILS anchors begin. The same
// boundary as rubricCompiler.CLAIM_END_RE, repeated here as one line because
// rubricCompiler requires this module and a require in both directions would cycle.
const CLAIM_END = /(?:PARTIAL|FAILS)\s+if\s*:/i;

// ── Job.requiredSkills ────────────────────────────────────────────────────────

/**
 * Job.requiredSkills as a clean list. The column is JSON text, a form field can hold
 * a comma-separated string, and a caller may already have parsed it.
 */
function parseRequiredSkills(raw) {
    let list = raw;
    if (typeof raw === 'string') {
        const text = raw.trim();
        if (!text) return [];
        try {
            list = JSON.parse(text);
        } catch {
            list = text.split(/[,\n;]+/);
        }
    }
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const entry of list) {
        const name = (entry && typeof entry === 'object' ? (entry.name || entry.skill || entry.label) : entry);
        const clean = String(name === undefined || name === null ? '' : name).replace(/\s+/g, ' ').trim();
        const key = clean.toLowerCase();
        if (!clean || seen.has(key)) continue;
        seen.add(key);
        out.push(clean);
    }
    return out;
}

// ── Naming a skill ────────────────────────────────────────────────────────────

const foldText = (s) => String(s || '').normalize('NFKC').toLowerCase()
    .replace(/[^a-z0-9\s./+#]/g, ' ').replace(/\s+/g, ' ').trim();

const escapeRegExp = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// What a JD writes and a rule names are often the same skill under another spelling.
// Short on purpose: a term belongs here only when nobody would dispute it. Families
// that already exist (skillFamilies: PostgreSQL / Postgres, Kafka / MSK) come from
// there and are not repeated.
const ALIASES = Object.freeze({
    'rest api': ['rest api', 'restful api', 'restful'],
    'rest apis': ['rest api', 'restful api', 'restful'],
    'ci/cd': ['ci/cd', 'ci cd', 'cicd', 'continuous integration', 'continuous delivery', 'continuous deployment'],
    mongodb: ['mongodb', 'mongo db', 'mongo'],
    fastapi: ['fastapi', 'fast api'],
    javascript: ['javascript', 'js'],
    kubernetes: ['kubernetes', 'k8s'],
    'node.js': ['node.js', 'nodejs', 'node js'],
    postgresql: ['postgresql', 'postgres', 'psql'],
    'react.js': ['react.js', 'reactjs', 'react'],
    react: ['react', 'reactjs', 'react.js'],
});

// The family a name belongs to, in either direction: "Postgres" is in the postgresql
// family even though it is not a key.
// The job-option table (utils/jobOptions) renames a stored skill to its canonical
// display name ("Golang" -> "Go"), so its spellings are terms here too: one synonym
// source for what the recruiter typed and what the rubric names.
function familyTerms(skill) {
    const key = foldText(skill);
    const spelled = skillSpellings(canonicalSkill(skill) || skill).map(foldText).filter(Boolean);
    let own;
    if (ALIASES[key]) own = [key, ...ALIASES[key]];
    else {
        own = null;
        for (const [family, members] of Object.entries(FAMILIES)) {
            if (family === key || members.includes(key)) { own = termsFor(family); break; }
        }
        if (!own) own = termsFor(skill);
    }
    return [...new Set([...own, ...spelled])];
}

// A term is present when it stands alone (not inside another word) with an optional
// plural: "microservice" names "Microservices", "APIs" names "API". Terms of one or
// two characters ("Go", "R", "C") are only trusted case-sensitively on the ORIGINAL
// text, or "go-live" would name Go.
// A new line (after a heading or a bullet) opens a sentence as well as a full stop does.
const SENTENCE_START = /(?:^\s*|[.!?]\s+|[\n\r][\s\-•*·]*)$/;
const ORDINARY_PHRASE = /^\s+(?:of|assured)\b/i;

function namesTerm(term, folded, raw) {
    if (!term) return false;
    // "node", "express", "rest", "rails" are ordinary words: only the capitalised or
    // all-caps standalone spelling on the original text names the skill.
    if (GENERIC_SPELLINGS.has(term)) {
        const cased = term[0].toUpperCase() + term.slice(1);
        const standalone = (word) => `(?:^|[^A-Za-z0-9])${escapeRegExp(word)}(?:$|[^A-Za-z0-9])`;
        if (new RegExp(standalone(term.toUpperCase())).test(raw)) return true;
        // "Rest of the team will mentor you." opens a sentence with the ordinary word, and the capitalised spelling cannot tell the
        // two apart: at a sentence start it is refused when what follows is plainly the English phrase ("Rest of", "Rest assured").
        // "Rest APIs", "Node experience" and everything away from a sentence start count as before.
        const capitalised = new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(cased)}(?=$|[^A-Za-z0-9])`, 'g');
        let m;
        while ((m = capitalised.exec(raw)) !== null) {
            const at = m.index + m[1].length;
            if (!(SENTENCE_START.test(raw.slice(0, at)) && ORDINARY_PHRASE.test(raw.slice(at + cased.length)))) return true;
        }
        return false;
    }
    if (term.length <= 2) {
        const cased = term[0].toUpperCase() + term.slice(1);
        return new RegExp(`(?:^|[^A-Za-z0-9])${escapeRegExp(cased)}(?:$|[^A-Za-z0-9])`).test(raw);
    }
    // Plural in either direction: the base is the term without its own plural s, so
    // "microservices" is found in "a microservice" and "postgres" in "postgres".
    const base = term.length > 4 && /[^s]s$/.test(term) ? term.slice(0, -1) : term;
    return new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(base)}(?:e?s)?(?:$|[^a-z0-9])`).test(folded);
}

/** Does this text name the skill (or a member of its family)? */
function textNamesSkill(text, skill) {
    const raw = String(text || '');
    const folded = foldText(raw);
    if (!folded) return false;
    if (familyTerms(skill).some((term) => namesTerm(term, folded, raw))) return true;
    // "Machine Learning" written as "machine-learning models" is folded to the same
    // words; a multi-word name is also present when every word of it is.
    const words = foldText(skill).split(' ').filter((w) => w.length > 2);
    return words.length >= 2 && words.every((w) => namesTerm(w, folded, raw));
}

// ── What a rule evaluates ─────────────────────────────────────────────────────

const predicateStrings = (predicate) => {
    if (!predicate || typeof predicate !== 'object') return [];
    const out = [];
    for (const key of ['skill', 'evidence']) if (typeof predicate[key] === 'string') out.push(predicate[key]);
    if (Array.isArray(predicate.any_of)) for (const s of predicate.any_of) if (typeof s === 'string') out.push(s);
    return out;
};

// What a deterministic rule evaluates: its predicate, and only its predicate, unless it is
// HYBRID. The prose beside a predicate is what a recruiter reads, and a pure predicate rule
// never grades it: "Docker and Kubernetes, with CI/CD pipeline work" over a predicate that
// tests Docker or Kubernetes would display CI/CD as checked when nothing checks it. The hybrid
// evaluator (rubricRuleLint.evaluationModeOf: a keyword gate whose PARTIAL/FAILS clause the
// model grades inside the existing scorer call) makes the prose real for exactly those rules,
// so exactly those rules count their prose here. A corroborated rule with no clause is
// code-only, and its prose covers nothing.
const isMeta = (rule) => Boolean(rule && rule.predicate && rule.predicate.type === 'n_of_m');

/** Does the engine grade this rule's prose? */
const gradesProse = (rule) => {
    if (!rule || !rule.predicate || rule.evaluator !== 'deterministic') return true;
    return evaluationModeOf(rule) === MODE.HYBRID;
};

/** The claim, label and predicate terms of a rule: what it actually evaluates. */
function evaluatedText(rule) {
    if (!rule) return '';
    // An n_of_m counts OTHER rules' verdicts: the members do the checking.
    if (isMeta(rule)) return '';
    const parts = [rule.label, ...predicateStrings(rule.predicate)];
    if (gradesProse(rule)) {
        parts.unshift(String(rule.description || rule.check || rule.signal || '').split(CLAIM_END)[0]);
    }
    return parts.filter(Boolean).join(' . ');
}

/** The rules that can cover a requirement: scored or gating, on, and not a penalty. */
const coveringRules = (rules) => (Array.isArray(rules) ? rules : [])
    .filter((r) => r && typeof r === 'object' && r.type !== 'red_flag' && ruleIsConsidered(r));

// ── Lines ─────────────────────────────────────────────────────────────────────

// Words that make a requirement sound strong without saying what it is. A line
// "Strong proficiency in Python" is about Python.
const GENERIC = new Set([
    'strong', 'proficiency', 'proficient', 'proven', 'solid', 'practical', 'hands-on', 'handson', 'hands',
    'knowledge', 'understanding', 'grasp', 'excellent', 'familiarity', 'familiar', 'expertise', 'deep',
    'demonstrated', 'minimum', 'least', 'years', 'year', 'including', 'etc', 'tools', 'related', 'similar',
    'relevant', 'concepts', 'principles', 'ability', 'capable', 'sound', 'thorough', 'basic', 'advanced',
    'working', 'good', 'great', 'comfortable', 'exposure', 'preferred', 'across', 'within', 'that', 'this',
    'required', 'mandatory', 'essential', 'must', 'should', 'need', 'needs', 'plus', 'bonus',
    'from', 'into', 'both', 'also', 'more', 'other', 'their', 'well', 'any', 'all', 'you', 'your', 'our',
]);

// Cheap, symmetric stemming: "troubleshooting" and "troubleshoot", "databases" and
// "database" meet. Applied to both sides, so a collision costs nothing.
const stem = (word) => {
    let w = word;
    if (w.length > 5) w = w.replace(/(?:ations|ation|ings|ing|ized|ised|izes|ises|ize|ise|ies|ed|es|s)$/, '');
    if (w.length > 4) w = w.replace(/e$/, '');
    return w;
};

const distinctive = (text) => new Set(
    significantTokens(text).filter((t) => !GENERIC.has(t)).map(stem).filter((t) => t.length >= 2)
);

const BULLET = /^\s*[\u2022*\-\u2013\u2014]/;
const stripBullet = (line) => String(line).replace(/^[\s\u2022*\-\u2013\u2014]+/, '').trim();

// requiredLines is asked once per (rule, item) by the consensus rescue, and reading a
// description is not free: the last few are kept.
const LINES_CACHE = new Map();
const LINES_CACHE_MAX = 8;

/**
 * The required lines of a description, as the reader sees them, minus the tails the
 * reader reads as optional. "Java is required, Kotlin is a plus." is a required line
 * whose Kotlin tail is not asked for.
 *
 * A bullet or sentence that was hard-wrapped by whoever pasted the description is ONE
 * line: the reader splits on newlines, so its second half arrives as a fragment of its
 * own ("similar)."), and treating that as a requirement would name a gap nobody wrote.
 * A fragment on an un-bulleted line straight after a bulleted one continues it, and so
 * does one that starts in lower case. In a description with no bullets and no wrapped
 * sentences, every line stands alone.
 *
 * @returns {{text: string, tokens: Set<string>, fragments: object[]}[]}
 */
function requiredLines(jdText) {
    const text = String(jdText || '');
    if (!text.trim()) return [];
    if (LINES_CACHE.has(text)) return LINES_CACHE.get(text);
    const lines = readRequiredLines(text);
    if (LINES_CACHE.size >= LINES_CACHE_MAX) LINES_CACHE.delete(LINES_CACHE.keys().next().value);
    LINES_CACHE.set(text, lines);
    return lines;
}

function readRequiredLines(text) {
    const optional = optionalFragments(text).map((f) => f.phrase.toLowerCase()).filter(Boolean);
    const rawLines = text.split(/[\n\r]+/);
    const seen = new Set();
    const lines = [];
    let cursor = 0;
    let previous = null;
    let previousAt = -2;
    for (const fragment of requiredFragments(text)) {
        const key = fragment.phrase.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        // A section heading that ran into the line before it ("RequirementsKey
        // Responsibilities") is not something the description asks for.
        if (SECTION_HEADINGS.includes(key.replace(/[\s:.]+$/, ''))) continue;

        // The optional part is removed from what has to be matched, never from the
        // line as the recruiter will read it.
        let kept = fragment.phrase;
        for (const phrase of optional.filter((p) => p !== key && key.includes(p))) {
            kept = kept.replace(new RegExp(escapeRegExp(phrase), 'ig'), ' ');
        }

        let at = -1;
        for (let i = cursor; i < rawLines.length; i += 1) {
            if (stripBullet(rawLines[i]) === fragment.phrase) { at = i; break; }
        }
        if (at !== -1) cursor = at + 1;

        // A line that starts in lower case straight after the previous line is the rest
        // of a sentence that was wrapped, bulleted or not ("... is hard and why").
        const continues = at !== -1 && at === previousAt + 1 && !BULLET.test(rawLines[at])
            && (BULLET.test(rawLines[previousAt]) || /^[a-z]/.test(fragment.phrase));
        if (previous && continues) {
            previous.text = `${previous.text} ${fragment.phrase}`;
            previous.fragments.push(fragment);
            for (const t of distinctive(kept)) previous.tokens.add(t);
            previousAt = at;
            continue;
        }
        previous = { text: fragment.phrase, tokens: distinctive(kept), fragments: [fragment] };
        previousAt = at;
        lines.push(previous);
    }
    return lines;
}

function ruleCoversLine(rule, line, jdText) {
    // Quoted from exactly this line: it is this line's rule, whatever it says.
    if (rule.jd_quote && quoteLiesIn(rule.jd_quote, line.fragments, jdText)) return true;
    if (line.tokens.size === 0) return true;
    // A deterministic rule checks exactly what its predicate names: a corroborated
    // Kafka rule is that line's rule when the line names Kafka, however the line's other
    // words compare with the rule's prose (which the engine never grades).
    if (!gradesProse(rule) && predicateStrings(rule.predicate).some((term) => textNamesSkill(line.text, term))) return true;
    const ruleTokens = distinctive(evaluatedText(rule));
    let shared = 0;
    for (const t of line.tokens) if (ruleTokens.has(t)) shared += 1;
    return shared >= Math.min(2, line.tokens.size);
}

// ── Skills the description itself marks optional ────────────────────────────────

/**
 * Is this listed skill named ONLY under the description's own optional headings and
 * labels ("Nice to have", "Preferred")? Job.requiredSkills is often filled from the
 * whole description, so it can hold the nice-to-have list too. Holding a rule to those
 * would refuse every freeze for a requirement the employer never made. The reader's own
 * optional reading decides, not a list here.
 *
 * Only the labelled optional text counts (a heading, or "Nice to have:" opening the
 * line), never a trailing "... is a plus": that reading is the reader's known weak
 * spot, and a skill it wrongly demoted would then vanish from the check. A skill the
 * description names nowhere stays required: it is the recruiter's own list.
 */
function optionalOnlySkills(jdText, skills) {
    const text = String(jdText || '');
    if (!text.trim() || skills.length === 0) return new Set();
    const labelled = markedFragments(text, OPTIONAL_MARKERS, { headingForms: OPTIONAL_HEADING_FORMS })
        .map((f) => String(f.source || f.phrase).trim());
    if (labelled.length === 0) return new Set();
    const lines = text.split(/[\n\r]+/).map(stripBullet).filter(Boolean);
    const out = new Set();
    for (const skill of skills) {
        const naming = lines.filter((line) => textNamesSkill(line, skill));
        if (naming.length > 0 && naming.every((line) => labelled.includes(line))) out.add(skill);
    }
    return out;
}

// ── The check ─────────────────────────────────────────────────────────────────

/**
 * Compare a rubric's rules with what the job record calls required.
 *
 * @param {object}   args
 * @param {string}   [args.jdText]          the job description
 * @param {string[]|string} [args.requiredSkills]  Job.requiredSkills (any stored form)
 * @param {object[]} [args.rules]           rubric_dsl.rules (or consensus candidates)
 * @param {object}   [args.config]          a compiled config; its rubric_dsl.rules are used
 * @returns {{items: object[], uncovered: object[], covered: object[], skipped: object[], requiredLines: number, requiredSkills: number}}
 *   each item: {kind: 'skill'|'line', text, covered, ruleIds}; `skipped` lists listed skills
 *   the description files under its own optional headings, which are not asked for
 */
function jdCoverage({ jdText = '', requiredSkills = [], rules = null, config = null } = {}) {
    const all = Array.isArray(rules) ? rules : ((config && config.rubric_dsl && config.rubric_dsl.rules) || []);
    const covering = coveringRules(all);
    const skills = parseRequiredSkills(requiredSkills);
    const lines = requiredLines(jdText);
    const items = [];

    const optionalOnly = optionalOnlySkills(jdText, skills);
    const skipped = [];
    for (const skill of skills) {
        if (optionalOnly.has(skill)) { skipped.push({ kind: 'skill', text: skill, reason: 'optional_in_jd' }); continue; }
        const ruleIds = covering.filter((r) => textNamesSkill(evaluatedText(r), skill)).map((r) => r.rule_id);
        items.push({ kind: 'skill', text: skill, covered: ruleIds.length > 0, ruleIds });
    }
    for (const line of lines) {
        const ruleIds = covering.filter((r) => ruleCoversLine(r, line, jdText)).map((r) => r.rule_id);
        items.push({ kind: 'line', text: line.text, covered: ruleIds.length > 0, ruleIds });
    }

    const uncovered = items.filter((i) => !i.covered);
    return {
        items,
        uncovered,
        covered: items.filter((i) => i.covered),
        requiredLines: lines.length,
        requiredSkills: skills.length - skipped.length,
        skipped,
    };
}

/**
 * Would these rules cover a line the reader did NOT count as required, had it been
 * read as required? Used to say whether the reader's optional reading of a line
 * hides a gap ("X is required; Y is a plus" read wholly optional). The line is taken
 * as written, tail included: the reader cannot say where the optional part starts on
 * such a line (that is the caveat), and asking for a few more words only makes this
 * answer stricter.
 */
function lineWouldBeCovered(rules, lineText, jdText = '') {
    const line = { text: lineText, tokens: distinctive(lineText), fragments: [{ phrase: lineText, source: lineText, tokens: [] }] };
    return coveringRules(rules).some((r) => ruleCoversLine(r, line, jdText));
}

/**
 * Would this one rule cover this item? Used by consensus to find the dropped claim
 * that was the only coverage of a required line.
 */
function ruleCoversItem(rule, item, jdText = '') {
    if (!rule || typeof rule !== 'object' || rule.type === 'red_flag' || !ruleIsConsidered(rule)) return false;
    if (item.kind === 'skill') return textNamesSkill(evaluatedText(rule), item.text);
    const line = requiredLines(jdText).find((l) => l.text === item.text);
    return Boolean(line) && ruleCoversLine(rule, line, jdText);
}

const clip = (text, n = 140) => {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/**
 * The gaps in words a recruiter can act on. A line that only restates an uncovered
 * skill is folded into that skill's message, so one missing language is one message.
 */
function coverageGaps(result) {
    const uncovered = (result && result.uncovered) || [];
    const skills = uncovered.filter((i) => i.kind === 'skill');
    const gaps = skills.map((i) => ({
        kind: 'skill',
        text: i.text,
        message: `${i.text} is required by the JD but no rule checks it.`,
    }));
    for (const line of uncovered.filter((i) => i.kind === 'line')) {
        if (skills.some((s) => textNamesSkill(line.text, s.text))) continue;
        gaps.push({
            kind: 'line',
            text: line.text,
            message: `The JD requires "${clip(line.text)}" but no rule checks it.`,
        });
    }
    return gaps;
}

/** The gaps as the strings validateRubric emits (the caller adds its BLOCKING prefix). */
const coverageMessages = (result) => coverageGaps(result).map((g) => `${COVERAGE_TAG}${g.message}`);

// ── The runtime notice ────────────────────────────────────────────────────────

/**
 * For a rubric that is ALREADY frozen. The freeze gate above only sees a compile; a rubric
 * frozen without it can score candidates with no rule for a skill the job requires, and its
 * report would read as fully assessed. This is the same deterministic comparison, worded for a
 * report and a screen. It blocks nothing and calls no model.
 *
 * Skills are named (they come from the recruiter's own Job.requiredSkills). A required line of
 * the description is only counted: the report never reprints the JD.
 *
 * @returns {{text: string, count: number, items: string[], lines: number}|null} null when nothing is unchecked
 */
function uncheckedNotice({ jdText = '', requiredSkills = [], rules = null, config = null, limit = 8 } = {}) {
    const gaps = coverageGaps(jdCoverage({ jdText, requiredSkills, rules, config }));
    if (gaps.length === 0) return null;
    const skills = gaps.filter((g) => g.kind === 'skill').map((g) => g.text);
    const lines = gaps.length - skills.length;
    const shown = skills.slice(0, Math.max(0, limit));
    const parts = [];
    if (shown.length) {
        const more = skills.length - shown.length;
        parts.push(`${shown.join('; ')}${more > 0 ? ` and ${more} more` : ''}`);
    }
    if (lines > 0) parts.push(`${lines} other required ${lines === 1 ? 'line' : 'lines'} of the job description`);
    return {
        text: `The job description requires these, but no rule of this rubric scores them, so this score says nothing about them: ${parts.join('; plus ')}.`,
        count: gaps.length,
        items: shown,
        lines,
    };
}

/**
 * uncheckedNotice() for what a caller holds: the Job row and a RubricVersion row. The rules are
 * read from rubricDsl in either shape (rubric_dsl.rules, or rules). No rubric row means there is
 * nothing to compare with, and nothing is said; it never throws.
 */
function uncheckedNoticeFor({ job = null, rubricVersion = null } = {}) {
    try {
        const dsl = rubricVersion && typeof rubricVersion === 'object' ? rubricVersion.rubricDsl : null;
        if (!dsl || typeof dsl !== 'object') return null;
        const rules = (dsl.rubric_dsl && Array.isArray(dsl.rubric_dsl.rules)) ? dsl.rubric_dsl.rules
            : (Array.isArray(dsl.rules) ? dsl.rules : null);
        if (!rules || !job || typeof job !== 'object') return null;
        return uncheckedNotice({ jdText: job.description || '', requiredSkills: job.requiredSkills, rules });
    } catch {
        return null;
    }
}

// ── The compile brief ─────────────────────────────────────────────────────────

// The list alone, as the build prompt's REQUIRED SKILLS line. The instruction for it lives once in the build
// prompt's static head, so the per-job part is only the names; 'None.' is the caller's word for an empty list,
// this returns ''.
function requiredSkillsLine(requiredSkills) {
    return parseRequiredSkills(requiredSkills).join('; ');
}

/**
 * The must-cover list as a standalone brief. The analysis call reads the description
 * only, and turns it into evaluative signals, not skill lists, so without this list a
 * language named in a responsibility line ("...using Python (Django/FastAPI)") may
 * never become a check.
 *
 * Prompt text only: the deterministic check above catches the compile that did not
 * obey it.
 *
 * @returns {string} '' when the job lists no required skills
 */
// Kept for its tests and for any caller that wants the whole standalone brief. The compile prompt does not
// append it: its text is part of prompts/rubricBuild.js's REQUIRED SKILLS block (static, cacheable across jobs).
function requiredSkillsBrief(requiredSkills) {
    const skills = parseRequiredSkills(requiredSkills);
    if (skills.length === 0) return '';
    return [
        'MUST-COVER LIST — REQUIRED SKILLS FROM THE JOB RECORD.',
        `The recruiter marked these skills as required for this job: ${skills.join('; ')}.`,
        'Every one of them must be checked by at least one rule, and the rule\'s check text (or its any_of list)',
        'must NAME the skill. A skill that appears only inside a responsibility line still needs a rule if it is on',
        'this list. Write a separate check for each skill the description does not offer as alternatives (Python,',
        'PostgreSQL and Cassandra are three checks, not one); where the description accepts alternatives (Kafka or',
        'a similar broker), one check that lists them all is right. Never fold a listed skill into a broader',
        'statement that does not name it, and never join two skills with AND in one check: no single resume passage',
        'evidences both. This list adds coverage only. It does not make any skill a hard filter, and it does not',
        'change the reading stance or the output format above.',
    ].join('\n');
}

module.exports = {
    jdCoverage,
    coverageGaps,
    coverageMessages,
    ruleCoversItem,
    lineWouldBeCovered,
    requiredLines,
    parseRequiredSkills,
    requiredSkillsBrief,
    requiredSkillsLine,
    uncheckedNotice,
    uncheckedNoticeFor,
    textNamesSkill,
    COVERAGE_TAG,
};
