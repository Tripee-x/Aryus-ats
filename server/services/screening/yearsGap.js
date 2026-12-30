'use strict';

/**
 * The years shortfall: a red flag plus a graded cut.
 *
 * A candidate one or two years short of the requirement is not the same claim about a person as one who is five
 * short, so the years rule is not all or nothing. Its marks scale with the gap:
 *
 *   computed years >= requirement          Met (above the top of a band is Met too)
 *   shortfall <= 1 year                    marks x 0.9    Partly met
 *   shortfall >  1 and <= 2                marks x 0.8    Partly met
 *   shortfall >  2 and <= 3                marks x 0.5    Not met
 *   shortfall >  3 and <= 4                marks x 0.25   Not met
 *   shortfall >  4                         marks x 0      Not met
 *
 * and, beside the cut, (a) a red flag fires with DERIVED evidence (the role dates and the computed figure against the
 * requirement: a flag produced by code, never quoted by a model), and (b) the "Requirement not met" note names the gap
 * in years. It never goes below 0, never collapses the headline score and never changes a status: the cut is the marks
 * of this one rule and the recruiter decides. The years figure is arithmetic on role dates (timeline.js), so the whole
 * ladder is deterministic code and no model is called here.
 *
 * The thresholds and the fractions live in this file's constants block and nowhere else: the predicate, the scorer, the
 * pipeline note, the report and the recruiter card all ask these functions. The scorer reads the CREDIT off the evidence
 * item's `years_gap` rather than recomputing it, so a stored score row can be explained without re-deriving anything.
 *
 * Pure, dependency-free, never throws.
 */

const YEARS_FIELD = 'total_experience_years';

// ── The constants block: the only place the ladder lives ───────────────────────────────────
// Each step covers a shortfall up to and INCLUDING `upToYears` (and above the step before it). `verdict` is the stored
// verdict word the rule then carries, which the whole display layer already reads as Partly met (partial) or Not met (fail).
const YEARS_GAP_LADDER = Object.freeze([
    Object.freeze({ upToYears: 1, credit: 0.9, verdict: 'partial' }),
    Object.freeze({ upToYears: 2, credit: 0.8, verdict: 'partial' }),
    Object.freeze({ upToYears: 3, credit: 0.5, verdict: 'fail' }),
    Object.freeze({ upToYears: 4, credit: 0.25, verdict: 'fail' }),
]);
// Beyond the last step: nothing is earned, and it still reads Not met.
const YEARS_GAP_BEYOND = Object.freeze({ credit: 0, verdict: 'fail' });

const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const asArray = (v) => (Array.isArray(v) ? v : []);

const finiteOrNull = (v) => {
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};

// Three decimals: kills floating-point residue (7 - 5.9 is 1.1000000000000005, and must sit on the 1.1 side of the 1.0
// boundary, not decide it by luck) without inventing precision the one-decimal timeline figure never had.
const cleanYears = (n) => Math.round(n * 1000) / 1000;

/** "3.2", "4", never "4.0". */
const fmt = (n) => {
    const x = Math.round(Number(n) * 10) / 10;
    return Number.isInteger(x) ? String(x) : x.toFixed(1);
};
const yearsWord = (n) => `${fmt(n)} ${Math.round(Number(n) * 10) / 10 === 1 ? 'year' : 'years'}`;

/**
 * The gap between what a candidate has and what the role requires, and what it costs.
 *
 * @returns {null | {observed:number, required:number, shortfall:number, credit:number, verdict:'partial'|'fail'}}
 *   null when there is no shortfall (met or exceeded) or a figure is unusable. Plain data, so it is stored on the evidence
 *   item and the per_rule row as it stands.
 */
const yearsGapOf = ({ observed, required } = {}) => {
    const have = finiteOrNull(observed);
    const need = finiteOrNull(required);
    if (have === null || need === null || need <= 0) return null;
    const shortfall = cleanYears(need - have);
    if (shortfall <= 0) return null;
    const step = YEARS_GAP_LADDER.find((s) => shortfall <= s.upToYears) || YEARS_GAP_BEYOND;
    return { observed: have, required: need, shortfall, credit: step.credit, verdict: step.verdict };
};

/** Is this a years shortfall the graded rule found? Reads the stored `years_gap` of an item, a match or a per_rule row. */
const hasYearsShortfall = (thing) => {
    const g = asObject(asObject(thing).years_gap);
    const shortfall = finiteOrNull(g.shortfall);
    return shortfall !== null && shortfall > 0;
};

/** The credit fraction a years shortfall carries, or null when the row has none (the ordinary verdict credit applies). */
const yearsCreditOf = (thing) => {
    if (!hasYearsShortfall(thing)) return null;
    const credit = finiteOrNull(asObject(asObject(thing).years_gap).credit);
    return credit !== null && credit >= 0 && credit <= 1 ? credit : null;
};

/** "3.2 years computed, 4 required: 0.8 years short". */
const gapClause = (gap) => {
    const g = asObject(gap);
    if (!hasYearsShortfall({ years_gap: g })) return '';
    // A shortfall that rounds to 0.0 (only a hand-built, unrounded figure can do it) is still short: 0.1 at least.
    const short = Math.max(0.1, Math.round(g.shortfall * 10) / 10);
    return `${yearsWord(g.observed)} computed, ${fmt(g.required)} required: ${yearsWord(short)} short`;
};

/** What the cut is, in plain words: "This scores 80% of this requirement's marks." */
const cutSentence = (gap) => {
    if (!hasYearsShortfall({ years_gap: gap })) return '';
    const credit = finiteOrNull(asObject(gap).credit);
    if (credit === null) return '';
    return credit <= 0
        ? 'This scores none of this requirement\'s marks; the rest of the score is unchanged.'
        : `This scores ${Math.round(credit * 100)}% of this requirement's marks; the rest of the score is unchanged.`;
};

/**
 * Is this predicate a years FLOOR on the computed total, and what is the floor? null otherwise.
 * A band is just its floor (knockouts.ensureOneYearsRule): below the minimum is a gap, above the top is Met, and a band
 * with only a maximum is not a floor at all (it screens on age and is never a requirement).
 */
const yearsFloorOfPredicate = (predicate) => {
    const p = asObject(predicate);
    if (String(p.field || YEARS_FIELD) !== YEARS_FIELD) return null;
    if (p.type === 'min_years') return finiteOrNull(p.value ?? p.n ?? p.min);
    if (p.type === 'range') return finiteOrNull(p.min);
    return null;
};

/** The gap a FAILED years predicate outcome carries, or null. `outcome.observed` is the computed total the predicate read. */
const yearsGapForOutcome = (predicate, outcome) => {
    const o = asObject(outcome);
    if (o.verdict !== 'fail') return null;
    const floor = yearsFloorOfPredicate(predicate);
    if (floor === null) return null;
    return yearsGapOf({ observed: o.observed, required: floor });
};

/**
 * The outcome a years rule reports: a fail with a gap is graded (its verdict becomes Partly met or Not met by the ladder,
 * the gap and its credit ride along as `years_gap`, and the detail says the gap in years). Anything else comes back as it
 * was, the same object.
 *
 * The predicate itself stays binary and unchanged (it answers "is the requirement met"); this is the consequence.
 */
const gradedOutcome = (predicate, outcome) => {
    const gap = yearsGapForOutcome(predicate, outcome);
    if (!gap) return outcome;
    const detail = `${String(outcome.detail || '').replace(/\s+$/, '')} ${gapClause(gap)}. ${cutSentence(gap)}`.trim();
    return { ...outcome, verdict: gap.verdict, detail, years_gap: gap };
};

// ── The derived red flag ────────────────────────────────────────────────────────────────────

const monthsLabel = (n) => `${n} month${n === 1 ? '' : 's'}`;

/**
 * The role dates the computed figure came from, in one line: "Backend Engineer @ Acme 2021-06 to present (30 months);
 * Developer @ Beta 2019-01 to 2021-05 (28 months); 3.2 years in total (overlaps counted once)." An undated role has no dates
 * to derive from and is left out. When no role is dated at all the figure is the resume's own statement, and it says so.
 */
const roleDatesText = (facts) => {
    const f = asObject(facts);
    const total = finiteOrNull(f.total_experience_years);
    if (total === null) return '';
    const dated = asArray(f.work_experience)
        .map(asObject)
        .filter((r) => r.start_date && r.end_date);
    if (dated.length === 0) {
        return `No role dates on the resume; ${fmt(total)} years is the figure the resume states.`;
    }
    const parts = dated.map((r) => {
        const title = [r.role, r.company].filter((x) => x && String(x).trim()).join(' @ ') || 'A role';
        const months = finiteOrNull(r.duration_months);
        return `${title} ${r.start_date} to ${r.end_date}${months !== null ? ` (${monthsLabel(months)})` : ''}`;
    });
    return `${parts.join('; ')}; ${fmt(total)} years in total (overlaps counted once).`;
};

// The resume's own "N years" sentence is shown beside the computed figure only when it is far from it, as a labelled claim
// (the same one-year tolerance as timeline.STATED_DISCREPANCY_YEARS), never as the figure.
const STATED_CLAIM_TOLERANCE_YEARS = 1;

/**
 * The red flag a years shortfall raises. It is produced by code with DERIVED evidence: the arithmetic on the role dates
 * against the requirement, not a model quote. It carries NO score penalty: the graded cut on the years rule is its whole
 * cost, and a penalty on top would charge one shortfall twice. `derived: true` and `verification_level: 'computed'` say
 * where it came from.
 *
 * @returns {object|null} null when there is no shortfall.
 */
const derivedYearsRedFlag = ({ rule, gap, facts } = {}) => {
    if (!hasYearsShortfall({ years_gap: gap })) return null;
    const dates = roleDatesText(facts);
    const stated = finiteOrNull(asObject(facts).stated_experience_years);
    const computed = finiteOrNull(asObject(facts).total_experience_years);
    const claim = stated !== null && computed !== null
        && Math.round(Math.abs(stated - computed) * 10) / 10 > STATED_CLAIM_TOLERANCE_YEARS
        ? ` The resume states ${fmt(stated)} years; that is its own claim and is not what is counted.`
        : '';
    const clause = gapClause(gap);
    return {
        rule_id: asObject(rule).rule_id || null,
        note: `Experience is short of the requirement: ${clause}.`,
        evidence_quote: `${dates ? `${dates} ` : ''}${clause}.${claim}`.trim(),
        verification_level: 'computed',
        derived: true,
        score_penalty: 0,
    };
};

/** One derived flag per years shortfall, read off the evidence items the pipeline already holds. */
const derivedYearsRedFlagsFor = ({ evidenceItems, rulesById, facts } = {}) => {
    const flags = [];
    const seen = new Set();
    for (const item of asArray(evidenceItems)) {
        const it = asObject(item);
        const id = String(it.rule_id || '').trim();
        if (!id || !hasYearsShortfall(it)) continue;
        // One flag per shortfall, not per rule: a rubric frozen before years rules were merged into one carries a scored band AND
        // the job-field gate, and the same 3.2 years against the same 4 is one risk, said once. (Keyed on the figures, so two
        // different requirements, which are two different claims, keep a flag each.)
        const signature = `${it.years_gap.observed}|${it.years_gap.required}`;
        if (seen.has(signature)) continue;
        seen.add(signature);
        const rule = rulesById && typeof rulesById.get === 'function' ? rulesById.get(id) : null;
        const flag = derivedYearsRedFlag({ rule: rule || { rule_id: id }, gap: it.years_gap, facts });
        if (flag) flags.push(flag);
    }
    return flags;
};

module.exports = {
    YEARS_GAP_LADDER,
    YEARS_GAP_BEYOND,
    yearsGapOf,
    hasYearsShortfall,
    yearsCreditOf,
    gapClause,
    cutSentence,
    yearsFloorOfPredicate,
    yearsGapForOutcome,
    gradedOutcome,
    roleDatesText,
    derivedYearsRedFlag,
    derivedYearsRedFlagsFor,
};
