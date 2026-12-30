const test = require('node:test');
const assert = require('node:assert/strict');
const { buildCandidateReportModel } = require('./candidateReportModel');
const { SUMMARY_VERSION } = require('../screening/recruiterSummary');

const fixture = () => ({
    application: {
        id: 'app-1',
        candidate: { name: 'Meera Raghavan' },
        job: { title: 'Senior Backend Engineer', description: 'SECRET JD TEXT that must never appear' },
        resumeText: 'SECRET RESUME TEXT that must never appear',
    },
    score: {
        id: 'score-1',
        totalScore: 78,
        p0Score: 74,
        modelUsed: 'deepseek-v4-flash',
        summaryJson: {
            redFlags: [{ note: 'Nine month gap', evidence_quote: 'Jan 2023 - Oct 2023', score_penalty: 5 }],
            recruiterSummary: ['Line one', 'Line two'],
            domainProximity: 'Adjacent: payments, not lending',
            ownershipArc: 'IC to tech lead over 6 years',
            craftSignals: 'Shipped an idempotent ledger',
        },
    },
    rubric: {
        version: 3,
        rubricDsl: {
            rules: [
                { rule_id: 'P1', type: 'p0', criteria: '5+ years backend', weight: 30, status: 'active' },
                { rule_id: 'P2', type: 'p0', criteria: 'Kafka in production', weight: 20, status: 'active' },
                { rule_id: 'B1', type: 'baseline', criteria: 'Bachelors degree', weight: 0, status: 'active' },
                { rule_id: 'D1', type: 'p0', criteria: 'Disabled rule', weight: 10, status: 'disabled' },
            ],
        },
    },
});

const requirementsOf = (model) => model.criteria.map((c) => c.requirement);

test('the report NEVER contains the job description or the raw resume', () => {
    const model = buildCandidateReportModel(fixture());
    const serialised = JSON.stringify(model);
    assert.ok(!serialised.includes('SECRET JD TEXT'), 'the JD leaked into the report model');
    assert.ok(!serialised.includes('SECRET RESUME TEXT'), 'the raw resume leaked into the report model');
});

test('facts contribute only their three experience figures, never resume text', () => {
    const f = fixture();
    f.application.parsedResumeJson = {
        name: 'SECRET PARSED NAME',
        work_experience: [{ company: 'SECRET COMPANY', description: 'SECRET DUTIES' }],
        skills: ['SECRET SKILL'],
        total_experience_years: 5.2,
        stated_experience_years: 4,
        total_experience_source: 'role_dates',
    };
    const serialised = JSON.stringify(buildCandidateReportModel(f));
    assert.ok(!/SECRET/.test(serialised), 'parsed resume facts leaked into the report model');
});

test('the header carries who, what role, and which rubric version scored them', () => {
    const model = buildCandidateReportModel(fixture());
    assert.equal(model.header.candidateName, 'Meera Raghavan');
    assert.equal(model.header.jobTitle, 'Senior Backend Engineer');
    assert.equal(model.header.rubricVersion, 3);
    assert.equal(model.header.modelUsed, 'deepseek-v4-flash');
});

test('the headline is the P0 score from headlineScore(), never the banded total', () => {
    const model = buildCandidateReportModel(fixture());
    // The fixture carries a banded total (78) and a p0Score (74): the recruiter's number is 74.
    assert.equal(model.verdict.score, 74);
    assert.notEqual(model.verdict.score, 78);
    assert.equal(typeof model.verdict.tone, 'string');
    assert.ok(model.verdict.tone.length > 0);
});

test('a weight-0 or disabled requirement is not reported — finding 21', () => {
    const model = buildCandidateReportModel(fixture());
    const reported = requirementsOf(model);
    assert.ok(reported.some((r) => /5\+ years backend/.test(r)));
    assert.ok(!reported.some((r) => /Disabled rule/.test(r)), 'a disabled rule must not appear');
    assert.ok(!reported.some((r) => /Bachelors degree/.test(r)), 'an explicit weight-0 rule must not appear');
});

test('a risk signal carries its own verified quote, because an unquoted risk is an allegation', () => {
    const model = buildCandidateReportModel(fixture());
    assert.equal(model.risks.length, 1);
    assert.equal(model.risks[0].quote, 'Jan 2023 - Oct 2023');
    assert.equal(model.risks[0].penalty, 5);
});

test('a score with no summary does not throw — it reports what it has', () => {
    const f = fixture();
    f.score.summaryJson = null;
    const model = buildCandidateReportModel(f);
    assert.equal(model.verdict.score, 74);
    assert.deepEqual(model.risks, []);
    assert.deepEqual(model.recruiterRead, []);
});

// ── The real production shapes ─────────────────────────────────────────────

test('REAL SHAPE — rules live under rubricDsl.rubric_dsl.rules with a description field, not rubricDsl.rules with criteria', () => {
    const f = fixture();
    f.rubric = {
        version: 5,
        rubricDsl: {
            rubric_dsl: {
                rules: [
                    { rule_id: 'P1', type: 'p0', description: '5+ years backend', weight: 30, status: 'active' },
                    { rule_id: 'D1', type: 'p0', description: 'Disabled rule', weight: 10, status: 'disabled' },
                ],
            },
        },
    };
    const model = buildCandidateReportModel(f);
    const reported = requirementsOf(model);
    assert.ok(reported.some((r) => /5\+ years backend/.test(r)), 'a real-shape considered rule must still surface');
    assert.ok(!reported.some((r) => /Disabled rule/.test(r)), 'a disabled real-shape rule must still be excluded');
});

test('REAL SHAPE — narrative reads CandidateScore.lensJson (snake_case), not summaryJson camelCase', () => {
    const f = fixture();
    f.score.summaryJson = { redFlags: [] };
    f.score.lensJson = {
        ownership_arc: 'IC to tech lead over 6 years',
        domain_proximity: 'Adjacent: payments, not lending',
        craft_signals: 'Shipped an idempotent ledger',
    };
    const model = buildCandidateReportModel(f);
    assert.equal(model.narrative.ownershipArc, 'IC to tech lead over 6 years');
    assert.equal(model.narrative.domainProximity, 'Adjacent: payments, not lending');
    assert.equal(model.narrative.craftSignals, 'Shipped an idempotent ledger');
});

test('REAL SHAPE — a persisted red flag carries `quote`, not `evidence_quote`, and no per-flag penalty field exists', () => {
    const f = fixture();
    f.score.summaryJson = {
        redFlags: [{ note: 'Nine month gap', quote: 'Jan 2023 - Oct 2023', verification: 'Verified' }],
        scoreBasis: { realized: 62, evaluated: 80, redFlagPenalty: 5, evaluatedWeight: 50, totalWeight: 60 },
    };
    delete f.score.modelUsed;
    f.score.modelInfo = { model: 'deepseek-v4-flash', provider: 'deepseek' };
    const model = buildCandidateReportModel(f);
    assert.equal(model.risks.length, 1);
    assert.equal(model.risks[0].quote, 'Jan 2023 - Oct 2023', 'must read the real `quote` field, not only `evidence_quote`');
    assert.equal(model.risks[0].penalty, null, 'a real red flag has no per-item penalty — reporting one would be invented');
    assert.equal(model.header.modelUsed, 'deepseek-v4-flash');
    assert.equal(model.scores.realised, 62);
    assert.equal(model.scores.evaluated, 80);
});

test('finiteOrNull must return null for null/undefined, not coerce to 0 — refused/unassessed candidates', () => {
    const f = fixture();
    f.score.totalScore = null;
    f.score.overallScore = null;
    f.score.p0Score = null;
    f.score.summaryJson = {
        redFlags: [],
        scoreBasis: { realized: null, evaluated: null },
    };
    const model = buildCandidateReportModel(f);
    assert.equal(model.verdict.score, null, 'verdict.score must stay null for refused candidates, not become 0');
    assert.equal(model.scores.p0, null, 'scores.p0 must stay null when p0Score is null');
    assert.equal(model.scores.realised, null, 'scores.realised must stay null when scoreBasis.realized is null');
    assert.equal(model.scores.evaluated, null, 'scores.evaluated must stay null when scoreBasis.evaluated is null');
});

// ── What is displayed is what was decided ───────────────────────────────────

// A real-shaped score: per_rule verdicts in scoreMetricsJson, the summary's contributions beside them.
const decidedFixture = () => {
    const f = fixture();
    f.rubric = {
        version: 1,
        rubricDsl: {
            rubric_dsl: {
                rules: [
                    { rule_id: 'R1-years', type: 'baseline', label: 'Hands-on backend career', description: 'FULL TEXT R1 years band. PARTIAL if: near.', weight: 5, status: 'active' },
                    { rule_id: 'R2-api', type: 'baseline', label: 'Built production APIs', description: 'FULL TEXT R2 apis.', weight: 6, status: 'active' },
                    { rule_id: 'P1-own', type: 'p0', label: 'Owned a system end to end', description: 'FULL TEXT P1 ownership.', weight: 26, status: 'active' },
                    { rule_id: 'P2-hard', type: 'p0', label: 'Solved a hard problem', description: 'FULL TEXT P2 hard problem.', weight: 22, status: 'active' },
                    { rule_id: 'P3-scope', type: 'p0', label: 'Scope grew', description: 'FULL TEXT P3 scope.', weight: 15, status: 'active' },
                    { rule_id: 'RF1-stack', type: 'red_flag', label: 'Stack listed but never used', description: 'FULL TEXT RF1 stack.', status: 'active' },
                    {
                        rule_id: 'HF-MIN-YEARS-7', type: 'baseline', hard_filter: true, weight: null, status: 'active',
                        label: '7+ years of experience', description: 'total_experience_years >= 7',
                        predicate: { type: 'min_years', field: 'total_experience_years', value: 7 },
                    },
                ],
            },
        },
    };
    f.score = {
        classification: 'Baseline',
        overallScore: 58,
        p0Score: 66,
        needsHumanReview: false,
        scoreMetricsJson: {
            realized_score: 66,
            thresholds: { p0_threshold: 75 },
            per_rule: [
                { rule_id: 'R1-years', rule_type: 'baseline', weight: 5, verdict: 'partial', earned: 2.5, counted: true },
                { rule_id: 'R2-api', rule_type: 'baseline', weight: 6, verdict: 'pass', earned: 6, counted: true },
                { rule_id: 'P1-own', rule_type: 'p0', weight: 26, verdict: 'partial', earned: 13, counted: true },
                { rule_id: 'P2-hard', rule_type: 'p0', weight: 22, verdict: 'fail', earned: 0, counted: true },
                { rule_id: 'P3-scope', rule_type: 'p0', weight: 15, verdict: 'not_evaluated', earned: 0, counted: false },
            ],
        },
        gateJson: { ceiling: null, coverage: { total: 1, proven: 1, unproven: 0, ratio: 1 } },
        summaryJson: {
            mustHaves: [{ label: '7+ years of experience', status: 'Met', quote: 'total time worked across every role = 10.2 from role dates, at or above the required 7.' }],
            contributions: [
                { ruleId: 'R1-years', status: 'Partly met', quote: 'total time worked across every role = 12, above the 7-10 band.', evaluator: 'deterministic', computed: true },
                { ruleId: 'R2-api', status: 'Met', quote: 'Built the order-tracking API.', evaluator: 'model' },
                { ruleId: 'P1-own', status: 'Partly met', quote: 'Led a nine-member team.', evaluator: 'model' },
                { ruleId: 'P2-hard', status: 'Not met', quote: '', evaluator: 'model' },
            ],
            redFlags: [],
        },
    };
    return f;
};

const criterionByRule = (model, ruleId) => model.criteria.find((c) => c.ruleId === ruleId);

test('a stored partial is shown as Partly met, not Not evidenced', () => {
    const model = buildCandidateReportModel(decidedFixture());
    assert.equal(criterionByRule(model, 'R1-years').stateLabel, 'Partly met');
    assert.equal(criterionByRule(model, 'P1-own').stateLabel, 'Partly met');
    assert.equal(criterionByRule(model, 'R2-api').stateLabel, 'Met');
    assert.equal(criterionByRule(model, 'P2-hard').stateLabel, 'Not met');
    assert.deepEqual(model.counts, { met: 1, partial: 2, notMet: 1, notAssessed: 1, total: 5 });
});

test('Not assessed only when the rule genuinely was not evaluated', () => {
    const model = buildCandidateReportModel(decidedFixture());
    assert.equal(criterionByRule(model, 'P3-scope').state, 'not_assessed');
    assert.equal(criterionByRule(model, 'P3-scope').stateLabel, 'Not assessed');
});

test('no status word is ever printed as evidence; no quote is said plainly', () => {
    const model = buildCandidateReportModel(decidedFixture());
    const noQuote = criterionByRule(model, 'P2-hard').evidence;
    assert.equal(noQuote.kind, 'none');
    assert.equal(noQuote.text, 'No quote recorded for this verdict.');
    for (const c of model.criteria) {
        assert.ok(!/^(Met|Partly met|Not met|Not assessed|Partial|Pass|Fail)$/i.test(c.evidence.text), `${c.ruleId} evidence is a status word`);
    }
    // A computed row says so instead of dressing arithmetic up as a quote.
    const computed = criterionByRule(model, 'R1-years').evidence;
    assert.equal(computed.kind, 'computed');
    assert.match(computed.text, /total time worked/);
    assert.equal(criterionByRule(model, 'R2-api').evidence.kind, 'quote');
    assert.equal(criterionByRule(model, 'R2-api').evidence.text, 'Built the order-tracking API.');
});

test('one labelled headline from headlineScore(): p0Score, band label, threshold; no overallScore', () => {
    const model = buildCandidateReportModel(decidedFixture());
    assert.equal(model.verdict.score, 66);
    assert.equal(model.verdict.bandLabel, 'Partial match');
    assert.equal(model.verdict.label, 'Partial match');
    assert.equal(model.verdict.threshold, 75);
    assert.equal(model.verdict.tone, 'partial', 'drawn by tone; the stored enum is not carried');
    assert.ok(!('band' in model.verdict), 'the stored band code stays out of the report model');
    assert.ok(!JSON.stringify(model.verdict).includes('58'), 'overallScore (58) must not reach the report');
    assert.ok(!/Meets the bar|Below the bar/.test(JSON.stringify(model)));
});

test('needing review is a separate flag, not a replacement for the band', () => {
    const f = decidedFixture();
    f.score.needsHumanReview = true;
    const model = buildCandidateReportModel(f);
    assert.equal(model.verdict.needsReview, true);
    assert.equal(model.verdict.label, 'Partial match');
});

test('the hard filter shows its real gate result, never Unknown', () => {
    const met = buildCandidateReportModel(decidedFixture());
    assert.equal(met.hardRequirements.length, 1);
    assert.equal(met.hardRequirements[0].ruleId, 'HF-MIN-YEARS-7');
    assert.equal(met.hardRequirements[0].state, 'met');
    assert.equal(met.hardRequirements[0].stateLabel, 'Met');
    assert.equal(met.hardRequirements[0].label, '7+ years of experience');
    assert.equal(met.hardRequirements[0].required, 7);
    assert.match(met.hardRequirements[0].detail, /at or above the required 7/);
    assert.equal(met.requirement.notMet, false);
    assert.deepEqual(met.requirement.notes, []);

    const f = decidedFixture();
    f.score.summaryJson.mustHaves = [{ label: '7+ years of experience', status: 'Not met', quote: 'total time worked across every role = 5.2 from role dates, below the required 7.' }];
    f.score.gateJson = { ceiling: 'Reject', coverage: { total: 1, proven: 1, unproven: 0, ratio: 1 } };
    const notMet = buildCandidateReportModel(f);
    assert.equal(notMet.hardRequirements[0].state, 'not_met');
    assert.equal(notMet.hardRequirements[0].stateLabel, 'Not met');
});

test('with no summary entry the gate itself decides', () => {
    const f = decidedFixture();
    f.score.summaryJson.mustHaves = [];
    f.score.gateJson = { ceiling: 'Reject', coverage: { total: 1, proven: 1, unproven: 0, ratio: 1 } };
    assert.equal(buildCandidateReportModel(f).hardRequirements[0].state, 'not_met');
    f.score.gateJson = { ceiling: null, coverage: { total: 1, proven: 1, unproven: 0, ratio: 1 } };
    assert.equal(buildCandidateReportModel(f).hardRequirements[0].state, 'met');
    // Nothing recorded at all: honestly not assessed.
    f.score.gateJson = null;
    assert.equal(buildCandidateReportModel(f).hardRequirements[0].state, 'not_assessed');
});

const lowMatchFixture = () => {
    const f = decidedFixture();
    f.score.classification = 'Reject';
    f.score.p0Score = 3;
    f.score.overallScore = 3;
    f.score.capReason = 'hard_requirement_failed';
    f.score.scoreMetricsJson.realized_score = 11;
    f.score.scoreMetricsJson.cap_reason = 'hard_requirement_failed';
    f.score.gateJson = { ceiling: 'Reject', coverage: { total: 1, proven: 1, unproven: 0, ratio: 1 } };
    f.score.summaryJson.mustHaves = [{ label: '7+ years of experience', status: 'Not met', quote: 'total time worked across every role = 5.2 from role dates, below the required 7.' }];
    f.application.parsedResumeJson = { total_experience_years: 5.2, stated_experience_years: 4, total_experience_source: 'role_dates' };
    return f;
};

test('a low match names the requirement with observed vs required and says the recruiter decides', () => {
    const model = buildCandidateReportModel(lowMatchFixture());
    assert.equal(model.verdict.label, 'Low match');
    assert.equal(model.verdict.score, 3);
    assert.equal(model.requirement.notMet, true);
    assert.deepEqual(model.requirement.notes, [
        'Requirement not met: 7+ years of experience (5.2 years vs 7 required). Only its marks were withheld; the recruiter decides.',
    ]);
    assert.equal(model.requirement.rubricScoreBefore, 11);
    assert.equal(model.hardRequirements[0].observed, 5.2);
    assert.equal(model.verdict.tone, 'low');
    assert.ok(!/reject/i.test(JSON.stringify(model.verdict)), 'the stored Reject enum never reaches the report');
    assert.ok(!/reject/i.test(model.requirement.notes.join(' ')));
});

test('the rubric score before the requirement falls back to the summary basis', () => {
    const f = lowMatchFixture();
    delete f.score.scoreMetricsJson.realized_score;
    f.score.summaryJson.scoreBasis = { realized: 6 };
    assert.equal(buildCandidateReportModel(f).requirement.rubricScoreBefore, 6);
});

test('a miss with no readable rule is still named, never dropped', () => {
    const f = lowMatchFixture();
    f.rubric = null;
    const model = buildCandidateReportModel(f);
    assert.equal(model.requirement.notMet, true);
    assert.deepEqual(model.requirement.notes, ['Requirement not met: a hard requirement for this role. Only its marks were withheld; the recruiter decides.']);
});

test('stored review reasons are read in today\'s words (legacy machine_reject)', () => {
    // A report whose requirement box does NOT already state the miss keeps the aliased reason.
    const f = decidedFixture();
    f.reviewReasons = [
        { code: 'machine_reject', scope: 'candidate', detail: 'Automatic rejection: it did not need a human to confirm it.', label: 'machine rejection awaiting human confirmation', forces_review: true },
        { code: 'lens_degraded', scope: 'candidate', detail: 'no second read', label: 'scored without the second independent read', forces_review: false },
        { code: 'pass_disagreement', scope: 'candidate', detail: 'two passes disagreed', label: 'the two scoring passes disagreed on a rule', forces_review: true },
    ];
    const model = buildCandidateReportModel(f);
    assert.equal(model.requirement.notMet, false);
    const codes = model.reviewReasons.map((r) => r.code);
    assert.deepEqual(codes, ['requirement_not_met', 'pass_disagreement'], 'legacy code aliased; non-forcing reasons stay out of a recruiter report');
    const text = JSON.stringify(model.reviewReasons);
    assert.ok(!/reject/i.test(text), `no reject wording in ${text}`);
    assert.ok(!/Automatic/.test(text));
});

// The report's requirement box already states the miss with its numbers, so the review
// reason that repeats the same sentence keeps only what it adds (why a person was asked to look).
const SENTENCE = 'Requirement not met: 7+ years of experience (5.2 years vs 7 required). Only its marks were withheld; the recruiter decides.';

test('a requirement_not_met review reason does not repeat the sentence the requirement box states', () => {
    const f = lowMatchFixture();
    f.reviewReasons = [{ code: 'requirement_not_met', scope: 'candidate', detail: `${SENTENCE} Sent for review: the shortfall is narrow.`, forces_review: true }];
    const model = buildCandidateReportModel(f);
    assert.deepEqual(model.requirement.notes, [SENTENCE]);
    assert.deepEqual(model.reviewReasons.map((r) => r.detail), ['Sent for review: the shortfall is narrow.']);
});

test('a requirement_not_met reason that is only the sentence (or the legacy generic line) is dropped, the box says it', () => {
    for (const record of [
        { code: 'requirement_not_met', scope: 'candidate', detail: SENTENCE, forces_review: true },
        { code: 'machine_reject', scope: 'candidate', detail: 'Automatic rejection: it did not need a human to confirm it.', forces_review: true },
    ]) {
        const f = lowMatchFixture();
        f.reviewReasons = [record];
        assert.deepEqual(buildCandidateReportModel(f).reviewReasons, [], record.code);
    }
});

// Older stored review reasons end the requirement sentence with "Score lowered" instead of the current "Only its
// marks were withheld", and must still be recognised as the box's sentence.
test('a review reason stored with the older tail is still recognised as the sentence the box states', () => {
    const f = lowMatchFixture();
    f.reviewReasons = [{
        code: 'requirement_not_met', scope: 'candidate', forces_review: true,
        detail: 'Requirement not met: 7+ years of experience (5.2 years vs 7 required). Score lowered; the recruiter decides. Sent for review: the shortfall is narrow.',
    }];
    assert.deepEqual(buildCandidateReportModel(f).reviewReasons.map((r) => r.detail), ['Sent for review: the shortfall is narrow.']);
});

test('the sentence for a miss the requirement box does not state is kept whole', () => {
    const f = lowMatchFixture();
    f.reviewReasons = [{ code: 'requirement_not_met', scope: 'candidate', detail: 'Requirement not met: an AWS certification. Only its marks were withheld; the recruiter decides.', forces_review: true }];
    assert.deepEqual(buildCandidateReportModel(f).reviewReasons.map((r) => r.detail), ['Requirement not met: an AWS certification. Only its marks were withheld; the recruiter decides.']);
});

// The recruiter's read. A summary written by the current code (summaryVersion >= SUMMARY_VERSION)
// is printed whole; a stale stored row keeps the one point that adds facts.
const FIVE_POINTS = [
    'Needs your review. Requirement not met: 7+ years of experience (5.2 years vs 7 required). Only its marks were withheld; the recruiter decides. Rubric score before the requirement: 11 out of 100.',
    'Hard requirements: 0 of 1 met. The one not met is 7+ years of experience.',
    'Experience: Requirement not met: 7+ years of experience (5.2 years vs 7 required). Only its marks were withheld; the recruiter decides. Years counted from role dates.',
    'Skill checks: 2 met, 0 partly met, 2 not met.',
    'Worth knowing: Four years of backend roles with no on-call experience.',
];

test('a summary written by the current code is printed in full', () => {
    const f = decidedFixture();
    f.score.summaryJson.summaryVersion = SUMMARY_VERSION;
    f.score.summaryJson.keyPoints = FIVE_POINTS;
    assert.deepEqual(buildCandidateReportModel(f).recruiterRead, FIVE_POINTS);
});

test('a stale stored row (no version, or an older one) keeps only the point that adds facts', () => {
    for (const version of [undefined, 1, 2, 0, 'x']) {
        const f = decidedFixture();
        if (version !== undefined) f.score.summaryJson.summaryVersion = version;
        f.score.summaryJson.keyPoints = FIVE_POINTS;
        assert.deepEqual(buildCandidateReportModel(f).recruiterRead, [FIVE_POINTS[4]], `version ${version}`);
    }
});

test('the full read is still pronoun-guarded and blank lines are dropped', () => {
    const f = decidedFixture();
    f.score.summaryJson.summaryVersion = SUMMARY_VERSION;
    f.score.summaryJson.keyPoints = ['Nothing shows him owning a service.', '', '  ', 'Worth knowing: she left in 2023.'];
    const read = buildCandidateReportModel(f).recruiterRead;
    assert.equal(read.length, 2);
    assert.ok(!/\b(he|she|him|his|her)\b/i.test(read.join(' ')), read.join(' '));
});

test('a newer summary version than this code knows is trusted, not treated as stale', () => {
    const f = decidedFixture();
    f.score.summaryJson.summaryVersion = SUMMARY_VERSION + 1;
    f.score.summaryJson.keyPoints = FIVE_POINTS;
    assert.equal(buildCandidateReportModel(f).recruiterRead.length, 5);
});

test('years: the total is from role dates and a stated figure that differs by more than a year is a labelled claim', () => {
    const model = buildCandidateReportModel(lowMatchFixture());
    assert.equal(model.years.total, 5.2);
    assert.equal(model.years.source, 'role_dates');
    assert.equal(model.years.stated, 4);
    assert.equal(model.years.statedDiffers, true);
    assert.equal(model.years.text, 'Experience: 5.2 years, calculated from role dates.');
    assert.equal(model.years.claimText, 'The resume states 4 years of experience (a claim; role dates are what is scored).');
});

test('a stated figure within a year of the dates is not raised', () => {
    const f = lowMatchFixture();
    f.application.parsedResumeJson.stated_experience_years = 5;
    const model = buildCandidateReportModel(f);
    assert.equal(model.years.statedDiffers, false);
    assert.equal(model.years.claimText, null);
});

test('when no role has dates the stated figure is the total and the report says so', () => {
    const f = lowMatchFixture();
    f.application.parsedResumeJson = { total_experience_years: 8, stated_experience_years: 8, total_experience_source: 'stated' };
    const model = buildCandidateReportModel(f);
    assert.equal(model.years.text, 'Experience: 8 years, as stated on the resume (no role has dates).');
    assert.equal(model.years.claimText, null);
});

test('an old row (no source, no stated figure) still shows what it has, without claiming a source', () => {
    const f = lowMatchFixture();
    f.application.parsedResumeJson = { total_experience_years: 4 };
    const model = buildCandidateReportModel(f);
    assert.equal(model.years.text, 'Experience: 4 years (how it was measured was not recorded).');
    assert.equal(model.years.claimText, null);
    // No facts at all: no years section, no invented number.
    delete f.application.parsedResumeJson;
    assert.equal(buildCandidateReportModel(f).years, null);
});

test('facts can also arrive as their own input', () => {
    const f = lowMatchFixture();
    delete f.application.parsedResumeJson;
    f.facts = { total_experience_years: 5.2, stated_experience_years: 4, total_experience_source: 'role_dates' };
    assert.equal(buildCandidateReportModel(f).years.total, 5.2);
});

test('the rubric text is carried once, in the appendix; the summary rows carry labels only', () => {
    const model = buildCandidateReportModel(decidedFixture());
    assert.equal(criterionByRule(model, 'R2-api').label, 'Built production APIs');
    const appendixText = model.appendix.rules.map((r) => r.text).join('\n');
    assert.match(appendixText, /FULL TEXT R1 years band/);
    assert.match(appendixText, /FULL TEXT RF1 stack/, 'risk checks are rubric text too');
    assert.match(appendixText, /At least 7 years of experience, counted from role dates/, 'and so is the hard requirement, worded as the years check it is');
    // Tier words are the vocabulary\'s.
    assert.equal(criterionByRule(model, 'P1-own').tierLabel, 'Core signal');
    assert.equal(criterionByRule(model, 'R1-years').tierLabel, 'Essential');
});

test('a years rule never shows PARTIAL wording, even when a frozen rubric still stores it', () => {
    const f = decidedFixture();
    f.rubric.rubricDsl.rubric_dsl.rules[0] = {
        rule_id: 'R1-years', type: 'baseline', weight: 5, status: 'active', label: 'Hands-on backend engineering career',
        description: 'work_experience shows a hands-on backend career with total_experience_years in the 7-10 band. PARTIAL if: total_experience_years is 5-7 or 10-13. FAILS if: none.',
        predicate: { type: 'range', field: 'total_experience_years', min: 7, max: 10 },
    };
    const model = buildCandidateReportModel(f);
    const shown = model.appendix.rules.find((r) => r.ruleId === 'R1-years');
    assert.doesNotMatch(shown.text, /PARTIAL|FAILS|5-7|10-13/);
    assert.match(shown.text, /^At least 7 years of experience/);
    assert.equal(criterionByRule(model, 'R1-years').label, '7+ years of experience (band 7-10)');
});

test('a label-less rule is named by the start of its own requirement, not by its PARTIAL/FAILS clauses', () => {
    const model = buildCandidateReportModel(fixture());
    const first = model.criteria.find((c) => /5\+ years backend/.test(c.requirement));
    assert.equal(first.label, '5+ years backend');
    const f = decidedFixture();
    f.rubric.rubricDsl.rubric_dsl.rules[0] = {
        rule_id: 'R1-years', type: 'baseline', weight: 5, status: 'active',
        description: 'work_experience shows a hands-on backend career with total_experience_years in the 7-10 band. PARTIAL if: 5-7 years. FAILS if: none.',
    };
    const labelled = buildCandidateReportModel(f);
    assert.equal(criterionByRule(labelled, 'R1-years').label, 'work_experience shows a hands-on backend career with total_experience_years in the 7-10 band');
});

test('a plan-shaped score with no per_rule verdicts is Not assessed, never guessed', () => {
    const model = buildCandidateReportModel(fixture());
    assert.ok(model.criteria.length > 0);
    for (const c of model.criteria) {
        assert.equal(c.state, 'not_assessed');
        assert.equal(c.verdict, null);
    }
});

test('gendered pronouns in stored narrative text are rewritten at display time (rows stored before the guard)', () => {
    const f = fixture();
    f.score.summaryJson = { redFlags: [{ note: 'He owned no service', quote: 'her team shipped it' }], keyPoints: ['Nothing shows him owning a service.'] };
    f.score.lensJson = { ownership_arc: 'He was a contributor, and she says so.' };
    const model = buildCandidateReportModel(f);
    const guarded = JSON.stringify([model.narrative, model.risks.map((r) => r.note), model.recruiterRead]);
    assert.ok(!/\b(he|she|him|his|her|hers)\b/i.test(guarded), `pronoun left in ${guarded}`);
    // A quote from the resume stays verbatim.
    assert.equal(model.risks[0].quote, 'her team shipped it');
});

// ── Interview probes ─────────────────────────────────────────────────────────
//
// A probe is a question for the interviewer, never a verdict: it appears in the report as
// "Probe in interview: <question>", is never counted among the criteria, and never moves a
// number.

const withProbes = (probes) => {
    const f = fixture();
    f.rubric.rubricDsl.rules = [...f.rubric.rubricDsl.rules, ...probes];
    return f;
};
const PROBE = {
    rule_id: 'IP1-tradeoffs', type: 'interview_probe', status: 'active', weight: null,
    description: 'What did you try on the settlement engine that did not work, and why?',
};

test('a probe is listed with its question, and never among the scored criteria or their counts', () => {
    const base = buildCandidateReportModel(fixture());
    const model = buildCandidateReportModel(withProbes([PROBE]));

    assert.equal(model.probes.length, 1);
    const [probe] = model.probes;
    assert.equal(probe.ruleId, 'IP1-tradeoffs');
    assert.equal(probe.shortId, 'IP1');
    assert.equal(probe.question, 'What did you try on the settlement engine that did not work, and why?');
    assert.equal(probe.text, 'Probe in interview: What did you try on the settlement engine that did not work, and why?');
    assert.equal(probe.tier, 'interview_probe');
    assert.equal(probe.tierLabel, 'Interview probe');
    assert.equal('state' in probe, false, 'a probe has no verdict');

    assert.deepEqual(model.criteria, base.criteria, 'the criteria table is unchanged');
    assert.deepEqual(model.counts, base.counts, 'a probe is not counted as met / partly met / not met / not assessed');
    assert.deepEqual(model.verdict, base.verdict);
    assert.deepEqual(model.scores, base.scores);
});

test('a probe is in the appendix, last, once, and its scaffolding is not printed as a question', () => {
    const model = buildCandidateReportModel(withProbes([
        { ...PROBE, description: 'Ask about the abandoned approach. FAILS if: nothing was abandoned.' },
    ]));
    const rules = model.appendix.rules;
    assert.equal(rules[rules.length - 1].ruleId, 'IP1-tradeoffs');
    assert.equal(rules.filter((r) => r.ruleId === 'IP1-tradeoffs').length, 1);
    assert.equal(rules[rules.length - 1].tier, 'interview_probe');
    assert.equal(rules[rules.length - 1].weight, null, 'never weighted');
    assert.equal(model.probes[0].question, 'Ask about the abandoned approach.');
});

test('a probe carrying a weight or a hard_filter flag is still only a probe', () => {
    const model = buildCandidateReportModel(withProbes([{ ...PROBE, weight: 25, hard_filter: true }]));
    assert.equal(model.probes.length, 1);
    assert.equal(model.hardRequirements.length, 0, 'a probe is never a hard requirement');
    assert.ok(!model.criteria.some((c) => c.ruleId === 'IP1-tradeoffs'));
    assert.equal(model.probes[0].weight, undefined);
});

test('a disabled probe, a probe with no question, and a stored score with no probes all report nothing', () => {
    assert.deepEqual(buildCandidateReportModel(withProbes([{ ...PROBE, status: 'disabled' }])).probes, []);
    assert.deepEqual(buildCandidateReportModel(withProbes([{ ...PROBE, description: '' }])).probes, []);
    assert.deepEqual(buildCandidateReportModel(fixture()).probes, [], 'old rubric: an empty list, not undefined');
});

test('probes keep the rubric order and read from a RubricRule row shape too', () => {
    const model = buildCandidateReportModel(withProbes([
        { ruleId: 'IP2-second', type: 'interview_probe', status: 'active', description: 'Second question?' },
        { ...PROBE, rule_id: 'IP1-first', description: 'First question?' },
    ]));
    assert.deepEqual(model.probes.map((p) => p.question), ['Second question?', 'First question?']);
});

// ── Claimed years, unquoted red flags, years rules and unchecked skills ───────────────────────

// Model prose that states the resume's claim as fact beside the computed total is relabelled.
// Four narratives, against a dated total that disagrees with the claim.
test('narrative, risk notes and the Worth-knowing line print a claimed figure only as a claim beside the dated total', () => {
    const f = lowMatchFixture();
    f.score.lensJson = {
        ownership_arc: 'Four years total, all as an individual contributor.',
        domain_proximity: 'Payments, four years of experience in fintech.',
        craft_signals: 'Shipped an idempotent ledger.',
    };
    f.score.summaryJson.summaryVersion = SUMMARY_VERSION; // the current SUMMARY_VERSION
    f.score.summaryJson.redFlags = [{ note: 'Four years of backend roles with no on-call ownership.', quote: 'Backend Engineer, 2021 - 2025', verification: 'Verified' }];
    f.score.summaryJson.keyPoints = [
        'Requirement not met: 7+ years of experience (5.2 years vs 7 required). Score lowered; the recruiter decides.',
        'Worth knowing: Four years of backend roles with no on-call ownership.',
    ];
    const model = buildCandidateReportModel(f);
    assert.equal(model.years.total, 5.2);
    assert.equal(model.narrative.ownershipArc, 'Resume states 4 years total, all as an individual contributor.');
    assert.equal(model.narrative.domainProximity, 'Payments, (resume states 4 years) of experience in fintech.');
    assert.equal(model.risks[0].note, 'Resume states 4 years of backend roles with no on-call ownership.');
    assert.equal(model.recruiterRead[1], 'Worth knowing: Resume states 4 years of backend roles with no on-call ownership.');
    // The requirement sentence is the JD's number and the engine's, never a claim about the candidate.
    assert.match(model.recruiterRead[0], /^Requirement not met: 7\+ years of experience \(5\.2 years vs 7 required\)/);
    // The quote is the resume's own words, exactly.
    assert.equal(model.risks[0].quote, 'Backend Engineer, 2021 - 2025');
});

test('with no dated total (an old row) the prose is left as stored: there is no yardstick', () => {
    const f = lowMatchFixture();
    f.application.parsedResumeJson = { total_experience_years: 4 };
    f.score.lensJson = { ownership_arc: 'Four years total, all as an individual contributor.' };
    assert.equal(buildCandidateReportModel(f).narrative.ownershipArc, 'Four years total, all as an individual contributor.');
});

// A red flag is listed only when it fired with the words that show it.
test('a red flag with no quote is not listed as a risk signal', () => {
    const f = fixture();
    f.score.summaryJson = {
        redFlags: [
            { note: 'Same scope repeated across all roles', quote: '', verification: 'Unverified' },
            { note: 'Nine month gap', quote: 'Jan 2023 - Oct 2023', verification: 'Verified' },
        ],
    };
    const model = buildCandidateReportModel(f);
    assert.deepEqual(model.risks.map((r) => r.note), ['Nine month gap']);
});

// A legacy row's claim must not be printed as a measurement.
test('a legacy years figure with no recorded source is not printed as "total time worked"', () => {
    const f = lowMatchFixture();
    f.application.parsedResumeJson = { total_experience_years: 4 };
    f.score.summaryJson.mustHaves = [{ label: '7+ years of experience', status: 'Not met', quote: 'total time worked across every role = 4, below the required 7.' }];
    const detail = buildCandidateReportModel(f).hardRequirements[0].detail;
    assert.ok(!/^total time worked/i.test(detail), detail);
    assert.match(detail, /as recorded when scored/i);
    assert.match(detail, /not recorded/i);
    // A row that knows where the figure came from keeps the engine's own sentence.
    const g = lowMatchFixture();
    assert.match(buildCandidateReportModel(g).hardRequirements[0].detail, /^total time worked across every role = 5\.2 from role dates/);
});

// No PARTIAL band is shown for a years requirement, nor "FAILS if under N".
const YEARS_RULE_TEXT = 'work_experience shows hands-on backend roles, with total_experience_years in the 7-10 band. PARTIAL if: total_experience_years is 5-7 or 10-13, or the backend work is real but mostly adjacent engineering. FAILS if: no role is a hands-on engineering role; total_experience_years is under 4.';
test('the report never shows a PARTIAL years band for a years rule, and keeps the rest of its text', () => {
    const f = decidedFixture();
    const years = f.rubric.rubricDsl.rubric_dsl.rules.find((r) => r.rule_id === 'R1-years');
    years.description = YEARS_RULE_TEXT;
    years.predicate = { type: 'range', field: 'total_experience_years', min: 7, max: 10 };
    const model = buildCandidateReportModel(f);
    const text = model.appendix.rules.find((r) => r.ruleId === 'R1-years').text;
    assert.ok(!/5-7/.test(text) && !/10-13/.test(text), text);
    assert.ok(!/under 4/.test(text), text);
    assert.match(text, /in the 7-10 band/);
    assert.match(text, /PARTIAL if: the backend work is real but mostly adjacent engineering\./);
    assert.match(text, /FAILS if: no role is a hands-on engineering role\.$/);
    assert.ok(!/5-7|10-13|under 4/.test(model.criteria.find((c) => c.ruleId === 'R1-years').requirement));
    // A rule that is not about years keeps its text untouched.
    const other = model.appendix.rules.find((r) => r.ruleId === 'R2-api').text;
    assert.equal(other, 'FULL TEXT R2 apis.');
});

test('a PARTIAL clause that held only years bands disappears whole', () => {
    const f = decidedFixture();
    const years = f.rubric.rubricDsl.rubric_dsl.rules.find((r) => r.rule_id === 'R1-years');
    years.description = 'Total experience in the 7-10 band. PARTIAL if: total_experience_years is 5-7. FAILS if: total_experience_years is under 4.';
    years.predicate = { type: 'range', field: 'total_experience_years', min: 7, max: 10 };
    const text = buildCandidateReportModel(f).appendix.rules.find((r) => r.ruleId === 'R1-years').text;
    assert.equal(text, 'Total experience in the 7-10 band.');
});

// A frozen rubric must say when JD-required skills are unchecked.
test('a coverage notice handed in is carried on the model, and absent by default', () => {
    const f = fixture();
    assert.equal(buildCandidateReportModel(f).coverageNotice, null);
    f.coverageNotice = { text: 'Not checked by this rubric: Python; Django. No rule scores them.' };
    assert.equal(buildCandidateReportModel(f).coverageNotice, 'Not checked by this rubric: Python; Django. No rule scores them.');
    f.coverageNotice = { text: '   ' };
    assert.equal(buildCandidateReportModel(f).coverageNotice, null);
    f.coverageNotice = null;
    assert.equal(buildCandidateReportModel(f).coverageNotice, null);
});
