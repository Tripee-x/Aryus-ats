/**
 * Adapts camelCase parser output into the
 * snake_case shape the screening engine (payloadCompactor.js, resumeQuality.js)
 * actually reads.
 *
 * Pure — no imports, no I/O, no model calls. Must never throw: malformed input
 * (null, a number, a bare string, an array) degrades to an empty facts object
 * rather than raising.
 */

const { enrichTimeline } = require('../ingestion/timeline');

const MONTHS = {
    jan: '01', january: '01',
    feb: '02', february: '02',
    mar: '03', march: '03',
    apr: '04', april: '04',
    may: '05',
    jun: '06', june: '06',
    jul: '07', july: '07',
    aug: '08', august: '08',
    sep: '09', sept: '09', september: '09',
    oct: '10', october: '10',
    nov: '11', november: '11',
    dec: '12', december: '12',
};

const PRESENT_WORDS = /^(present|current|now|ongoing)$/i;

// Word separators ("to"/"until") require surrounding whitespace so they are not
// mistaken for substrings inside a date token.
const SEP_WORD = /\s+(?:to|until)\s+/i;
// A dash (hyphen, en dash, em dash) surrounded by whitespace on both sides.
// Includes the look-alikes OCR and word processors substitute (non-breaking
// hyphen, figure dash, minus sign, horizontal bar).
const SEP_DASH_SPACED = /\s[-–—\u2010\u2011\u2012\u2015\u2212]\s/;
// Two bare 4-digit years joined directly by a dash, no whitespace required
// (e.g. "2020-2023"), distinct from a YYYY-MM token like "2021-03".
const SEP_YEAR_RANGE = /^(\d{4})\s*[-–—\u2010\u2011\u2012\u2015\u2212]\s*(\d{4})$/;
const SINCE_PREFIX = /^(?:since|from)\s+(.*)$/i;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Parse a single date token ("Jan 2020", "2021-03", "03/2021", "2018",
 * "Present", ...) into a YYYY-MM string, 'present', or null.
 */
const parseSingleDate = (raw) => {
    if (raw === null || raw === undefined) return null;
    const text = String(raw).trim();
    if (!text) return null;
    if (PRESENT_WORDS.test(text)) return 'present';

    // YYYY-MM or YYYY/MM
    let m = text.match(/^(\d{4})[-/](\d{1,2})$/);
    if (m) {
        const month = Math.min(12, Math.max(1, Number(m[2])));
        return `${m[1]}-${String(month).padStart(2, '0')}`;
    }

    // MM/YYYY
    m = text.match(/^(\d{1,2})\/(\d{4})$/);
    if (m) {
        const month = Math.min(12, Math.max(1, Number(m[1])));
        return `${m[2]}-${String(month).padStart(2, '0')}`;
    }

    // Month name (full or 3-letter abbreviation, any case) + year
    m = text.match(/^([A-Za-z]{3,9})\.?\s+(\d{4})$/);
    if (m) {
        const month = MONTHS[m[1].toLowerCase()];
        if (month) return `${m[2]}-${month}`;
    }

    // Bare year
    m = text.match(/^(\d{4})$/);
    if (m) return `${m[1]}-01`;

    return null;
};

/**
 * Parse a free-text duration string into { start_date, end_date }, both
 * YYYY-MM strings, 'present' for an open end, or null when unparseable.
 */
const parseDurationRange = (duration) => {
    const text = String(duration === null || duration === undefined ? '' : duration).trim();
    if (!text) return { start_date: null, end_date: null };

    let startRaw = null;
    let endRaw = null;

    if (SEP_WORD.test(text)) {
        const match = text.match(SEP_WORD);
        const sepIndex = text.indexOf(match[0]);
        startRaw = text.slice(0, sepIndex);
        endRaw = text.slice(sepIndex + match[0].length);
    } else if (SEP_DASH_SPACED.test(text)) {
        const match = text.match(SEP_DASH_SPACED);
        const sepIndex = text.indexOf(match[0]);
        startRaw = text.slice(0, sepIndex);
        endRaw = text.slice(sepIndex + match[0].length);
    } else {
        const yearRangeMatch = text.match(SEP_YEAR_RANGE);
        if (yearRangeMatch) {
            startRaw = yearRangeMatch[1];
            endRaw = yearRangeMatch[2];
        } else {
            const sinceMatch = text.match(SINCE_PREFIX);
            if (sinceMatch) {
                startRaw = sinceMatch[1];
                endRaw = 'present';
            } else {
                startRaw = text;
                endRaw = null;
            }
        }
    }

    const start_date = parseSingleDate(startRaw);
    const end_date = endRaw === 'present' ? 'present' : parseSingleDate(endRaw);

    if (start_date === null && end_date === null) {
        return { start_date: null, end_date: null };
    }
    return { start_date, end_date };
};

const nonEmptyString = (value) => value !== null && value !== undefined && String(value).trim() !== '';

const mapRole = (entry) => {
    const e = isPlainObject(entry) ? entry : {};
    const role = {};

    if (e.company !== undefined) role.company = e.company;
    if (e.role !== undefined) role.role = e.role;
    if (e.type !== undefined) role.type = e.type;
    if (e.description !== undefined) role.description = e.description;
    // The technology list the resume prints under this role's header: the stack
    // the candidate says they used THERE, as written (resumeParser.js). Kept
    // as its own field so a rule reading per-role evidence still has it when the
    // description is not sent.
    if (Array.isArray(e.stack)) {
        const stack = e.stack.filter((item) => typeof item === 'string' && item.trim());
        if (stack.length > 0) role.stack = stack;
    }
    // The EMPLOYER's office city, not the candidate's home address, so it is not
    // contact PII. A location rule and the intake form's Location box for each role
    // both read it.
    if (e.location !== undefined) role.location = e.location;

    if (e.start_date !== undefined || e.end_date !== undefined) {
        if (e.start_date !== undefined) role.start_date = e.start_date;
        if (e.end_date !== undefined) role.end_date = e.end_date;
    } else if (e.duration !== undefined) {
        const { start_date, end_date } = parseDurationRange(e.duration);
        if (start_date !== null) role.start_date = start_date;
        if (end_date !== null) role.end_date = end_date;
    }

    // duration_months is a deterministic timeline metric — recomputed by
    // enrichTimeline from the dates above, so it is never trusted from a model's
    // JSON. Any inbound value is intentionally dropped here.
    return role;
};

const mapEducation = (entry) => {
    const e = isPlainObject(entry) ? entry : {};
    const out = {};
    if (e.degree !== undefined) out.degree = e.degree;
    if (e.institution !== undefined) out.institution = e.institution;
    if (e.year !== undefined) out.year = e.year;
    // The subject read and the result achieved. A rubric rule about a discipline
    // ("a quantitative degree") or a grade bar matches exactly these, and the
    // intake forms show them.
    if (e.fieldOfStudy !== undefined) out.fieldOfStudy = e.fieldOfStudy;
    if (e.grade !== undefined) out.grade = e.grade;
    // Study ranges feed education-gap and education-to-career-gap math.
    if (e.start_year !== undefined) out.start_year = e.start_year;
    if (e.end_year !== undefined) out.end_year = e.end_year;
    return out;
};

/**
 * Map the resume parser's output (camelCase, an already snake_case object, or
 * a JSON string of either) to the engine's snake_case facts shape. Never
 * throws; unrecognisable input yields an empty facts object. Emits no
 * contact/PII fields.
 */
const toEngineFacts = (parsed) => {
    let input = parsed;

    if (typeof input === 'string') {
        try {
            input = JSON.parse(input);
        } catch {
            input = {};
        }
    }

    if (!isPlainObject(input)) {
        input = {};
    }

    const out = {};

    if (nonEmptyString(input.name)) {
        out.name = input.name;
    }

    const rawExperience = input.work_experience !== undefined ? input.work_experience : input.experience;
    if (Array.isArray(rawExperience)) {
        out.work_experience = rawExperience.map(mapRole);
    }

    const rawYears = input.total_experience_years !== undefined
        ? input.total_experience_years
        : input.totalYearsExperience;
    if (nonEmptyString(rawYears)) {
        const numYears = Number(rawYears);
        if (Number.isFinite(numYears)) {
            out.total_experience_years = numYears;
        }
    }

    // The resume's own "N years" figure is a claim kept beside the dated total, and
    // the source says which of the two the total is. Both have to pass through here
    // so the recruiter sees "Resume states 10 years; role dates add up to 3.0" and
    // the overstatement checks have something to compare against. enrichTimeline
    // below re-derives the total and its source from the dates either way.
    if (nonEmptyString(input.stated_experience_years)
        && Number.isFinite(Number(input.stated_experience_years))) {
        out.stated_experience_years = Number(input.stated_experience_years);
    }
    if (['role_dates', 'stated', 'model'].includes(input.total_experience_source)) {
        out.total_experience_source = input.total_experience_source;
    }

    if (Array.isArray(input.education)) {
        out.education = input.education.map(mapEducation);
    }

    if (Array.isArray(input.skills)) {
        out.skills = input.skills;
    }

    for (const key of ['certifications', 'projects', 'tools']) {
        if (Array.isArray(input[key]) && input[key].length > 0) {
            out[key] = input[key];
        }
    }

    // Re-derive all deterministic timeline metrics at the boundary so the engine
    // sees per-role duration, an overlap-merged total, structured career/education
    // gaps and the education-to-career gap regardless of which parser produced the
    // input. Idempotent, so running it here and in the deterministic parser is safe.
    return enrichTimeline(out);
};

module.exports = { parseDurationRange, toEngineFacts };
