/**
 * PII masking: the privacy boundary for off-region model providers.
 *
 * Candidate resumes carry direct identifiers — name, phone, email, address,
 * personal profile URLs — that a screening model does not need to judge the work,
 * and that must not be shipped verbatim to a third-party (often off-region)
 * provider. This module masks them BEFORE any model call and restores the name for
 * the recruiter-facing result AFTER.
 *
 * Design:
 *   - The NAME is masked to a single stable token `[[NAME]]` and kept in a reversible
 *     map, because (a) the hallucinated-name guard still works token-vs-token, and
 *     (b) the recruiter-facing output must show the real name. It also removes a
 *     bias vector — the name is never a legitimate scoring signal.
 *   - phone / email / personal URLs / INSTITUTION / address are REDACTED, not
 *     reversibly masked: the scorer never needs them and the recruiter reads them
 *     from the application record in the DB, never from the model's output.
 *     One-way redaction leaks nothing.
 *   - Institution name is stripped from BOTH the free text and the structured facts.
 *     The structured side delegates to compliance/pii.js's `redactFacts`
 *     (demographic level) rather than reimplementing it. The free-text side is
 *     implemented HERE, not delegated: compliance/pii.js's `redactText` has no
 *     institution matcher at all (its demographic level only handles
 *     name/address/PIN — see the call below), so this module runs (1) a
 *     specific-string pass over whatever institution names the parser already
 *     extracted, with a boundary rule for names ending in a trailing `)` or `.`,
 *     and (2) a generic keyword backstop for resumes the parser found no
 *     institution string for at all (`redactInstitutionBackstop`); see their own
 *     comments below.
 *     Institution tier is a documented proxy for caste and class (see
 *     proxyScanner.js, which flags a RECRUITER writing a rule on it) — this is
 *     the other half of that same risk: a model that can still read "IIT
 *     Bombay" in the resume text can gate on it silently, with no rule anywhere
 *     to flag.
 *   - maskFacts also scrubs URLs/emails/phone-shaped strings out of free text
 *     NESTED inside the facts (work_experience[].description,
 *     projects[].description) — candidate-authored prose that can carry the
 *     same identifiers a resume header does, and that no identity-field pass
 *     ever reaches.
 *   - Verification stays consistent: mask the resume text ONCE, then compaction,
 *     evidence cards, the lens, scoring and quote-verification all run on the masked
 *     text. `unmask` is applied only to the final result the recruiter sees.
 *
 * Pure, deterministic, never throws.
 */

'use strict';

const { redactText, redactFacts } = require('../compliance/pii');

const NAME_TOKEN = '[[NAME]]';

const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
// Personal profile / social URLs -> [link]. Company sites in bullet text are rare
// and not identifying, so a blanket URL strip is acceptable and token-cheap.
const URL = /\bhttps?:\/\/[^\s)]+|\b(?:www\.)?(?:linkedin\.com|github\.com|gitlab\.com|behance\.net|dribbble\.com|twitter\.com|x\.com|medium\.com)\/[^\s)]+/gi;
// A run of digits and phone separators, bounded by digits. Whole run is captured,
// then kept only if it carries >=10 digits (so metrics/years survive).
const PHONE = /\+?\d[\d\s.\-()]{7,}\d/g;

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const countDigits = (s) => (String(s).match(/\d/g) || []).length;

const redactPhones = (text) => text.replace(PHONE, (m) => {
    if (countDigits(m) < 10) return m;                 // keep short number groups (metrics, years)
    if (/^\d{4}[-/]\d{1,4}$/.test(m.trim())) return m; // keep bare date ranges "2020-2023"
    return '[phone]';
});

// Scrub URLs/email/phone out of a free-text field. Same one-way redaction as the
// resume text itself, reused here because work_experience[].description and
// projects[].description are candidate-authored free text that can carry the
// exact same identifiers a resume header does, such as a profile link with the
// candidate's own username inside a project description.
const scrubFreeText = (text) => {
    if (typeof text !== 'string' || !text) return text;
    let out = text.replace(EMAIL, '[email]').replace(URL, '[link]');
    return redactPhones(out);
};

const scrubDescriptions = (arr) => {
    if (!Array.isArray(arr)) return arr;
    return arr.map((item) => {
        if (!item || typeof item !== 'object' || typeof item.description !== 'string') return item;
        return { ...item, description: scrubFreeText(item.description) };
    });
};

// Generic institution BACKSTOP: matches an institution's own NAME by shape
// (capitalised words around a capitalised keyword), independent of any
// specific institution string the caller supplies.
//
// The per-resume `institutions` list below only redacts strings the PARSER
// already found. Measured on a resume corpus, the parser's section/heading
// heuristics found NO institution on 40 of 236 resumes (a nonstandard heading,
// an em-dash-joined line the education splitter doesn't expect) even though one
// was plainly present in the text, so `institutions` arrives empty and nothing
// above has anything to redact against.
//
// It matches the name, not the line. A real institution name is a capitalised
// proper noun; lowercase prose that merely mentions a college in passing ("my
// college hostel", "our college fest") is not, and redacting whole lines would
// erase that achievement prose.
const CAP = "[A-Z][A-Za-z.&'’-]*";
const INSTITUTION_WORD = '(?:University|Universite|College|Institute|Polytechnic|Academy|Vishwavidyalaya|Vidyapeeth|Vidyalaya|Mahavidyalaya|Sansthan)';
const INSTITUTION_ACRONYM = '(?:IIT|NIT|IIIT|IIM|ISB|BITS|VIT|SRM|Amity|Manipal)';
// SAME_LINE: ordinary horizontal whitespace only -- never crosses a line break.
// This is the join used everywhere in the name EXCEPT the two spots below, so
// an institution name can never reach past a line the keyword or its "of/for/and"
// connector doesn't sit on. A resume paragraph boundary is not reliably a blank
// line: PDF extraction tends to leave one, but DOCX text (htmlToText, see
// docx.js) ends every paragraph with a single `\n`, and a resume can lay
// an institution line and the degree line below it one `\n` apart with no blank
// line at all. Restricting every ordinary join to the same physical line means
// the degree line above an institution, or a heading below it, is never pulled
// into the match regardless of how many `\n`s separate them.
const SAME_LINE = '[^\\S\\n]+';
// JOIN: same-line whitespace, OR a single wrapped line break. Used ONLY at the
// join directly before the keyword and directly after "of/for/and" -- the two
// places a real institution name is known to wrap (e.g. "Riverside\nInstitute of
// Technology", "Lakeview Institute of\nTechnology"). It still cannot cross a
// BLANK line (two consecutive newlines): neither alternative matches `\n\n`,
// so a section/paragraph boundary still stops the match. A plain `\s+` join
// would reach across the blank lines around a university's name and erase the
// degree line next to it.
const JOIN = '(?:[^\\S\\n]+|[^\\S\\n]*\\n[^\\S\\n]*)';
// Acronym-clause join: same-line whitespace, or a hyphen surrounded by same-line
// whitespace. Never a newline of any kind -- an acronym name (e.g. "BITS
// Pilani") never legitimately wraps, so this join must not let a blank line
// (or a single line break) pull a heading or a degree line into the match.
const ACRONYM_JOIN = '(?:[^\\S\\n]+|[^\\S\\n]*-[^\\S\\n]*)';
// A proper-noun institution name: capitalised words around a capitalised keyword,
// optionally "of/for X Y". Lowercase prose ("my college hostel") never matches.
const INSTITUTION_NAME = new RegExp(
    `(?:${CAP}${SAME_LINE}){0,5}(?:${CAP}${JOIN})?${INSTITUTION_WORD}(?:${SAME_LINE}(?:of|for|and)${JOIN}${CAP}(?:${SAME_LINE}${CAP}){0,5})?`
    + `|\\bSchool of ${CAP}(?:${SAME_LINE}${CAP}){0,4}`
    + `|\\b${INSTITUTION_ACRONYM}(?:${ACRONYM_JOIN}${CAP}){0,3}`,
    'g'
);
const redactInstitutionBackstop = (text) => text.replace(INSTITUTION_NAME, (m) => (m.includes('[institution]') ? m : '[institution]'));

// The campus town after a masked institution. The parser's
// institution string stops before the comma, so "Riverside University, Sonipat" becomes
// "[institution], Sonipat", and the town names the campus as surely as the name does (Surathkal is an NIT
// campus). Measured: 48 of 210 masked resumes had a place right after the token.
// The town is masked with it: ", Town", ", City, State" or
// "(Town Campus)", on the SAME line only. A comma can equally introduce the degree or the field ("[institution],
// Computer Science"), so a segment that carries a degree, field or grade word is never taken for a place; the
// stoplist errs towards keeping text, because a town left behind is a smaller loss than a degree erased.
const PLACE_WORD = '[A-Z][a-z]+(?![A-Za-z0-9\\-])';
const PLACE_WORDS = `${PLACE_WORD}(?:[^\\S\\n]+${PLACE_WORD}){0,2}`;
const CAMPUS_SEGMENT = new RegExp(`^(?:,[^\\S\\n]*${PLACE_WORDS}|[^\\S\\n]*\\(${PLACE_WORDS}\\))`);
const NOT_A_PLACE = new Set((
    'bachelor bachelors master masters doctor doctorate diploma degree honours honors hons computer science sciences '
    + 'engineering technology information electronics electrical mechanical civil commerce arts business management '
    + 'mathematics physics chemistry data artificial software applied class grade expected graduated graduate batch '
    + 'full part year major minor first second distinction marks percentage school department faculty studies '
    + 'statistics economics law medicine design biotechnology cyber security machine learning intelligence systems '
    + 'communication communications telecom industrial production chemical aerospace aeronautical food program '
    + 'programme course present current currently completed pursuing in of and'
).split(/\s+/));
const isPlace = (segment) => !(segment.match(/[A-Za-z]+/g) || []).some((w) => NOT_A_PLACE.has(w.toLowerCase()));

const redactCampusAfterInstitution = (text) => {
    const TOKEN = '[institution]';
    let out = '';
    let i = 0;
    for (let at = text.indexOf(TOKEN, i); at !== -1; at = text.indexOf(TOKEN, i)) {
        out += text.slice(i, at) + TOKEN;
        i = at + TOKEN.length;
        // Take place segments one after another (", City" then ", State") until one is not a place.
        for (;;) {
            const m = CAMPUS_SEGMENT.exec(text.slice(i));
            if (!m || !isPlace(m[0])) break;
            i += m[0].length;
        }
    }
    return out + text.slice(i);
};

/**
 * Mask a resume's text. Returns the masked text and a reversible map (name only).
 * @param {string} text
 * @param {object} [opts]
 * @param {string} [opts.candidateName]  the known candidate name, masked wherever it appears.
 * @param {string[]} [opts.institutions] education institution names, redacted
 *   one-way (never restored — the recruiter already has this on the stored
 *   application, never needs it from the model's output).
 */
const maskResume = (text, { candidateName, institutions = [] } = {}) => {
    let masked = String(text || '');
    const map = {};

    // Redact contact details FIRST so name masking cannot fire inside an email local
    // part (e.g. "priya.sharma@...") and leave a half-masked, still-identifying string.
    masked = masked.replace(EMAIL, '[email]');
    masked = masked.replace(URL, '[link]');
    masked = redactPhones(masked);

    const name = String(candidateName || '').trim();
    if (name) {
        map[NAME_TOKEN] = name;
        // Full name first, then each substantial token (>=3 alpha chars) so a resume
        // that repeats only the first name is still covered.
        masked = masked.replace(new RegExp(escapeRe(name), 'gi'), NAME_TOKEN);
        for (const tok of name.split(/\s+/)) {
            if (tok.length >= 3 && /^[A-Za-z]+$/.test(tok)) {
                masked = masked.replace(new RegExp(`\\b${escapeRe(tok)}\\b`, 'gi'), NAME_TOKEN);
            }
        }
        // Collapse "[[NAME]] [[NAME]]" runs into one token to save tokens.
        masked = masked.replace(/(?:\[\[NAME\]\]\s*){2,}/g, `${NAME_TOKEN} `);
    }

    // One-way, like phone/email above — never in `map`, never restored.
    //
    // Lookaround, not `\b...\b`: a plain trailing `\b` requires a transition
    // between a word char and a non-word char at the match boundary, and it
    // silently fails whenever the institution string itself ENDS in a
    // non-word char (a trailing parenthesised year, or a trailing period from
    // a parser that glued the next sentence onto the field) and is followed
    // by another non-word char (a space, a newline, end of string): there is
    // no transition, so the match never happens and the name ships verbatim.
    // The parser does produce such values, shaped like "Northfield University
    // (Full-time)" and "Example Institute of Computer Technology (2022)".
    // `(?<!word)…(?!word)` checks "not adjacent to a word char" directly,
    // regardless of what character the pattern itself starts or ends with.
    for (const inst of institutions) {
        const t = String(inst || '').trim();
        if (t.length >= 3) {
            masked = masked.replace(new RegExp(`(?<![A-Za-z0-9_])${escapeRe(t)}(?![A-Za-z0-9_])`, 'gi'), '[institution]');
        }
    }
    // Backstop: catch institution-shaped text the parser never found a string
    // for in the first place (see redactInstitutionBackstop above). Runs
    // unconditionally, not only when `institutions` is empty, because a
    // resume can carry MORE institution lines than the parser extracted.
    masked = redactInstitutionBackstop(masked);
    masked = redactCampusAfterInstitution(masked);

    // Address / PIN coverage: compliance/pii.js's demographic
    // level. `name` is omitted here — it is already a stable [[NAME]] token by this
    // point, so re-running name matching against the original string would be a
    // silent no-op; passing it anyway would just waste a pass.
    masked = redactText(masked, { level: 'demographic' }).text;

    return { masked, map };
};

/**
 * Mask the identifying fields on a parsed-facts object. Only the name is reversible;
 * contact fields are already dropped by compactFacts but are stripped here too so a
 * caller that sends raw facts never leaks them.
 *
 * Institution is delegated to compliance/pii.js's `redactFacts` rather than
 * reimplemented: same demographic-level blanking, one place that decides what
 * "institution redacted" means. Degree and year survive; only the name is blanked.
 */
const maskFacts = (facts, map = {}) => {
    if (!facts || typeof facts !== 'object' || Array.isArray(facts)) return facts;
    const out = { ...facts };
    if (out.name && map[NAME_TOKEN] === undefined) map[NAME_TOKEN] = String(out.name);
    if (out.name) out.name = NAME_TOKEN;
    for (const k of ['email', 'phone', 'address', 'location', 'linkedin_url', 'github_url', 'links']) {
        if (k in out) delete out[k];
    }
    // redactFacts copies its input (`{...facts}`) rather than mutating it, so it
    // cannot touch `out.name` regardless of which object is passed here — only its
    // `.education` transform is taken from the result.
    if (Array.isArray(out.education)) out.education = redactFacts(out, { level: 'demographic' }).education;

    // Identity fields above are blanked, but free text NESTED inside the facts
    // (work_experience[].description, projects[].description) is
    // candidate-authored prose and can carry a profile link, email or phone that
    // nothing upstream catches. `scrubDescriptions` copies each entry before
    // touching it, so the caller's original array/objects are never mutated.
    if (Array.isArray(out.work_experience)) out.work_experience = scrubDescriptions(out.work_experience);
    if (Array.isArray(out.projects)) out.projects = scrubDescriptions(out.projects);

    return out;
};

/**
 * Restore masked tokens in any value (string / array / object) for recruiter display.
 * Only the reversible tokens in `map` are restored; one-way redactions stay redacted.
 */
const unmask = (value, map = {}) => {
    if (!map || Object.keys(map).length === 0) return value;
    const restoreString = (s) => {
        let out = String(s);
        for (const [token, real] of Object.entries(map)) {
            out = out.split(token).join(real);
        }
        return out;
    };
    const walk = (v) => {
        if (typeof v === 'string') return restoreString(v);
        if (Array.isArray(v)) return v.map(walk);
        if (v && typeof v === 'object') {
            const o = {};
            for (const [k, val] of Object.entries(v)) o[k] = walk(val);
            return o;
        }
        return v;
    };
    return walk(value);
};

// PAN, voter card, passport. Aadhaar and driving licence numbers are long digit runs,
// which the phone pass of maskResume already removes.
const ID_NUMBER = /\b(?:[A-Z]{5}\d{4}[A-Z]|[A-Z]{3}\d{7}|[A-Z]\d{7})\b/g;

/** "Meera Raghavan" -> "Meera", so an interviewer can address the candidate. */
const firstNameOf = (name) => String(name || '').trim().split(/\s+/)[0];

/**
 * Resume text for an interview or phone-screening prompt. Everything maskResume removes
 * is removed, and so are ID numbers; of the name, only the first name stays.
 */
const maskForInterview = (text, { candidateName } = {}) => maskResume(
    String(text || '').replace(ID_NUMBER, '[id number]'), { candidateName },
).masked.split(NAME_TOKEN).join(firstNameOf(candidateName));

module.exports = { maskResume, maskFacts, maskForInterview, firstNameOf, unmask, NAME_TOKEN };
