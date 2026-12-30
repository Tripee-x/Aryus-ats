'use strict';

// The audit is only worth running if each check can actually fail. Each test builds a clean row through the real builders, shows it
// passes, then breaks exactly one thing and shows the matching check (and only that one) names it.

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildRecruiterSummary } = require('../services/screening/recruiterSummary');
const { buildApplicationScoreCopy } = require('../utils/advancedAtsDisplay');
const { ruleCoversItem } = require('../services/screening/jdCoverage');
const { auditApplication, independentMarks, numbersIn, summarise, parseCliArgs } = require('./summaryAudit');

const dslRules = [
    { rule_id: 'R1', type: 'baseline', label: 'Backend work in production', weight: 40, status: 'active', description: 'A role shows backend services in production. PARTIAL if: side projects. FAILS if: none.' },
    { rule_id: 'R2', type: 'baseline', label: 'Go services', weight: 30, status: 'active', evaluator: 'deterministic', description: 'A role shows Go services. FAILS if: Go only in the skills list.', predicate: { type: 'corroborated', any_of: ['Go'], in: 'work_experience' } },
    { rule_id: 'P1', type: 'p0', label: 'Owned a service end to end', weight: 30, status: 'active', description: 'A role shows owning a service. PARTIAL if: a component.' },
];
const rubricRules = dslRules.map((r) => ({ ruleId: r.rule_id, type: r.type, description: r.description, weight: r.weight, status: 'active' }));
const perRule = [
    { rule_id: 'R1', rule_type: 'baseline', weight: 40, verdict: 'pass', earned: 40, counted: true },
    { rule_id: 'R2', rule_type: 'baseline', weight: 30, verdict: 'fail', earned: 0, counted: true },
    { rule_id: 'P1', rule_type: 'p0', weight: 30, verdict: 'partial', earned: 15, counted: true },
];
const facts = { skills: ['Go', 'Node.js'], work_experience: [{ description: 'Ran the billing service.' }], projects: [] };

const build = ({ findings = [], needsReview = false, jobSkills = ['Go', 'Node.js'] } = {}) => {
    const result = {
        classification: 'Baseline', overall_score: 40, p0_score: 55, confidence: 'high', needs_human_review: needsReview,
        score_metrics: { per_rule: perRule, coverage: 1, thresholds: { graded: true, p0_threshold: 72 }, cap_reason: 'score_below_threshold', red_flag_penalty: 0, realized_score: 55 },
        field_matches: [{ rule_id: 'R1', match: 'pass', value_from_resume: 'Ran the billing service.' }, { rule_id: 'P1', match: 'partial', value_from_resume: 'Owned a component.' }],
        evidence_items: [
            { rule_id: 'R1', verdict: 'pass', evidence_quote: 'Ran the billing service.', quote_verified: true, verification_level: 'exact', evaluator: 'model' },
            { rule_id: 'R2', verdict: 'fail', evidence_quote: 'Go appears only in the skills list.', quote_verified: null, verification_level: 'computed', evaluator: 'deterministic' },
            { rule_id: 'P1', verdict: 'partial', evidence_quote: 'Owned a component.', quote_verified: true, verification_level: 'exact', evaluator: 'model' },
        ],
        red_flags: [], strengths: [], baseline_failures: [], baseline_review_notes: [],
    };
    const summaryJson = buildRecruiterSummary(result, { candidateName: 'Zoya', rubricConfig: { rubric_dsl: { rules: dslRules } }, integrityFindings: findings });
    const score = {
        id: 'row', overallScore: 40, p0Score: 55, classification: 'Baseline', needsHumanReview: needsReview || findings.length > 0,
        integrityJson: findings, scoreMetricsJson: result.score_metrics, summaryJson, resumeQualityJson: {}, lensJson: null, parsedFacts: facts,
    };
    const copy = buildApplicationScoreCopy({ score, rubricRules, rubricDslRules: dslRules, parsedResumeJson: facts, jobSkills });
    return { score, copy, rules: dslRules, jobSkills, reportScore: 55, queueScore: 55, covers: (rule, skill) => ruleCoversItem(rule, { kind: 'skill', text: skill }) };
};

const checksOf = (ctx) => [...new Set(auditApplication(ctx).violations.map((v) => v.check))];
const clone = (v) => JSON.parse(JSON.stringify(v));

test('a clean row built by the real code has no violation', () => {
    const out = auditApplication(build());
    assert.deepEqual(out.violations, []);
    assert.equal(out.applicable.reconcile, true);
});

test('(i) an empty section with no sentence, or a section that says "none" while marks were lost, is named', () => {
    const ctx = build();
    ctx.copy.atsBreakdown.technical.concerns = [];
    ctx.copy.atsBreakdown.technical.concernsEmptyText = '';
    assert.deepEqual(checksOf(ctx), ['emptySection']);
    const contradicts = build();
    contradicts.copy.atsBreakdown.technical.concerns = [];
    contradicts.copy.atsBreakdown.technical.concernsEmptyText = 'No concerns.';
    assert.match(auditApplication(contradicts).violations[0].detail, /says there is nothing, but marks were lost/);
    // The line the old code wrote into the list itself is a statement of "none", held to the same test.
    const legacy = build();
    legacy.copy.atsBreakdown.technical.concerns = ['No concerns recorded.'];
    legacy.copy.atsBreakdown.technical.concernsEmptyText = '';
    assert.deepEqual(checksOf(legacy), ['emptySection']);
});

test('(ii) marks that do not add up to the shown number, or a missing one-line reconciliation, are named', () => {
    const ctx = build();
    ctx.copy.atsBreakdown.scoreExplanation.lower = ctx.copy.atsBreakdown.scoreExplanation.lower.slice(1);
    assert.deepEqual(checksOf(ctx), ['reconcile']);
    const noLine = build();
    noLine.copy.atsBreakdown.scoreExplanation.line = 'Some marks were lost.';
    assert.match(auditApplication(noLine).violations[0].detail, /one-line reconciliation/);
    const gone = build();
    delete gone.copy.atsBreakdown.scoreExplanation;
    assert.ok(checksOf(gone).includes('reconcile'), 'no accounting at all while marks are lost');
});

test('(iii) a row sent for review with no reason sentence is named', () => {
    const ctx = build({ needsReview: true });
    assert.deepEqual(auditApplication(ctx).violations, [], 'the real code gives it the generic sentence at least');
    assert.equal(auditApplication(ctx).info.genericReviewReason, true);
    ctx.copy.atsBreakdown.reviewNeeded = [];
    assert.deepEqual(checksOf(ctx), ['reviewReason']);
});

test('(iv) "Nothing flagged" beside an integrity finding is named', () => {
    const finding = { type: 'jd_mirroring', severity: 'medium', message: 'The resume mirrors the job description.' };
    const ctx = build({ findings: [finding] });
    assert.deepEqual(auditApplication(ctx).violations, []);
    ctx.copy.atsBreakdown.keyPoints = [...ctx.copy.atsBreakdown.keyPoints.slice(0, -1), 'Nothing flagged — all clear.'];
    assert.deepEqual(checksOf(ctx), ['nothingFlagged']);
});

test('(v) a pill that contradicts a rule verdict is named; a partial verdict is silent', () => {
    const matched = build();
    matched.copy.matched = ['Go'];
    matched.copy.missing = [];
    assert.deepEqual(checksOf(matched), ['chips']);
    const missing = build();
    missing.copy.matched = [];
    missing.copy.missing = ['Backend'];
    missing.facts = { skills: ['Backend'], work_experience: [{ description: 'Ran the billing service. Backend work.' }] };
    missing.score.parsedFacts = missing.facts;
    // "Backend" is covered by R1 (passed): missing contradicts it.
    assert.deepEqual(checksOf(missing), ['chips']);
    // The real code never contradicts itself.
    const real = build();
    assert.deepEqual(real.copy.missing, ['Go']);
});

test('(vi) two numbers for one score, or a band word with no number, are named', () => {
    const banded = build();
    banded.copy.atsScore = 40;
    assert.deepEqual(checksOf(banded), ['oneNumber']);
    assert.match(auditApplication(banded).violations[0].detail, /application\.atsScore is 40/);
    const word = build();
    word.score.summaryJson.oneLine = 'Partial match — Ran the billing service.';
    word.copy.aiSummary = 'Partial match — Ran the billing service.';
    assert.deepEqual(checksOf(word), ['oneNumber']);
    const text = build();
    text.score.summaryJson.headline = 'Zoya: 40/100, partial match.';
    assert.deepEqual(checksOf(text), ['oneNumber']);
    const pdf = build();
    pdf.reportScore = 40;
    assert.match(auditApplication(pdf).violations[0].detail, /pdf verdict\.score is 40/);
});

test('a row with no computed score or no per-rule marks is not applicable, never a pass', () => {
    const ctx = build();
    ctx.score = { ...ctx.score, p0Score: null, scoreMetricsJson: null };
    ctx.copy = { ...ctx.copy, atsBreakdown: clone(ctx.copy.atsBreakdown) };
    const out = auditApplication(ctx);
    assert.equal(out.applicable.oneNumber, false);
    assert.equal(out.applicable.reconcile, false);
    assert.equal(out.applicable.chips, false);
});

test('independentMarks rescales to 100 whatever the rubric weights add to, and a v1 rubric ignores the undecided', () => {
    const graded = independentMarks({ thresholds: { graded: true }, per_rule: [{ rule_id: 'a', weight: 33, earned: 33, counted: true }, { rule_id: 'b', weight: 66, earned: 0, counted: true }] });
    assert.ok(Math.abs(graded.earned - 33.3) < 0.1 && Math.abs(graded.lost - 66.7) < 0.1);
    const v1 = independentMarks({ thresholds: { graded: false }, per_rule: [{ rule_id: 'a', weight: 50, earned: 50, counted: true }, { rule_id: 'b', weight: 50, earned: 0, counted: false }] });
    assert.equal(Math.round(v1.earned), 100);
    assert.equal(independentMarks({}), null);
});

test('the summary counts violations per check and, anonymised, keeps no file name', () => {
    const records = [
        { file: 'a.pdf', audited: true, applicable: { oneNumber: true }, violations: [{ check: 'oneNumber', detail: 'x' }, { check: 'oneNumber', detail: 'y' }], info: {} },
        { file: 'b.pdf', audited: true, applicable: { oneNumber: true }, violations: [], info: { genericReviewReason: true } },
        { file: 'c.pdf', audited: false, reason: 'not replayable' },
    ];
    const s = summarise(records, { samples: 2, anonymise: true });
    assert.equal(s.totalViolations, 2);
    assert.equal(s.applicationsWithAViolation, 1);
    assert.equal(s.byCheck.oneNumber.violations, 2);
    assert.equal(s.genericReviewReasons, 1);
    assert.equal(s.notAudited, 1);
    assert.deepEqual(s.byCheck.oneNumber.examples, [], 'no candidate text when anonymised');
    assert.ok(!JSON.stringify(s).includes('.pdf'));
    assert.deepEqual(numbersIn('78/100 and 5 out of 100, bar of 72'), [78, 5]);
});

test('the command line needs a database and a job, and understands --anonymise and --samples', () => {
    assert.throws(() => parseCliArgs(['--db', 'x']), /usage/);
    const args = parseCliArgs(['--db', 'postgresql://x/y', '--job', 'all', '--anonymise', '--samples', '3', '--override', 'a=1', 'b=2']);
    assert.equal(args.anonymise, true);
    assert.equal(args.samples, 3);
    assert.deepEqual(args.overrides, ['a=1', 'b=2']);
});
