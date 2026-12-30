/**
 * What the model is shown of the rubric, and how the payloads are serialised.
 *
 * Pure helpers, no I/O, no model call:
 *
 *   yearsBriefOf     the computed career length + the resume's own claim, for the lens and the scorer.
 *
 *   promptJson       compact JSON: a pretty-printed nested rubric or candidate payload pays a newline
 *                    plus indentation for every key, for identical values.
 *
 *   slimRubricForScorer
 *                    the rubric json the SCORER reads, without the bookkeeping the compiler and the
 *                    review screen keep on every rule (its source, status, consensus agreement,
 *                    provenance, the JD quote it was traced from, its evaluator, its predicate). The
 *                    scorer answers a rule from its id, its check text, the fields it reads, its
 *                    weight and whether it is a hard filter; none of the removed keys is read by the
 *                    prompt, by the schema the model answers, or by the server when it scores the
 *                    reply (the server joins on rule_id against the full rubric it holds itself).
 *
 * The check text, the rule ids and every key the scorer's instructions name are untouched. An unknown
 * key is kept, not dropped: this is a list of what is REMOVED, so a newly added field still reaches the
 * model unless it is named here on purpose.
 */

'use strict';

const REMOVED_RULE_KEYS = Object.freeze([
    'source', 'status', '_agreement', 'provenance', 'jd_quote', 'evaluator', 'predicate',
    'hard_filter_votes', 'demoted_from_hard_filter', 'type', 'field_target', 'field_targets',
    // Written by rubricPostprocess for the editor and the summary; the scorer has no use for them.
    'jd_line_shared', 'weight_shared_from', 'weight_capped_from',
]);

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const slimRule = (rule) => {
    if (!isPlainObject(rule)) return rule;
    const out = {};
    for (const [key, value] of Object.entries(rule)) {
        if (!REMOVED_RULE_KEYS.includes(key)) out[key] = value;
    }
    return out;
};

/** The rubric as the scorer reads it. Never throws; anything that is not a rubric object is returned as it came. */
const slimRubricForScorer = (rubric) => {
    if (!isPlainObject(rubric)) return rubric;
    const out = {};
    for (const [key, value] of Object.entries(rubric)) {
        out[key] = Array.isArray(value) ? value.map(slimRule) : value;
    }
    return out;
};

const finite = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const round1 = (n) => Math.round(n * 10) / 10;

// How the model is told where the computed figure came from. Kept to a few words: it rides in
// every candidate's prompt.
const SOURCE_WORDS = Object.freeze({
    role_dates: 'role dates',
    stated: "no role dates: the resume's own claim",
    model: 'estimated from parsed roles',
});

/**
 * The candidate's career length as the model must use it: the figure COMPUTED from role dates, and the
 * resume's own "N years" kept as a labelled claim. Without this the lens and the scorer read only the
 * resume text and write the claim as fact ("Seven years in Python/Django" beside a computed 9.2).
 * Read from the parsed facts the pipeline already holds; no model call, no new parsing.
 *
 * @param {object} facts parsed resume facts (after timeline enrichment)
 * @returns {{computed: number|null, from: string|null, resume_claims: number|null}|null} null when the
 *          facts carry neither figure, so a resume with no years adds nothing to the prompt
 */
const yearsBriefOf = (facts) => {
    const f = isPlainObject(facts) ? facts : {};
    const total = finite(f.total_experience_years);
    // "computed" is a measurement, and only a total taken from role dates is one. The scorer prompt (rule 6)
    // tells the model to use "computed" as fact in every note, so a stated total or a model estimate must not
    // go out under that name, or a claim is written up as a measurement. It goes out
    // as the claim instead, the same way yearsLinesForLens prints it for the lens.
    const measured = f.total_experience_source === 'role_dates';
    const computed = measured ? total : null;
    // For a 'stated' total the claim IS the total, so it stands as the claim when the facts carry no separate figure.
    let claim = finite(f.stated_experience_years);
    if (claim === null && f.total_experience_source === 'stated') claim = total;
    if (computed === null && claim === null) return null;
    return {
        computed: computed === null ? null : round1(computed),
        from: computed === null ? null : SOURCE_WORDS.role_dates,
        resume_claims: claim === null ? null : round1(claim),
    };
};

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * The lines the lens's CANDIDATE FACTS block carries, or '' when there is nothing to say.
 *
 * Only a total computed from ROLE DATES is a measurement, so only that
 * one is named "computed". A total that is the resume's own claim (source 'stated') prints as the
 * claim alone, because the system prompt says "computed" means "from the role dates".
 * A total the parsing model estimated (source 'model') or one with no provenance is not a
 * measurement and prints no computed line. Internship months are named, because the dated total counts them
 * (timeline.js) and "about five years" would otherwise read as five years of full-time work.
 *
 * @param {object|null} brief  yearsBriefOf(facts)
 * @param {object} [facts]     the parsed facts, for the source and the internship months; when omitted the
 *                             brief's own wording decides
 */
const yearsLinesForLens = (brief, facts) => {
    if (!brief) return '';
    const f = isPlainObject(facts) ? facts : null;
    const source = f ? f.total_experience_source : (brief.from === SOURCE_WORDS.role_dates ? 'role_dates' : null);
    const lines = [];
    if (brief.computed !== null && source === 'role_dates') {
        const internshipMonths = f ? finite(f.internship_months) : null;
        const detail = internshipMonths !== null && internshipMonths > 0
            ? `role dates; includes ${plural(Math.round(internshipMonths), 'month')} of internships`
            : 'role dates';
        lines.push(`computed_experience_years: ${brief.computed} (${detail})`);
    }
    // For a 'stated' total the claim IS the total, so it stands as the claim line even when the facts carry
    // no separate stated_experience_years.
    const claim = brief.resume_claims !== null ? brief.resume_claims
        : (source === 'stated' ? brief.computed : null);
    if (claim !== null) lines.push(`resume_states_years: ${claim} (a claim, not a measurement)`);
    return lines.join('\n');
};

/**
 * Text a candidate or employer supplied goes inside a fence the prompt names as data. A look-alike of the
 * fence tag inside the text would close the fence early and let the
 * rest read as the prompt's own words, so it is defused first. "=== CANDIDATE START/END ==="
 * markers are defused too: a resume that quotes them must not look like a second candidate.
 * Pure. null and undefined read as empty.
 */
const defuseFence = (tag, text) => String(text === null || text === undefined ? '' : text)
    .replace(new RegExp(`<\\s*/?\\s*${tag}\\s*>`, 'gi'), '[tag removed]')
    .replace(/={3,}\s*CANDIDATE\s+(?:START|END)\s*={3,}/gi, '[marker removed]');

// "No flag" answers a model gives when asked for the one thing to probe. The tile is titled "Worth Probing in
// the Interview", so an all-clear sentence ("No obvious flag - strong fit ...") is a verdict in the wrong
// place, and can sit beside a code-decided "Requirement not met". A real probe that merely starts with "None"
// or "No" ("None of the roles mention on-call: ask ...") is not matched: the whole text must be the all-clear.
const NO_FLAG_TEXT = /^\s*(?:none\.?|n\/a\.?|no obvious flag\b.*|nothing specific\b.*|no (?:specific|particular) (?:flag|concern)s?\b.*)\s*$/i;

// The lens as stored and shown: exactly these six string fields, whatever the model
// sent. The screen renders them verbatim (AtsAssessment.jsx) and the scorer reads them, so no extra key, no
// object value and no runaway paragraph gets through.
const LENS_FIELDS = Object.freeze(['ownership_arc', 'domain_proximity', 'craft_signals', 'experience_profile', 'trajectory', 'hm_flag']);
const LENS_FIELD_MAX_CHARS = 400;

/**
 * The model's lens answer as the one object the pipeline stores, or null when nothing usable came back.
 * Accepts the shapes the gateway has been seen to return: a bare object (what DeepSeek's json_object mode
 * gives), an array of one, and a {results:[...]} wrapper. An unknown wrapper yields null, never a throw.
 * An "all clear" hm_flag is dropped. Pure.
 */
const normaliseLens = (raw) => {
    const list = Array.isArray(raw) ? raw
        : (raw && Array.isArray(raw.results)) ? raw.results
            : [raw];
    const found = list.find((o) => isPlainObject(o) && LENS_FIELDS.some((k) => typeof o[k] === 'string' && o[k].trim()));
    if (!found) return null;
    const out = {};
    for (const key of LENS_FIELDS) {
        const value = typeof found[key] === 'string' ? found[key].replace(/\s+/g, ' ').trim().slice(0, LENS_FIELD_MAX_CHARS).trim() : '';
        if (!value || (key === 'hm_flag' && NO_FLAG_TEXT.test(value))) continue;
        out[key] = value;
    }
    return Object.keys(out).some((k) => k !== 'hm_flag') ? out : null;
};

/** Compact JSON for a prompt. `undefined` reads as null. */
const promptJson = (value) => JSON.stringify(value === undefined ? null : value);

module.exports = {
    promptJson, slimRubricForScorer, yearsBriefOf, yearsLinesForLens, defuseFence, normaliseLens, NO_FLAG_TEXT, LENS_FIELDS, REMOVED_RULE_KEYS,
};
