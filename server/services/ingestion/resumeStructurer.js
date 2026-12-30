/**
 * Deterministic-first resume structuring with a masked LLM fallback.
 *
 * The regex parser handles the large majority of resumes for free. This wraps it so
 * that when a SUBSTANTIAL resume yields no usable work history (a messy multi-column
 * or oddly formatted CV), a single cheap LLM call fills the missing sections — and
 * ONLY the missing ones. Guarantees:
 *   - Deterministic wins: any field the parser found is kept; the LLM only fills gaps.
 *   - Identity stays local: name/contact come from the parser, never from the LLM
 *     (the text sent to the model is PII-masked, so it could not leak them anyway).
 *   - Token-efficient: the LLM runs only on the low-coverage minority, not every resume.
 *   - Fail-open: if the call errors, the deterministic facts are returned unchanged.
 *
 * DATES ARE NORMALIZED HERE, NOT TRUSTED FROM THE MODEL.
 *
 * The prompt asks for "YYYY-MM or YYYY", and the model does not reliably comply: it
 * returns "Jun 2023" style dates instead. timeline.js's ymIndex() only accepts strict
 * YYYY-MM (or the literal "present") by design, so an unnormalized date would silently
 * become duration_months: null on every role, leave total_experience_years undefined,
 * and make an experienced candidate read as having no computable experience at all.
 *
 * Tighter prompting cannot be guaranteed against a model swap or an unanticipated
 * format, so every date the LLM returns is pushed through parseDateToken — the SAME
 * liberal parser the deterministic path uses. One normalizer, one canonical format,
 * used by both ingestion paths. A date parseDateToken cannot read stays null (see
 * timeline.js's "never guess" invariant and predicates.js's
 * needs_review-on-missing-value path).
 */

'use strict';

const { maskResume } = require('../screening/piiMask');
const { defuseFence } = require('../screening/promptPayload');
const { stripInjection } = require('../screening/integrityScanner');
const { parseDateToken } = require('./resumeParser');

const asArray = (v) => (Array.isArray(v) ? v : []);
const hasNonEmptyArray = (v) => Array.isArray(v) && v.length > 0;

/** The LLM's work_experience entries, with start/end dates normalized to the
 *  canonical YYYY-MM (or "present") format parseDateToken already defines.
 *  A date it cannot read stays null rather than being guessed at — the entry
 *  itself (company, role, description) is still kept. */
const normalizeRoleDates = (roles) => asArray(roles).map((role) => {
    const r = (role && typeof role === 'object') ? { ...role } : {};
    // The schema offers null for "not written"; a null type is not a type (a consumer tests truthiness).
    if (r.type === null || r.type === '' || String(r.type).toLowerCase() === 'null') delete r.type;
    if (r.start_date !== undefined) r.start_date = parseDateToken(r.start_date);
    if (r.end_date !== undefined) r.end_date = parseDateToken(r.end_date);
    return r;
});

// The education years the model returned, with every year that is not a real four-digit year DELETED. A model can copy
// a schema's zeros and send end_year 0, and timeline.js prefers end_year whenever it is not undefined, so a correct
// `year: 2020` would be thrown away and the education entry would leave the timeline. The key is removed, not set to
// null: timeline.js tests `!== undefined`. A string year ("2018") is converted; 1900-2200 is the readable range.
const EDUCATION_YEAR_KEYS = ['year', 'start_year', 'end_year'];
const isRealYear = (v) => v !== null && v !== '' && typeof v !== 'boolean'
    && Number.isInteger(Number(v)) && Number(v) >= 1900 && Number(v) <= 2200;
const normaliseEducation = (list) => asArray(list)
    .filter((e) => e && typeof e === 'object' && !Array.isArray(e))
    .map((entry) => {
        const e = { ...entry };
        for (const key of EDUCATION_YEAR_KEYS) {
            if (!(key in e)) continue;
            if (isRealYear(e[key])) e[key] = Number(e[key]); else delete e[key];
        }
        return e;
    });

const hasUsableRoles = (facts) => asArray(facts && facts.work_experience).some(
    (r) => r && typeof r === 'object' && (r.start_date || r.end_date || r.company || r.role)
);

/**
 * Low coverage = a substantial resume from which the parser recovered no usable work
 * history and no total-experience figure. Tiny inputs are skipped (nothing to gain);
 * resumes with a parsed work history are trusted as-is (no spend).
 */
const coverageLow = (facts, resumeText) => {
    if (String(resumeText || '').trim().length <= 200) return false;
    const hasTotal = Number.isFinite(Number(facts && facts.total_experience_years));
    return !hasUsableRoles(facts) && !hasTotal;
};

/**
 * @param {object} deps
 * @param {Function} deps.runCall           gateway call: ({callType,system,prompt}) => {data}
 * @param {object}   deps.structurePrompt   the resumeStructure prompt module
 */
const createResumeStructurer = ({ runCall, structurePrompt }) => {
    /**
     * @returns {Promise<object>} facts — deterministic, or deterministic + LLM-filled
     *          sections. Timeline enrichment is applied by the caller (idempotent).
     */
    /**
     * @param {string} [args.knownName] the candidate's name as stored on their
     *   Candidate row, when the caller has it. Masked alongside the parsed name:
     *   the parser can mis-read a name (a heading, a job title), and masking by
     *   the parsed name alone would then send the real one to the provider.
     */
    const structure = async ({ resumeText, deterministic, meta, knownName }) => {
        const facts = (deterministic && typeof deterministic === 'object' && !Array.isArray(deterministic))
            ? { ...deterministic } : {};

        if (!coverageLow(facts, resumeText)) return facts; // parser good enough — no spend

        // Mask before the model. Identity is not extracted from this call, so masking
        // the name costs nothing and keeps PII off the provider. Both names, one
        // pass each: maskResume masks one full name and its tokens per call.
        const names = [knownName, facts.name]
            .map((n) => String(n || '').trim())
            .filter((n, i, all) => n && all.findIndex((m) => m.toLowerCase() === n.toLowerCase()) === i);
        let { masked } = maskResume(resumeText, { candidateName: names[0] });
        for (const name of names.slice(1)) masked = maskResume(masked, { candidateName: name }).masked;
        // The resume's own instructions to the screener are cut out before any model reads it; this call fills
        // role and skill sections that scoring then treats as the candidate's facts.
        masked = stripInjection(masked).text;

        let llm;
        try {
            const call = await runCall({
                callType: structurePrompt.callType,
                system: structurePrompt.system,
                // Fenced as data by the prompt; a look-alike of the closing tag is defused first.
                prompt: structurePrompt.build({ RESUME_TEXT: defuseFence('resume', masked) }),
                // Attribution for the usage row. Without it this call's spend lands
                // against no job and no candidate.
                meta,
            });
            llm = call && call.data;
        } catch (err) {
            // Fail-open: a structuring miss must never block scoring.
            console.warn('[ingestion] structure fallback failed, using deterministic facts:', err.message);
            return facts;
        }
        if (!llm || typeof llm !== 'object') return facts;

        // Normalized BEFORE the fill check below, not after: hasNonEmptyArray only
        // asks "is this an array with entries", so it would pass either way, but
        // every consumer downstream (timeline.js, predicates.js) reads
        // work_experience[].start_date/end_date expecting the canonical format.
        // Doing it here — once, at the boundary this data enters the system — means
        // every later reader can keep trusting that invariant instead of each one
        // re-guessing what format a date string might be in.
        if (hasNonEmptyArray(llm.work_experience)) {
            llm.work_experience = normalizeRoleDates(llm.work_experience);
        }

        if (hasNonEmptyArray(llm.education)) llm.education = normaliseEducation(llm.education);

        // Fill ONLY empty sections; deterministic parse always wins where it has data.
        for (const key of ['work_experience', 'education', 'skills']) {
            if (!hasNonEmptyArray(facts[key]) && hasNonEmptyArray(llm[key])) {
                facts[key] = llm[key];
            }
        }
        // No model total: the prompt never asks for one, and a total is computed from role dates in timeline.js. A model
        // that sums years itself is guessing. A figure the model volunteers anyway is never read, so it cannot become the
        // candidate's years even when no role has dates.
        return facts;
    };

    return { structure, coverageLow };
};

module.exports = { createResumeStructurer, coverageLow, normalizeRoleDates, normaliseEducation };
