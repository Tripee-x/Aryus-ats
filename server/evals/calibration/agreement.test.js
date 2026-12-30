const test = require('node:test');
const assert = require('node:assert/strict');

const {
    normalizeVerdict, agreementStats, parseSheet, atsLookup, computeAgreement, formatAgreement,
} = require('./agreement');

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const zip = (a, b) => a.map((x, i) => [x, b[i]]);

test('verdict words map onto the three-step ladder; anything else is not a verdict', () => {
    assert.equal(normalizeVerdict(' PASS '), 'pass');
    assert.equal(normalizeVerdict('Met'), 'pass');
    assert.equal(normalizeVerdict('Partly met'), 'partial');
    assert.equal(normalizeVerdict('PARTIAL'), 'partial');
    assert.equal(normalizeVerdict('Not met'), 'fail');
    assert.equal(normalizeVerdict('FAIL'), 'fail');
    for (const v of ['', null, undefined, 'unknown', 'Not assessed', 'maybe']) assert.equal(normalizeVerdict(v), null);
});

test('kappa, hand computed, two verdicts: 10 items, 8 agree, both raters 50/50', () => {
    // A: P P P P P F F F F F      B: P P P P F F F F F P
    // po = 8/10; A is 5 pass 5 fail; B is 5 pass 5 fail; pe = .5*.5 + .5*.5 = .5
    // kappa = (.8 - .5) / (1 - .5) = .6
    const A = 'pass pass pass pass pass fail fail fail fail fail'.split(' ');
    const B = 'pass pass pass pass fail fail fail fail fail pass'.split(' ');
    const s = agreementStats(zip(A, B));
    assert.equal(s.n, 10);
    near(s.exact, 0.8);
    near(s.kappa, 0.6);
    near(s.withinOne, 0.8); // pass vs fail is two steps apart, so the two disagreements are outside "within one"
});

test('kappa, hand computed, three verdicts: 6 items', () => {
    // A: pass pass partial partial fail fail     B: pass partial partial fail fail fail
    // agree on items 1, 3, 5, 6 -> po = 4/6
    // A: 2 pass, 2 partial, 2 fail -> 1/3 each; B: 1 pass, 2 partial, 3 fail -> 1/6, 2/6, 3/6
    // pe = 1/3 * (1/6 + 2/6 + 3/6) = 1/3;  kappa = (2/3 - 1/3) / (2/3) = .5
    // every disagreement is one step (pass/partial, partial/fail) -> within-one = 1
    const A = 'pass pass partial partial fail fail'.split(' ');
    const B = 'pass partial partial fail fail fail'.split(' ');
    const s = agreementStats(zip(A, B));
    near(s.exact, 4 / 6);
    near(s.withinOne, 1);
    near(s.kappa, 0.5);
});

test('within-one counts pass/partial and partial/fail but not pass/fail', () => {
    const s = agreementStats([['pass', 'partial'], ['partial', 'fail'], ['pass', 'fail'], ['fail', 'pass'], ['pass', 'pass']]);
    near(s.exact, 1 / 5);
    near(s.withinOne, 3 / 5);
});

test('kappa is -1 when two raters disagree on every item and each uses both verdicts equally', () => {
    // po = 0, pe = .5 * .5 + .5 * .5 = .5, kappa = (0 - .5) / .5 = -1
    near(agreementStats([['pass', 'fail'], ['fail', 'pass']]).kappa, -1);
});

test('kappa is 1 for identical ratings that use more than one verdict', () => {
    near(agreementStats([['pass', 'pass'], ['fail', 'fail'], ['partial', 'partial']]).kappa, 1);
});

test('kappa is undefined (null) when both raters use one and the same verdict throughout, and exact still says 1', () => {
    const s = agreementStats([['pass', 'pass'], ['pass', 'pass'], ['pass', 'pass']]);
    assert.equal(s.kappa, null);
    assert.equal(s.exact, 1);
});

test('no rated items gives nulls, not NaN', () => {
    assert.deepEqual(agreementStats([]), { n: 0, exact: null, withinOne: null, kappa: null });
});

// ─── sheet + ATS end to end ─────────────────────────────────────────────────

const SHEET = [
    'resume_id,rule_id,rule_label,reviewer_1,reviewer_2,reviewer_3',
    'R01,A,"Has 3+ years, from dates",pass,pass,partial',
    'R02,A,"Has 3+ years, from dates",fail,fail,fail',
    'R03,A,"Has 3+ years, from dates",pass,partial,pass',
    'R04,A,"Has 3+ years, from dates",partial,,pass', // reviewer_2 left it blank: skipped for pairs with reviewer_2
    'R01,B,Uses SQL,pass,pass,pass',
    'R02,B,Uses SQL,fail,pass,fail',
].join('\n');

test('parseSheet reads quoted labels and blanks the empty cells out', () => {
    const s = parseSheet(SHEET);
    assert.deepEqual(s.reviewers, ['reviewer_1', 'reviewer_2', 'reviewer_3']);
    assert.equal(s.items.length, 6);
    assert.equal(s.items[3].ratings.reviewer_2, null);
    assert.equal(s.items[0].ratings.reviewer_3, 'partial');
});

test('parseSheet refuses a sheet without the id columns', () => {
    assert.throws(() => parseSheet('a,b\n1,2\n'), /resume_id and rule_id/);
});

test('atsLookup takes the nested object and the row list, and drops unassessed verdicts', () => {
    const a = atsLookup({ R01: { A: 'PASS', B: 'Not assessed' } });
    assert.equal(a.get('R01\u0000A'), 'pass');
    assert.equal(a.has('R01\u0000B'), false);
    const b = atsLookup([{ resume_id: 'R02', rule_id: 'A', verdict: 'FAIL' }]);
    assert.equal(b.get('R02\u0000A'), 'fail');
});

test('per-rule agreement between the ATS and each reviewer, and between reviewers', () => {
    const ats = { R01: { A: 'PASS', B: 'PASS' }, R02: { A: 'FAIL', B: 'FAIL' }, R03: { A: 'PASS' }, R04: { A: 'PARTIAL' } };
    const r = computeAgreement({ sheet: parseSheet(SHEET), ats });
    assert.deepEqual(r.raters, ['ats', 'reviewer_1', 'reviewer_2', 'reviewer_3']);

    // Rule A, ATS vs reviewer_1: pass/pass, fail/fail, pass/pass, partial/partial -> all four agree
    const a1 = r.rules.A['ats vs reviewer_1'];
    assert.equal(a1.n, 4);
    assert.equal(a1.exact, 1);
    // pass 2, fail 1, partial 1 on both sides: pe = (.5*.5)+(.25*.25)+(.25*.25) = .375; kappa = (1-.375)/(1-.375) = 1
    near(a1.kappa, 1);

    // Rule A, ATS vs reviewer_2: R04 is blank, so n = 3: pass/pass, fail/fail, pass/partial
    const a2 = r.rules.A['ats vs reviewer_2'];
    assert.equal(a2.n, 3);
    near(a2.exact, 2 / 3);
    near(a2.withinOne, 1);
    // ATS: pass 2, fail 1 (partial 0). R2: pass 1, partial 1, fail 1.
    // pe = (2/3)(1/3) + 0 + (1/3)(1/3) = 3/9 = 1/3 ; kappa = (2/3 - 1/3) / (2/3) = .5
    near(a2.kappa, 0.5);

    // Rule A, reviewer_1 vs reviewer_3: pass/partial, fail/fail, pass/pass, partial/pass
    const r13 = r.rules.A['reviewer_1 vs reviewer_3'];
    assert.equal(r13.n, 4);
    near(r13.exact, 0.5);
    near(r13.withinOne, 1);
    // R1: pass 2, partial 1, fail 1 -> .5, .25, .25 ; R3: pass 2, partial 1, fail 1 -> .5, .25, .25
    // pe = .25 + .0625 + .0625 = .375 ; kappa = (.5 - .375) / .625 = .2
    near(r13.kappa, 0.2);

    // Rule B has two items only and the ATS agrees with reviewer_1 on both
    assert.equal(r.rules.B['ats vs reviewer_1'].n, 2);
    assert.equal(r.rules.B['ats vs reviewer_1'].exact, 1);
    // pooled over both rules
    assert.equal(r.overall['ats vs reviewer_1'].n, 6);
});

test('the printed table names every rule and pair', () => {
    const text = formatAgreement(computeAgreement({ sheet: parseSheet(SHEET), ats: { R01: { A: 'PASS' } } }));
    assert.match(text, /ALL RULES/);
    assert.match(text, /rule A/);
    assert.match(text, /ats vs reviewer_1/);
    assert.match(text, /reviewer_2 vs reviewer_3/);
});
