const test = require('node:test');
const assert = require('node:assert/strict');

const { buildRecruiterSummary } = require('./recruiterSummary');

const rubricConfig = {
    scoring_rubric: {
        baseline_checks: [
            { rule_id: 'R1', check: 'At least 3 years of backend engineering experience', reject_if_missing: true },
            { rule_id: 'R2', check: 'Has shipped a production service', reject_if_missing: true },
        ],
        p0_weights: [{ rule_id: 'P1', signal: 'Owned a service end to end', weight: 100 }],
    },
};

const strongResult = {
    classification: 'P0',
    overall_score: 88,
    p0_score: 90,
    confidence: 'high',
    reasoning: 'Clear ownership of a payments service over four years.',
    field_matches: [
        { rule_id: 'R1', match: 'pass', criteria_checked: '3 years backend', value_from_resume: 'Backend engineer 2018 to 2024' },
        { rule_id: 'R2', match: 'pass', criteria_checked: 'shipped production service', value_from_resume: 'Owned the payments service end to end' },
        { rule_id: 'P1', match: 'pass', criteria_checked: 'end to end ownership', value_from_resume: 'Owned the payments service end to end' },
    ],
};

test('a strong candidate gets a plain-language verdict, not an engine code', () => {
    const s = buildRecruiterSummary(strongResult, { candidateName: 'Jane Doe', rubricConfig });

    // The number comes first; the band word only appears beside it.
    assert.equal(s.verdictLabel, '90/100 · Strong match');
    assert.doesNotMatch(s.headline, /\bP0\b/, 'recruiter-facing text must not leak internal labels');
    assert.match(s.headline, /Jane Doe/);
    assert.equal(s.confidenceLabel, 'High confidence');
});

test('the headline states how many hard requirements are met', () => {
    const s = buildRecruiterSummary(strongResult, { candidateName: 'Jane Doe', rubricConfig });
    assert.match(s.headline, /2 of 2 hard requirements met/);
});

test('mustHaves lists each hard requirement with its status and supporting quote', () => {
    const s = buildRecruiterSummary(strongResult, { candidateName: 'Jane Doe', rubricConfig });

    assert.equal(s.mustHaves.length, 2);
    assert.match(s.mustHaves[0].label, /3 years of backend/);
    assert.equal(s.mustHaves[0].status, 'Met');
    assert.match(s.mustHaves[0].quote, /2018 to 2024/);
});

test('whyStrong cites evidence rather than restating the score', () => {
    const s = buildRecruiterSummary(strongResult, { candidateName: 'Jane Doe', rubricConfig });

    assert.ok(s.whyStrong.length > 0);
    assert.ok(s.whyStrong.every(b => !/\d{2,}\s*%|score/i.test(b)), 'bullets should be evidence, not numbers');
    assert.ok(s.whyStrong.some(b => /payments service/i.test(b)));
});

test('a candidate who missed a requirement is a low match with the reason, never a rejection', () => {
    const s = buildRecruiterSummary({
        classification: 'Reject',
        overall_score: 0,
        confidence: 'low',
        baseline_failures: ['At least 3 years of backend engineering experience -> FAILED because only 1 year total'],
        field_matches: [{ rule_id: 'R1', match: 'fail', criteria_checked: '3 years', value_from_resume: 'only 1 year total' }],
    }, { candidateName: 'Sam Lee', rubricConfig });

    assert.equal(s.verdictLabel, 'Low match');
    assert.ok(s.whyCautious.some(b => /1 year/i.test(b)));
    assert.doesNotMatch(s.headline, /Reject/);
});

test('a needs-review candidate leads with the review prompt, not the verdict', () => {
    const s = buildRecruiterSummary({
        ...strongResult,
        needs_human_review: true,
        confidence: 'low',
        baseline_review_notes: ['No employment dates could be parsed — tenure cannot be verified.'],
    }, { candidateName: 'Jane Doe', rubricConfig });

    assert.match(s.headline, /needs your review/i);
    assert.ok(s.reviewNeeded.some(r => /dates/i.test(r)));
});

test('oneLine is a compact string suitable for a list row', () => {
    const s = buildRecruiterSummary(strongResult, { candidateName: 'Jane Doe', rubricConfig });
    assert.ok(s.oneLine.length <= 120, `oneLine too long: ${s.oneLine.length}`);
    assert.doesNotMatch(s.oneLine, /\n/);
});

test('an unverified evidence quote is surfaced as a caution, not hidden', () => {
    const s = buildRecruiterSummary({
        ...strongResult,
        needs_human_review: true,
        evidence_warnings: ['Evidence quote for 3 years backend was not found in the resume.'],
    }, { candidateName: 'Jane Doe', rubricConfig });

    assert.ok(s.reviewNeeded.some(r => /not found in the resume/i.test(r)));
});

test('a partially met requirement is labelled Partly met, not Met', () => {
    const s = buildRecruiterSummary({
        ...strongResult,
        field_matches: [
            { rule_id: 'R1', match: 'partial', criteria_checked: '3 years', value_from_resume: 'about 2.5 years' },
            { rule_id: 'R2', match: 'pass', criteria_checked: 'shipped', value_from_resume: 'shipped payments' },
        ],
    }, { candidateName: 'Jane Doe', rubricConfig });

    assert.equal(s.mustHaves.find(m => /3 years/.test(m.label)).status, 'Partly met');
});

test('an unevaluated requirement is labelled Not assessed', () => {
    const s = buildRecruiterSummary({
        ...strongResult,
        field_matches: [{ rule_id: 'R1', match: 'pass', criteria_checked: '3 years', value_from_resume: 'six years backend' }],
    }, { candidateName: 'Jane Doe', rubricConfig });

    // displayVocabulary's word for "no decided verdict", the same one the PDF prints.
    assert.equal(s.mustHaves.find(m => /production service/.test(m.label)).status, 'Not assessed');
});

test('buildRecruiterSummary never throws on a sparse or malformed result', () => {
    for (const bad of [{}, null, undefined, { classification: 'Weird' }]) {
        assert.doesNotThrow(() => buildRecruiterSummary(bad, {}));
    }
    const s = buildRecruiterSummary({}, {});
    assert.ok(s.headline, 'must still produce a headline');
});

test('a flagged candidate reports Needs review as the verdict label', () => {
    const s = buildRecruiterSummary({
        classification: 'Baseline', overall_score: 69, confidence: 'low', needs_human_review: true,
        baseline_review_notes: ['No employment dates could be parsed — tenure cannot be verified.'],
        field_matches: [{ rule_id: 'R2', match: 'pass', criteria_checked: 'shipped a service', value_from_resume: 'Built and ran the billing platform' }],
    }, { candidateName: 'Priya Nair', rubricConfig });

    // Both the state and the assessment it is waiting on: "Needs review" alone would hide the band.
    assert.equal(s.verdictLabel, 'Needs review · Partial match');
    assert.equal(s.provisionalVerdict, 'Partial match');
    assert.match(s.headline, /needs your review \(partial match\)/i);
});

test('an unflagged candidate keeps its real verdict label and a matching provisional verdict', () => {
    const s = buildRecruiterSummary(strongResult, { candidateName: 'Jane Doe', rubricConfig });
    assert.equal(s.verdictLabel, '90/100 · Strong match');
    assert.equal(s.provisionalVerdict, '90/100 · Strong match');
});

test('a flagged strong candidate still surfaces the strong assessment as provisional', () => {
    const s = buildRecruiterSummary({ ...strongResult, needs_human_review: true, confidence: 'low' },
        { candidateName: 'Jane Doe', rubricConfig });
    assert.equal(s.verdictLabel, 'Needs review · 90/100 · Strong match');
    assert.equal(s.provisionalVerdict, '90/100 · Strong match');
});

test('concerns do not repeat the same evidence twice', () => {
    const s = buildRecruiterSummary({
        classification: 'Reject', overall_score: 0, confidence: 'low',
        baseline_failures: ['At least 3 years of backend engineering experience -> FAILED because only 1 year total'],
        field_matches: [{ rule_id: 'R1', match: 'fail', criteria_checked: '3 years backend', value_from_resume: 'only 1 year total' }],
    }, { candidateName: 'Sam Lee', rubricConfig });

    const mentioning = s.whyCautious.filter(b => /only 1 year total/i.test(b));
    assert.equal(mentioning.length, 1, `the same fact must appear once, got: ${JSON.stringify(s.whyCautious)}`);
});

test('favourable bullets do not repeat the same evidence twice', () => {
    const s = buildRecruiterSummary({
        classification: 'P0', overall_score: 88, confidence: 'high',
        field_matches: [
            { rule_id: 'R1', match: 'pass', criteria_checked: '3 years backend', value_from_resume: 'Owned the payments service end to end' },
            { rule_id: 'R2', match: 'pass', criteria_checked: 'shipped a service', value_from_resume: 'Owned the payments service end to end' },
        ],
    }, { candidateName: 'Jane Doe', rubricConfig });

    const mentioning = s.whyStrong.filter(b => /payments service end to end/i.test(b));
    assert.equal(mentioning.length, 1);
});

test('no recruiter-facing string leaks internal vocabulary', () => {
    for (const res of [strongResult, { ...strongResult, needs_human_review: true }, { classification: 'Reject', field_matches: [] }]) {
        const s = buildRecruiterSummary(res, { candidateName: 'Jane Doe', rubricConfig });
        const text = JSON.stringify([s.headline, s.oneLine, s.verdictLabel, s.provisionalVerdict, s.confidenceLabel, s.whyStrong, s.whyCautious, s.reviewNeeded]);
        assert.doesNotMatch(text, /\bP0\b/);
        assert.doesNotMatch(text, /\bp0_score\b/);
        assert.doesNotMatch(text, /\brule_id\b/);
    }
});

// ── Verified strengths lead the positives ──────────────────────────────────────
test('a plain-English strength leads "why strong", ahead of raw rule quotes', () => {
    const s = buildRecruiterSummary({
        ...strongResult,
        strengths: [{
            rule_id: 'P1',
            claim: 'Owned the payments service end to end for four years',
            evidence_quote: 'Owned the payments service end to end',
            verification_level: 'exact',
        }],
    }, { candidateName: 'Jane Doe', rubricConfig });

    assert.match(s.whyStrong[0], /Owned the payments service end to end for four years/);
});

test('a rejected candidate still has their strengths reported', () => {
    // Someone can fail a hard filter and still be excellent elsewhere. A result that
    // lists only failures is an argument for a decision, not an assessment.
    const s = buildRecruiterSummary({
        classification: 'Reject',
        overall_score: 31,
        p0_score: 20,
        confidence: 'high',
        baseline_pass: false,
        baseline_failures: ['R1'],
        field_matches: [{ rule_id: 'R1', match: 'fail', criteria_checked: '3 years backend', value_from_resume: 'Two years total' }],
        strengths: [{
            rule_id: 'P1',
            claim: 'Ran the migration off the legacy ledger single-handed',
            evidence_quote: 'Led the ledger migration',
            verification_level: 'exact',
        }],
    }, { candidateName: 'Sam Roy', rubricConfig });

    assert.ok(s.whyStrong.length > 0, 'a rejected candidate came back with no strengths at all');
    assert.match(s.whyStrong[0], /Ran the migration off the legacy ledger/);
});

test('a strength with no claim text is not rendered as an empty bullet', () => {
    const s = buildRecruiterSummary({
        ...strongResult,
        strengths: [{ rule_id: 'P1', claim: '', evidence_quote: 'Owned the payments service end to end' }],
    }, { candidateName: 'Jane Doe', rubricConfig });

    for (const bullet of s.whyStrong) assert.ok(bullet.trim().length > 0);
});

// ── Readability: the four things a recruiter reads first ─────────────────────

const { compileRubric: compileForRead } = require('./rubricCompiler');

const READ_RUBRIC = compileForRead({
    scoring_rubric: {
        baseline_checks: [
            { rule_id: 'R1', check: 'Holds the licence the work legally requires', reject_if_missing: true },
            { rule_id: 'R2', check: 'Production Postgres work', reject_if_missing: false },
        ],
        p0_weights: [
            { rule_id: 'P1', signal: 'Owned a reconciliation system end to end', weight: 70, resume_field: 'work_experience' },
            { rule_id: 'P2', signal: 'Shipped a zero-downtime migration', weight: 30, resume_field: 'work_experience' },
        ],
        red_flag_checks: [{ rule_id: 'RF1', check: 'Passive contribution language' }],
    },
});

const readResult = (over = {}) => ({
    classification: 'Baseline',
    overall_score: 58,
    confidence: 'medium',
    field_matches: [],
    evidence_items: [
        { rule_id: 'R2', verdict: 'pass', evidence_quote: 'Redesigned the Postgres schema for the breaks queue', quote_verified: true, verification_level: 'exact' },
        { rule_id: 'P1', verdict: 'pass', evidence_quote: 'Own the settlement reconciliation service end to end', quote_verified: true, verification_level: 'exact' },
        { rule_id: 'P2', verdict: 'needs_review', evidence_quote: '', quote_verified: null, verification_level: null },
    ],
    score_metrics: {
        coverage: 0.7,
        evaluated_weight: 70,
        total_weight: 100,
        realized_score: 70,
        evaluated_score: 100,
        red_flag_penalty: 0,
        must_have_credit: 1,
        must_have_credit_floor: 0.7,
        must_have_floor_missed: false,
        cap_reason: 'coverage_below_minimum',
        thresholds: { p0_threshold: 75, min_coverage: 0.75, graded: true },
        per_rule: [
            { rule_id: 'R2', rule_type: 'baseline', weight: 30, verdict: 'pass', earned: 30, counted: true },
            { rule_id: 'P1', rule_type: 'p0', weight: 49, verdict: 'pass', earned: 49, counted: true },
            { rule_id: 'P2', rule_type: 'p0', weight: 21, verdict: 'needs_review', earned: 0, counted: false },
        ],
    },
    model_reported: { overallScore: 82 },
    score_drift: { overallDelta: -24, classificationChanged: true, p0Delta: -20 },
    red_flags: [],
    strengths: [],
    ...over,
});

const summaryOf = (over) => buildRecruiterSummary(readResult(over), {
    candidateName: 'Priya Menon', rubricConfig: READ_RUBRIC,
});

test('the result leads with score, verdict, coverage and a plain-language reason', () => {
    const s = summaryOf();
    assert.equal(s.score, 58);
    assert.equal(s.verdictLabel, 'Partial match');
    assert.equal(s.coveragePercent, 70);
    // The specific thing that capped this candidate — not a generic sentence and
    // not a bare count of must-haves.
    assert.match(s.reason, /Only 70% of the checklist could be judged/);
    assert.match(s.reason, /1 requirement could not be judged/);
});

test('the reason names what CARRIED a strong candidate, not just what capped a weak one', () => {
    const strong = (perRule) => summaryOf({
        classification: 'P0',
        overall_score: 94,
        p0_score: 94,
        score_metrics: { ...readResult().score_metrics, cap_reason: 'cleared_every_gate', coverage: 1, per_rule: perRule },
    });
    // Every criterion met: the sentence may say so.
    const allMet = strong([
        { rule_id: 'R2', rule_type: 'baseline', weight: 30, verdict: 'pass', earned: 30, counted: true },
        { rule_id: 'P1', rule_type: 'p0', weight: 70, verdict: 'pass', earned: 70, counted: true },
    ]);
    assert.match(allMet.reason, /^94\/100\. Met every criterion for this role\.$/);
    // "Cleared every requirement" above "2 partly met" would contradict itself. The sentence must be true beside
    // the partials: it names the gate, and counts what was not fully met.
    const withPartials = strong([
        { rule_id: 'R2', rule_type: 'baseline', weight: 30, verdict: 'partial', earned: 15, counted: true },
        { rule_id: 'P1', rule_type: 'p0', weight: 49, verdict: 'partial', earned: 24, counted: true },
        { rule_id: 'P2', rule_type: 'p0', weight: 21, verdict: 'fail', earned: 0, counted: true },
    ]);
    // The reason counts the same set as the one-liner (the requirements, here the one baseline rule), in the same word.
    assert.equal(withPartials.reason, '94/100. No hard requirement missed; 1 requirement partly met.');
    assert.match(withPartials.oneLine, /meets 0 of 1 requirement, 1 partly/);
    assert.doesNotMatch(withPartials.reason, /Cleared every requirement/);
});

test('a rejection says which requirement did it, in the candidate own evidence', () => {
    const s = summaryOf({
        classification: 'Reject',
        overall_score: 12,
        baseline_failures: ['Holds the licence the work legally requires -> FAILED because no licence appears anywhere in the resume'],
        score_metrics: { ...readResult().score_metrics, cap_reason: 'hard_requirement_failed' },
    });
    assert.match(s.reason, /^Requirement not met: /);
    assert.match(s.reason, /Only its marks were withheld; the recruiter decides\./);
    assert.match(s.reason, /no licence appears anywhere/);
});

test('internal vocabulary never reaches recruiter-facing text', () => {
    const text = JSON.stringify(summaryOf()) + JSON.stringify(summaryOf({ classification: 'P0' }));
    for (const forbidden of ['p0_score', 'P0', 'Baseline', 'rule_id', 'needs_review', 'baseline_pass', 'cap_reason']) {
        assert.equal(text.includes(forbidden), false, `"${forbidden}" leaked into recruiter-facing text`);
    }
});

test('every rule that produced the number is shown, with its own contribution', () => {
    const s = summaryOf();
    assert.equal(s.contributions.length, 3);

    const p1 = s.contributions.find((c) => /reconciliation system/.test(c.requirement));
    // The rubric's P0 tier is a "Core signal" on every surface (displayVocabulary.TIER_LABELS.p0).
    assert.equal(p1.kind, 'Core signal');
    assert.equal(p1.status, 'Met');
    assert.equal(p1.weight, 49);
    assert.equal(p1.pointsEarned, 49);
    assert.equal(p1.verification, 'Quoted from the resume');
    assert.ok(p1.quote);

    const r2 = s.contributions.find((c) => /Postgres/.test(c.requirement));
    assert.equal(r2.kind, 'Essential');

    // Ordered heaviest first — the rule that moved the number most is read first.
    assert.deepEqual(s.contributions.map((c) => c.weight), [49, 30, 21]);
});

test('what could not be judged is named, and carries no invented quote', () => {
    const s = summaryOf();
    const undecided = s.contributions.find((c) => !c.counted);
    assert.equal(undecided.status, 'Not assessed');
    assert.equal(undecided.pointsEarned, 0);
    assert.equal(undecided.quote, '');
    assert.deepEqual(s.undecided, [undecided.requirement]);
});

test('an unverified quote is withheld and says so, rather than being printed as evidence', () => {
    const s = summaryOf({
        evidence_items: [
            { rule_id: 'P1', verdict: 'pass', evidence_quote: 'Led a team of forty engineers at Stripe', quote_verified: false, verification_level: 'none' },
        ],
        score_metrics: {
            ...readResult().score_metrics,
            per_rule: [{ rule_id: 'P1', rule_type: 'p0', weight: 49, verdict: 'pass', earned: 49, counted: true }],
        },
    });
    const row = s.contributions[0];
    assert.equal(row.quote, '');
    assert.equal(row.verification, 'Not found in the resume');
    assert.equal(JSON.stringify(s).includes('forty engineers'), false);
});

test('a computed verdict is labelled as calculated, not as a quote', () => {
    const s = summaryOf({
        evidence_items: [{
            rule_id: 'P1', verdict: 'pass', evaluator: 'deterministic',
            evidence_quote: 'total_experience_years = 7.2, at or above the required 4',
            quote_verified: null, verification_level: 'computed',
        }],
        score_metrics: {
            ...readResult().score_metrics,
            per_rule: [{ rule_id: 'P1', rule_type: 'p0', weight: 49, verdict: 'pass', earned: 49, counted: true }],
        },
    });
    const row = s.contributions[0];
    assert.equal(row.computed, true);
    assert.equal(row.verification, 'Calculated from the dates and fields on the resume');
    assert.match(row.quote, /7\.2/);
});

test('both readings of the score are surfaced, and the model-vs-computed gap with them', () => {
    const s = summaryOf();
    assert.equal(s.scoreBasis.realized, 70);
    assert.equal(s.scoreBasis.evaluated, 100);
    assert.equal(s.scoreBasis.evaluatedWeight, 70);
    assert.equal(s.scoreBasis.totalWeight, 100);

    assert.equal(s.modelVsComputed.computed, 58);
    assert.equal(s.modelVsComputed.modelClaimed, 82);
    assert.equal(s.modelVsComputed.difference, -24);
    assert.equal(s.modelVsComputed.classificationChanged, true);
});

test('red flags are their own section, each with the quote that triggered it', () => {
    const s = summaryOf({
        red_flags: [{
            rule_id: 'RF1',
            note: 'Every description uses passive language with no owned outcomes.',
            evidence_quote: 'Worked on payments reconciliation, settlement and ledger matching.',
            verification_level: 'exact',
        }],
    });
    assert.equal(s.redFlags.length, 1);
    assert.match(s.redFlags[0].note, /passive language/);
    assert.match(s.redFlags[0].quote, /Worked on payments reconciliation/);
    assert.equal(s.redFlags[0].verification, 'Quoted from the resume');
    // Kept apart from the positives — a risk is not a weakened strength.
    assert.equal(JSON.stringify(s.whyStrong).includes('passive language'), false);
});

test('dropped items are counted and kept out of the main view', () => {
    const s = summaryOf({ strengths_dropped: 2, red_flags_dropped: 1, evidence_cards_dropped: 3 });
    assert.deepEqual(s.dropped, { strengths: 2, redFlags: 1, evidenceCards: 3 });
    // Counted, never rendered as findings: an unevidenced claim about a named
    // person is audit material, not something a recruiter reads.
    assert.equal(s.whyStrong.length, 0);
    assert.equal(s.redFlags.length, 0);
});

test('a model-written failure line never leaks a rule id or a raw arrow', () => {
    // `baseline_failures` carries entries the model wrote, not only the gate's. Those open with a rule id and may
    // use a Unicode arrow, so the parser must handle both or a rule id reaches the headline reason a recruiter reads.
    const s = summaryOf({
        classification: 'Reject',
        overall_score: 5,
        baseline_failures: [
            '[R1-work-experience-shows-at-0b3972] → FAILED because YoE = 2.0 years (from verifiable_fields), '
            + 'well below the 4+ year floor',
        ],
        score_metrics: { ...readResult().score_metrics, cap_reason: 'hard_requirement_failed' },
    });

    assert.ok(!/R1-work-experience/.test(s.reason), s.reason);
    assert.ok(!/→|->/.test(s.reason), s.reason);
    assert.match(s.reason, /2\.0 years/, 'the substance a recruiter needs must survive the cleanup');
    assert.equal(JSON.stringify(s).includes('R1-work-experience'), false);
});

// ── The headline describes the candidate, not the rubric ──────────────────────

test('a rubric with no must-haves does not say so on every candidate', () => {
  // A headline such as "strong match — no hard requirements defined for this role" is half about the person and
  // half about how the job was configured, and that half is identical on every card. The rubric page already
  // states it once, where it can be acted on.
  const summary = buildRecruiterSummary(
    { overall_score: 94, classification: 'P0', confidence: 'medium', must_haves: [] },
    { candidateName: 'Priya Sharma' }
  );
  assert.ok(!/no hard requirements/i.test(summary.headline), summary.headline);
  assert.ok(!/no hard requirements/i.test(summary.oneLine), summary.oneLine);
  assert.ok(summary.headline.includes('Priya Sharma'));
  assert.ok(!/—\s*\./.test(summary.headline), 'no dangling separator');
});

test('a rubric WITH must-haves still reports them', () => {
  // Must-haves come from the RUBRIC's baseline_checks that can reject, not from
  // the result — the same place the engine reads them.
  const summary = buildRecruiterSummary(
    { overall_score: 70, classification: 'Baseline', confidence: 'high' },
    {
      candidateName: 'Rohan Mehta',
      rubricConfig: {
        scoring_rubric: {
          baseline_checks: [
            { rule_id: 'B1', check: 'Owns an O2C module end to end', reject_if_missing: true },
            { rule_id: 'B2', check: 'At least 7 years in product management', reject_if_missing: true },
          ],
        },
      },
    }
  );
  assert.match(summary.headline, /0 of 2 hard requirements met/);
  assert.match(summary.headline, /Rohan Mehta/);
});

/**
 * The description's own word on what is mandatory.
 *
 * A candidate can clear the must-have credit floor and still be missing the thing
 * the description spelled out as a must have: when that requirement is a small part
 * of the pool, failing it alone leaves the credit above the floor. The recruiter
 * reads one sentence, so that sentence has to name the requirement rather than a
 * percentage.
 */
test('a candidate missing a stated must-have is told which one, in the employer’s words', () => {
    const s = summaryOf({
        score_metrics: {
            ...readResult().score_metrics,
            cap_reason: 'stated_must_have_missing',
            stated_must_have_missed: true,
            failed_stated_must_haves: [
                { rule_id: 'R2', phrase: 'skills: O2C, ERP, Fintech, Account receivable experience.' },
            ],
        },
    });

    // The sentence names the employer's own words for what is missing, and avoids
    // "must have": the must-haves bullet directly below it counts mandatory checks,
    // so using that phrase here would let one line say "the description calls this a
    // must have" while the next says "no must-have was marked mandatory for this
    // role". What the employer asked for and what can rule someone out are different
    // things and use different words.
    assert.match(s.reason, /job description asks for this/i);
    assert.match(s.reason, /O2C, ERP, Fintech/);
    // The marker leaves a leading "skills:" behind and the sentence already supplies
    // that framing — "…does not show it: skills: O2C" reads as a bug.
    assert.doesNotMatch(s.reason, /:\s*skills:/i);
});

test('a stated must-have with no phrase still produces a sentence, not a fallback count', () => {
    const s = summaryOf({
        score_metrics: {
            ...readResult().score_metrics,
            cap_reason: 'stated_must_have_missing',
            stated_must_have_missed: true,
            failed_stated_must_haves: [{ rule_id: 'R2', phrase: '' }],
        },
    });

    // Still a sentence naming what happened, not a bare count.
    assert.match(s.reason, /job description itself lists as a requirement/i);
});

// ── A requirement is written for the model; a recruiter must not read it raw ───

test('a must-have label drops the field clause and the model instruction', () => {
    // A rule's text can carry prompt wording: the internal field name, then a
    // "FAILS if:" clause telling the model when to fail. None of that may reach the
    // five-point summary, where it would also be cut mid-word at the length cap.
    const raw = 'work_experience contains at least one role with end-to-end ownership: incident '
        + "handling, root cause analysis, and decision-making on fixes. FAILS if: all descriptions "
        + "use contribution language ('worked on', 'helped build', 'part of team') with no "
        + 'first-person owned outcomes; role is support/QA with no engineering decision authority.';

    const summary = buildRecruiterSummary(
        { classification: 'P0', confidence: 'high', field_matches: [], hard_filter_coverage: {} },
        {
            candidateName: 'Meera Raghavan',
            rubricConfig: {
                rubric_dsl: { rules: [{ rule_id: 'R4', type: 'baseline', hard_filter: true, check: raw }] },
                scoring_rubric: { baseline_checks: [{ rule_id: 'R4', check: raw }] },
            },
        }
    );

    const [label] = summary.mustHaves.map((m) => m.label);
    assert.equal(label, 'At least one role with end-to-end ownership: incident handling, '
        + 'root cause analysis, and decision-making on fixes.');
    assert.equal(/FAILS if/i.test(label), false, 'the model instruction is not a requirement');
    assert.equal(/work_experience/.test(label), false, 'nor is the internal field name');

    // And it must be clean where it actually lands: welded into point 2 by this
    // file, which is why the client cannot strip it.
    const point2 = summary.keyPoints[1];
    assert.equal(/FAILS if/i.test(point2), false);
    assert.equal(/work_experience/.test(point2), false);
    assert.equal(/\.".?\./.test(point2), false, 'and not rendered as `on fixes.".`');
    assert.ok(point2.length <= 300);
});

test('a requirement already written in plain language is left alone', () => {
    // The p0 signals are written as prose by the rubric builder and need nothing
    // done to them. A humaniser that mangles those is worse than none.
    const plain = 'Owned a reconciliation or settlement system specifically, with a track record '
        + 'of improving match rates.';

    const summary = buildRecruiterSummary(
        { classification: 'P0', confidence: 'high', field_matches: [], hard_filter_coverage: {} },
        {
            candidateName: 'X',
            rubricConfig: {
                rubric_dsl: { rules: [{ rule_id: 'R1', type: 'baseline', hard_filter: true, check: plain }] },
                scoring_rubric: { baseline_checks: [{ rule_id: 'R1', check: plain }] },
            },
        }
    );

    assert.equal(summary.mustHaves[0].label, plain);
});

// prompts/candidateScore.js specifies red_flags_found as an array of objects
// ({rule_id, value_from_resume, note}), so converting an entry with String(...)
// would show a recruiter the literal text "[object Object]".
//
// red_flags_found is also the model's raw, ungated claim; r.red_flags is what
// survived the evidence gate. The summary must read the gated one, or it would
// re-admit flags the gate dropped for having no traceable quote.

test('an object-shaped red flag never reaches a recruiter as "[object Object]"', () => {
    const s = buildRecruiterSummary({
        ...strongResult,
        classification: 'Baseline',
        red_flags_found: [
            { rule_id: 'RF1', value_from_resume: 'Three roles under 8 months', note: 'Short tenure across three consecutive roles' },
        ],
        red_flags: [
            { rule_id: 'RF1', note: 'Short tenure across three consecutive roles', evidence_quote: 'Three roles under 8 months', verification_level: 'exact' },
        ],
    }, { candidateName: 'Jane Doe', rubricConfig });

    for (const bullet of s.whyCautious) {
        assert.doesNotMatch(String(bullet), /\[object Object\]/, `whyCautious carried a stringified object: ${bullet}`);
    }
    assert.ok(
        s.whyCautious.some((b) => /short tenure/i.test(b)),
        `the flag's note should have been used; got ${JSON.stringify(s.whyCautious)}`
    );
});

test('a red flag the evidence gate dropped does not reappear in why-cautious', () => {
    // The model claimed it; no quote of it could be traced in the resume, so
    // verifiedRedFlags is empty. An unevidenced claim about a named person must
    // not be printed as a finding.
    const s = buildRecruiterSummary({
        ...strongResult,
        classification: 'Baseline',
        field_matches: [],
        red_flags_found: [
            { rule_id: 'RF9', value_from_resume: 'Fabricated: was fired for misconduct', note: 'Terminated for cause' },
        ],
        red_flags: [],
        red_flags_dropped: 1,
    }, { candidateName: 'Jane Doe', rubricConfig });

    const joined = s.whyCautious.join(' | ');
    assert.doesNotMatch(joined, /misconduct|Terminated for cause/i,
        `an ungated red flag reached recruiter prose: ${joined}`);
});

// ── Bullets a recruiter can read: short label, then the evidence ──────────────

test('a pass bullet is "<short requirement> — “<quote>”", never rule text glued to a quote with a colon', () => {
    const s = buildRecruiterSummary({
        classification: 'Baseline', overall_score: 55, confidence: 'medium', baseline_pass: true,
        field_matches: [{
            rule_id: 'P1', match: 'pass',
            criteria_checked: 'work_experience shows ownership of a ledger, settlement, or reconciliation system where correctness was non-negotiable — the candidate was accountable when a transaction did not reconcile. PASSES: description names the system and the accountability. FAILS if: only mentions the team.',
            value_from_resume: 'Owned the settlement service that reconciles merchant payouts against the ledger nightly',
        }],
    }, { candidateName: 'Rahul Nair', rubricConfig });

    assert.equal(s.whyStrong.length, 1);
    const bullet = s.whyStrong[0];
    assert.match(bullet, /^Ownership of a ledger, settlement, or reconciliation system where correctness was non-negotiable — “Owned the settlement service/);
    assert.doesNotMatch(bullet, /PASSES|FAILS|work_experience|\.: /);
});

test('a concern bullet leads with what is missing and uses the model\'s note, not the rule text', () => {
    const s = buildRecruiterSummary({
        classification: 'Baseline', overall_score: 55, confidence: 'medium', baseline_pass: true,
        field_matches: [
            {
                rule_id: 'P3', match: 'fail',
                criteria_checked: 'work_experience shows owning a PostgreSQL schema at production scale, including partitioning, replication, or sharding decisions the candidate made. FAILS if: only index tuning.',
                value_from_resume: 'Used PostgreSQL for the order database; added indexes and tuned slow queries',
                note: 'Tuned Postgres queries and indexes; never owned schema, partitioning or replication decisions.',
            },
            {
                rule_id: 'P4', match: 'partial',
                criteria_checked: 'work_experience shows a clear inflection point where scope grew from building services to shaping how the system is built.',
                value_from_resume: 'Ran design reviews for the payments team',
                note: 'Runs design reviews; no evidence of setting schema or replication strategy.',
            },
            {
                rule_id: 'P5', match: 'fail',
                criteria_checked: 'work_experience shows shipping an ML-based feature to production.',
                value_from_resume: '',
            },
        ],
    }, { candidateName: 'Rahul Nair', rubricConfig });

    assert.equal(s.whyCautious.length, 3);
    assert.match(s.whyCautious[0], /^Missing: Owning a PostgreSQL schema at production scale[^]*\. Tuned Postgres queries and indexes; never owned schema/);
    assert.match(s.whyCautious[1], /^Partly met: A clear inflection point[^]*\. Runs design reviews; no evidence/);
    assert.match(s.whyCautious[2], /^Missing: Shipping an ML-based feature to production\. Not found in the resume\.$/);
    for (const b of s.whyCautious) assert.doesNotMatch(b, /PASSES|FAILS if|work_experience/);
});

test('a rubric rule with a label uses it as the bullet label', () => {
    // A compiled rubric carries rubric_dsl.rules; a rule may have a `label`.
    const labelled = {
        ...rubricConfig,
        rubric_dsl: {
            rules: [{ rule_id: 'P1', type: 'p0', weight: 100, label: 'Owned a payments service', check: 'work_experience shows ownership of a payments service end to end, including on-call.' }],
        },
    };
    const s = buildRecruiterSummary({
        classification: 'Baseline', overall_score: 55, confidence: 'medium', baseline_pass: true,
        field_matches: [{
            rule_id: 'P1', match: 'fail',
            criteria_checked: 'work_experience shows ownership of a payments service end to end, including on-call.',
            value_from_resume: '', note: 'Contributed to the checkout service; ownership sat with the lead.',
        }],
    }, { candidateName: 'Rahul Nair', rubricConfig: labelled });

    assert.equal(s.whyCautious[0], 'Missing: Owned a payments service. Contributed to the checkout service; ownership sat with the lead.');
});

// ── A rule taken out of play is out of the summary too ───────────────────────

const withDsl = (rules) => ({
    ...rubricConfig,
    rubric_dsl: { rules },
});

test('a skills check the recruiter set to weight 0 is not counted in "Skill checks: x of y"', () => {
    const config = withDsl([
        { rule_id: 'S1', type: 'baseline', description: 'skills lists Go', field_target: 'skills', weight: 10, hard_filter: false, status: 'active' },
        { rule_id: 'S2', type: 'baseline', description: 'skills lists Rust', field_target: 'skills', weight: 0, hard_filter: false, status: 'active' },
        { rule_id: 'P1', type: 'p0', description: 'Owned a service end to end', weight: 90, hard_filter: false, status: 'active' },
    ]);
    const s = buildRecruiterSummary({
        classification: 'Baseline', overall_score: 55, confidence: 'medium', baseline_pass: true,
        field_matches: [
            { rule_id: 'S1', match: 'pass', criteria_checked: 'skills lists Go', value_from_resume: 'Go' },
            { rule_id: 'P1', match: 'partial', criteria_checked: 'Owned a service', value_from_resume: 'Owned the payments service end to end' },
        ],
        evidence_items: [
            { rule_id: 'S1', verdict: 'pass', evidence_quote: 'Go', quote_verified: true },
            { rule_id: 'P1', verdict: 'partial', evidence_quote: 'Owned the payments service end to end', quote_verified: true },
        ],
    }, { candidateName: 'Jane Doe', rubricConfig: config });
    const point = s.keyPoints.find((k) => /^Skill checks:/.test(k));
    // One counted skill check (S2 is weight 0, out of play): 1 met, none partly met or missed.
    assert.match(point, /^Skill checks: 1 met, 0 partly met, 0 not met\.$/, `got: ${point}`);
});

// whyStrong and whyCautious must skip a rule the recruiter set to zero, or its verdict still reads as a strength or a gap.
test('a rule the recruiter set to weight 0 is neither a strength nor a concern', () => {
    const config = withDsl([
        { rule_id: 'S1', type: 'baseline', description: 'skills lists Go', field_target: 'skills', weight: 10, hard_filter: false, status: 'active' },
        { rule_id: 'S2', type: 'baseline', description: 'skills lists Rust', field_target: 'skills', weight: 0, hard_filter: false, status: 'active' },
        { rule_id: 'S3', type: 'baseline', description: 'skills lists Haskell', field_target: 'skills', weight: 0, hard_filter: false, status: 'active' },
        { rule_id: 'P1', type: 'p0', description: 'Owned a service end to end', weight: 90, hard_filter: false, status: 'active' },
    ]);
    const s = buildRecruiterSummary({
        classification: 'Baseline', overall_score: 55, confidence: 'medium', baseline_pass: true,
        field_matches: [
            { rule_id: 'S1', match: 'pass', criteria_checked: 'skills lists Go', value_from_resume: 'Go services in production' },
            { rule_id: 'S2', match: 'pass', criteria_checked: 'skills lists Rust', value_from_resume: 'Rust command-line tooling' },
            { rule_id: 'S3', match: 'fail', criteria_checked: 'skills lists Haskell', value_from_resume: '', note: 'No Haskell anywhere.' },
            { rule_id: 'P1', match: 'partial', criteria_checked: 'Owned a service', value_from_resume: 'Owned the payments service end to end' },
        ],
    }, { candidateName: 'Jane Doe', rubricConfig: config });
    assert.equal(s.whyStrong.some((b) => /Rust/.test(b)), false, `whyStrong: ${JSON.stringify(s.whyStrong)}`);
    assert.equal(s.whyCautious.some((b) => /Haskell/.test(b)), false, `whyCautious: ${JSON.stringify(s.whyCautious)}`);
    assert.equal(s.whyStrong.some((b) => /Go services/.test(b)), true, 'a weighted rule still shows');
});

test('a check the recruiter made non-mandatory is not listed as a must-have, whatever the compiler input said', () => {
    // scoring_rubric (the compiler's input) still says R2 is reject_if_missing;
    // the DSL — what the review screen edits and the scorer reads — says it is
    // a scored check now.
    const config = withDsl([
        { rule_id: 'R1', type: 'baseline', description: 'At least 3 years of backend engineering experience', weight: null, hard_filter: true, status: 'active' },
        { rule_id: 'R2', type: 'baseline', description: 'Has shipped a production service', weight: 20, hard_filter: false, status: 'active' },
        { rule_id: 'P1', type: 'p0', description: 'Owned a service end to end', weight: 80, hard_filter: false, status: 'active' },
    ]);
    const s = buildRecruiterSummary(strongResult, { candidateName: 'Jane Doe', rubricConfig: config });
    assert.deepEqual(s.mustHaves.map((m) => m.label.slice(0, 20)), ['At least 3 years of ']);
});

test('several missing stated requirements name the first whole and count the rest — never a cut-off run', () => {
    const s = summaryOf({
        score_metrics: {
            ...readResult().score_metrics,
            cap_reason: 'stated_must_have_missing',
            stated_must_have_missed: true,
            failed_stated_must_haves: [
                { rule_id: 'R1', phrase: 'Should have excellent documentation & communication skills in order to document the requirements and wireframes.' },
                { rule_id: 'R2', phrase: 'Should have been owner of product or a module of a B2B finance product for at least two release cycles.' },
                { rule_id: 'R3', phrase: 'Hands-on with SQL.' },
            ],
        },
    });
    assert.match(s.reason, /document the requirements and wireframes \(and 2 more listed requirements\)/);
    // A long sentence must not be cut mid-word ("…owner of product or a…").
    assert.doesNotMatch(s.reason, /or a…/);
    assert.doesNotMatch(s.reason, /;\s*Should/);
    assert.ok(s.reason.length <= 220, s.reason.length);
});

// ── Line 5 agrees with the risk card ─────────────────────────────────────────
//
// The card beside the summary lists timeline findings from the parsed facts
// (gaps) and date inconsistencies from resume_quality. The summary's fifth line
// must not say "the resume read cleanly" when that card lists something.

test('a date inconsistency or a gap is named on line 5, not hidden under "read cleanly"', () => {
    const base = readResult();
    const s = buildRecruiterSummary(
        { ...base, red_flags: [], resume_quality: { ...(base.resume_quality || {}), ambiguities: ['Stated experience (7 yrs) is more than the dated history supports (~0.8 yrs) — inconsistent, needs checking.'] } },
        { candidateName: 'X', rubricConfig: {}, facts: { career_gaps_months: [{ after_role: 'PM @ A', before_role: 'PM @ B', gap_months: 9 }] } }
    );
    const line5 = s.keyPoints[4];
    assert.match(line5, /^Worth knowing:/);
    assert.match(line5, /Stated experience \(7 yrs\)/);
    assert.match(line5, /9-month gap between PM @ A and PM @ B/);
    assert.doesNotMatch(line5, /read cleanly/);
});

test('with nothing found, line 5 says exactly what was checked', () => {
    const base = readResult();
    const s = buildRecruiterSummary(
        { ...base, red_flags: [], resume_quality: { ...(base.resume_quality || {}), ambiguities: [] } },
        { candidateName: 'X', rubricConfig: {}, facts: {} }
    );
    assert.match(s.keyPoints[4], /^Nothing flagged — no risk signal matched, the dates are consistent/);
});

// ═════════════════════════════════════════════════════════════════════════════
// The card agrees with the stored score.
//
// The ATS recommends and a person decides; there is one headline number; verdicts
// read Met / Partly met / Not met; years come from role dates and the stated figure
// is a labelled claim; the language is neutral. The fixture tests below drive the
// real scoring path (evals/replayAudit.js, stored model verdicts, no model calls)
// and read the card it produces; the synthetic ones pin the edge cases the five
// fixtures do not reach.
// ═════════════════════════════════════════════════════════════════════════════

const { loadAuditFixtures, rescore, SLUGS } = require('../../evals/replayAudit');
const { requirementNotMetNote } = require('./screeningPipeline');
const { BAND_LABELS } = require('./headlineScore');
const recruiterSummaryModule = require('./recruiterSummary');
const { TIER_LABELS, VERDICT_STATE_LABELS } = require('./displayVocabulary');

let auditCards = null;
const auditCardsOnce = () => {
    if (!auditCards) {
        auditCards = (async () => {
            const fixtures = loadAuditFixtures();
            const out = {};
            for (const slug of SLUGS) {
                const replay = await rescore(slug, { fixtures });
                out[slug] = { card: replay.summary, replay };
            }
            return { fixtures, cards: out };
        })();
    }
    return auditCards;
};

const allStrings = (value, out = []) => {
    if (typeof value === 'string') out.push(value);
    else if (Array.isArray(value)) value.forEach((v) => allStrings(v, out));
    else if (value && typeof value === 'object') Object.values(value).forEach((v) => allStrings(v, out));
    return out;
};

const lineOf = (card, prefix) => card.keyPoints.find((k) => k.startsWith(prefix));

// What a recruiter must never read on a card.
const FORBIDDEN_WORDING = [
    [/reject/i, 'a rejection word'],
    [/not disqualifying/i, '"not disqualifying"'],
    // Band words that are not part of the vocabulary. A met requirement reads "Met", as on the PDF, not "meets the bar".
    [/meets the bar|below the bar/i, 'a retired "the bar" band phrase'],
    [/\bP0\b/, 'the rubric tier code'],
    [/\b(?:he|she|him|his|hers?|himself|herself)\b/i, 'a gendered pronoun'],
];

test('stored fixtures: Vikram skill line leaves the red flag out and buckets partials on their own', async () => {
    const { fixtures, cards } = await auditCardsOnce();
    const { card, replay } = cards.vikram;
    const rules = fixtures.rubric.rubricDsl.rubric_dsl.rules
        .filter((r) => (r.status || 'active') === 'active' && (r.field_targets || []).includes('skills'));
    // RF2 ("Stack listed but never used in a role") targets skills and did not fire for Vikram (verdict fail means
    // no red flag), so it must not be listed as a skill he did not evidence.
    assert.ok(rules.some((r) => r.type === 'red_flag'), 'fixture sanity: a red-flag rule targets skills');
    const verdictOf = (id) => replay.perRule.find((p) => p.rule_id === id).verdict;
    const scored = rules.filter((r) => r.type !== 'red_flag');
    const count = (v) => scored.filter((r) => verdictOf(r.rule_id) === v).length;
    const expected = `Skill checks: ${count('pass')} met, ${count('partial')} partly met, ${count('fail')} not met.`;
    const line = lineOf(card, 'Skill checks:');
    assert.ok(line.startsWith(expected), `expected "${expected}" first, got: ${line}`);
    assert.ok(count('partial') >= 1, 'fixture sanity: Vikram has a partial skill check');
    assert.doesNotMatch(line, /Stack listed but never used/);
    assert.doesNotMatch(line, /Not evidenced|Partial\b/);
});

test('stored fixtures: no skill line on any candidate lists a red-flag rule, and every bucket adds up', async () => {
    const { fixtures, cards } = await auditCardsOnce();
    const flagLabels = fixtures.rubric.rubricDsl.rubric_dsl.rules.filter((r) => r.type === 'red_flag').map((r) => r.label);
    for (const slug of SLUGS) {
        const line = lineOf(cards[slug].card, 'Skill checks:');
        for (const label of flagLabels) assert.equal(line.includes(label), false, `${slug}: "${label}" is a risk signal, not a skill`);
        const nums = [...line.matchAll(/(\d+) (met|partly met|not met)/g)].reduce((n, m) => n + Number(m[1]), 0);
        assert.equal(nums, 4, `${slug}: R2, R4, R5 and P4 are the four scored skill checks — ${line}`);
    }
});

test('stored fixtures: Ananya and Karan experience lines state the requirement not met, with observed vs required', async () => {
    const { cards } = await auditCardsOnce();
    // yearsGap.js: the sentence names the gap in years, "5.2 years computed, 7 required: 1.8 years short".
    for (const [slug, gapWords] of [['ananya', '5.2 years computed, 7 required: 1.8 years short'], ['karan', '3.4 years computed, 7 required: 3.6 years short']]) {
        const line = lineOf(cards[slug].card, 'Experience:');
        assert.ok(
            line.includes(`Requirement not met: 7+ years of experience (${gapWords}). Only its marks were withheld; the recruiter decides.`),
            `${slug}: ${line}`
        );
        assert.doesNotMatch(line, /disqualif/i);
        assert.doesNotMatch(line, /meets the bar/i);
    }
});

test('stored fixtures: Rohan years line says 10.2 from role dates and names the stated 9 as the resume\'s claim', async () => {
    const { cards } = await auditCardsOnce();
    const line = lineOf(cards.rohan.card, 'Experience:');
    assert.match(line, /10\.2 years from role dates \(resume states 9\) against 7 required — met\./);
});

test('stored fixtures: a claim worded "10 years in backend development" is named as the claim it is', async () => {
    const { cards } = await auditCardsOnce();
    // Vikram's summary says "10 years in backend development" while his dates give 12.2. The phrasing has to be read
    // as a claim, or the report prints 12.2 with no note beside a narrative that says ten.
    const line = lineOf(cards.vikram.card, 'Experience:');
    assert.match(line, /12\.2 years from role dates \(resume states 10\) against 7 required/);
});

test('stored fixtures: the stated figures that are far off are named for every candidate whose dates disagree', async () => {
    const { cards } = await auditCardsOnce();
    assert.match(lineOf(cards.sneha.card, 'Experience:'), /9\.2 years from role dates \(resume states 7\)/);
    assert.match(lineOf(cards.ananya.card, 'Experience:'), /\(resume states 4\)/);
    assert.match(lineOf(cards.karan.card, 'Experience:'), /\(resume states 2\)/);
});

test('stored fixtures: the band is named in the display vocabulary, not "Meets the bar" / "Below the bar"', async () => {
    const { cards } = await auditCardsOnce();
    // Always beside the number: "89/100 · Strong match", never the word alone.
    const withNumber = (slug, word) => `${cards[slug].replay.p0Score}/100 · ${word}`;
    assert.equal(cards.rohan.card.provisionalVerdict, withNumber('rohan', BAND_LABELS.P0));
    assert.equal(cards.vikram.card.provisionalVerdict, withNumber('vikram', 'Partial match'));
    assert.equal(cards.sneha.card.provisionalVerdict, withNumber('sneha', 'Partial match'));
    // A missed requirement is not a band: Karan and Ananya are banded by their score like everyone else, and the miss
    // is named beside it. Their scores (0 and 1 against a bar of 75) are below 0.4 x the bar (30), so they read "Low match".
    assert.equal(cards.karan.card.provisionalVerdict, withNumber('karan', 'Low match'));
    assert.equal(cards.karan.card.verdictLabel, withNumber('karan', 'Low match'));
    assert.match(cards.karan.card.headline, /low match/);
    // Ananya's miss is narrow, so a person is asked to look: the badge says so, the assessment stays.
    assert.equal(cards.ananya.card.verdictLabel, `Needs review · ${withNumber('ananya', 'Low match')}`);
    assert.equal(cards.ananya.card.provisionalVerdict, withNumber('ananya', 'Low match'));
});

test('stored fixtures: the score sentence compares the raw score with the bar on its own scale', async () => {
    const { cards } = await auditCardsOnce();
    // Vikram: raw 68 (published overall 57) against the 75 strong-match bar. The bar belongs to the raw scale, so
    // the published 57 must not be compared with it.
    assert.equal(cards.vikram.replay.p0Score, 68);
    assert.match(cards.vikram.card.reason, /^68\/100\. Below the strong-match bar of 75/);
    // Sneha: R4 and R5 are graded on their clause, not passed on a keyword.
    assert.match(cards.sneha.card.reason, /^56\/100\. Below the strong-match bar of 75/);
    assert.equal(cards.vikram.card.score, 68);
    // A strong candidate: the raw 89, not the banded 87. His 10.2 years clear the 7-10 band's floor: Met, not Partly met.
    assert.match(cards.rohan.card.reason, /^89\/100\. /);
});

test('stored fixtures: a missed requirement names itself and the rubric score before it', async () => {
    const { cards } = await auditCardsOnce();
    // "Rubric score before the requirement" is printed only for a legacy stored 'Reject' row. These replayed rows are
    // Baseline, whose headline is the rubric score, so a second number beside it would only confuse.
    // The years rule is graded (yearsGap.js). Ananya's 5.2 against 7 is 1.8 years short (x0.8, Partly met) and
    // Karan's 3.4 against 7 is 3.6 short (x0.25, Not met); the gap is named on the line.
    for (const [slug, gapWords, status] of [
        ['ananya', '5.2 years computed, 7 required: 1.8 years short', 'Partly met'],
        ['karan', '3.4 years computed, 7 required: 3.6 years short', 'Not met'],
    ]) {
        const card = cards[slug].card;
        assert.match(card.reason, new RegExp(`Requirement not met: 7\\+ years of experience \\(${gapWords.replace(/\./g, '\\.')}\\)\\. Only its marks were withheld; the recruiter decides\\.`));
        assert.doesNotMatch(card.reason, /Rubric score before the requirement/);
        assert.doesNotMatch(card.reason, /Held back/);
        assert.equal(card.mustHaves[0].label, '7+ years of experience');
        assert.equal(card.mustHaves[0].status, status);
        // The case against a candidate is complete: the missed requirement is also the first concern.
        assert.equal(card.whyCautious.some((b) => /^Requirement not met/.test(b)), true, JSON.stringify(card.whyCautious));
    }
});

test('stored fixtures: no card contains a rejection word, "not disqualifying" or a gendered pronoun', async () => {
    const { cards } = await auditCardsOnce();
    for (const slug of SLUGS) {
        for (const text of allStrings(cards[slug].card)) {
            for (const [pattern, what] of FORBIDDEN_WORDING) {
                assert.doesNotMatch(text, pattern, `${slug}: ${what} in "${text.slice(0, 160)}"`);
            }
        }
    }
});

// One vocabulary: every tier word and non-answer word on the card comes from displayVocabulary.js, as on the PDF
// ("Core signal", "Hard requirement", "Not assessed"), so one candidate never reads two vocabularies on two screens.
test('the card has no word table of its own: tier, state and band words come from displayVocabulary', () => {
    assert.equal(recruiterSummaryModule.TIER_WORDS, undefined, 'the local TIER_WORDS copy is gone');
    const s = summaryOf();
    const tierWords = new Set(Object.values(TIER_LABELS));
    const stateWords = new Set(Object.values(VERDICT_STATE_LABELS));
    for (const c of s.contributions) {
        assert.ok(tierWords.has(c.kind), `contribution kind "${c.kind}" is not a displayVocabulary tier label`);
        assert.ok(stateWords.has(c.status), `contribution status "${c.status}" is not a displayVocabulary state label`);
    }
    const r2 = s.contributions.find((c) => /Postgres/.test(c.requirement));
    assert.equal(r2.kind, TIER_LABELS.baseline);
    const card = buildRecruiterSummary(strongResult, { candidateName: 'Jane Doe', rubricConfig });
    for (const m of card.mustHaves) {
        assert.ok(stateWords.has(m.status), `hard requirement status "${m.status}" is not a displayVocabulary state label`);
    }
    // The point that counts hard requirements names them as the PDF does.
    assert.ok(card.keyPoints.some((p) => /^Hard requirements: 2 of 2 met\./.test(p)), JSON.stringify(card.keyPoints));
});

test('a rubric with no hard requirement says so without claiming anything rules a candidate out', () => {
    const card = buildRecruiterSummary(
        { overall_score: 94, classification: 'P0', confidence: 'medium', must_haves: [] },
        { candidateName: 'Priya Sharma' }
    );
    const point = card.keyPoints.find((p) => /hard requirement/i.test(p));
    assert.ok(point, JSON.stringify(card.keyPoints));
    assert.doesNotMatch(point, /rule (a|someone|anyone) out|must-have/i);
});

// ── Synthetic cases ─────────────────────────────────────────────────────────

const GATED = (over = {}) => ({
    rubric_dsl: {
        rules: [
            {
                rule_id: 'HF-MIN-YEARS-7', type: 'baseline', label: '7+ years of experience', hard_filter: true, weight: null,
                status: 'active', description: 'total_experience_years >= 7 (from the job\'s minimum experience field)',
                field_targets: ['total_experience_years'],
                predicate: { type: 'min_years', field: 'total_experience_years', value: 7 },
                ...over,
            },
            { rule_id: 'S1', type: 'baseline', label: 'Go in production', description: 'skills lists Go', field_targets: ['skills', 'work_experience'], weight: 10, hard_filter: false, status: 'active' },
            { rule_id: 'S2', type: 'baseline', label: 'Kafka in production', description: 'skills lists Kafka', field_targets: ['skills'], weight: 10, hard_filter: false, status: 'active' },
            { rule_id: 'S3', type: 'baseline', label: 'Kubernetes in production', description: 'skills lists Kubernetes', field_targets: ['skills'], weight: 10, hard_filter: false, status: 'active' },
            { rule_id: 'S4', type: 'p0', label: 'Mentored engineers', description: 'mentored', field_targets: ['skills'], weight: 10, hard_filter: false, status: 'active' },
            { rule_id: 'RF9', type: 'red_flag', label: 'Stack listed but never used', description: 'skills lists stack, no role uses it', field_targets: ['skills', 'work_experience'], weight: null, hard_filter: false, status: 'active' },
        ],
    },
});

const item = (rule_id, verdict, extra = {}) => ({ rule_id, verdict, evidence_quote: 'q', quote_verified: true, verification_level: 'exact', ...extra });

const gatedResult = (over = {}) => ({
    classification: 'Baseline', overall_score: 60, p0_score: 66, confidence: 'high',
    field_matches: [],
    evidence_items: [
        item('HF-MIN-YEARS-7', 'pass', { observed: 9.2, evaluator: 'deterministic', verification_level: 'computed' }),
        item('S1', 'pass'), item('S2', 'pass'), item('S3', 'partial'), item('S4', 'fail'), item('RF9', 'fail'),
    ],
    score_metrics: {
        realized_score: 66, cap_reason: 'score_below_threshold', thresholds: { p0_threshold: 75 },
        per_rule: [], coverage: 1,
    },
    red_flags: [],
    ...over,
});

test('skill line: 2 met, 1 partly met, 1 not met — and a red flag that did not fire is not a missed skill', () => {
    const s = buildRecruiterSummary(gatedResult(), { candidateName: 'Jane Doe', rubricConfig: GATED() });
    const line = lineOf(s, 'Skill checks:');
    assert.match(line, /^Skill checks: 2 met, 1 partly met, 1 not met\./);
    assert.match(line, /Partly met: Kubernetes in production\./);
    assert.match(line, /Not met: Mentored engineers\./);
    assert.doesNotMatch(line, /Stack listed/);
});

test('skill line: a red flag that DID fire is a risk, still not a skill count', () => {
    const s = buildRecruiterSummary(gatedResult({
        evidence_items: [item('S1', 'pass'), item('S2', 'pass'), item('S3', 'pass'), item('S4', 'pass'), item('RF9', 'pass')],
    }), { candidateName: 'Jane Doe', rubricConfig: GATED() });
    assert.match(lineOf(s, 'Skill checks:'), /^Skill checks: 4 met, 0 partly met, 0 not met\.$/);
});

test('skill line: a check that could not be judged is its own bucket, not a miss', () => {
    const s = buildRecruiterSummary(gatedResult({
        evidence_items: [item('S1', 'pass'), item('S2', 'needs_review'), item('S3', 'fail'), item('S4', 'partial')],
    }), { candidateName: 'Jane Doe', rubricConfig: GATED() });
    assert.match(lineOf(s, 'Skill checks:'), /^Skill checks: 1 met, 1 partly met, 1 not met, 1 not assessed\./);
});

test('skill line: with no verdicts at all the counts still add up to the rules that read skills', () => {
    const s = buildRecruiterSummary(gatedResult({ evidence_items: [] }), { candidateName: 'Jane Doe', rubricConfig: GATED() });
    assert.match(lineOf(s, 'Skill checks:'), /^Skill checks: 0 met, 0 partly met, 0 not met, 4 not assessed\./);
});

test('experience line, gate passed: years from role dates, the stated claim named only when it is more than a year off', () => {
    const cfg = GATED();
    const far = buildRecruiterSummary(gatedResult(), {
        candidateName: 'X', rubricConfig: cfg,
        facts: { total_experience_years: 9.2, stated_experience_years: 7, total_experience_source: 'role_dates' },
    });
    assert.equal(lineOf(far, 'Experience:'), 'Experience: 9.2 years from role dates (resume states 7) against 7 required — met.');
    const near = buildRecruiterSummary(gatedResult(), {
        candidateName: 'X', rubricConfig: cfg,
        facts: { total_experience_years: 9.2, stated_experience_years: 8.5, total_experience_source: 'role_dates' },
    });
    assert.equal(lineOf(near, 'Experience:'), 'Experience: 9.2 years from role dates against 7 required — met.');
});

test('experience line: no role dates means the stated figure stands, and the line says so', () => {
    const s = buildRecruiterSummary(gatedResult({
        evidence_items: [item('HF-MIN-YEARS-7', 'pass', { observed: 8, evaluator: 'deterministic' })],
    }), {
        candidateName: 'X', rubricConfig: GATED(),
        facts: { total_experience_years: 8, stated_experience_years: 8, total_experience_source: 'stated' },
    });
    assert.equal(lineOf(s, 'Experience:'), 'Experience: 8 years as stated in the resume (no role dates) against 7 required — met.');
});

test('experience line, gate failed: the pipeline sentence word for word, then where the years came from', () => {
    const cfg = GATED();
    const result = gatedResult({
        classification: 'Reject', overall_score: 3, p0_score: 3,
        evidence_items: [item('HF-MIN-YEARS-7', 'fail', { observed: 5.1, evaluator: 'deterministic', verification_level: 'computed' })],
        score_metrics: { realized_score: 11, cap_reason: 'hard_requirement_failed', thresholds: { p0_threshold: 75 } },
    });
    const s = buildRecruiterSummary(result, {
        candidateName: 'X', rubricConfig: cfg,
        facts: { total_experience_years: 5.1, stated_experience_years: 4, total_experience_source: 'role_dates' },
    });
    // The recruiter must read the SAME sentence the pipeline wrote as the review note.
    const rulesById = new Map(cfg.rubric_dsl.rules.map((r) => [r.rule_id, r]));
    const pipelineNote = requirementNotMetNote('HF-MIN-YEARS-7', { rulesById, rubricConfig: cfg, evidenceItems: result.evidence_items });
    assert.equal(pipelineNote, 'Requirement not met: 7+ years of experience (5.1 years vs 7 required). Only its marks were withheld; the recruiter decides.');
    assert.equal(lineOf(s, 'Experience:'), `Experience: ${pipelineNote} Years counted from role dates (resume states 4).`);
});

test('experience line, gate failed on an old row: renders from the evidence alone, no new fields needed', () => {
    const cfg = GATED();
    const s = buildRecruiterSummary(gatedResult({
        classification: 'Reject', overall_score: 0, p0_score: 0,
        evidence_items: [item('HF-MIN-YEARS-7', 'fail', { observed: 2 })],
        score_metrics: { realized_score: 0, cap_reason: 'hard_requirement_failed', thresholds: { p0_threshold: 75 } },
    }), { candidateName: 'X', rubricConfig: cfg, facts: {} });
    assert.equal(lineOf(s, 'Experience:'), 'Experience: Requirement not met: 7+ years of experience (2 years vs 7 required). Only its marks were withheld; the recruiter decides.');
    // …and with no facts option at all.
    assert.doesNotThrow(() => buildRecruiterSummary(gatedResult(), { candidateName: 'X', rubricConfig: cfg }));
});

test('experience line: a min-years check that is only weighed says so without a rejection word', () => {
    const cfg = GATED({ hard_filter: false, weight: 20 });
    const s = buildRecruiterSummary(gatedResult({
        evidence_items: [item('HF-MIN-YEARS-7', 'fail', { observed: 5 }), item('S1', 'pass')],
    }), { candidateName: 'X', rubricConfig: cfg });
    const line = lineOf(s, 'Experience:');
    assert.match(line, /^Experience: 5 years against 7 required — not met, short by 2; this check costs its own points and nothing more\.$/);
    assert.doesNotMatch(line, /not disqualifying|Requirement not met/);
});

test('experience line: years that could not be established are said so, not guessed', () => {
    const s = buildRecruiterSummary(gatedResult({
        evidence_items: [item('HF-MIN-YEARS-7', 'needs_review', { observed: null })],
    }), { candidateName: 'X', rubricConfig: GATED() });
    assert.match(lineOf(s, 'Experience:'), /could not be established from this resume/);
});

test('cap reason: two missed requirements name the first whole and count the other', () => {
    const cfg = GATED();
    cfg.rubric_dsl.rules.push({
        rule_id: 'HF-CERT', type: 'baseline', label: 'AWS certification', hard_filter: true, weight: null, status: 'active',
        description: 'holds an AWS certification', field_targets: ['certifications'],
    });
    const s = buildRecruiterSummary(gatedResult({
        classification: 'Reject', overall_score: 4, p0_score: 4,
        evidence_items: [item('HF-MIN-YEARS-7', 'fail', { observed: 5 }), item('HF-CERT', 'fail')],
        score_metrics: { realized_score: 14, cap_reason: 'hard_requirement_failed', thresholds: { p0_threshold: 75 } },
    }), { candidateName: 'X', rubricConfig: cfg });
    assert.equal(s.reason, '4/100. Requirement not met: 7+ years of experience (5 years vs 7 required). Only its marks were withheld; the recruiter decides. 1 more requirement was not met. Rubric score before the requirement: 14 out of 100.');
});

test('cap reason: no realised score on the row means no invented "before" number', () => {
    const s = buildRecruiterSummary(gatedResult({
        classification: 'Reject', overall_score: 0, p0_score: 0,
        evidence_items: [item('HF-MIN-YEARS-7', 'fail', { observed: 5 })],
        score_metrics: { cap_reason: 'hard_requirement_failed', thresholds: { p0_threshold: 75 } },
    }), { candidateName: 'X', rubricConfig: GATED() });
    assert.doesNotMatch(s.reason, /Rubric score before/);
    assert.match(s.reason, /^0\/100\. Requirement not met: 7\+ years/);
});

test('cap reason: a gate failure with only the gate\'s own note still reads as a requirement not met', () => {
    const s = buildRecruiterSummary({
        classification: 'Reject', overall_score: 5, p0_score: 5,
        baseline_failures: ['Holds the licence the work requires -> FAILED because no licence appears in the resume'],
        score_metrics: { realized_score: 17, cap_reason: 'hard_requirement_failed', thresholds: { p0_threshold: 75 } },
    }, { candidateName: 'X', rubricConfig: {} });
    assert.equal(s.reason, '5/100. Requirement not met: Holds the licence the work requires — no licence appears in the resume. Only its marks were withheld; the recruiter decides. Rubric score before the requirement: 17 out of 100.');
});

test('score sentence: the raw score and the bar are on the same scale, whatever the banded number says', () => {
    const s = buildRecruiterSummary(gatedResult({ overall_score: 56, p0_score: 66 }), { candidateName: 'X', rubricConfig: GATED() });
    assert.equal(s.score, 66);
    assert.equal(s.reason, '66/100. Below the strong-match bar of 75 — a reasonable fit, not a standout.');
    // No threshold on the row: say what is known, do not invent a bar.
    const bare = buildRecruiterSummary(gatedResult({ score_metrics: { cap_reason: 'score_below_threshold' } }), { candidateName: 'X', rubricConfig: GATED() });
    assert.doesNotMatch(bare.reason, /against a bar of/);
    assert.match(bare.reason, /^66\/100\. Below the strong-match threshold/);
});

test('score sentence: a row with no raw score falls back to the published one', () => {
    const s = buildRecruiterSummary(gatedResult({ p0_score: undefined, overall_score: 58 }), { candidateName: 'X', rubricConfig: GATED() });
    assert.equal(s.score, 58);
});

test('band words: the stored codes map to the strategy words, legacy rows included', () => {
    const label = (classification) => buildRecruiterSummary({ classification }, {}).provisionalVerdict;
    assert.equal(label('P0'), 'Strong match');
    assert.equal(label('Baseline'), 'Partial match');
    assert.equal(label('Reject'), 'Low match');
    assert.equal(label('Unheard-of'), 'Not yet assessed');
});

test('status words are Met / Partly met / Not met on every requirement line', () => {
    const s = buildRecruiterSummary(gatedResult({
        field_matches: [
            { rule_id: 'HF-MIN-YEARS-7', match: 'partial', value_from_resume: 'about 6.5 years' },
        ],
    }), { candidateName: 'X', rubricConfig: GATED() });
    assert.equal(s.mustHaves[0].status, 'Partly met');
    for (const c of s.contributions) assert.ok(['Met', 'Partly met', 'Not met', 'Could not be checked', 'Not checked'].includes(c.status), c.status);
});

test('model-written prose is neutral: no rejection wording, no gendered pronoun for the candidate', () => {
    const s = buildRecruiterSummary({
        classification: 'Baseline', overall_score: 60, p0_score: 60,
        baseline_failures: ['Automatically rejected: reject_if_missing check failed -> FAILED because he never ran on-call'],
        strengths: [{ claim: 'Was rejected by no reviewer and shows him owning the service', evidence_quote: 'Owned the payments service' }],
        field_matches: [
            { rule_id: 'S4', match: 'fail', note: 'She would be rejected here.', value_from_resume: '' },
        ],
        red_flags: [{ note: 'Her tenure looks short.', evidence_quote: 'Two roles in a year' }],
    }, { candidateName: 'X', rubricConfig: GATED() });
    const text = JSON.stringify(s);
    assert.doesNotMatch(text, /reject/i);
    assert.doesNotMatch(text, /\b(he|she|him|his|her)\b/i);
    assert.match(text, /the candidate never ran on-call/);
});

test('a resume quote is never rewritten, even when it holds a word the prose rules would change', () => {
    const s = buildRecruiterSummary({
        classification: 'P0', overall_score: 90, p0_score: 90,
        field_matches: [{ rule_id: 'S1', match: 'pass', value_from_resume: 'Rejected 40% of malformed payloads before her team saw them' }],
    }, { candidateName: 'X', rubricConfig: GATED() });
    assert.ok(s.whyStrong.some((b) => b.includes('Rejected 40% of malformed payloads before her team saw them')), JSON.stringify(s.whyStrong));
});


// ── Review badges and the completeness of the concerns list ──────────────────

// Names the gap in years: "(5.2 years computed, 7 required: 1.8 years short)".
const SENTENCE_RE = /Requirement not met: 7\+ years of experience \(\d(?:\.\d)? years computed, 7 required: \d(?:\.\d)? years? short\)\. Only its marks were withheld; the recruiter decides\./g;
const occurrences = (text) => (String(text).match(SENTENCE_RE) || []).length;

test('a review badge carries the band it is waiting on, on the badge, the headline and the one-liner', async () => {
    const { cards } = await auditCardsOnce();
    const ananya = cards.ananya.card;
    const score = (slug) => cards[slug].replay.p0Score;
    assert.equal(ananya.verdictLabel, `Needs review · ${score('ananya')}/100 · Low match`);
    // The one-liner leads with the number and says it is waiting on a person.
    assert.match(ananya.oneLine, new RegExp(`^${score('ananya')}/100 \\(needs review\\): `));
    assert.match(ananya.headline, new RegExp(`^Ananya Fictowala needs your review \\(${score('ananya')}/100, low match\\)`));
    // A settled candidate keeps the plain band, beside its number.
    assert.equal(cards.karan.card.verdictLabel, `${score('karan')}/100 · Low match`);
    assert.equal(cards.rohan.card.verdictLabel, `${score('rohan')}/100 · Strong match`);
});

test('with no band on the row the badge is just "Needs review", never "Needs review · null"', () => {
    const s = buildRecruiterSummary({ needs_human_review: true }, { candidateName: 'X', rubricConfig: {} });
    assert.equal(s.verdictLabel, 'Needs review');
    assert.doesNotMatch([s.verdictLabel, s.oneLine, s.headline].join(' | '), /null|undefined|Not yet assessed/);
});

test('w2b item 5: the requirement-not-met sentence is on the reason, the experience line and the concerns, and nowhere else on the card', async () => {
    const { cards } = await auditCardsOnce();
    for (const slug of ['ananya', 'karan']) {
        const card = cards[slug].card;
        assert.equal(occurrences(card.reason), 1, `${slug} reason`);
        assert.equal(occurrences(lineOf(card, 'Experience:')), 1, `${slug} experience line`);
        // The concerns list is complete, so the missed requirement leads it.
        assert.equal(occurrences(card.whyCautious.join(' | ')), 1, `${slug} whyCautious: ${JSON.stringify(card.whyCautious)}`);
        assert.equal(occurrences(card.reviewNeeded.join(' | ')), 0, `${slug} reviewNeeded: ${JSON.stringify(card.reviewNeeded)}`);
        assert.equal(occurrences(card.oneLine), 0, `${slug} oneLine`);
        assert.equal(occurrences(card.headline), 0, `${slug} headline`);
        // keyPoints[0] is the reason, and the experience point is the other place: two in the list, no third.
        assert.equal(occurrences(card.keyPoints.join(' | ')), 2, `${slug} keyPoints`);
    }
});

test('w2b item 5: what the duplicate carried besides the sentence survives - why a person was asked to look', async () => {
    const { cards } = await auditCardsOnce();
    // Ananya's miss is narrow, so it was sent for review; the sentence is not repeated, the reason is.
    assert.deepEqual(cards.ananya.card.reviewNeeded, ['Sent for review: the shortfall is narrow.']);
    // Karan's miss is clear: nothing to add, so nothing is listed.
    assert.deepEqual(cards.karan.card.reviewNeeded, []);
});

test('w2b item 5: a second missed requirement is not lost - only the ones already shown are dropped from the concerns', () => {
    const cfg = GATED();
    cfg.rubric_dsl.rules.push({
        rule_id: 'HF-CERT', type: 'baseline', label: 'AWS certification', hard_filter: true, weight: null, status: 'active',
        description: 'holds an AWS certification', field_targets: ['certifications'],
    });
    const s = buildRecruiterSummary(gatedResult({
        classification: 'Reject', overall_score: 4, p0_score: 4,
        evidence_items: [item('HF-MIN-YEARS-7', 'fail', { observed: 5 }), item('HF-CERT', 'fail')],
        score_metrics: { realized_score: 14, cap_reason: 'hard_requirement_failed', thresholds: { p0_threshold: 75 } },
    }), { candidateName: 'X', rubricConfig: cfg });
    const cert = 'Requirement not met: AWS certification. Only its marks were withheld; the recruiter decides.';
    // Both misses are concerns: the case against a candidate is never missing a sentence filed elsewhere.
    assert.deepEqual(s.whyCautious.filter((b) => /^Requirement not met/.test(b)), [
        'Requirement not met: 7+ years of experience (5 years vs 7 required). Only its marks were withheld; the recruiter decides.', cert,
    ]);
    assert.deepEqual(s.requirementNotes.length, 2);
});

test('w2b item 5: a missed requirement that is not the years rule reads once in the reason and is not repeated as a concern', () => {
    const s = buildRecruiterSummary({
        classification: 'Reject', overall_score: 5, p0_score: 5,
        baseline_failures: ['Holds the licence the work requires -> FAILED because no licence appears in the resume'],
        score_metrics: { realized_score: 17, cap_reason: 'hard_requirement_failed', thresholds: { p0_threshold: 75 } },
    }, { candidateName: 'X', rubricConfig: {} });
    assert.equal(s.whyCautious.filter((b) => /Requirement not met/.test(b)).length, 0);
    assert.equal((s.reason.match(/Requirement not met/g) || []).length, 1);
});

test('w2b item 5: requirementNotes hands the sentences over whole, for a tooltip that is specific', async () => {
    const { cards } = await auditCardsOnce();
    assert.deepEqual(cards.ananya.card.requirementNotes, ['Requirement not met: 7+ years of experience (5.2 years computed, 7 required: 1.8 years short). Only its marks were withheld; the recruiter decides.']);
    assert.deepEqual(cards.rohan.card.requirementNotes, []);
});

test('w2b item 3: a card carries the summary version the report reads to trust its sentences', () => {
    // From version 3 the concerns list leaves out a red flag that did not fire, so the report does not trust a card
    // stored at version 2 whole.
    assert.equal(recruiterSummaryModule.SUMMARY_VERSION, 5);
    const s = buildRecruiterSummary(strongResult, { candidateName: 'Jane Doe', rubricConfig });
    assert.equal(s.summaryVersion, recruiterSummaryModule.SUMMARY_VERSION);
});

test('w2b item 6: summary.score is the raw headline (not the banded 30-100 number) and is the same figure headlineScore reads', async () => {
    const { cards } = await auditCardsOnce();
    for (const slug of SLUGS) {
        const { card, replay } = cards[slug];
        assert.equal(card.score, replay.p0Score, slug);
        assert.equal(card.score, replay.row.p0Score, slug);
    }
    // The banded overall differs from the raw score for the mid candidates: Vikram raw 66, published overall 56.
    assert.notEqual(cards.vikram.replay.overallScore, cards.vikram.card.score);
});


// ── A red flag is a concern only when it fired, with quoted evidence ─────────
//
// A red-flag rule's own verdict row is ambiguous by construction: "the pattern check failed" reads as
// "the candidate is clean", and the model answers red-flag rules inconsistently (Vikram's stored evidence
// holds RF1..RF5 rows, Karan's fired flags have none). So a red-flag rule's row is never a strength and
// never a concern. The only red flags on a card are the ones that survived the evidence gate and fired:
// r.red_flags, each with the quote behind it.

test('stored fixtures: no card lists a red-flag rule that did not fire as Missing / Partly met, or as a strength', async () => {
    const { fixtures, cards } = await auditCardsOnce();
    const flagRules = fixtures.rubric.rubricDsl.rubric_dsl.rules.filter((r) => r.type === 'red_flag');
    assert.ok(flagRules.length >= 5, 'fixture sanity: the rubric has its five risk checks');
    for (const slug of SLUGS) {
        const { card, replay } = cards[slug];
        for (const rule of flagRules) {
            const label = rule.label;
            if (!label) continue;
            for (const line of [...card.whyCautious, ...card.whyStrong]) {
                assert.equal(
                    line.startsWith(`Missing: ${label}`) || line.startsWith(`Partly met: ${label}`) || line.startsWith(`${label} —`),
                    false,
                    `${slug}: "${line}" lists the risk check "${label}" as if it were a requirement`
                );
            }
        }
        // What IS listed as a risk is exactly what fired.
        assert.equal(card.redFlags.length, replay.redFlags.length, `${slug}: the card's risk list is the fired flags`);
    }
    // Vikram's red flag did not fire, so it must not read "Missing: Same scope repeated across all roles".
    assert.equal(cards.vikram.card.whyCautious.some((l) => /Same scope repeated/.test(l)), false);
});

test('a red-flag rule\'s verdict rows never become a concern or a strength, whatever the verdict says', () => {
    for (const verdict of ['fail', 'partial', 'pass']) {
        const s = buildRecruiterSummary(gatedResult({
            field_matches: [
                { rule_id: 'RF9', match: verdict, criteria_checked: 'skills lists stack, no role uses it', value_from_resume: 'Skills: Go, Kafka', note: 'Stack is only listed.' },
            ],
            evidence_items: [item('RF9', verdict)],
            red_flags: [],
        }), { candidateName: 'Jane Doe', rubricConfig: GATED() });
        assert.deepEqual(s.whyCautious.filter((l) => /Stack listed|Stack is only listed|Skills: Go, Kafka/.test(l)), [], `verdict ${verdict}`);
        assert.deepEqual(s.whyStrong.filter((l) => /Stack listed|Skills: Go, Kafka/.test(l)), [], `verdict ${verdict}`);
        assert.deepEqual(s.redFlags, [], 'nothing fired, so no risk is listed');
    }
});

test('a red flag that fired is listed once, from the gated flag with its quote, not again from its rule row', () => {
    const s = buildRecruiterSummary(gatedResult({
        field_matches: [
            { rule_id: 'RF9', match: 'pass', criteria_checked: 'skills lists stack, no role uses it', value_from_resume: 'Skills: Go, Kafka, Kubernetes', note: 'Stack is only listed.' },
        ],
        evidence_items: [item('RF9', 'pass')],
        red_flags: [{ rule_id: 'RF9', note: 'Kafka and Kubernetes are listed as skills but no role uses them.', evidence_quote: 'Skills: Go, Kafka, Kubernetes', verification_level: 'exact' }],
    }), { candidateName: 'Jane Doe', rubricConfig: GATED() });
    const mentions = s.whyCautious.filter((l) => /Kafka and Kubernetes are listed/.test(l));
    assert.equal(mentions.length, 1);
    assert.equal(s.whyCautious.filter((l) => /Stack listed but never used/.test(l)).length, 0);
    assert.equal(s.redFlags.length, 1);
    assert.equal(s.redFlags[0].quote, 'Skills: Go, Kafka, Kubernetes');
});

test('a v1 rubric (risk checks only in scoring_rubric) treats red flags the same way', () => {
    const cfg = {
        scoring_rubric: {
            baseline_checks: [{ rule_id: 'R1', check: 'At least 3 years of backend engineering experience', reject_if_missing: false, weight: 10 }],
            p0_weights: [{ rule_id: 'P1', signal: 'Owned a service end to end', weight: 100 }],
            red_flag_checks: [{ rule_id: 'RF1', check: 'Passive contribution language' }],
        },
    };
    const s = buildRecruiterSummary({
        classification: 'Baseline', overall_score: 50, p0_score: 50, confidence: 'high',
        field_matches: [
            { rule_id: 'R1', match: 'fail', criteria_checked: '3 years', value_from_resume: 'Intern 2025', note: 'Only an internship.' },
            { rule_id: 'RF1', match: 'fail', criteria_checked: 'Passive contribution language', value_from_resume: 'Helped with tasks', note: 'Not found.' },
        ],
        red_flags: [],
    }, { candidateName: 'Jane Doe', rubricConfig: cfg });
    assert.ok(s.whyCautious.some((l) => /Only an internship/.test(l)), 'a real gap is still listed');
    assert.equal(s.whyCautious.some((l) => /Passive contribution|Not found/.test(l)), false);
});


test('experience line: months of internship inside the dated total are named, so 5 years never reads as 5 years of employment', () => {
    const s = buildRecruiterSummary(gatedResult(), {
        candidateName: 'X', rubricConfig: GATED(),
        facts: { total_experience_years: 9.2, total_experience_source: 'role_dates', internship_months: 8 },
    });
    assert.equal(lineOf(s, 'Experience:'), 'Experience: 9.2 years from role dates (includes 8 months of internship) against 7 required — met.');
    const none = buildRecruiterSummary(gatedResult(), {
        candidateName: 'X', rubricConfig: GATED(),
        facts: { total_experience_years: 9.2, total_experience_source: 'role_dates' },
    });
    assert.equal(lineOf(none, 'Experience:'), 'Experience: 9.2 years from role dates against 7 required — met.');
});


test('skill line: names three at most and counts the rest, so "4 not met" never sits beside three names', () => {
    const cfg = GATED();
    const s = buildRecruiterSummary(gatedResult({
        evidence_items: [item('S1', 'fail'), item('S2', 'fail'), item('S3', 'fail'), item('S4', 'fail')],
    }), { candidateName: 'Jane Doe', rubricConfig: cfg });
    assert.match(lineOf(s, 'Skill checks:'), /^Skill checks: 0 met, 0 partly met, 4 not met\. Not met: Go in production; Kafka in production; Kubernetes in production; and 1 more\.$/);
});
