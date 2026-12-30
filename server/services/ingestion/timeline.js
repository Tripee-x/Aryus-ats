/**
 * Deterministic timeline metrics.
 *
 * Every number here is computed in code from the parsed date ranges — never by a
 * model. Date arithmetic is mechanical; paying an LLM to do it (and trusting it to
 * get 12 months = 1 year right) is both wasteful and error-prone, so it lives here.
 *
 * Emits, on top of the parsed facts:
 *   work_experience[].duration_months   — per-role span in whole months
 *   total_experience_years              — overlap-MERGED sum (concurrent roles are
 *                                         not double-counted), one decimal; the
 *                                         stated figure only when no role is dated
 *   total_experience_source             — 'role_dates' | 'stated' ('model' when a
 *                                         model supplied it undated)
 *   stated_experience_years             — the resume's own "N years" figure, kept
 *                                         as a claim, never scored
 *   internship_months                   — months of the total that ONLY internships
 *                                         account for; the total counts them, this
 *                                         labels them. Absent when zero.
 *   career_gaps_months                 — [{after_role, before_role, gap_months}]
 *   education_gap_months                — [{after, before, gap_months}] within study
 *   education_to_career_gap_months      — signed months from last study to first job
 *   timeline_ambiguities                — human-review notes for unparseable dates
 *
 * INVARIANTS:
 *   - A missing/unparseable date yields null for the affected metric and one
 *     `timeline_ambiguities` entry. It NEVER throws and NEVER guesses.
 *   - Nothing here rejects a candidate. Gaps are signals for the rubric and flags
 *     for a human; career and study breaks are lawful and common.
 *   - `now` is injectable so "present" is deterministic under test.
 *   - enrichTimeline is idempotent: running it twice yields the same result, so it
 *     is safe to call from both the parser and the facts adapter boundary.
 */

'use strict';

// Employment gaps longer than this many months are worth surfacing. Two months
// covers ordinary notice-period / job-search overlap without flagging it.
const CAREER_GAP_MIN_MONTHS = 2;
// Education gaps use a wider floor: a term boundary or a summer is not a gap.
const EDU_GAP_MIN_MONTHS = 4;
// A year-only education date ("B.Tech, 2022") is treated as a mid-year (June)
// graduation. Documented convention, so the ±6mo granularity is explicit rather
// than hidden. Any metric that leans on it records that in timeline_ambiguities.
const EDU_YEAR_MONTH = 6;
// A resume's own "N years of experience" more than this far from its role dates is
// named to the recruiter. One year or less is rounding and resume age (written last
// year while the candidate stayed in the same job), not a discrepancy.
const STATED_DISCREPANCY_YEARS = 1;

/** The note shown when the resume's own figure and its role dates disagree. */
const statedVersusDatesNote = (stated, computed) => `Resume states ${stated} years of experience; `
    + `role dates add up to ${computed.toFixed(1)}. The role dates are what is scored.`;
const STATED_NOTE_PATTERN = /^Resume states [\d.]+ years of experience; role dates add up to [\d.]+\. The role dates are what is scored\.$/;

/** Absolute month index (year*12 + month0) for a YYYY-MM token, or null. */
const ymIndex = (ym, now) => {
    if (ym === 'present') {
        const d = now || new Date();
        return d.getFullYear() * 12 + d.getMonth();
    }
    const m = String(ym || '').match(/^(\d{4})-(\d{1,2})$/);
    if (!m) return null;
    const month = Number(m[2]);
    if (month < 1 || month > 12) return null;
    return Number(m[1]) * 12 + (month - 1);
};

/** A bare year -> a YYYY-MM token under the graduation convention. */
const yearToYm = (year) => {
    const y = Number(year);
    if (!Number.isInteger(y) || y < 1900 || y > 2200) return null;
    return `${y}-${String(EDU_YEAR_MONTH).padStart(2, '0')}`;
};

/** Whole months from start to end (end exclusive-inclusive as index diff), or null. */
const monthsBetween = (startYm, endYm, now) => {
    const a = ymIndex(startYm, now);
    const b = ymIndex(endYm, now);
    if (a === null || b === null) return null;
    return b - a;
};

// An internship: the parser's type, or the word in the title (a title alone is enough when the
// header line carried no type word). "Internal" and "international" never match: a whole word.
const isInternship = (role) => {
    const r = (role && typeof role === 'object') ? role : {};
    return String(r.type || '').toLowerCase().startsWith('intern') || /\bintern(?:ship)?\b/i.test(String(r.role || ''));
};

const roleLabel = (role, index) => {
    const r = (role && typeof role === 'object') ? role : {};
    const title = [r.role, r.company].filter((x) => x && String(x).trim()).join(' @ ');
    return title || `role #${index + 1}`;
};

/** Sum of merged intervals (overlaps counted once), in months. */
const mergedSpanMonths = (intervals) => {
    const sorted = intervals
        .filter((iv) => iv && Number.isFinite(iv.start) && Number.isFinite(iv.end) && iv.end > iv.start)
        .sort((a, b) => a.start - b.start);
    let total = 0;
    let curStart = null;
    let curEnd = null;
    for (const iv of sorted) {
        if (curStart === null) {
            curStart = iv.start;
            curEnd = iv.end;
            continue;
        }
        if (iv.start <= curEnd) {
            curEnd = Math.max(curEnd, iv.end);
        } else if (iv.start === curEnd + 1) {
            // A role's end month is a month it was still held, so "Feb 2018" followed by
            // "Mar 2018" is unbroken employment. The index arithmetic reads the end month
            // as exclusive, which on its own would leave that seam month out of the total:
            // 10.0 years for a resume whose dates run 10.2 unbroken.
            // Exactly one month is bridged, the same margin career gaps already
            // forgive (CAREER_GAP_MIN_MONTHS); two or more is a gap and stays out.
            // The run keeps its start, so the seam month lands inside it.
            curEnd = Math.max(curEnd, iv.end);
        } else {
            total += curEnd - curStart;
            curStart = iv.start;
            curEnd = iv.end;
        }
    }
    if (curStart !== null) total += curEnd - curStart;
    return total;
};

const asArray = (v) => (Array.isArray(v) ? v : []);

/** True when a role date token plausibly states a month: a real YYYY-MM other than the -01 a bare year is filled with. */
const hasStatedMonth = (ym) => {
    const m = String(ym || '').match(/^(\d{4})-(\d{1,2})$/);
    return Boolean(m) && Number(m[2]) !== 1;
};

/**
 * Enrich a parsed facts object with deterministic timeline metrics.
 * Returns a NEW object; does not mutate the input.
 */
const enrichTimeline = (facts, { now } = {}) => {
    const input = (facts && typeof facts === 'object' && !Array.isArray(facts)) ? facts : {};
    const out = { ...input };
    const ambiguities = [];

    // ── Per-role duration + intervals for the merged total ──────────────────
    const roles = asArray(input.work_experience);
    const intervals = [];
    // Sum of each role's span taken independently and UNCLAMPED: the naive sum a
    // stored row may carry as its total, future end dates and all. Kept apart from
    // `intervals` (which IS clamped) so the "is this figure just arithmetic?" check
    // below still recognises a total built from a since-clamped future date —
    // comparing it against the clamped intervals instead would never match, and
    // the stale pre-clamp figure would survive untouched.
    let rawNaiveMonths = 0;
    if (roles.length > 0) {
        out.work_experience = roles.map((role, index) => {
            const r = (role && typeof role === 'object') ? { ...role } : {};
            const hasStart = r.start_date !== undefined && r.start_date !== null;
            const hasEnd = r.end_date !== undefined && r.end_date !== null;

            if (!hasStart || !hasEnd) {
                r.duration_months = null;
                ambiguities.push(`Undated role (${roleLabel(r, index)}): cannot compute its duration.`);
                return r;
            }
            const span = monthsBetween(r.start_date, r.end_date, now);
            if (span === null) {
                r.duration_months = null;
                ambiguities.push(`Unparseable dates on role (${roleLabel(r, index)}): "${r.start_date}".."${r.end_date}".`);
                return r;
            }
            if (span < 0) {
                r.duration_months = null;
                ambiguities.push(`Role (${roleLabel(r, index)}) ends before it starts: "${r.start_date}".."${r.end_date}".`);
                return r;
            }
            // A stated end date that hasn't happened yet as of `now` (a typo, or an
            // optimistic resume) must not silently extend tenure: an end date more than a
            // year ahead would count months that were never worked and could clear a
            // min_years gate. `now` is injectable so this is deterministic under test,
            // same as "present". Clamped to `now`, not nulled like the reversed-date
            // guard above: unlike a reversed range, the correct duration here is
            // knowable (the candidate has worked exactly up to now), so there is a
            // real number to give a min_years gate rather than discarding the role.
            const s = ymIndex(r.start_date, now);
            const nowIndex = ymIndex('present', now);
            const statedEnd = ymIndex(r.end_date, now);
            if (r.end_date !== 'present' && s !== null && statedEnd !== null && statedEnd > nowIndex) {
                r.duration_months = nowIndex - s;
                ambiguities.push(
                    `Role (${roleLabel(r, index)}) has a stated end date in the future ("${r.end_date}"); `
                    + `tenure is clamped to now rather than counting ${statedEnd - nowIndex} month(s) not yet worked.`
                );
                intervals.push({ start: s, end: nowIndex, intern: isInternship(r) });
                rawNaiveMonths += span;
                return r;
            }
            r.duration_months = span;
            const e = ymIndex(r.end_date, now);
            if (s !== null && e !== null) intervals.push({ start: s, end: e, intern: isInternship(r) });
            rawNaiveMonths += span;
            return r;
        });
    }

    // ── total_experience_years — from the role dates whenever there are any ──
    //
    // The resume's own "N years of experience" sentence is a claim. Used as the
    // total it would also be a gaming hole: "8 years of experience" over three dated
    // years would clear a 7-year hard requirement.
    //
    // The rule:
    //   - Any role with usable dates -> the total is the overlap-merged, future-
    //     clamped span of the dated roles, source 'role_dates'. A stated figure is
    //     kept as stated_experience_years, and named in timeline_ambiguities when it
    //     is more than a year away from the dates, so the recruiter sees the claim
    //     beside the number that was scored.
    //   - No usable dates -> the stated figure is the total, source 'stated', so the
    //     rule detail can say "as stated in the resume (no role dates)".
    //
    // Where a stated figure comes from:
    //   - stated_experience_years, set by resumeParser from the candidate's sentence.
    //   - A bare total_experience_years with NO total_experience_source: an older
    //     stored row (screeningRunner re-enriches stored facts), or another parser's
    //     camelCase output. Such a row holds one of exactly two things: the stated
    //     sentence, or a naive per-role sum. A figure matching that naive sum (or the
    //     merged span) is arithmetic and is dropped; anything else was the candidate's
    //     sentence and is kept as the claim. Without this, every such row would
    //     silently lose the claim, and with it the overstatement check in
    //     integrityScanner / resumeQuality.
    //   - total_experience_source 'model': a model may have done its own arithmetic,
    //     so the figure is never relabelled as the resume's claim. It stands only
    //     when there are no dates.
    const STATED_MATCHES_NAIVE_SUM_TOLERANCE_YEARS = 0.15;
    const finiteOrNull = (v) => ((v === undefined || v === null || v === '' || !Number.isFinite(Number(v)))
        ? null : Number(v));

    const mergedMonths = intervals.length > 0 ? mergedSpanMonths(intervals) : 0;
    const hasDatedSpan = mergedMonths > 0;
    const computed = hasDatedSpan ? Math.round((mergedMonths / 12) * 10) / 10 : null;

    const inputTotal = finiteOrNull(input.total_experience_years);
    const inputSource = input.total_experience_source;
    let stated = finiteOrNull(input.stated_experience_years);

    if (stated === null && inputTotal !== null && !inputSource) {
        // The naive-sum signature: every role's span added independently, unmerged
        // and unclamped. It can turn three concurrent jobs' 2.6-year union into 7.7.
        // That is arithmetic, not a claim, so it is never kept as one.
        const matchesNaiveSum = intervals.length > 0
            && Math.abs(inputTotal - rawNaiveMonths / 12) <= STATED_MATCHES_NAIVE_SUM_TOLERANCE_YEARS;
        const matchesMerged = computed !== null
            && Math.abs(inputTotal - computed) <= STATED_MATCHES_NAIVE_SUM_TOLERANCE_YEARS;
        if (matchesNaiveSum && hasDatedSpan && mergedMonths < rawNaiveMonths) {
            ambiguities.push(
                `Stated total experience (${inputTotal} yrs) matches the sum of these roles' durations counted `
                + `independently, which either double-counts their overlap or includes a future end date `
                + `already clamped above — these roles span only ${computed} yrs once merged. Using the `
                + `merged figure.`
            );
        } else if (!matchesNaiveSum && !matchesMerged) {
            stated = inputTotal;
        }
    }

    if (stated !== null) out.stated_experience_years = stated;
    else delete out.stated_experience_years;

    // The internships stay in the total, and are named: the months the merged total owes
    // ONLY to internship roles, i.e. the total less what the other roles cover on their own.
    const otherIntervals = intervals.filter((iv) => !iv.intern);
    const internshipMonths = hasDatedSpan
        ? Math.max(0, mergedMonths - (otherIntervals.length > 0 ? mergedSpanMonths(otherIntervals) : 0))
        : 0;
    if (internshipMonths > 0) out.internship_months = internshipMonths;
    else delete out.internship_months;

    if (hasDatedSpan) {
        out.total_experience_years = computed;
        out.total_experience_source = 'role_dates';
        // Compared at one decimal, the precision both figures are shown at, so
        // floating-point residue (5.1 - 4.1 = 0.9999…) never decides it.
        if (stated !== null
            && Math.round(Math.abs(stated - computed) * 10) / 10 > STATED_DISCREPANCY_YEARS) {
            ambiguities.push(statedVersusDatesNote(stated, computed));
        }
    } else if (stated !== null) {
        out.total_experience_years = stated;
        out.total_experience_source = 'stated';
    } else if (inputTotal !== null) {
        // A model-supplied (or otherwise provenanced) figure with no dates to check.
        out.total_experience_years = inputTotal;
        out.total_experience_source = inputSource || 'stated';
    } else if (intervals.length > 0) {
        // Dated roles that span nothing (start month = end month): a computed zero.
        out.total_experience_years = 0;
        out.total_experience_source = 'role_dates';
    } else {
        delete out.total_experience_years;
        delete out.total_experience_source;
    }

    // ── Career gaps between consecutive dated roles ─────────────────────────
    const datedRoles = roles
        .map((role, index) => ({ role, index }))
        .filter(({ role }) => role && role.start_date && role.end_date
            && ymIndex(role.start_date, now) !== null && ymIndex(role.end_date, now) !== null)
        .sort((a, b) => ymIndex(a.role.start_date, now) - ymIndex(b.role.start_date, now));

    const careerGaps = [];
    for (let i = 1; i < datedRoles.length; i++) {
        const prev = datedRoles[i - 1];
        const next = datedRoles[i];
        const gap = ymIndex(next.role.start_date, now) - ymIndex(prev.role.end_date, now);
        if (gap > CAREER_GAP_MIN_MONTHS) {
            // month_precise: whether a month the resume actually states backs BOTH ends. The parser fills a bare year
            // as YYYY-01 (resumeParser.js parseDateToken), so a -01 token cannot be told from a stated January and is
            // never taken as a stated month: the recruiter summary prints an "N-month gap" only for month_precise
            // entries. The number stays in this JSON (the rubric reads it), with the reason beside it.
            const precise = hasStatedMonth(prev.role.end_date) && hasStatedMonth(next.role.start_date);
            careerGaps.push({
                after_role: roleLabel(prev.role, prev.index),
                before_role: roleLabel(next.role, next.index),
                gap_months: gap,
                month_precise: precise,
            });
            if (!precise) {
                ambiguities.push(`Career gap between ${roleLabel(prev.role, prev.index)} and ${roleLabel(next.role, next.index)} is year-granular (a date lacks a month; a bare year is read as January).`);
            }
        }
    }
    if (careerGaps.length > 0) out.career_gaps_months = careerGaps;
    else delete out.career_gaps_months;

    // ── Education timeline: intervals from ranges when present, else grad year ─
    const edu = asArray(input.education);
    const eduIntervals = edu
        .map((e, index) => {
            const entry = (e && typeof e === 'object') ? e : {};
            const startYm = entry.start_year !== undefined ? yearToYm(entry.start_year) : null;
            const endYearSource = entry.end_year !== undefined ? entry.end_year : entry.year;
            const endYm = endYearSource !== undefined ? yearToYm(endYearSource) : null;
            const yearOnly = entry.start_year === undefined;
            return {
                index,
                label: entry.degree || entry.institution || `education #${index + 1}`,
                start: startYm !== null ? ymIndex(startYm, now) : (endYm !== null ? ymIndex(endYm, now) : null),
                end: endYm !== null ? ymIndex(endYm, now) : null,
                yearOnly,
            };
        })
        .filter((iv) => iv.end !== null)
        .sort((a, b) => (a.start ?? a.end) - (b.start ?? b.end));

    const eduGaps = [];
    for (let i = 1; i < eduIntervals.length; i++) {
        const prev = eduIntervals[i - 1];
        const next = eduIntervals[i];
        const nextStart = next.start ?? next.end;
        const gap = nextStart - prev.end;
        if (gap > EDU_GAP_MIN_MONTHS) {
            // Education dates carry a year only (start_year / end_year / year), placed mid-year by convention, so the
            // month count is an artefact of that convention and never a stated fact (a degree in 2019 and a bootcamp in
            // 2020 would read as a "12-month gap"). Flagged here; the summary never prints it.
            eduGaps.push({ after: prev.label, before: next.label, gap_months: gap, month_precise: false });
            ambiguities.push(`Education gap between ${prev.label} and ${next.label} is year-granular (education dates lack a month; assumed mid-year).`);
        }
    }
    if (eduGaps.length > 0) out.education_gap_months = eduGaps;
    else delete out.education_gap_months;

    // ── Education -> first job gap ───────────────────────────────────────────
    const latestEduEnd = eduIntervals.length > 0
        ? Math.max(...eduIntervals.map((iv) => iv.end))
        : null;
    const firstRoleStart = datedRoles.length > 0
        ? ymIndex(datedRoles[0].role.start_date, now)
        : null;

    if (latestEduEnd !== null && firstRoleStart !== null) {
        out.education_to_career_gap_months = firstRoleStart - latestEduEnd;
        if (eduIntervals.some((iv) => iv.yearOnly)) {
            ambiguities.push('education_to_career_gap_months is year-granular (education dates lack a month; assumed mid-year).');
        }
    } else if (eduIntervals.length > 0 || datedRoles.length > 0) {
        // There is timeline data but the two ends could not be paired (e.g. an
        // education-only or work-only resume). null is meaningful: "tried, unknown".
        out.education_to_career_gap_months = null;
    } else {
        // No timeline data at all — omit the field entirely. Absence, not a null key,
        // preserves the codebase's "a field this cannot find is simply ABSENT" rule.
        delete out.education_to_career_gap_months;
    }

    // Merge with any ambiguities an upstream stage already recorded, de-duplicated
    // so a second enrich pass (idempotency) never doubles a regenerated note.
    //
    // The stated-versus-dates note carries the dated figure, which moves every month
    // a "present" role runs on. A stored row re-enriched later would otherwise keep
    // last month's note beside this month's, so this module's own earlier note is
    // dropped and regenerated rather than merged.
    const priorAmbiguities = asArray(input.timeline_ambiguities)
        .filter((a) => !STATED_NOTE_PATTERN.test(String(a)));
    const allAmbiguities = [...new Set([...priorAmbiguities, ...ambiguities].map(String))];
    if (allAmbiguities.length > 0) out.timeline_ambiguities = allAmbiguities;
    else delete out.timeline_ambiguities;

    return out;
};

module.exports = {
    enrichTimeline,
    monthsBetween,
    mergedSpanMonths,
    ymIndex,
    yearToYm,
    CAREER_GAP_MIN_MONTHS,
    EDU_GAP_MIN_MONTHS,
};
