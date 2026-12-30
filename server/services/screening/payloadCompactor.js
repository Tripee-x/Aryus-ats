/**
 * Token-efficient payload construction.
 *
 * The governing rule is compress, never truncate: information is removed only when
 * it is redundant (repeated page headers), noise (page numbers), or unusable by any
 * rubric rule (contact details). When a hard cap must still be applied, whole
 * trailing lines are dropped and the drop is REPORTED — never silently.
 *
 * Deterministic and local, so it costs nothing and shrinks every downstream call.
 */

const DEFAULT_MAX_CHARS = 14000;
const MAX_DESCRIPTION_CHARS = 320;
const MAX_ROLES = 10;

// Written into the middle of a resume that was over budget (compactResumeText). Exported so a caller can tell a
// complete resume_text from a cut one without re-deriving it from `droppedSections` prose.
const ELISION_MARKER = '[… earlier employment history omitted for length …]';
const MAX_SKILLS = 40;

// Lines that carry no evaluative signal for any rubric rule.
const BOILERPLATE = [
    /^references?\s+available\s+(up)?on\s+request/i,
    /^declaration\b/i,
    /^i\s+hereby\s+declare/i,
    /^curriculum\s+vitae$/i,
    /^r[eé]sum[eé]$/i,
    /^personal\s+details?$/i,
    /^page\s+\d+\s*(of|\/)\s*\d+$/i,
    /^\d+\s*\|\s*\d+$/,
    /^-+\s*\d+\s*-+$/,
];

// Fields no rubric rule can legitimately evaluate. Dropping them also reduces how
// much personal data is transmitted to a third-party model.
const UNUSABLE_FACT_FIELDS = new Set([
    'email', 'phone', 'linkedin_url', 'github_url', 'links', 'address', 'location',
]);

const estimateTokens = (text) => Math.ceil(String(text || '').length / 4);

const asArray = (value) => (Array.isArray(value) ? value : []);
const asObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

const isBoilerplate = (line) => BOILERPLATE.some((pattern) => pattern.test(line.trim()));

const shortenUrls = (line) => line.replace(
    /https?:\/\/(?:www\.)?([^\s/]+)(\/[^\s]*)?/gi,
    (_match, domain) => domain
);

// Signals that a repeated line is page furniture (letterhead/footer) rather than
// legitimate content that merely recurs (e.g. an employer name across role blocks).
const DOC_TYPE_WORDS = /\b(re[sé]sum[eé]|cv|curriculum\s+vitae|confidential)\b/i;
const looksLikePageFurniture = (trimmed, firstLine) => {
    if (/page\s*\d+/i.test(trimmed)) return true;
    if (/\d+\s*\/\s*\d+/.test(trimmed)) return true;
    if (firstLine && trimmed === firstLine) return true;
    if (DOC_TYPE_WORDS.test(trimmed)) return true;
    return false;
};

// Contact-detail redaction. Emails are unambiguous. Phone numbers must be conservative:
// require a recognisable phone shape (optional leading +, at least 10 digits total,
// digits grouped with spaces/hyphens/dots/parens) so dates, metrics and money survive.
const EMAIL_PATTERN = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const PHONE_CANDIDATE_PATTERN = /\+?\(?\d{1,4}\)?(?:[\s.-]?\(?\d{2,4}\)?){2,7}/g;

const countDigits = (value) => (value.match(/\d/g) || []).length;

const redactContactDetails = (line) => {
    let redactions = 0;

    let result = line.replace(EMAIL_PATTERN, () => {
        redactions += 1;
        return '[email]';
    });

    result = result.replace(PHONE_CANDIDATE_PATTERN, (match) => {
        const digits = countDigits(match);
        if (digits < 10) return match;
        // Reject bare year ranges / dates such as "2020-2023" or "2021-03": no
        // separators other than a single hyphen/slash and no +, spaces, or parens.
        const isPlainDateLike = /^\d{4}[-/]\d{1,4}$/.test(match.trim());
        if (isPlainDateLike) return match;
        redactions += 1;
        return '[phone]';
    });

    return { text: result, redactions };
};

const compactResumeText = (input, { maxChars = DEFAULT_MAX_CHARS } = {}) => {
    const original = String(input || '');
    const originalChars = original.length;
    const droppedSections = [];

    const rawLines = original.split(/\r?\n/);
    const firstNonEmptyLine = rawLines.map((l) => l.trim()).find((l) => l.length > 0) || '';

    // Count non-trivial lines so page furniture repeated on every page can be spotted.
    const counts = new Map();
    for (const line of rawLines) {
        const key = line.trim();
        if (key.length >= 8) counts.set(key, (counts.get(key) || 0) + 1);
    }

    const seenRepeat = new Set();
    const droppedRepeatTexts = [];
    const kept = [];
    let removedRepeats = 0;
    let contactRedactions = 0;

    for (const rawLine of rawLines) {
        let line = rawLine.replace(/[ \t]+$/g, '');
        const trimmed = line.trim();

        if (isBoilerplate(trimmed)) continue;

        // A line appearing 3+ times that ALSO looks like page furniture is dropped
        // after its first occurrence. A repeated line that is genuine content
        // (e.g. an employer name across promotion blocks) is always kept in full.
        if (
            trimmed.length >= 8
            && (counts.get(trimmed) || 0) >= 3
            && looksLikePageFurniture(trimmed, firstNonEmptyLine)
        ) {
            if (seenRepeat.has(trimmed)) {
                removedRepeats += 1;
                if (!droppedRepeatTexts.includes(trimmed)) {
                    droppedRepeatTexts.push(trimmed.length > 60 ? `${trimmed.slice(0, 60)}…` : trimmed);
                }
                continue;
            }
            seenRepeat.add(trimmed);
        }

        if (/https?:\/\//i.test(line)) line = shortenUrls(line);

        const { text: redacted, redactions } = redactContactDetails(line);
        line = redacted;
        contactRedactions += redactions;

        kept.push(line);
    }

    if (removedRepeats > 0) {
        const distinctList = droppedRepeatTexts.map((t) => `"${t}"`).join(', ');
        droppedSections.push(`${removedRepeats} repeated page header/footer lines removed (${distinctList})`);
    }

    if (contactRedactions > 0) {
        droppedSections.push(`${contactRedactions} contact details redacted`);
    }

    // Collapse 3+ newlines to exactly one blank line, and trim the ends.
    let text = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();

    if (text.length > maxChars) {
        // OVER BUDGET. What gets sacrificed matters enormously.
        //
        // Filling until full and dropping the rest would drop the END of the document,
        // the worst possible choice for a resume: EDUCATION, SKILLS and CERTIFICATIONS
        // are conventionally last, and they are the most structured, most directly
        // rubric-relevant sections in the file. On an 83k-character CV that rule
        // discarded 749 lines, everything after the employment history.
        //
        // Instead, keep the head and the tail and thin the MIDDLE, which on a long
        // CV is the deep employment history where the earliest, least relevant roles
        // live. Both ends of the document survive, and the omission is reported.
        const lines = text.split('\n');
        const budget = maxChars - 60; // room for the elision marker
        const headBudget = Math.floor(budget * 0.65);
        const tailBudget = budget - headBudget;

        const head = [];
        let headUsed = 0;
        let i = 0;
        for (; i < lines.length; i += 1) {
            if (headUsed + lines[i].length + 1 > headBudget) break;
            head.push(lines[i]);
            headUsed += lines[i].length + 1;
        }

        const tail = [];
        let tailUsed = 0;
        let j = lines.length - 1;
        for (; j >= i; j -= 1) {
            if (tailUsed + lines[j].length + 1 > tailBudget) break;
            tail.unshift(lines[j]);
            tailUsed += lines[j].length + 1;
        }

        const omitted = Math.max(0, j - i + 1);
        if (omitted > 0) {
            droppedSections.push(
                `${omitted} lines omitted from the middle of the employment history to fit the size budget `
                + '(the start of the document and the trailing sections — education, skills, certifications — were kept)'
            );
            text = [...head, ELISION_MARKER, ...tail].join('\n');
        } else {
            text = [...head, ...tail].join('\n');
        }
    }

    return { text, originalChars, compactedChars: text.length, droppedSections };
};

const trimText = (value, limit = MAX_DESCRIPTION_CHARS) => {
    const text = String(value === null || value === undefined ? '' : value).replace(/\s+/g, ' ').trim();
    if (text.length <= limit) return text;
    return `${text.slice(0, limit - 1).trimEnd()}…`;
};

const hasValue = (value) => {
    if (Array.isArray(value)) return value.length > 0;
    if (typeof value === 'number') return Number.isFinite(value);
    if (value && typeof value === 'object') return Object.keys(value).length > 0;
    return Boolean(value && String(value).trim());
};

/**
 * Reduce parsed resume facts to what a rubric rule can actually evaluate.
 * Empty fields are omitted entirely — an explicit `"phone": ""` costs tokens and
 * tells the model nothing.
 */
// Tiny, high-signal fields that are always emitted regardless of the allowlist —
// deterministic identity and timeline metrics. They cost a handful of tokens and
// are the difference between the scorer reasoning about real tenure/gaps and
// guessing, so they are never trimmed by JD-targeting.
const ALWAYS_INCLUDE = new Set([
    'name',
    'total_experience_years',
    'career_gaps_months',
    'education_gap_months',
    'education_to_career_gap_months',
    'timeline_ambiguities',
    // EDUCATION AND SKILLS ARE NEVER GATED AWAY.
    //
    // The allowlist comes from the rubric's required_resume_fields, which the
    // rubric-build model derives from each rule's `resume_field`. In practice it
    // labels almost every rule "work_experience", even a rule whose text reads
    // "work_experience OR SKILLS shows a typed language", so education can be
    // missing from the list entirely.
    //
    // The scorer then cannot see a degree it is being asked about, and the honest
    // verdict it can give is needs_review. That is a false negative manufactured by
    // a token optimisation. Both sections are small and structured; the handful of
    // tokens they cost is not worth one wrongly-screened candidate.
    'education',
    'skills',
]);

// Big, per-candidate token consumers. These are gated by the rubric's
// required_resume_fields allowlist so an unreferenced section is never sent.
const GATEABLE_SECTIONS = ['work_experience', 'education', 'skills', 'certifications', 'projects', 'publications'];

/**
 * Reduce parsed resume facts to what a rubric rule can actually evaluate.
 *
 * @param {object} structured  parsed resume facts (post-timeline enrichment).
 * @param {object} [opts]
 * @param {string[]} [opts.allowlist]  rubric.required_resume_fields. When present,
 *        only these sections/fields (∪ ALWAYS_INCLUDE) are emitted — an unreferenced
 *        field is pure token waste. When absent, everything usable is emitted
 *        (back-compatible with callers that have no rubric yet).
 * @param {boolean} [opts.omitDescriptions]  drop work_experience[].description. The scorer is told to quote from
 *        resume_text, which already holds every role description in full unless the middle of the resume was cut
 *        (ELISION_MARKER); sending the parsed copy beside it would bill the same words twice.
 *        company, role, dates and duration_months stay: the computed tenure is what the model uses.
 */
const compactFacts = (structured, { allowlist, omitDescriptions = false } = {}) => {
    const facts = asObject(structured);
    const out = {};

    const allow = Array.isArray(allowlist) && allowlist.length > 0 ? new Set(allowlist) : null;
    // A field is wanted when there is no allowlist, it is on the allowlist, or it is
    // an always-include timeline/identity field.
    const wants = (field) => !allow || allow.has(field) || ALWAYS_INCLUDE.has(field);

    if (wants('name') && hasValue(facts.name)) out.name = trimText(facts.name, 80);
    if (wants('total_experience_years') && Number.isFinite(Number(facts.total_experience_years))) {
        out.total_experience_years = Number(facts.total_experience_years);
    }

    if (wants('work_experience')) {
        const roles = asArray(facts.work_experience).slice(0, MAX_ROLES).map((role) => {
            const r = asObject(role);
            const compact = {};
            if (hasValue(r.company)) compact.company = trimText(r.company, 80);
            if (hasValue(r.role)) compact.role = trimText(r.role, 80);
            if (hasValue(r.start_date)) compact.start_date = trimText(r.start_date, 20);
            if (hasValue(r.end_date)) compact.end_date = trimText(r.end_date, 20);
            // Deterministic per-role tenure — the scorer must never recompute this.
            if (Number.isFinite(Number(r.duration_months))) compact.duration_months = Number(r.duration_months);
            if (hasValue(r.type)) compact.type = trimText(r.type, 24);
            if (!omitDescriptions && hasValue(r.description)) compact.description = trimText(r.description);
            // The stack line printed under the role. It is already the first line of
            // the description, so it is sent on its own only when the description is
            // not (no duplicate tokens, and a per-role stack never goes missing).
            else if (Array.isArray(r.stack) && r.stack.length > 0) {
                compact.stack = r.stack.slice(0, 16).map((item) => trimText(item, 40));
            }
            return compact;
        }).filter((r) => Object.keys(r).length > 0);
        if (roles.length > 0) out.work_experience = roles;
    }

    if (wants('education')) {
        const education = asArray(facts.education).slice(0, 4).map((edu) => {
            const e = asObject(edu);
            const compact = {};
            if (hasValue(e.degree)) compact.degree = trimText(e.degree, 80);
            if (hasValue(e.institution)) compact.institution = trimText(e.institution, 80);
            if (hasValue(e.year)) compact.year = trimText(e.year, 12);
            if (hasValue(e.start_year)) compact.start_year = trimText(e.start_year, 12);
            if (hasValue(e.end_year)) compact.end_year = trimText(e.end_year, 12);
            return compact;
        }).filter((e) => Object.keys(e).length > 0);
        if (education.length > 0) out.education = education;
    }

    if (wants('skills')) {
        const skills = asArray(facts.skills).map((s) => trimText(s, 40)).filter(Boolean).slice(0, MAX_SKILLS);
        if (skills.length > 0) out.skills = skills;
    }

    // Certifications and projects. These are legal rule targets (rubricCompiler's
    // ALLOWED_FIELDS accepts them, and the rubric-build model is told so), so they must
    // be emitted when asked for: a rule like "holds a relevant professional
    // certification" cannot be evaluated against a field the scorer was never sent.
    // Gated like other optional sections.
    if (wants('certifications')) {
        const certs = asArray(facts.certifications)
            .map((c) => trimText(typeof c === 'string' ? c : (c && (c.name || c.title)) || '', 120))
            .filter(Boolean)
            .slice(0, 12);
        if (certs.length > 0) out.certifications = certs;
    }

    if (wants('projects')) {
        const projects = asArray(facts.projects)
            .map((proj) => {
                const p2 = proj && typeof proj === 'object' ? proj : {};
                const entry = {};
                if (hasValue(p2.name || p2.title)) entry.name = trimText(p2.name || p2.title, 100);
                if (hasValue(p2.description)) entry.description = trimText(p2.description);
                return Object.keys(entry).length > 0 ? entry : null;
            })
            .filter(Boolean)
            .slice(0, 6);
        if (projects.length > 0) out.projects = projects;
    }

    // Timeline metrics — always kept (tiny, high-signal, deterministic).
    if (hasValue(facts.career_gaps_months)) out.career_gaps_months = asArray(facts.career_gaps_months).slice(0, 8);
    if (hasValue(facts.education_gap_months)) out.education_gap_months = asArray(facts.education_gap_months).slice(0, 4);
    if (facts.education_to_career_gap_months !== undefined && facts.education_to_career_gap_months !== null) {
        out.education_to_career_gap_months = facts.education_to_career_gap_months;
    }
    if (hasValue(facts.timeline_ambiguities)) out.timeline_ambiguities = asArray(facts.timeline_ambiguities).slice(0, 8);

    for (const key of Object.keys(facts)) {
        if (UNUSABLE_FACT_FIELDS.has(key)) continue;
        if (key in out) continue;
        if (ALWAYS_INCLUDE.has(key)) continue;
        if (GATEABLE_SECTIONS.includes(key)) continue;
        if (!wants(key)) continue;
        if (hasValue(facts[key]) && typeof facts[key] !== 'object') {
            out[key] = trimText(facts[key], 120);
        }
    }

    return out;
};

module.exports = {
    estimateTokens,
    compactResumeText,
    compactFacts,
    ELISION_MARKER,
    DEFAULT_MAX_CHARS,
};
