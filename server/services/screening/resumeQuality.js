/**
 * Resume quality triage.
 *
 * Two jobs, both about not misleading the recruiter:
 *   1. Decide whether there is enough readable text to evaluate at all, so that an
 *      empty string from a scanned PDF is never scored with full confidence.
 *   2. Collect ambiguities (undated roles, conflicting years, impossible ranges) so
 *      the result can carry them to a human instead of silently guessing.
 *
 * Everything here is deterministic and local — it costs zero tokens and runs before
 * any model call, so an unreadable file never reaches a paid API.
 */

// Below this word count there is genuinely nothing to read — refuse outright.
// This is a different message than "thin": "we could not read your file" is not
// the same claim as "you did not meet the bar". A terse but real resume (seven
// words after OCR, say) is scored low and left for a human to judge, not refused.
const MIN_WORDS_UNREADABLE = 3;
// Below this word count, a resume is thin — advisory, not blocking. It still
// gets scored; a near-empty rubric result routes to review on its own via the
// hard-filter gate's structural-gap check (hardFilterGate.js), which is the
// correct place for "too little evidence to decide", not a refusal here.
const MIN_WORDS_EXTRACTABLE = 30;
// Below this ratio of letters to total characters, text is likely OCR garbage.
const MIN_ALPHA_RATIO = 0.55;
// A dated history within this many years of the claimed total is considered consistent.
const YOE_TOLERANCE_YEARS = 2.5;

const CRITICAL_FIELDS = ['name', 'work_experience', 'education'];

const asArray = (value) => (Array.isArray(value) ? value : []);
const asObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

const wordsOf = (text) => String(text || '').trim().split(/\s+/).filter(Boolean);

// Accepts YYYY-MM, YYYY/MM, YYYY. Returns a month index, or null.
const monthIndex = (value) => {
    const text = String(value || '').trim().toLowerCase();
    if (!text) return null;
    if (text === 'present' || text === 'current') {
        const now = new Date();
        return now.getFullYear() * 12 + now.getMonth();
    }
    const match = text.match(/^(\d{4})(?:[-/](\d{1,2}))?/);
    if (!match) return null;
    const year = Number(match[1]);
    if (year < 1950 || year > 2100) return null;
    const month = match[2] ? Math.min(12, Math.max(1, Number(match[2]))) : 1;
    return year * 12 + (month - 1);
};

// Union of month intervals, so overlapping roles are not double-counted.
const datedYears = (roles) => {
    const intervals = [];
    for (const role of roles) {
        const start = monthIndex(asObject(role).start_date);
        const end = monthIndex(asObject(role).end_date);
        if (start === null || end === null || end < start) continue;
        intervals.push([start, end]);
    }
    if (intervals.length === 0) return null;

    intervals.sort((a, b) => a[0] - b[0]);
    let months = 0;
    let [curStart, curEnd] = intervals[0];
    for (const [start, end] of intervals.slice(1)) {
        if (start <= curEnd) {
            curEnd = Math.max(curEnd, end);
        } else {
            months += curEnd - curStart;
            [curStart, curEnd] = [start, end];
        }
    }
    months += curEnd - curStart;
    return months / 12;
};

const assessResumeQuality = (resumeText, structured) => {
    const facts = asObject(structured);
    const text = String(resumeText || '');
    const words = wordsOf(text);
    const wordCount = words.length;

    const ambiguities = [];
    // The subset of ambiguities that make a VERDICT unsafe, as opposed to merely
    // making the resume messy.
    //
    // Most resumes have at least one ambiguity — a role without a month, an education
    // year the parser could not pin down. If each of them forced human review, the
    // queue would fill with ordinarily untidy documents and drown the ones that are
    // genuinely unreadable.
    //
    // Blocking means: the thing the rubric needs to judge cannot be established at
    // all, or the document contradicts itself. Not: the document is imprecise.
    const blocking = [];
    const missingCriticalFields = [];

    const note = (text, { blocks = false } = {}) => {
        ambiguities.push(text);
        if (blocks) blocking.push(text);
    };

    const textExtractable = wordCount >= MIN_WORDS_UNREADABLE;
    const documentTooThin = textExtractable && wordCount < MIN_WORDS_EXTRACTABLE;
    if (!textExtractable) {
        note(
            'Resume contains too little text to evaluate — the file is likely a scanned image or extraction failed.',
            { blocks: true }
        );
    } else if (documentTooThin) {
        note(`Only ${wordCount} words could be read from this resume — thin, but readable. Scored on what is there.`);
    }

    // OCR-garbage heuristic: real prose is mostly letters and spaces. \p{L}
    // (any Unicode letter) rather than [a-zA-Z] — the ASCII-only version counts
    // Devanagari, Chinese, Arabic, Cyrillic and every other non-Latin script as
    // zero letters, which reads a cleanly-extracted non-English resume as 100%
    // symbols and misclassifies it as a bad OCR pass. This check answers "is
    // this coherent prose at all", not "is this English" — a resume in an
    // unsupported language is a distinct, separately-flagged concern (see
    // ingestion/integrityGate.js), not a quality defect. Runs down to
    // MIN_WORDS_UNREADABLE, not MIN_WORDS_EXTRACTABLE, so a thin-but-garbled
    // scrap is still caught rather than merely being called "thin".
    let garbled = false;
    if (wordCount >= MIN_WORDS_UNREADABLE) {
        const letters = (text.match(/\p{L}/gu) || []).length;
        const nonSpace = text.replace(/\s/g, '').length;
        const alphaRatio = nonSpace === 0 ? 0 : letters / nonSpace;
        if (alphaRatio < MIN_ALPHA_RATIO) {
            garbled = true;
            note(
                'Extracted text appears garbled or low-quality — likely a bad OCR pass. Manual reading recommended.',
                { blocks: true }
            );
        }
    }

    // Populated-field census over the fields the rubric can actually reference.
    const fieldNames = ['name', 'total_experience_years', 'work_experience', 'education', 'skills'];
    const isPopulated = (key) => {
        const value = facts[key];
        if (Array.isArray(value)) return value.length > 0;
        if (typeof value === 'number') return Number.isFinite(value);
        return Boolean(value && String(value).trim());
    };
    const populatedFields = fieldNames.filter(isPopulated).length;

    for (const key of CRITICAL_FIELDS) {
        if (!isPopulated(key)) {
            missingCriticalFields.push(`${key.replace(/_/g, ' ')} could not be read from the resume`);
        }
    }

    const roles = asArray(facts.work_experience);

    if (roles.length > 0) {
        const undated = roles.filter((role) => {
            const r = asObject(role);
            return monthIndex(r.start_date) === null || monthIndex(r.end_date) === null;
        });
        if (undated.length === roles.length) {
            // Nothing at all is datable, so no tenure or seniority claim can be
            // checked. That genuinely needs a person.
            note(
                'No employment dates could be parsed — tenure and years of experience cannot be verified.',
                { blocks: true }
            );
        } else if (undated.length > 0) {
            // Some roles are dated. Advisory: the deterministic timeline still
            // produces a real, if partial, total, and most resumes look like this.
            note(`${undated.length} of ${roles.length} roles have unclear dates — partial tenure only.`);
        }

        for (const role of roles) {
            const r = asObject(role);
            const start = monthIndex(r.start_date);
            const end = monthIndex(r.end_date);
            if (start !== null && end !== null && end < start) {
                // The document contradicts itself. Not imprecision — an error.
                note(
                    `Impossible date range for ${r.company || r.role || 'a role'} — end date is before the start date.`,
                    { blocks: true }
                );
            }
        }

        // enrichTimeline makes total_experience_years the dated span and keeps the resume's own "N years" as
        // stated_experience_years, so the claim is what this compares; the total only for facts with no claim field.
        const claimed = Number(facts.stated_experience_years ?? facts.total_experience_years);
        const dated = datedYears(roles);
        // Only one direction blocks: the candidate claiming more than their dates
        // support. A stated total below the dated one is usually rounding down, or a
        // resume that has aged since it was written, and neither is a candidate
        // misrepresenting themselves, so it must not send them to human review.
        if (Number.isFinite(claimed) && dated !== null) {
            const overstatedBy = claimed - dated;
            if (overstatedBy > YOE_TOLERANCE_YEARS) {
                // A stated total the dates do not support is the one quality signal
                // that is also an integrity signal. It blocks.
                note(
                    `Stated experience (${claimed} yrs) is more than the dated history supports (~${dated.toFixed(1)} yrs) — inconsistent, needs checking.`,
                    { blocks: true }
                );
            } else if (-overstatedBy > YOE_TOLERANCE_YEARS * 2) {
                // Advisory, not integrity: a min_years floor reads the dated span, and the note
                // says so. Twice the tolerance, because rounding down and an aged resume both
                // push this way and each can be worth more than a year.
                note(
                    `Stated experience (${claimed} yrs) is well under the dated history (~${dated.toFixed(1)} yrs) — the dated figure is what any minimum for this role is checked against.`
                );
            }
        }
    }

    // Deterministic timeline math that could not be computed (undated roles, end
    // before start, conflicting ranges) is recorded by the parser as
    // timeline_ambiguities. Surface those here so an unresolvable tenure/gap reaches
    // a human — the same review path as every other ambiguity — instead of the scorer
    // silently guessing. Purely INFORMATIONAL notes (e.g. "year-granular": a metric
    // was computable but only to year precision) are excluded: they are not a defect
    // and forcing review on every year-only education would flood the review queue,
    // which is exactly the "a queue containing everything gets reviewed by nobody"
    // failure the pipeline guards against.
    for (const entry of asArray(facts.timeline_ambiguities)) {
        const detail = entry && String(entry).trim();
        // Advisory by default. These are notes about precision the deterministic
        // timeline could not reach; the metrics it DID compute are still sound, and
        // a rubric threshold is judged against those. A note that no metric could be
        // computed at all is already covered by the undated-roles branch above.
        if (detail && !/year-granular/i.test(detail)) note(detail);
    }

    // Score blends field coverage with text volume. Advisory only — never a gate.
    const score = Math.min(100, populatedFields * 14 + Math.min(30, Math.floor(wordCount / 20)));

    // Scoreable means "a model can form a defensible view from this". Missing fields do
    // not block — a fresh graduate with no work history is a real candidate, not an error.
    const scoreable = textExtractable && !garbled;

    return {
        score,
        wordCount,
        textExtractable,
        documentTooThin,
        scoreable,
        populatedFields,
        missingCriticalFields,
        // Everything worth telling a recruiter.
        ambiguities,
        // The subset that must reach a human before the verdict is trusted.
        blocking,
    };
};

// MIN_WORDS_UNREADABLE is exported for ingestion (services/ingestion/extract.js):
// the point at which a document is refused rather than scored thin must be one
// number. A larger copy there would make the thin-but-readable branch above
// unreachable on every real upload.
module.exports = { assessResumeQuality, MIN_WORDS_EXTRACTABLE, MIN_WORDS_UNREADABLE };
