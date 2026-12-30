/**
 * Years shortfall = a red flag plus a GRADED cut.
 *
 * The marks scale with the size of the gap (<= 1 year x0.9, <= 2 x0.8, <= 3 x0.5, <= 4 x0.25, beyond 0), the state reads
 * Partly met up to 2 years short and Not met beyond, a red flag fires with DERIVED evidence (role dates and the computed
 * figure against the requirement), and nothing else moves: no headline collapse, no status change.
 *
 * yearsGap.js is the ONLY place the thresholds and fractions live. These tests hold the boundaries. No model call.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const gap = require('./yearsGap');

const at = (shortBy, required = 10) => gap.yearsGapOf({ observed: required - shortBy, required });

// ── The ladder, at every boundary ───────────────────────────────────────────────────────────

test('the ladder: 0.5, 1, 1.5, 2, 3, 4 and 5 years short land on the specified fractions', () => {
    const expected = [
        [0.5, 0.9, 'partial'],
        [1, 0.9, 'partial'],
        [1.5, 0.8, 'partial'],
        [2, 0.8, 'partial'],
        [3, 0.5, 'fail'],
        [4, 0.25, 'fail'],
        [5, 0, 'fail'],
    ];
    for (const [shortBy, credit, verdict] of expected) {
        const g = at(shortBy);
        assert.equal(g.credit, credit, `${shortBy} years short -> x${credit}`);
        assert.equal(g.verdict, verdict, `${shortBy} years short -> ${verdict}`);
        assert.equal(g.shortfall, shortBy);
    }
});

test('the ladder: just over a boundary steps down, exactly on it does not', () => {
    assert.equal(at(1.1).credit, 0.8);
    assert.equal(at(2.1).credit, 0.5);
    assert.equal(at(2.1).verdict, 'fail', 'more than 2 years short reads Not met');
    assert.equal(at(3.1).credit, 0.25);
    assert.equal(at(4.1).credit, 0);
    assert.equal(at(0.1).credit, 0.9);
});

test('floating-point residue never decides a band: 7 - 5.9 is exactly 1.1 years short, 5 - 4 exactly 1', () => {
    assert.equal(gap.yearsGapOf({ observed: 5.9, required: 7 }).shortfall, 1.1);
    assert.equal(gap.yearsGapOf({ observed: 5.9, required: 7 }).credit, 0.8);
    assert.equal(gap.yearsGapOf({ observed: 4, required: 5 }).credit, 0.9);
    assert.equal(gap.yearsGapOf({ observed: 2.1, required: 5.1 }).credit, 0.5, 'a 3.0 gap built from 5.1 - 2.1 stays on the 3 boundary');
});

test('never below 0 and never above the cut: the credit is always within [0, 0.9] for a shortfall', () => {
    for (const shortBy of [0.1, 0.5, 1, 2, 3, 4, 4.5, 8, 40]) {
        const g = at(shortBy, 50);
        assert.ok(g.credit >= 0 && g.credit <= 0.9, `${shortBy}: ${g.credit}`);
    }
});

test('meeting or exceeding the requirement is not a gap (it is Met); an unusable figure is not a gap either', () => {
    assert.equal(gap.yearsGapOf({ observed: 7, required: 7 }), null);
    assert.equal(gap.yearsGapOf({ observed: 12, required: 7 }), null);
    assert.equal(gap.yearsGapOf({ observed: null, required: 7 }), null);
    assert.equal(gap.yearsGapOf({ observed: 'x', required: 7 }), null);
    assert.equal(gap.yearsGapOf({ observed: 3, required: NaN }), null);
    assert.equal(gap.yearsGapOf({ observed: 3, required: 0 }), null, 'a floor of zero asks for nothing');
    assert.equal(gap.yearsGapOf({}), null);
});

test('the constants block is the one place the fractions live, and is frozen', () => {
    assert.deepEqual(gap.YEARS_GAP_LADDER.map((s) => [s.upToYears, s.credit, s.verdict]), [
        [1, 0.9, 'partial'], [2, 0.8, 'partial'], [3, 0.5, 'fail'], [4, 0.25, 'fail'],
    ]);
    assert.deepEqual({ ...gap.YEARS_GAP_BEYOND }, { credit: 0, verdict: 'fail' });
    assert.ok(Object.isFrozen(gap.YEARS_GAP_LADDER));
    assert.ok(Object.isFrozen(gap.YEARS_GAP_LADDER[0]));
    assert.throws(() => { 'use strict'; gap.YEARS_GAP_LADDER[0].credit = 1; });
});

// ── The words ───────────────────────────────────────────────────────────────────────────────

test('the note names the gap in years: "3.2 years computed, 4 required: 0.8 years short"', () => {
    assert.equal(gap.gapClause(gap.yearsGapOf({ observed: 3.2, required: 4 })), '3.2 years computed, 4 required: 0.8 years short');
    assert.equal(gap.gapClause(gap.yearsGapOf({ observed: 5.2, required: 7 })), '5.2 years computed, 7 required: 1.8 years short');
    assert.equal(gap.gapClause(gap.yearsGapOf({ observed: 3, required: 4 })), '3 years computed, 4 required: 1 year short');
    assert.equal(gap.gapClause(gap.yearsGapOf({ observed: 1, required: 5 })), '1 year computed, 5 required: 4 years short');
    assert.equal(gap.gapClause(null), '');
});

test('the cut is said in plain words, next to the gap', () => {
    assert.match(gap.cutSentence(gap.yearsGapOf({ observed: 3.2, required: 4 })), /90% of this requirement's marks/);
    assert.match(gap.cutSentence(gap.yearsGapOf({ observed: 6, required: 10 })), /25% of this requirement's marks/);
    assert.match(gap.cutSentence(gap.yearsGapOf({ observed: 1, required: 10 })), /none of this requirement's marks/);
    assert.equal(gap.cutSentence(null), '');
});

// ── Recognising a shortfall on the objects the pipeline passes around ────────────────────────

test('hasYearsShortfall reads the stored years_gap on an item, a match or a per_rule row, and nothing else', () => {
    const g = gap.yearsGapOf({ observed: 3.2, required: 4 });
    assert.equal(gap.hasYearsShortfall({ rule_id: 'R1', verdict: 'partial', years_gap: g }), true);
    assert.equal(gap.hasYearsShortfall({ years_gap: { ...g, verdict: 'fail', credit: 0 } }), true);
    assert.equal(gap.hasYearsShortfall({ verdict: 'fail' }), false, 'a plain fail is not a years shortfall');
    assert.equal(gap.hasYearsShortfall({ years_gap: { shortfall: 0 } }), false);
    assert.equal(gap.hasYearsShortfall({ years_gap: 'x' }), false);
    assert.equal(gap.hasYearsShortfall(null), false);
    assert.equal(gap.hasYearsShortfall(undefined), false);
});

test('yearsCreditOf: the credit an item carries, or null so the ordinary verdict credit applies', () => {
    assert.equal(gap.yearsCreditOf({ years_gap: gap.yearsGapOf({ observed: 3, required: 4 }) }), 0.9);
    assert.equal(gap.yearsCreditOf({ years_gap: gap.yearsGapOf({ observed: 1, required: 9 }) }), 0);
    assert.equal(gap.yearsCreditOf({ verdict: 'fail' }), null);
    assert.equal(gap.yearsCreditOf({ years_gap: { credit: 'x', shortfall: 1 } }), null);
    assert.equal(gap.yearsCreditOf({ years_gap: { credit: 2, shortfall: 1 } }), null, 'a stored credit above 1 is nonsense and is ignored');
    assert.equal(gap.yearsCreditOf({ years_gap: { credit: -1, shortfall: 1 } }), null);
});

// ── From a predicate outcome ────────────────────────────────────────────────────────────────

const MIN7 = { type: 'min_years', field: 'total_experience_years', value: 7 };

test('yearsGapForOutcome: a failed min_years on the years field carries the gap; a pass, a needs_review, another field do not', () => {
    const fail = { verdict: 'fail', detail: 'x', observed: 5.2 };
    const g = gap.yearsGapForOutcome(MIN7, fail);
    assert.deepEqual({ shortfall: g.shortfall, credit: g.credit, verdict: g.verdict, observed: g.observed, required: g.required },
        { shortfall: 1.8, credit: 0.8, verdict: 'partial', observed: 5.2, required: 7 });
    assert.equal(gap.yearsGapForOutcome(MIN7, { verdict: 'pass', observed: 9 }), null);
    assert.equal(gap.yearsGapForOutcome(MIN7, { verdict: 'needs_review', observed: null }), null);
    assert.equal(gap.yearsGapForOutcome({ ...MIN7, field: 'education_to_career_gap_months' }, fail), null);
    assert.equal(gap.yearsGapForOutcome({ type: 'recency', evidence: 'x', within_months: 3 }, fail), null);
    assert.equal(gap.yearsGapForOutcome(null, fail), null);
});

test('yearsGapForOutcome: a band is its floor. Below the minimum is a gap; above the top is Met; a max-only band is not a floor', () => {
    const band = { type: 'range', field: 'total_experience_years', min: 7, max: 10 };
    assert.equal(gap.yearsGapForOutcome(band, { verdict: 'fail', observed: 6 }).shortfall, 1);
    assert.equal(gap.yearsGapForOutcome(band, { verdict: 'pass', observed: 12 }), null);
    assert.equal(gap.yearsGapForOutcome({ type: 'range', field: 'total_experience_years', max: 3 }, { verdict: 'fail', observed: 5 }), null);
});

test('gradedOutcome: a fail with a gap becomes the graded verdict, keeps the numbers, and says the gap in the detail', () => {
    const out = gap.gradedOutcome(MIN7, { verdict: 'fail', detail: 'total time worked across every role = 5.2 from role dates, below the required 7.', observed: 5.2 });
    assert.equal(out.verdict, 'partial');
    assert.equal(out.observed, 5.2);
    assert.equal(out.years_gap.credit, 0.8);
    assert.match(out.detail, /^total time worked across every role = 5\.2 from role dates, below the required 7\./);
    assert.match(out.detail, /5\.2 years computed, 7 required: 1\.8 years short/);
    assert.match(out.detail, /80% of this requirement's marks/);

    const wide = gap.gradedOutcome(MIN7, { verdict: 'fail', detail: 'd.', observed: 2 });
    assert.equal(wide.verdict, 'fail', 'more than 2 years short reads Not met');
    assert.equal(wide.years_gap.credit, 0, '5 years short earns nothing');
});

test('gradedOutcome leaves everything else untouched, by identity', () => {
    const pass = { verdict: 'pass', detail: 'ok', observed: 9 };
    assert.equal(gap.gradedOutcome(MIN7, pass), pass);
    const review = { verdict: 'needs_review', detail: 'x', observed: null };
    assert.equal(gap.gradedOutcome(MIN7, review), review);
    const other = { verdict: 'fail', detail: 'x', observed: 1 };
    assert.equal(gap.gradedOutcome({ type: 'recency', evidence: 'k', within_months: 3 }, other), other);
});

// ── The derived red flag ────────────────────────────────────────────────────────────────────

const FACTS = {
    total_experience_years: 3.2,
    total_experience_source: 'role_dates',
    work_experience: [
        { role: 'Backend Engineer', company: 'Acme', start_date: '2021-06', end_date: 'present', duration_months: 30 },
        { role: 'Developer', company: 'Beta Labs', start_date: '2019-01', end_date: '2021-05', duration_months: 28 },
        { role: 'Freelancer', company: '', start_date: null, end_date: null, duration_months: null },
    ],
};
const G = gap.yearsGapOf({ observed: 3.2, required: 4 });
const RULE = { rule_id: 'R-YEARS', label: '4+ years of experience', predicate: { type: 'min_years', field: 'total_experience_years', value: 4 } };

test('roleDatesText lists each dated role with its dates and the merged total, and skips an undated one', () => {
    const text = gap.roleDatesText(FACTS);
    assert.match(text, /Backend Engineer @ Acme 2021-06 to present \(30 months\)/);
    assert.match(text, /Developer @ Beta Labs 2019-01 to 2021-05 \(28 months\)/);
    assert.doesNotMatch(text, /Freelancer/, 'an undated role has no dates to derive from');
    assert.match(text, /3\.2 years in total \(overlaps counted once\)/);
});

test('roleDatesText says so when the figure is the resume\'s own statement and no role is dated', () => {
    const text = gap.roleDatesText({ total_experience_years: 3, total_experience_source: 'stated', work_experience: [] });
    assert.match(text, /No role dates on the resume; 3 years is the figure the resume states/);
    assert.equal(gap.roleDatesText(null), '');
});

test('derivedYearsRedFlag: fires with the derived evidence, carries no penalty, and is marked derived', () => {
    const flag = gap.derivedYearsRedFlag({ rule: RULE, gap: G, facts: FACTS });
    assert.equal(flag.rule_id, 'R-YEARS');
    assert.equal(flag.derived, true);
    assert.equal(flag.verification_level, 'computed');
    assert.equal(flag.score_penalty, 0, 'the graded cut is the whole cost: a penalty would charge the same shortfall twice');
    assert.match(flag.note, /Experience is short of the requirement: 3\.2 years computed, 4 required: 0\.8 years short/);
    assert.match(flag.evidence_quote, /Backend Engineer @ Acme 2021-06 to present/);
    assert.match(flag.evidence_quote, /3\.2 years computed, 4 required: 0\.8 years short/);
    assert.equal(gap.derivedYearsRedFlag({ rule: RULE, gap: null, facts: FACTS }), null, 'no shortfall, no flag: a flag that did not fire is never shown');
});

test('derivedYearsRedFlag never contains the resume-stated figure as fact: it is a labelled claim only when it differs', () => {
    const flag = gap.derivedYearsRedFlag({ rule: RULE, gap: G, facts: { ...FACTS, stated_experience_years: 6 } });
    assert.match(flag.evidence_quote, /resume states 6 years/);
    assert.doesNotMatch(flag.note, /resume states/);
});

test('derivedYearsRedFlagsFor picks the years-shortfall items out of an evidence list, once per rule', () => {
    const item = { rule_id: 'R-YEARS', verdict: 'partial', years_gap: G };
    const rules = new Map([['R-YEARS', RULE]]);
    const flags = gap.derivedYearsRedFlagsFor({ evidenceItems: [item, { ...item }, { rule_id: 'P1', verdict: 'fail' }], rulesById: rules, facts: FACTS });
    assert.equal(flags.length, 1);
    assert.equal(flags[0].rule_id, 'R-YEARS');
    assert.deepEqual(gap.derivedYearsRedFlagsFor({ evidenceItems: [], rulesById: rules, facts: FACTS }), []);
    assert.deepEqual(gap.derivedYearsRedFlagsFor({}), []);
});

test('one shortfall is ONE flag even when a frozen rubric carries two years rules (a band and the job-field gate), never two', () => {
    const item = (id) => ({ rule_id: id, verdict: 'partial', years_gap: G });
    const rules = new Map([['R1', { ...RULE, rule_id: 'R1' }], ['HF-MIN-YEARS-4', { ...RULE, rule_id: 'HF-MIN-YEARS-4' }]]);
    const flags = gap.derivedYearsRedFlagsFor({ evidenceItems: [item('R1'), item('HF-MIN-YEARS-4')], rulesById: rules, facts: FACTS });
    assert.equal(flags.length, 1, 'the same figure against the same requirement is one risk, said once');
    // A genuinely different requirement is a different claim and keeps its own flag.
    const other = { rule_id: 'R9', verdict: 'fail', years_gap: gap.yearsGapOf({ observed: 3.2, required: 7 }) };
    const two = gap.derivedYearsRedFlagsFor({ evidenceItems: [item('R1'), other], rulesById: rules, facts: FACTS });
    assert.equal(two.length, 2);
});
