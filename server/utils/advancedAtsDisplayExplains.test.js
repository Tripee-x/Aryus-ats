'use strict';

// What the candidate page and the applicants list read for a score: one number, a complete
// explanation of it, review reasons, "Needs verification" and skill pills decided by the rules. Old stored cards still render.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    buildAdvancedAtsBreakdown, buildAdvancedSkillLists, buildApplicationScoreCopy, ATS_DISPLAY_VERSION,
} = require('./advancedAtsDisplay');
const { SUMMARY_VERSION } = require('../services/screening/recruiterSummary');

const perRule = [
    { rule_id: 'R1', rule_type: 'baseline', weight: 40, verdict: 'pass', earned: 40, counted: true },
    { rule_id: 'R2', rule_type: 'baseline', weight: 20, verdict: 'fail', earned: 0, counted: true },
    { rule_id: 'R3', rule_type: 'baseline', weight: 20, verdict: 'partial', earned: 10, counted: true },
    { rule_id: 'P1', rule_type: 'p0', weight: 20, verdict: 'pass', earned: 20, counted: true },
];

const dslRules = [
    { rule_id: 'R1', type: 'baseline', label: 'Node.js and NestJS services', weight: 40, status: 'active', description: 'A role shows Node.js services in production.', predicate: { type: 'corroborated', any_of: ['Node.js', 'NestJS'], in: 'work_experience' }, evaluator: 'deterministic' },
    { rule_id: 'R2', type: 'baseline', label: 'Go services', weight: 20, status: 'active', description: 'A role shows Go services in production. FAILS if: Go only in the skills list.', predicate: { type: 'corroborated', any_of: ['Go'], in: 'work_experience' }, evaluator: 'deterministic' },
    { rule_id: 'R3', type: 'baseline', label: 'Frontend work in React or Svelte', weight: 20, status: 'active', description: 'A role shows frontend work in React or Svelte.', evaluator: 'llm' },
    { rule_id: 'P1', type: 'p0', label: 'Owned a payments service end to end', weight: 20, status: 'active', description: 'A role shows owning a payments service with Kafka and AWS behind it.', evaluator: 'llm' },
];
const rubricRules = dslRules.map((r) => ({ ruleId: r.rule_id, type: r.type, description: r.description, weight: r.weight, status: 'active', hardFilter: false }));

const contributions = [
    { ruleId: 'R1', label: 'Node.js and NestJS services', kind: 'Essential', quote: 'Built the billing API in NestJS.', computed: false, verification: 'Quoted from the resume' },
    { ruleId: 'R2', label: 'Go services', kind: 'Essential', quote: 'Go appears only in the skills list; no work_experience entry describes doing it.', computed: true },
    { ruleId: 'R3', label: 'Frontend work in React or Svelte', kind: 'Essential', quote: 'Filled in on a few React screens for the admin.', computed: false },
    { ruleId: 'P1', label: 'Owned a payments service end to end', kind: 'Core signal', quote: 'Owned the payments service.', computed: false },
];

const scoreRow = (over = {}) => ({
    id: 'score-1',
    overallScore: 52,
    p0Score: 60,
    classification: 'Baseline',
    needsHumanReview: false,
    mustHaveCredit: 0.6,
    integrityJson: [],
    scoreMetricsJson: { per_rule: perRule, thresholds: { graded: true, p0_threshold: 72 }, red_flag_penalty: 0, realized_score: 60, failed_stated_must_haves: [] },
    resumeQualityJson: { ambiguities: [] },
    lensJson: null,
    summaryJson: {
        summaryVersion: SUMMARY_VERSION,
        reason: '60/100. Below the strong-match bar of 72 — a reasonable fit, not a standout.',
        oneLine: '60/100: meets 1 of 3 requirements, 1 partly; missing Go services',
        whyStrong: ['Node.js and NestJS services — “Built the billing API in NestJS.” (+40 marks)'],
        whyCautious: ['Not met: Go services. Go appears only in the skills list. (-20 marks)'],
        redFlags: [], mustHaves: [], reviewNeeded: [], requirementNotes: [], contributions,
        keyPoints: ['60/100. Below the strong-match bar of 72.', 'x', 'y', 'z', 'Nothing flagged — all clear.'],
    },
    ...over,
});

const facts = {
    skills: ['Node.js', 'NestJS', 'Go', 'React', 'AWS', 'Kafka', 'JavaScript'],
    work_experience: [{ description: 'Built the billing API in NestJS and React. Ran Kafka consumers on AWS.' }],
    projects: [],
};

test('a rule that passed on one alternative does not vouch for the one the resume never mentions', () => {
    const out = chips(['React', 'Svelte'], {}, facts);
    assert.ok(out.matched.includes('React'));
    assert.ok(out.missing.includes('Svelte'), JSON.stringify(out));
    const r3pass = chips(['React', 'Svelte'], { scoreMetricsJson: { ...scoreRow().scoreMetricsJson, per_rule: perRule.map((p) => (p.rule_id === 'R3' ? { ...p, verdict: 'pass', earned: 20 } : p)) } }, facts);
    assert.deepEqual([r3pass.matched.includes('React'), r3pass.missing.includes('Svelte')], [true, true]);
});

test('a passed rule named after one skill shows it as matched, even when the resume never uses the words', () => {
    const rule = { rule_id: 'R4', type: 'baseline', label: 'Distributed systems work', weight: 4, status: 'active', description: 'A role shows work on distributed systems.', evaluator: 'llm' };
    const listed = (verdict, change = {}) => buildAdvancedSkillLists(
        scoreRow({ scoreMetricsJson: { per_rule: [{ rule_id: 'R4', verdict, counted: true }] } }), [], ['Distributed Systems'], facts, [{ ...rule, ...change }]).matched.length === 1;
    assert.deepEqual(['pass', 'partial', 'fail'].map((v) => listed(v)), [true, false, false]);
    assert.equal(listed('pass', { label: 'Distributed systems or batch work' }), false);
    assert.equal(listed('pass', { predicate: { type: 'corroborated', any_of: ['Distributed Systems', 'Kafka'] } }), false);
});

// ── One number ─────────────────────────────────────────────────────────────────

test('the application row stores the computed score, the number the ring shows, not the banded one', () => {
    const copy = buildApplicationScoreCopy({ score: scoreRow(), rubricRules, rubricDslRules: dslRules, parsedResumeJson: facts, jobSkills: ['Go'] });
    assert.equal(copy.atsScore, 60);
    assert.equal(copy.atsBreakdown.p0Score, 60);
    assert.equal(copy.atsBreakdown.technical.score, 60);
    assert.equal(copy.aiSummary, '60/100: meets 1 of 3 requirements, 1 partly; missing Go services');
    assert.equal(copy.atsBreakdown.displayVersion, ATS_DISPLAY_VERSION);
});

test('a score with no computed number (the legacy engine) keeps its banded one, labelled legacy on screen', () => {
    const copy = buildApplicationScoreCopy({ score: scoreRow({ p0Score: null, scoreMetricsJson: null, summaryJson: { oneLine: 'Partial match — fine.' } }), rubricRules: [], parsedResumeJson: null, jobSkills: [] });
    assert.equal(copy.atsScore, 52);
    assert.equal(copy.aiSummary, 'Partial match — fine.', 'no computed number to put in front');
});

// ── The breakdown ──────────────────────────────────────────────────────────────

test('the breakdown carries the explanation, and lists never come out empty without a sentence saying why', () => {
    const b = buildAdvancedAtsBreakdown(scoreRow(), rubricRules, facts, {});
    assert.equal(b.scoreExplanation.line, '60 of 100: 40 marks lost, listed below.');
    assert.equal(b.technical.pros.length, 1);
    assert.equal(b.technical.prosEmptyText, '');
    assert.equal(b.technical.concerns.length, 1);
    assert.deepEqual(b.needsVerification, []);
    // Nothing earned, nothing lost, nothing flagged: each list is empty and says why.
    const empty = buildAdvancedAtsBreakdown(scoreRow({
        summaryJson: { summaryVersion: SUMMARY_VERSION, reason: '100/100. Met every criterion for this role.', whyStrong: [], whyCautious: [], redFlags: [], keyPoints: [], contributions },
        scoreMetricsJson: { per_rule: perRule.map((p) => ({ ...p, verdict: 'pass', earned: p.weight })), thresholds: { graded: true } },
        p0Score: 100,
    }), rubricRules, facts, {});
    assert.deepEqual(empty.technical.concerns, []);
    assert.match(empty.technical.concernsEmptyText, /^No marks were lost/);
    assert.match(empty.hr.concernsEmptyText, /^No risk signal fired/);
    assert.ok(empty.hr.careerGap && empty.hr.educationGap && empty.hr.consistency);
});

test('integrity findings are on the Risk Checks card, a row sent for review lists why, and "Nothing flagged" never stands beside them', () => {
    const findings = [
        { type: 'jd_mirroring', severity: 'medium', message: '69% of the job description\'s distinctive phrasing appears verbatim in this resume.' },
        { type: 'experience_inconsistent', severity: 'medium', message: 'Resume states 12 years of experience, but the dated roles account for about 4.2 years.', claimed_years: 12, dated_years: 4.2, direction: 'overstated' },
    ];
    const b = buildAdvancedAtsBreakdown(scoreRow({ needsHumanReview: true, integrityJson: findings }), rubricRules, facts, {});
    assert.equal(b.hr.concerns.length, 2);
    assert.ok(b.reviewNeeded.length >= 1, 'a stored summary written before the reasons were listed is completed from the row');
    assert.equal(b.needsVerification.length, 1);
    assert.match(b.needsVerification[0], /^Needs verification: Resume states 12 years of experience.*Claimed 12 years, dated 4\.2 years\./);
    assert.ok(!b.keyPoints.some((k) => /^Nothing flagged/.test(k)), JSON.stringify(b.keyPoints));
    assert.match(b.keyPoints[b.keyPoints.length - 1], /^Worth knowing: 69% of the job description/);
});

test('a card written before summary version 5 still renders: re-expressed from its stored marks, number in front, legacy notes in current wording', () => {
    const old = scoreRow({
        needsHumanReview: true,
        summaryJson: {
            summaryVersion: 4,
            reason: 'Missing something the job description itself lists as a requirement.',
            oneLine: 'Partial match — Built the billing API.',
            whyStrong: [], whyCautious: [], redFlags: [], mustHaves: [], requirementNotes: [], contributions: contributions.map(({ label, ...c }) => ({ ...c, requirement: `${label}. PARTIAL if: nothing.` })),
            reviewNeeded: ['Automatically rejected: a computed requirement failed — this did not need a human to confirm it.'],
            keyPoints: ['Partial match — old words.', 'Worth knowing: A 9-month gap.'],
        },
    });
    const copy = buildApplicationScoreCopy({ score: old, rubricRules, rubricDslRules: dslRules, parsedResumeJson: facts, jobSkills: [] });
    const b = copy.atsBreakdown;
    assert.equal(copy.atsScore, 60);
    assert.match(b.technical.mappingSummary, /^60\/100: Missing something the job description itself lists/);
    assert.equal(copy.aiSummary, '60/100: Partial match — Built the billing API.', 'a band word never stands without the number');
    assert.ok(b.scoreExplanation, 'rebuilt from the stored per-rule marks');
    assert.equal(b.scoreExplanation.higher[0].ruleId, 'R1');
    assert.ok(b.technical.pros.length > 0 && b.technical.concerns.length > 0, 'the old empty lists are completed from the marks');
    assert.ok(b.technical.concerns.some((c) => /^Not met: Go services\./.test(c)));
    assert.deepEqual(b.keyPoints, ['Worth knowing: A 9-month gap.'], 'only the added-facts line of an old card is printed');
    assert.ok(b.reviewNeeded.every((r) => !/reject/i.test(r)), JSON.stringify(b.reviewNeeded));
});

test('a stored breakdown from the previous display version is stale, so every row is rebuilt once on read', () => {
    assert.ok(ATS_DISPLAY_VERSION >= 3);
});

// ── Skill pills from rule evidence ─────────────────────────────────────────────

const chips = (jobSkills, over = {}, resume = facts) => buildAdvancedSkillLists(scoreRow(over), rubricRules, jobSkills, resume, dslRules);

test('a skill a rule failed is missing even when it sits in the skills list; a skill a rule passed is matched', () => {
    const out = chips(['Go', 'Node.js', 'NestJS']);
    assert.deepEqual(out.missing, ['Go'], 'Go is listed under skills, but the rule that checks it failed: skills list only');
    assert.deepEqual(out.matched, ['Node.js', 'NestJS']);
});

test('a partly passed rule matches the skill its passage shows, and not the alternative it does not', () => {
    const out = chips(['React', 'Svelte']);
    assert.deepEqual(out.matched, ['React']);
    assert.deepEqual(out.missing, ['Svelte']);
});

test('a skill no rule checks falls back to the text match, and a core signal\'s passing mention neither adds nor removes it', () => {
    // Kafka and AWS are named only in a core-signal's prose (P1, passed): they are matched by the text match.
    const out = chips(['Kafka', 'AWS', 'Redis']);
    assert.deepEqual(out.matched, ['Kafka', 'AWS']);
    assert.deepEqual(out.missing, ['Redis']);
    // A core signal that FAILED does not call a technology it merely names missing.
    const failedSignal = scoreRow({ scoreMetricsJson: { ...scoreRow().scoreMetricsJson, per_rule: perRule.map((p) => (p.rule_id === 'P1' ? { ...p, verdict: 'fail', earned: 0 } : p)) } });
    assert.deepEqual(chips(['Kafka'], failedSignal).matched, ['Kafka']);
});

test('a rule that could not decide does not decide its skill, and with no per-rule marks the text match is all there is', () => {
    const undecided = scoreRow({ scoreMetricsJson: { ...scoreRow().scoreMetricsJson, per_rule: perRule.map((p) => (p.rule_id === 'R2' ? { ...p, verdict: 'needs_review', counted: false, earned: 0 } : p)) } });
    assert.deepEqual(chips(['Go'], undecided).matched, ['Go']);
    const none = scoreRow({ scoreMetricsJson: null });
    assert.deepEqual(chips(['Go'], none).matched, ['Go']);
});

test('a skill only named by a rule the recruiter switched off is not a pill at all', () => {
    const off = rubricRules.map((r) => (r.ruleId === 'R2' ? { ...r, weight: 0 } : r));
    const out = buildAdvancedSkillLists(scoreRow(), off, ['Go', 'Node.js'], facts, null);
    assert.deepEqual(out.matched.concat(out.missing).includes('Go'), false);
});
