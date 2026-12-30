const test = require('node:test');
const assert = require('node:assert/strict');

const { createScreeningRunner, previewWeightChange } = require('./screeningRunner');
const { compileRubric } = require('./rubricCompiler');

/**
 * The two human gates around a rubric: what may be frozen, and what an edit to a
 * weight is allowed to do quietly. Neither may report a problem and then go ahead
 * anyway.
 */

const rule = (over = {}) => ({
    id: over.ruleId || over.id || 'row',
    ruleId: over.ruleId || 'R1',
    type: 'p0',
    status: 'active',
    hardFilter: false,
    weight: 0,
    ...over,
});

// Writes land on the rubric object, the way they land in Postgres: a later
// read through rubricById sees what an earlier updateRule / updateRubric wrote.
// A fake that only recorded the calls would let the freeze path read a proxy
// list computed at compile and miss that the rows had been edited since.
const fakeRepo = (rubric) => {
    const calls = { updates: [], logs: [], frozen: null };
    return {
        calls,
        latestRubric: async () => rubric,
        rubricById: async () => rubric,
        updateRubric: async (_id, data) => { calls.frozen = data; Object.assign(rubric, data); },
        supersedePreviousRubrics: async () => {},
        updateRule: async (id, data) => {
            calls.updates.push({ id, data });
            const row = (rubric.rules || []).find((r) => r.id === id);
            if (row) Object.assign(row, data);
        },
        log: async (entry) => { calls.logs.push(entry); },
    };
};

const runnerFor = (rubric) => {
    const screeningRepo = fakeRepo(rubric);
    const runner = createScreeningRunner({
        screeningRepo,
        jobRepo: { findById: async () => ({ id: 'job', description: 'jd' }) },
        applicationRepo: {},
    });
    return { runner, repo: screeningRepo };
};

const rubricWith = (rules, extra = {}) => ({
    id: 'rub', version: 1, status: 'draft', warnings: [], proxyWarnings: [],
    jdAnalysisJson: { role_context: { seniority_level: 'senior' } },
    rubricDsl: { rubric_dsl: { version: 'rubric-dsl-v2', rules: rules.map((r) => ({
        rule_id: r.ruleId, type: r.type, weight: r.weight, hard_filter: r.hardFilter, status: r.status,
        // Only carried onto the compiled DSL when a test supplies it: a rule row
        // targeting an unevaluable field is what makes validateRubric BLOCK for
        // real, as opposed to a stale stored warning nothing in the DSL backs.
        ...(r.fieldTarget !== undefined ? { field_target: r.fieldTarget } : {}),
    })) } },
    rules,
    ...extra,
});

// ── Freeze: the hard-filter budget ───────────────────────────────────────────

const hardFilters = (n) => Array.from({ length: n }, (_, i) => rule({
    ruleId: `R${i + 1}`, type: 'baseline', hardFilter: true, weight: null,
}));

test('a rubric over the hard-filter cap cannot be frozen', async () => {
    const { runner } = runnerFor(rubricWith(hardFilters(6)));
    await assert.rejects(
        () => runner.freezeRubric({ jobId: 'job', actorId: 'u1' }),
        /6 hard filters against a cap of 5/
    );
});

test('a rubric inside the cap freezes normally', async () => {
    const { runner, repo } = runnerFor(rubricWith(hardFilters(5)));
    await runner.freezeRubric({ jobId: 'job', actorId: 'u1' });
    assert.equal(repo.calls.frozen.status, 'frozen');
    const log = repo.calls.logs.find((l) => l.action === 'rubric_frozen');
    assert.deepEqual(log.detailJson.hardFilters, { count: 5, cap: 5 });
    assert.equal(log.detailJson.hardFilterCapOverride, null, 'an ordinary freeze must not look like an override');
});

test('an early-career role gets the tighter cap', async () => {
    const rubric = rubricWith(hardFilters(4));
    rubric.jdAnalysisJson = { role_context: { seniority_level: 'junior' } };
    const { runner } = runnerFor(rubric);
    await assert.rejects(
        () => runner.freezeRubric({ jobId: 'job', actorId: 'u1' }),
        /4 hard filters against a cap of 3 for an early-career role/
    );
});

test('the cap can be overridden, but only with a reason and a name on it', async () => {
    const { runner, repo } = runnerFor(rubricWith(hardFilters(6)));

    await assert.rejects(
        () => runner.freezeRubric({ jobId: 'job', actorId: 'u1', overrideHardFilterCap: true }),
        /requires a reason/
    );

    await runner.freezeRubric({
        jobId: 'job', actorId: 'u1',
        overrideHardFilterCap: true,
        overrideReason: 'Regulated role; every filter is a legal requirement.',
    });

    const log = repo.calls.logs.find((l) => l.action === 'rubric_frozen');
    assert.equal(log.detailJson.hardFilterCapOverride.by, 'u1');
    assert.match(log.detailJson.hardFilterCapOverride.reason, /legal requirement/);
});

// A rule the compiler could not target correctly — `field_target` is real
// resume-parser data (`fieldTarget`), not a stored warning string, so the same
// defect is what freeze re-validates against the synced DSL.
const brokenFieldRule = (over = {}) => rule({
    ruleId: 'R9', type: 'baseline', weight: 10, fieldTarget: 'gpa', ...over,
});

test('a blocking validation defect on an active rule stops the freeze', async () => {
    const rubric = rubricWith([...hardFilters(1), brokenFieldRule()]);
    const { runner } = runnerFor(rubric);
    await assert.rejects(() => runner.freezeRubric({ jobId: 'job', actorId: 'u1' }), /cannot be frozen/);
});

// Freeze re-validates the synced DSL rather than reading the warnings stored at
// compile time, so disabling the rule a warning names (validateRubric skips a
// disabled rule) clears the defect that blocked the freeze while it was active.
test('disabling the rule a BLOCKING defect names unblocks the freeze', async () => {
    const rubric = rubricWith([...hardFilters(1), brokenFieldRule()]);
    const { runner, repo } = runnerFor(rubric);

    // Confirm the broken rule really does block first — otherwise a freeze
    // that passes below would prove nothing about the disable path.
    await assert.rejects(() => runner.freezeRubric({ jobId: 'job', actorId: 'u1' }), /cannot be frozen/);

    await runner.updateRubric({
        jobId: 'job', actorId: 'u1',
        ruleUpdates: [{ ruleId: 'R9', status: 'disabled' }],
        confirmWeightChange: true,
    });

    await runner.freezeRubric({ jobId: 'job', actorId: 'u1' });
    assert.equal(repo.calls.frozen.status, 'frozen');
});

test('ordinary advisory warnings never stop a freeze', async () => {
    const rubric = rubricWith(hardFilters(1), {
        warnings: ['Rule R9 states a 400-character requirement — too broad.'],
    });
    const { runner, repo } = runnerFor(rubric);
    await runner.freezeRubric({ jobId: 'job', actorId: 'u1' });
    assert.equal(repo.calls.frozen.status, 'frozen');
});

// ── Weight integrity on edit ─────────────────────────────────────────────────

test('disabling a rule does not silently inflate every other rule', () => {
    const rules = [
        rule({ ruleId: 'P1', weight: 35 }),
        rule({ ruleId: 'P2', weight: 35 }),
        rule({ ruleId: 'P3', weight: 30 }),
    ];
    const preview = previewWeightChange(rules, [{ ruleId: 'P1', status: 'disabled' }]);

    assert.equal(preview.changed, true);
    assert.equal(preview.totalAfter, 100, 'the scale is restored, not quietly shrunk');
    // P1's 35 points are redistributed in proportion, and it is reported as having
    // left the pool rather than just disappearing.
    assert.deepEqual(preview.droppedOut, [{ ruleId: 'P1', weightBefore: 35, weight: 0, reason: 'disabled' }]);
    const after = Object.fromEntries(preview.after.map((r) => [r.ruleId, r.weight]));
    // Whole points. RubricRule.weight is an Int column, so two-decimal shares
    // (53.85 / 46.15) would be truncated on the way in and the stored scale would
    // come out under 100. Largest-remainder keeps the proportions and the total
    // exactly 100.
    assert.equal(after.P2, 54);
    assert.equal(after.P3, 46);
    assert.ok(preview.after.every((r) => Number.isInteger(r.weight)), 'weights must be storable as integers');
});

test('an explicit reweight renormalises the rest and reports before and after', () => {
    const rules = [
        rule({ ruleId: 'P1', weight: 50 }),
        rule({ ruleId: 'P2', weight: 50 }),
    ];
    const preview = previewWeightChange(rules, [{ ruleId: 'P1', weight: 150 }]);

    assert.equal(preview.totalAfter, 100);
    const after = Object.fromEntries(preview.after.map((r) => [r.ruleId, r.weight]));
    assert.equal(after.P1, 75);
    assert.equal(after.P2, 25);
    assert.equal(preview.after.find((r) => r.ruleId === 'P1').weightBefore, 50);
});

test('an edit that touches no weight is not a weight change', () => {
    const rules = [rule({ ruleId: 'P1', weight: 60 }), rule({ ruleId: 'P2', weight: 40 })];
    const preview = previewWeightChange(rules, [{ ruleId: 'P1', description: 'reworded' }]);
    assert.equal(preview.changed, false);
});

test('knockouts are never drawn into the scored pool', () => {
    const rules = [
        rule({ ruleId: 'R1', type: 'baseline', hardFilter: true, weight: null }),
        rule({ ruleId: 'P1', weight: 100 }),
    ];
    const preview = previewWeightChange(rules, [{ ruleId: 'P1', weight: 80 }]);
    assert.ok(!preview.after.some((r) => r.ruleId === 'R1'));
    assert.equal(preview.totalAfter, 100);
});

test('a weight change is previewed, not applied, until it is confirmed', async () => {
    const rubric = rubricWith([rule({ ruleId: 'P1', weight: 60 }), rule({ ruleId: 'P2', weight: 40 })]);
    const { runner, repo } = runnerFor(rubric);

    const first = await runner.updateRubric({
        jobId: 'job', actorId: 'u1', ruleUpdates: [{ ruleId: 'P1', status: 'disabled' }],
    });
    assert.equal(first.applied, false);
    assert.equal(first.requiresConfirmation, true);
    assert.equal(first.weightPreview.totalAfter, 100);
    assert.equal(repo.calls.updates.length, 0, 'nothing may be written before the recruiter has seen the effect');

    const second = await runner.updateRubric({
        jobId: 'job', actorId: 'u1',
        ruleUpdates: [{ ruleId: 'P1', status: 'disabled' }],
        confirmWeightChange: true,
    });
    assert.equal(second.applied, true);
    assert.ok(repo.calls.updates.some((u) => u.data.status === 'disabled'));
    assert.ok(repo.calls.updates.some((u) => u.data.weight === 100), 'P2 absorbs the whole scale, explicitly');

    const log = repo.calls.logs.find((l) => l.action === 'rubric_edited');
    assert.ok(log.detailJson.weightPreview, 'the reweighting is recorded, so a past score stays explainable');
});


// ── Freeze: a hard filter on a protected-attribute proxy is blocked ──────────

test('a HARD FILTER on a high-severity proxy blocks the freeze, naming the rule', async () => {
    const rubric = rubricWith([rule({ ruleId: 'R1', type: 'baseline', hardFilter: true, weight: null, description: 'IIT or NIT graduates only' })], {
        proxyWarnings: [{ ruleId: 'R1', category: 'institution_tier', severity: 'high', isHardFilter: true, matchedText: 'IIT', message: 'x' }],
    });
    const { runner, repo } = runnerFor(rubric);
    await assert.rejects(
        () => runner.freezeRubric({ jobId: 'job', actorId: 'u1', acknowledgedProxies: true }),
        (err) => {
            assert.equal(err.code, 'PROXY_BLOCKED');
            assert.equal(err.status, 422);
            assert.deepEqual(err.details.ruleIds, ['R1']);
            // A hard filter lowers a score, it rejects nobody.
            assert.doesNotMatch(err.message, /reject/i, err.message);
            return true;
        }
    );
    // The freeze path syncs the draft's DSL from its rows before deciding, so a
    // rubricDsl write is expected; a status write is not.
    assert.notEqual(repo.calls.frozen?.status, 'frozen', 'nothing was frozen');
    assert.ok(repo.calls.logs.some((l) => l.action === 'rubric_freeze_blocked'), 'the refusal is on the record');
});

test('a SOFT preference on the same proxy still freezes with acknowledgment', async () => {
    const rubric = rubricWith([rule({ ruleId: 'P1', type: 'p0', hardFilter: false, weight: 20, description: 'IIT graduates preferred' })], {
        proxyWarnings: [{ ruleId: 'P1', category: 'institution_tier', severity: 'high', isHardFilter: false, matchedText: 'IIT', message: 'x' }],
    });
    const { runner, repo } = runnerFor(rubric);
    await runner.freezeRubric({ jobId: 'job', actorId: 'u1', acknowledgedProxies: true });
    assert.equal(repo.calls.frozen.status, 'frozen');
    const log = repo.calls.logs.find((l) => l.action === 'rubric_frozen');
    assert.equal(log.detailJson.acknowledgedProxies, true);
});

// The scan at compile only saw the compiler's wording. A recruiter can reword a
// clean rule into a proxy and promote it to a hard filter, so freeze has to scan
// the rules as they are after the edit.

test('a proxy introduced BY EDITING a clean rule is caught at freeze', async () => {
    const rubric = rubricWith([
        rule({ ruleId: 'R1', type: 'baseline', weight: 50, description: 'Five years in B2B product' }),
        rule({ ruleId: 'R2', type: 'baseline', weight: 50, description: 'Owned a pricing module' }),
    ]);
    assert.deepEqual(rubric.proxyWarnings, [], 'compiled clean');
    const { runner } = runnerFor(rubric);

    await runner.updateRubric({
        jobId: 'job', actorId: 'u1', confirmWeightChange: true,
        ruleUpdates: [{ ruleId: 'R1', description: 'Must be under 30 years old', hardFilter: true }],
    });
    assert.ok(
        rubric.proxyWarnings.some((f) => f.ruleId === 'R1' && f.category === 'age' && f.isHardFilter),
        'the edit is rescanned and stored, so the review screen can warn before anyone tries to freeze'
    );

    await assert.rejects(
        () => runner.freezeRubric({ jobId: 'job', actorId: 'u1', acknowledgedProxies: true }),
        (err) => { assert.equal(err.code, 'PROXY_BLOCKED'); assert.deepEqual(err.details.ruleIds, ['R1']); return true; }
    );
});

// The JD text itself can carry a discriminatory line no rule ever encodes — a
// "Male candidates only" sentence the compiler dropped rather than turning into
// a rule. compileForJob scans the JD separately and stores that finding as a
// ruleId-less, `JD:`-prefixed entry. Every later rescan of proxyWarnings (a rule
// edit, a freeze) has to carry it forward: it has no rule to be rediscovered
// from, so a rule-only rescan would silently drop it.

test('a JD-only proxy finding survives a rule edit, not just the compile that found it', async () => {
    let rubric = null;
    const screeningRepo = {
        latestRubric: async () => rubric,
        rubricById: async () => rubric,
        createRubric: async (data, rules) => {
            rubric = { id: 'rub-jd', jobId: 'job-1', version: 1, status: 'draft', ...data, rules };
            return rubric;
        },
        updateRubric: async (_id, data) => { Object.assign(rubric, data); },
        updateRule: async (id, data) => {
            const row = (rubric.rules || []).find((r) => r.id === id);
            if (row) Object.assign(row, data);
        },
        supersedePreviousRubrics: async () => {},
        log: async () => {},
    };
    const runner = createScreeningRunner({
        screeningRepo,
        jobRepo: { findById: async () => ({ id: 'job-1', description: 'Male candidates only. Own a pricing module end to end.' }) },
        applicationRepo: {},
        compileRubricForJob: async () => ({
            jdAnalysis: {},
            config: compileRubric({
                scoring_calibration: { top: 'owned it', mid: 'contributed', weak: 'nothing' },
                scoring_rubric: {
                    p0_weights: [{ signal: 'Owned a pricing module', weight: 100, resume_field: 'work_experience' }],
                },
            }),
            warnings: [],
        }),
    });

    await runner.compileForJob({ jobId: 'job-1', actorId: 'user-1', force: true });
    const jdFinding = () => (rubric.proxyWarnings || []).find((f) => f.ruleId === null && f.category === 'gender');
    assert.ok(jdFinding(), 'compile itself finds the JD-only gender line');

    // A harmless edit to the one rule that exists — it never touched the JD line.
    await runner.updateRubric({
        jobId: 'job-1', actorId: 'user-1',
        ruleUpdates: [{ ruleId: 'P1', description: 'Owned a pricing module end to end, from spec to rollout' }],
    });

    assert.ok(
        jdFinding(),
        'the JD finding is still there after a rule edit rescans proxyWarnings, though no rule carries it'
    );
});

test('disabling the offending rule is a remedy the block accepts', async () => {
    const rubric = rubricWith([
        rule({ ruleId: 'R1', type: 'baseline', weight: 50, description: 'Must be under 30 years old', hardFilter: true }),
        rule({ ruleId: 'R2', type: 'baseline', weight: 50, description: 'Owned a pricing module' }),
    ], {
        proxyWarnings: [{ ruleId: 'R1', category: 'age', severity: 'high', isHardFilter: true, matchedText: 'under 30 years old', message: 'x' }],
    });
    const { runner, repo } = runnerFor(rubric);
    await runner.updateRubric({
        jobId: 'job', actorId: 'u1', confirmWeightChange: true,
        ruleUpdates: [{ ruleId: 'R1', status: 'disabled' }],
    });
    await runner.freezeRubric({ jobId: 'job', actorId: 'u1' });
    assert.equal(repo.calls.frozen.status, 'frozen');
});

test('PROXY_BLOCK_HARD_FILTERS=false turns the block back into an acknowledgment', async () => {
    process.env.PROXY_BLOCK_HARD_FILTERS = 'false';
    try {
        const rubric = rubricWith([rule({ ruleId: 'R1', type: 'baseline', hardFilter: true, weight: null })], {
            proxyWarnings: [{ ruleId: 'R1', category: 'institution_tier', severity: 'high', isHardFilter: true, matchedText: 'IIT', message: 'x' }],
        });
        const { runner, repo } = runnerFor(rubric);
        await runner.freezeRubric({ jobId: 'job', actorId: 'u1', acknowledgedProxies: true });
        assert.equal(repo.calls.frozen.status, 'frozen');
    } finally {
        delete process.env.PROXY_BLOCK_HARD_FILTERS;
    }
});


// ── Adverse impact: recruiter-supplied cohorts, four-fifths over latest scores ─

const appWith = (id, cohort, classification) => ({
    id, jobId: 'job', cohort, scores: classification ? [{ classification, overallScore: 50 }] : [],
});

const runnerWithApps = (apps) => {
    const screeningRepo = fakeRepo(rubricWith([]));
    const updates = [];
    const runner = createScreeningRunner({
        screeningRepo,
        jobRepo: { findById: async () => ({ id: 'job' }) },
        applicationRepo: {
            listForJob: async () => apps,
            findById: async (id) => apps.find((a) => a.id === id) || null,
            update: async (id, data) => { updates.push({ id, data }); return { ...apps.find((a) => a.id === id), ...data }; },
        },
    });
    return { runner, repo: screeningRepo, updates };
};

test('adverse impact compares recruiter-supplied cohorts over the latest score per application', async () => {
    // Cohort A: 20 of 20 selected. Cohort B: 5 of 20. Ratio 0.25 — below the floor,
    // and each cohort is under the 30-person reliability line, so it says so.
    const apps = [
        ...Array.from({ length: 20 }, (_, i) => appWith(`a${i}`, 'referral', 'Baseline')),
        ...Array.from({ length: 5 }, (_, i) => appWith(`b${i}`, 'job-board', 'P0')),
        ...Array.from({ length: 15 }, (_, i) => appWith(`c${i}`, 'job-board', 'Reject')),
        appWith('x1', null, 'P0'), // no cohort: excluded, counted
    ];
    const { runner } = runnerWithApps(apps);
    const out = await runner.adverseImpactForJob({ jobId: 'job' });
    assert.equal(out.applicable, true);
    assert.equal(out.ratio, 0.25);
    assert.equal(out.passesFourFifths, false);
    assert.equal(out.reliable, false);
    assert.equal(out.unassignedCandidates, 1);
    assert.equal(out.cohortsAssigned, 40);
    assert.deepEqual(out.groups.map((g) => [g.group, g.selected, g.total]).sort(), [['job-board', 5, 20], ['referral', 20, 20]]);
});

test('adverse impact with one cohort is reported as not applicable, never a verdict', async () => {
    const { runner } = runnerWithApps([appWith('a1', 'referral', 'P0'), appWith('a2', 'referral', 'Reject')]);
    const out = await runner.adverseImpactForJob({ jobId: 'job' });
    assert.equal(out.applicable, false);
    assert.match(out.reason, /at least two cohorts/);
});

test('setting a cohort trims, bounds and logs it against the actor; empty clears it', async () => {
    const { runner, repo, updates } = runnerWithApps([appWith('a1', 'old', 'P0')]);
    const out = await runner.setApplicationCohort({ applicationId: 'a1', actorId: 'u1', cohort: '  campus   drive ' });
    assert.equal(out.cohort, 'campus drive');
    assert.deepEqual(updates.at(-1).data, { cohort: 'campus drive' });
    const log = repo.calls.logs.find((l) => l.action === 'cohort_set');
    assert.equal(log.actorId, 'u1');
    assert.deepEqual(log.detailJson, { from: 'old', to: 'campus drive' });

    await runner.setApplicationCohort({ applicationId: 'a1', actorId: 'u1', cohort: '' });
    assert.deepEqual(updates.at(-1).data, { cohort: null });

    await assert.rejects(
        () => runner.setApplicationCohort({ applicationId: 'a1', actorId: 'u1', cohort: 'x'.repeat(61) }),
        (err) => /60 characters/.test(err.message)
    );
});


// ── Score audit: the arithmetic behind the number, per rule ──────────────────

test('scoreAudit joins per-rule metrics with their evidence and reports model-vs-computed drift', async () => {
    const stored = {
        id: 's1', applicationId: 'a1', rubricVersionId: 'rv1', createdAt: new Date('2026-09-14'),
        classification: 'Baseline', overallScore: 52, p0Score: 57, confidence: 'medium', capReason: 'score_below_threshold',
        evidenceCoverage: 1, verifiedQuoteRate: 1, mustHaveCredit: 0.81, needsHumanReview: false, lensDegraded: false,
        modelInfo: { model: 'deepseek-v4-flash', provider: 'deepseek', latency_ms: 14833 }, promptHash: 'abc', promptTokens: 10731,
        modelReportedJson: { classification: 'Baseline', overallScore: 58, p0Score: 62, confidence: 'high' },
        scoreMetricsJson: {
            realized_score: 57, evaluated_score: 60, quotes_checked: 8, quotes_verified: 8, red_flag_penalty: 0,
            thresholds: { p0_threshold: 75 },
            per_rule: [
                { rule_id: 'P1', rule_type: 'p0', weight: 40, verdict: 'pass', earned: 40, counted: true },
                { rule_id: 'P2', rule_type: 'p0', weight: 60, verdict: 'partial', earned: 30, counted: true },
            ],
        },
        secondOpinionJson: null, gateJson: null, edgeCaseFlags: [],
        evidence: [
            { ruleId: 'P1', verdict: 'pass', evidenceQuote: 'Owned the settlement service', quoteVerified: true, verificationLevel: 'exact', evaluator: 'model', reasonCode: 'owned a service', reviewReasons: null, confidence: 'medium' },
            { ruleId: 'P2', verdict: 'partial', evidenceQuote: 'Ran design reviews', quoteVerified: true, verificationLevel: 'near', evaluator: 'model', reasonCode: 'shaped the system', reviewReasons: ['near_quote_trace'], confidence: 'medium' },
            { ruleId: 'R1', verdict: 'pass', evidenceQuote: null, quoteVerified: null, verificationLevel: 'computed', evaluator: 'deterministic', reasonCode: 'min_years', reviewReasons: null, confidence: 'high' },
        ],
    };
    const screeningRepo = { ...fakeRepo(rubricWith([])), scoreWithEvidence: async (id) => (id === 's1' ? stored : null) };
    const runner = createScreeningRunner({ screeningRepo, jobRepo: {}, applicationRepo: {} });

    const audit = await runner.scoreAudit({ scoreId: 's1' });
    assert.equal(audit.computed.overallScore, 52);
    assert.deepEqual(audit.drift, { classificationDiffers: false, overallDelta: -6, p0Delta: -5 });
    assert.equal(audit.rules.length, 3);
    const p2 = audit.rules.find((r) => r.ruleId === 'P2');
    assert.equal(p2.earned, 30);
    assert.equal(p2.verificationLevel, 'near');
    assert.deepEqual(p2.reviewReasons, ['near_quote_trace']);
    assert.equal(p2.quote, 'Ran design reviews');
    const r1 = audit.rules.find((r) => r.ruleId === 'R1');
    assert.equal(r1.type, 'hard_filter', 'a rule outside the scored pool still appears');
    assert.equal(r1.evaluator, 'deterministic');

    await assert.rejects(() => runner.scoreAudit({ scoreId: 'missing' }), (err) => err.status === 404);
});

test('scoreAudit lists the rubric\'s interview probes apart from the rules and carries each rule\'s matched clause', async () => {
    const stored = {
        id: 's2', applicationId: 'a1', rubricVersionId: 'rv1', createdAt: new Date('2026-09-29'),
        classification: 'Baseline', overallScore: 52, p0Score: 57, confidence: 'medium', capReason: 'score_below_threshold',
        evidenceCoverage: 1, verifiedQuoteRate: 1, needsHumanReview: false, lensDegraded: false,
        modelInfo: { model: 'm' }, modelReportedJson: null,
        scoreMetricsJson: {
            per_rule: [
                { rule_id: 'P1', rule_type: 'p0', weight: 40, verdict: 'pass', earned: 40, counted: true, matched_clause: 'pass' },
                { rule_id: 'P2', rule_type: 'p0', weight: 60, verdict: 'partial', earned: 30, counted: true },
            ],
        },
        edgeCaseFlags: [],
        // A scorer that answered the probe anyway, although it is never briefed on one.
        evidence: [
            { ruleId: 'P1', verdict: 'pass', evidenceQuote: 'q', quoteVerified: true, verificationLevel: 'exact', evaluator: 'model', reasonCode: 'r', reviewReasons: null, confidence: 'medium' },
            { ruleId: 'IP1', verdict: 'fail', evidenceQuote: null, quoteVerified: null, verificationLevel: null, evaluator: 'model', reasonCode: 'r', reviewReasons: null, confidence: 'low' },
        ],
        rubricVersion: {
            rules: [
                { ruleId: 'P1', type: 'p0', description: 'Owned a service.' },
                { ruleId: 'IP1', type: 'interview_probe', status: 'active', description: 'What was tried and dropped on the settlement engine? FAILS if: nothing.' },
                { ruleId: 'IP2', type: 'interview_probe', status: 'disabled', description: 'A disabled question.' },
            ],
        },
    };
    const screeningRepo = { ...fakeRepo(rubricWith([])), scoreWithEvidence: async () => stored };
    const runner = createScreeningRunner({ screeningRepo, jobRepo: {}, applicationRepo: {} });

    const audit = await runner.scoreAudit({ scoreId: 's2' });
    assert.deepEqual(audit.probes, [{
        ruleId: 'IP1', question: 'What was tried and dropped on the settlement engine?',
        text: 'Probe in interview: What was tried and dropped on the settlement engine?',
    }]);
    assert.equal(audit.rules.some((r) => r.ruleId === 'IP1'), false, 'a probe is not shown as a hard filter');
    assert.equal(audit.rules.find((r) => r.ruleId === 'P1').matchedClause, 'pass');
    assert.equal(audit.rules.find((r) => r.ruleId === 'P2').matchedClause, null, 'an old verdict has no clause');
});

test('scoreAudit types an evidence-only red-flag row as red_flag, not hard_filter', async () => {
    const stored = {
        id: 's3', applicationId: 'a1', rubricVersionId: 'rv1', createdAt: new Date('2026-09-30'),
        classification: 'Baseline', overallScore: 52, p0Score: 57, confidence: 'medium', capReason: 'score_below_threshold',
        evidenceCoverage: 1, verifiedQuoteRate: 1, needsHumanReview: false, lensDegraded: false,
        modelInfo: { model: 'm' }, modelReportedJson: null,
        scoreMetricsJson: { per_rule: [{ rule_id: 'P1', rule_type: 'p0', weight: 40, verdict: 'pass', earned: 40, counted: true }] },
        edgeCaseFlags: [],
        evidence: [
            { ruleId: 'P1', verdict: 'pass', evidenceQuote: 'q', quoteVerified: true, verificationLevel: 'exact', evaluator: 'model', reasonCode: 'r', reviewReasons: null, confidence: 'medium' },
            { ruleId: 'RF1', verdict: 'pass', evidenceQuote: null, quoteVerified: null, verificationLevel: null, evaluator: 'model', reasonCode: 'r', reviewReasons: null, confidence: 'low' },
            { ruleId: 'HF1', verdict: 'pass', evidenceQuote: null, quoteVerified: null, verificationLevel: 'computed', evaluator: 'deterministic', reasonCode: 'min_years', reviewReasons: null, confidence: 'high' },
        ],
        rubricVersion: {
            rules: [
                { ruleId: 'P1', type: 'p0', description: 'Owned a service.' },
                { ruleId: 'RF1', type: 'red_flag', description: 'Job hopping.' },
                { ruleId: 'HF1', type: 'baseline', description: 'total_experience_years >= 7' },
            ],
        },
    };
    const screeningRepo = { ...fakeRepo(rubricWith([])), scoreWithEvidence: async () => stored };
    const runner = createScreeningRunner({ screeningRepo, jobRepo: {}, applicationRepo: {} });
    const audit = await runner.scoreAudit({ scoreId: 's3' });
    assert.equal(audit.rules.find((r) => r.ruleId === 'RF1').type, 'red_flag');
    assert.equal(audit.rules.find((r) => r.ruleId === 'HF1').type, 'hard_filter', 'every other evidence-only row keeps its type');
});

// ── Edits reach the scorer: rows are copied onto the DSL ─────────────────────
//
// A fake that BEHAVES like the repository: updateRule mutates the row, and
// rubricById returns what the rows now say, so the sync has something real to
// copy. Every updateRubric write is kept, not just the last.

const statefulRepo = (rubric) => {
    const calls = { updates: [], rubricUpdates: [], logs: [] };
    const state = rubric;
    return {
        calls,
        state,
        latestRubric: async () => state,
        rubricById: async () => state,
        updateRubric: async (_id, data) => {
            calls.rubricUpdates.push(data);
            Object.assign(state, data);
        },
        supersedePreviousRubrics: async () => {},
        updateRule: async (id, data) => {
            calls.updates.push({ id, data });
            const row = state.rules.find((r) => r.id === id);
            if (row) Object.assign(row, data);
        },
        log: async (entry) => { calls.logs.push(entry); },
    };
};

const statefulRunner = (rubric) => {
    const screeningRepo = statefulRepo(rubric);
    const runner = createScreeningRunner({
        screeningRepo,
        jobRepo: { findById: async () => ({ id: 'job', description: 'jd' }) },
        applicationRepo: {},
    });
    return { runner, repo: screeningRepo };
};

const dslRuleOf = (rubric, ruleId) => rubric.rubricDsl.rubric_dsl.rules.find((r) => r.rule_id === ruleId);

test('a red-flag penalty edit is clamped to the compiler maximum and written to the row', async () => {
    const rubric = rubricWith([
        rule({ ruleId: 'P1', type: 'p0', weight: 100 }),
        rule({ id: 'rf-row', ruleId: 'RF1', type: 'red_flag', weight: null, scorePenalty: 10 }),
    ]);
    dslRuleOf(rubric, 'RF1').score_penalty = 10;
    const { runner, repo } = statefulRunner(rubric);

    const out = await runner.updateRubric({ jobId: 'job', actorId: 'u1', ruleUpdates: [{ ruleId: 'RF1', scorePenalty: 40 }] });
    assert.equal(out.applied, true, 'a penalty-only edit moves no weight, so it needs no confirmation');
    assert.deepEqual(repo.calls.updates.find((u) => u.id === 'rf-row').data, { scorePenalty: 15 });
});

test('a penalty on anything but a risk check is refused', async () => {
    const rubric = rubricWith([rule({ id: 'p1-row', ruleId: 'P1', type: 'p0', weight: 100 })]);
    const { runner } = statefulRunner(rubric);
    await assert.rejects(
        () => runner.updateRubric({ jobId: 'job', actorId: 'u1', ruleUpdates: [{ ruleId: 'P1', scorePenalty: 5 }] }),
        (err) => /Only a risk check/.test(err.message) && err.status === 400
    );
});

test('after an applied edit the DSL the scorer reads carries the edit — penalty, disable, mandatory, weight', async () => {
    const rubric = rubricWith([
        rule({ id: 'r1', ruleId: 'R1', type: 'baseline', weight: 10, hardFilter: false }),
        rule({ id: 'p1', ruleId: 'P1', type: 'p0', weight: 60 }),
        rule({ id: 'p2', ruleId: 'P2', type: 'p0', weight: 30 }),
        rule({ id: 'rf', ruleId: 'RF1', type: 'red_flag', weight: null, scorePenalty: 10 }),
    ]);
    dslRuleOf(rubric, 'RF1').score_penalty = 10;
    const { runner, repo } = statefulRunner(rubric);

    await runner.updateRubric({
        jobId: 'job', actorId: 'u1', confirmWeightChange: true,
        ruleUpdates: [
            { ruleId: 'RF1', scorePenalty: 4 },
            { ruleId: 'P2', status: 'disabled' },
            { ruleId: 'R1', hardFilter: true },
            { ruleId: 'P1', weight: 80 },
        ],
    });

    const synced = repo.calls.rubricUpdates.find((d) => d.rubricDsl);
    assert.ok(synced, 'the DSL was rewritten from the rows');
    const dsl = synced.rubricDsl.rubric_dsl.rules;
    assert.equal(dsl.find((r) => r.rule_id === 'RF1').score_penalty, 4);
    assert.equal(dsl.find((r) => r.rule_id === 'P2').status, 'disabled');
    assert.equal(dsl.find((r) => r.rule_id === 'R1').hard_filter, true);
    assert.equal(dsl.find((r) => r.rule_id === 'R1').weight, null, 'a knockout carries no weight');
    // P1 is the only active scored rule left, so renormalisation makes it 100.
    assert.equal(dsl.find((r) => r.rule_id === 'P1').weight, 100);
});

test('freeze copies the rows onto the DSL once more — a draft edited before the sync existed is corrected', async () => {
    // Row says disabled (a recruiter dropped it); DSL still says active.
    const rubric = rubricWith([
        rule({ id: 'p1', ruleId: 'P1', type: 'p0', weight: 70 }),
        rule({ id: 'p2', ruleId: 'P2', type: 'p0', weight: 30, status: 'disabled' }),
    ]);
    dslRuleOf(rubric, 'P2').status = 'active';
    const { runner, repo } = statefulRunner(rubric);

    await runner.freezeRubric({ jobId: 'job', actorId: 'u1' });

    const synced = repo.calls.rubricUpdates.find((d) => d.rubricDsl);
    assert.ok(synced, 'freeze wrote a synced DSL');
    assert.equal(synced.rubricDsl.rubric_dsl.rules.find((r) => r.rule_id === 'P2').status, 'disabled');
    assert.equal(repo.state.status, 'frozen');
});

test('a penalty-only edit on a pool that does not sum to 100 is still not a weight change', () => {
    // Stored integers can sum to 99, and renormalising them "moves" weights. A
    // recruiter typing a penalty must not be asked to confirm a weight preview for it.
    const rows = [
        rule({ ruleId: 'P1', type: 'p0', weight: 33 }),
        rule({ ruleId: 'P2', type: 'p0', weight: 33 }),
        rule({ ruleId: 'P3', type: 'p0', weight: 33 }),
        rule({ ruleId: 'RF1', type: 'red_flag', weight: null }),
    ];
    const out = previewWeightChange(rows, [{ ruleId: 'RF1', scorePenalty: 12 }]);
    assert.equal(out.changed, false);
    assert.deepEqual(out.after.map((r) => r.weight), [33, 33, 33], 'the pool is left exactly as stored');
    // A weight edit on the same pool still renormalises.
    assert.equal(previewWeightChange(rows, [{ ruleId: 'P1', weight: 50 }]).changed, true);
});

// ── Freeze: a scored pool that adds to zero can tell nobody apart ────────────

test('freeze refuses a rubric whose scored checks all sit at weight 0', async () => {
    // Every scored rule zeroed. The scorer treats an empty pool as "hard-filter
    // only" and would give everyone who clears the gates 100 — with every rule failed.
    const rubric = rubricWith([
        rule({ id: 'r1', ruleId: 'R1', type: 'baseline', hardFilter: true, weight: null }),
        rule({ id: 'p1', ruleId: 'P1', type: 'p0', weight: 0 }),
        rule({ id: 'p2', ruleId: 'P2', type: 'p0', weight: 0 }),
    ]);
    const { runner, repo } = statefulRunner(rubric);
    await assert.rejects(
        () => runner.freezeRubric({ jobId: 'job', actorId: 'u1' }),
        (err) => {
            assert.equal(err.code, 'ZERO_WEIGHT_POOL');
            assert.equal(err.status, 422);
            assert.match(err.message, /weight 0/);
            return true;
        }
    );
    assert.notEqual(repo.state.status, 'frozen');
});

test('a hard-filter-only rubric (no scored checks at all) still freezes — that is a valid design', async () => {
    const rubric = rubricWith([
        rule({ id: 'r1', ruleId: 'R1', type: 'baseline', hardFilter: true, weight: null }),
        rule({ id: 'r2', ruleId: 'R2', type: 'baseline', hardFilter: true, weight: null }),
    ]);
    const { runner, repo } = statefulRunner(rubric);
    await runner.freezeRubric({ jobId: 'job', actorId: 'u1' });
    assert.equal(repo.state.status, 'frozen');
});

test('a disabled zero-weight rule does not count as a scored check', async () => {
    const rubric = rubricWith([
        rule({ id: 'p1', ruleId: 'P1', type: 'p0', weight: 50 }),
        rule({ id: 'p2', ruleId: 'P2', type: 'p0', weight: 0, status: 'disabled' }),
    ]);
    const { runner, repo } = statefulRunner(rubric);
    await runner.freezeRubric({ jobId: 'job', actorId: 'u1' });
    assert.equal(repo.state.status, 'frozen');
});

test('an applied edit rebuilds the screening brief the model reads, from the synced DSL', async () => {
    // final_evaluation_prompt is a string snapshot built at compile. A rule the
    // recruiter zeroes must leave it, or the model is briefed on a requirement
    // the scorer ignores.
    const rubric = rubricWith([
        rule({ id: 'p1', ruleId: 'P1', type: 'p0', weight: 70 }),
        rule({ id: 'p2', ruleId: 'P2', type: 'p0', weight: 30 }),
    ]);
    rubric.rubricDsl.rubric_dsl.rules.find((r) => r.rule_id === 'P1').description = 'Owned a payments ledger end to end';
    rubric.rubricDsl.rubric_dsl.rules.find((r) => r.rule_id === 'P2').description = 'Spoke at a conference about Rust';
    rubric.rubricDsl.final_evaluation_prompt = 'STALE BRIEF mentioning Spoke at a conference about Rust';
    rubric.finalEvaluationPrompt = rubric.rubricDsl.final_evaluation_prompt;
    const staleBrief = rubric.finalEvaluationPrompt;
    const { runner, repo } = statefulRunner(rubric);

    await runner.updateRubric({ jobId: 'job', actorId: 'u1', confirmWeightChange: true, ruleUpdates: [{ ruleId: 'P2', weight: 0 }] });

    const synced = repo.calls.rubricUpdates.find((d) => d.rubricDsl);
    assert.ok(synced.rubricDsl.final_evaluation_prompt, 'the brief was rebuilt');
    assert.notEqual(synced.rubricDsl.final_evaluation_prompt, staleBrief);
    assert.match(synced.rubricDsl.final_evaluation_prompt, /Owned a payments ledger end to end/);
    assert.doesNotMatch(synced.rubricDsl.final_evaluation_prompt, /conference about Rust/);
    assert.equal(synced.finalEvaluationPrompt, synced.rubricDsl.final_evaluation_prompt, 'the column mirrors the DSL');
});
