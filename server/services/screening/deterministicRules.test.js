const test = require('node:test');
const assert = require('node:assert/strict');

const { compileRubric } = require('./rubricCompiler');
const { rubricForModel, deterministicRulesOf, evaluateDeterministicRules } = require('./deterministicRules');
const { scoreCandidate } = require('./screeningPipeline');

const RESUME = 'Priya Menon. Backend engineer. Own the settlement reconciliation service end to end, '
    + 'including its design, its deployment, its monitoring and the pager for it. Rewrote the matching '
    + 'engine in Go to handle partial settlement files.';

const FACTS = {
    name: 'Priya Menon',
    total_experience_years: 5.4,
    skills: ['Go', 'PostgreSQL', 'Kafka'],
    work_experience: [{
        company: 'Harbour Payments',
        role: 'Backend Engineer',
        start_date: '2021-02',
        end_date: 'present',
        description: 'Rewrote the matching engine in Go to handle partial settlement files.',
    }],
    projects: [],
};

const RUBRIC_INPUT = {
    final_evaluation_prompt: 'Evaluate. SCORING CALIBRATION: 80-100 owned a service; 50-79 contributed; <50 none.',
    scoring_calibration: { top: 'owned a service', mid: 'contributed', weak: 'nothing' },
    scoring_rubric: {
        baseline_checks: [
            {
                rule_id: 'R1',
                check: 'total_experience_years is at least 4',
                resume_field: 'total_experience_years',
                reject_if_missing: true,
                predicate: { type: 'min_years', field: 'total_experience_years', value: 4 },
            },
            {
                rule_id: 'R2',
                check: 'work_experience shows end-to-end ownership of a service',
                resume_field: 'work_experience',
                reject_if_missing: false,
            },
        ],
        p0_weights: [
            { rule_id: 'P1', signal: 'Owned a reconciliation system', weight: 100, resume_field: 'work_experience' },
        ],
        red_flag_checks: [],
    },
};

const compiled = () => compileRubric(RUBRIC_INPUT);

test('a rule with a usable predicate compiles as deterministic', () => {
    const config = compiled();
    const rules = config.rubric_dsl.rules;
    assert.equal(rules.find((r) => r.rule_id === 'R1').evaluator, 'deterministic');
    assert.equal(rules.find((r) => r.rule_id === 'R2').evaluator, 'llm');
    assert.equal(rules.find((r) => r.rule_id === 'P1').evaluator, 'llm');
    assert.deepEqual(deterministicRulesOf(config).map((r) => r.rule_id), ['R1']);
});

test('a rule with an UNUSABLE predicate falls back to the model and blocks the freeze', () => {
    const { validateRubric } = require('./rubricCompiler');
    const config = compileRubric({
        scoring_rubric: {
            baseline_checks: [{
                rule_id: 'R1',
                check: 'total_experience_years is at least 4',
                resume_field: 'total_experience_years',
                predicate: { type: 'min_years', field: 'vibes', value: 4 },
            }],
            p0_weights: [{ rule_id: 'P1', signal: 'Owned a service', weight: 100, resume_field: 'work_experience' }],
        },
    });

    // It must still be scoreable — falling back keeps the candidate judged.
    assert.equal(config.rubric_dsl.rules.find((r) => r.rule_id === 'R1').evaluator, 'llm');
    // And it must not reach production silently.
    const errors = validateRubric(config);
    assert.ok(errors.some((e) => e.startsWith('BLOCKING: ') && /unusable predicate/.test(e)), errors.join(' | '));
});

test('deterministic rules are stripped from what the model is shown', () => {
    const forModel = rubricForModel(compiled());
    const ids = forModel.baseline_checks.map((c) => c.rule_id);
    assert.ok(!ids.includes('R1'), 'the model must not be asked a rule it cannot decide');
    assert.ok(ids.includes('R2'));
    assert.equal(forModel.p0_weights.length, 1);
});

test('a rubric with no deterministic rules produces an unchanged model payload', () => {
    const plain = compileRubric({
        scoring_rubric: {
            baseline_checks: [{ rule_id: 'R1', check: 'Four years backend', reject_if_missing: true }],
            p0_weights: [{ rule_id: 'P1', signal: 'Owned a service', weight: 100 }],
        },
    });
    assert.deepEqual(rubricForModel(plain), plain.scoring_rubric);
});

test('a computed verdict carries the arithmetic and never claims a verified quote', () => {
    const { items, matches } = evaluateDeterministicRules({ rubricConfig: compiled(), facts: FACTS });
    assert.equal(items.length, 1);
    const item = items[0];
    assert.equal(item.rule_id, 'R1');
    assert.equal(item.verdict, 'pass');
    assert.equal(item.verification_level, 'computed');
    assert.equal(item.quote_verified, null, 'nothing was traced to the resume, so nothing may be reported as verified');
    // The arithmetic has to survive; the field's machine name does not. Predicates
    // describe what they measured in plain words ("total time worked across every
    // role"), so a rule asking for years of a specific discipline never presents its
    // total-years pass as if it confirmed the discipline. See predicates.js's
    // describeField.
    assert.match(item.evidence_quote, /total time worked across every role = 5\.4/);
    assert.match(item.evidence_quote, /required 4/);
    assert.match(item.evidence_quote, /not time in any particular discipline/);
    // The gate reads value_from_resume; without it a deterministic pass reads as
    // "passed without an evidence quote" and forces a needless review.
    assert.ok(matches[0].value_from_resume);
    assert.equal(matches[0].match, 'pass');
});

// ── End to end through the pipeline ──────────────────────────────────────────

const runWith = async ({ modelMatches, facts = FACTS }) => scoreCandidate({
    rubricConfig: compiled(),
    jdAnalysis: { role: 'Backend', role_context: {}, one_liner: '', baseline_signals: [], p0_signals: [] },
    escalation: { enabled: false },
    candidate: { fileName: 'r.pdf', name: 'Priya Menon', resumeText: RESUME, structured: facts },
    runCall: async ({ callType, prompt }) => {
        if (callType === 'RESUME_LENS') return { data: [{ summary: 'ok' }], model: 'f', provider: 'f', latencyMs: 1 };
        runWith.lastPrompt = prompt;
        return {
            data: [{ candidate_name: 'Priya Menon', classification: 'Baseline', field_matches: modelMatches }],
            model: 'f', provider: 'f', latencyMs: 1,
        };
    },
});

test('the model is never sent a deterministic rule, and cannot override its verdict', async () => {
    const result = await runWith({
        modelMatches: [
            // The model answers R1 anyway — a stale payload, or a model inventing an
            // entry. Its answer must not survive.
            { rule_id: 'R1', match: 'fail', value_from_resume: 'Rewrote the matching engine in Go' },
            { rule_id: 'R2', match: 'pass', value_from_resume: 'Rewrote the matching engine in Go to handle partial settlement files.' },
            { rule_id: 'P1', match: 'pass', value_from_resume: 'Rewrote the matching engine in Go to handle partial settlement files.' },
        ],
    });

    assert.ok(!runWith.lastPrompt.includes('total_experience_years is at least 4'),
        'the deterministic rule must not appear in the scoring prompt');

    const r1 = result.evidence_items.filter((e) => e.rule_id === 'R1');
    assert.equal(r1.length, 1, 'exactly one verdict per rule — the computed one replaces the model answer');
    assert.equal(r1[0].verdict, 'pass');
    assert.equal(r1[0].evaluator, 'deterministic');
    // Not rejected: the model said fail, the arithmetic says otherwise, and the
    // arithmetic is not a matter of opinion.
    assert.notEqual(result.classification, 'Reject');
});

test('a deterministic hard filter satisfies the gate without a resume quote', async () => {
    const result = await runWith({
        modelMatches: [
            { rule_id: 'R2', match: 'pass', value_from_resume: 'Rewrote the matching engine in Go to handle partial settlement files.' },
            { rule_id: 'P1', match: 'pass', value_from_resume: 'Rewrote the matching engine in Go to handle partial settlement files.' },
        ],
    });

    // R1 must not end up unproven, which would make the hard filter unproven and force a review.
    const notes = (result.baseline_review_notes || []).join(' ');
    assert.ok(!/at least 4/.test(notes), `a computed hard filter must not be reported unproven: ${notes}`);
    assert.equal(result.baseline_pass, true);
});

test('a deterministic rule the parser cannot answer goes to a human, never to a fail', async () => {
    const result = await runWith({
        facts: { ...FACTS, total_experience_years: null },
        modelMatches: [
            { rule_id: 'R2', match: 'pass', value_from_resume: 'Rewrote the matching engine in Go to handle partial settlement files.' },
            { rule_id: 'P1', match: 'pass', value_from_resume: 'Rewrote the matching engine in Go to handle partial settlement files.' },
        ],
    });

    const r1 = result.evidence_items.find((e) => e.rule_id === 'R1');
    assert.equal(r1.verdict, 'needs_review');
    assert.notEqual(result.classification, 'Reject');
});

test('a computed hard filter survives the two-pass re-gate with its evidence intact', async () => {
    // The reconciliation path rebuilds field_matches and blanks the evidence of
    // anything not quote-verified, so that an unverified model quote can never be
    // printed as the grounds for a decision. A computed verdict carries
    // quote_verified: null for a different reason: there is no quote, only
    // arithmetic. Blanking it would make the hard-filter gate read a correct pass as
    // "passed without an evidence quote" and leave the hard filter unproven.
    let scoringCalls = 0;
    const result = await scoreCandidate({
        rubricConfig: compiled(),
        jdAnalysis: { role: 'Backend', role_context: {}, one_liner: '', baseline_signals: [], p0_signals: [] },
        // Force the second opinion so the re-gate actually runs.
        escalation: { enabled: true, bands: { lowerBand: 0, upperBand: 100 } },
        candidate: { fileName: 'r.pdf', name: 'Priya Menon', resumeText: RESUME, structured: FACTS },
        runCall: async ({ callType }) => {
            if (callType === 'RESUME_LENS') return { data: [{ summary: 'ok' }], model: 'f', provider: 'f', latencyMs: 1 };
            scoringCalls += 1;
            return {
                data: [{
                    candidate_name: 'Priya Menon',
                    classification: 'Baseline',
                    field_matches: [
                        { rule_id: 'R2', match: 'pass', value_from_resume: 'Rewrote the matching engine in Go to handle partial settlement files.' },
                        { rule_id: 'P1', match: 'partial', value_from_resume: 'Rewrote the matching engine in Go to handle partial settlement files.' },
                    ],
                }],
                model: 'f', provider: 'f', latencyMs: 1,
            };
        },
    });

    // Three: an escalated candidate gets a majority-of-three vote.
    assert.equal(scoringCalls, 3, 'the re-gate path must actually have run');

    const r1Match = result.field_matches.find((m) => m.rule_id === 'R1');
    assert.match(r1Match.value_from_resume, /total time worked across every role = 5\.4/,
        'the arithmetic must survive the re-gate — it was never a quote to doubt');

    const notes = (result.baseline_review_notes || []).join(' ');
    assert.ok(!/without an evidence quote/.test(notes), notes);
    // Coverage is recorded on every path, not only where there is a gap: the
    // auto-reject interlock matters most on the rejected rows, and a clean pass has
    // to be distinguishable from a row written before the field existed.
    assert.deepEqual(result.hard_filter_coverage, {
        total: 1, proven: 1, unproven: 0, ratio: 1,
        forced_review: false, structurally_unprovable: false,
    }, 'a fully proven hard-filter set still records that it was fully proven');
});

test('a band on a knockout is refused — it would be computed and cost nothing', () => {
    const { validateRubric } = require('./rubricCompiler');
    const config = compileRubric({
        scoring_rubric: {
            baseline_checks: [{
                rule_id: 'R1',
                check: 'total_experience_years sits inside the 4-9 year band',
                resume_field: 'total_experience_years',
                reject_if_missing: true,
                predicate: { type: 'range', field: 'total_experience_years', min: 4, max: 9 },
            }],
            p0_weights: [{ rule_id: 'P1', signal: 'Owned a service', weight: 100, resume_field: 'work_experience' }],
        },
    });

    const errors = validateRubric(config);
    assert.ok(errors.some((e) => e.startsWith('BLOCKING: ') && /range on a hard filter/.test(e)), errors.join(' | '));
});

test('a years band: over it is met; under its floor is graded by the size of the gap, not flat', () => {
    const { computeScore } = require('./scoreModel');
    const config = compileRubric({
        scoring_rubric: {
            baseline_checks: [{
                rule_id: 'R1',
                check: 'total_experience_years sits inside the 4-9 year band',
                resume_field: 'total_experience_years',
                reject_if_missing: false,
                weight: 10,
                predicate: { type: 'range', field: 'total_experience_years', min: 4, max: 9 },
            }],
            p0_weights: [{ rule_id: 'P1', signal: 'Owned a service', weight: 100, resume_field: 'work_experience' }],
        },
    });
    const verdictAt = (years) => evaluateDeterministicRules({
        rubricConfig: config,
        facts: { ...FACTS, total_experience_years: years },
    }).items.find((i) => i.rule_id === 'R1');

    const over = verdictAt(16.9);
    assert.equal(over.verdict, 'pass', 'the requirement is the minimum; too experienced is not a miss');
    assert.match(over.evidence_quote, /above the 4–9 band/);
    // A shortfall is graded (yearsGap.js): 0.1 short is Partly met (x0.9), 2.0 short is Partly met (x0.8),
    // more than 2 short reads Not met. Above the top of a band and at the floor are Met.
    assert.equal(verdictAt(3.9).verdict, 'partial');
    assert.equal(verdictAt(3.9).years_gap.credit, 0.9);
    assert.equal(verdictAt(2).verdict, 'partial');
    assert.equal(verdictAt(2).years_gap.credit, 0.8);
    assert.equal(verdictAt(1.9).verdict, 'fail', '2.1 years short reads Not met');
    assert.equal(verdictAt(1.9).years_gap.credit, 0.5);
    assert.equal(verdictAt(4).verdict, 'pass');

    // A shortfall costs the rule part of its weight; it does not reject, because the engine never rejects anyone.
    const met = computeScore({
        result: { baseline_pass: true },
        rubricConfig: config,
        evidenceItems: [{ rule_id: 'R1', verdict: 'pass' }, { rule_id: 'P1', verdict: 'pass' }],
    });
    const missed = computeScore({
        result: { baseline_pass: true },
        rubricConfig: config,
        evidenceItems: [{ rule_id: 'R1', verdict: 'fail' }, { rule_id: 'P1', verdict: 'pass' }],
    });
    assert.ok(missed.p0Score < met.p0Score, 'a years rule that is Not met with no gap recorded earns 0 for that rule');
    assert.notEqual(missed.classification, 'Reject');
});

// ── Weight 0 and disabled rules are not shown to the model at all ─────────────

test('the model is not shown a scored rule the recruiter set to weight 0, nor a disabled one', () => {
    const config = compileRubric({
        scoring_rubric: {
            baseline_checks: [
                { rule_id: 'R1', check: 'Four years backend', reject_if_missing: true },
                { rule_id: 'R2', check: 'Shipped a service', reject_if_missing: false, weight: 10 },
            ],
            p0_weights: [
                { rule_id: 'P1', signal: 'Owned a service', weight: 60 },
                { rule_id: 'P2', signal: 'Ran on-call', weight: 40 },
                { rule_id: 'P3', signal: 'Wrote a blog', weight: 5 },
            ],
            red_flag_checks: [{ rule_id: 'RF1', check: 'Coordination language', score_penalty: 10 }],
        },
    });
    // What a recruiter's edits look like once rubricOverlay has copied the rows
    // onto the DSL: P2 zeroed, P3 disabled, R2 reworded and reweighted, RF1 repriced.
    const dsl = config.rubric_dsl.rules;
    dsl.find((r) => r.rule_id === 'P2').weight = 0;
    dsl.find((r) => r.rule_id === 'P3').status = 'disabled';
    dsl.find((r) => r.rule_id === 'R2').description = 'Shipped and ran a production service';
    dsl.find((r) => r.rule_id === 'R2').weight = 25;
    dsl.find((r) => r.rule_id === 'RF1').score_penalty = 3;

    const forModel = rubricForModel(config);
    assert.deepEqual(forModel.p0_weights.map((p) => p.rule_id), ['P1'], 'P2 (weight 0) and P3 (disabled) are gone');
    const r2 = forModel.baseline_checks.find((c) => c.rule_id === 'R2');
    assert.equal(r2.check, 'Shipped and ran a production service', 'the reworded text is what the model reads');
    assert.equal(r2.weight, 25);
    assert.equal(forModel.baseline_checks.find((c) => c.rule_id === 'R1').reject_if_missing, true);
    assert.equal(forModel.red_flag_checks.find((c) => c.rule_id === 'RF1').score_penalty, 3);
});

test('making a scored rule mandatory on the row makes it reject_if_missing for the model', () => {
    const config = compileRubric({
        scoring_rubric: {
            baseline_checks: [{ rule_id: 'R1', check: 'Four years backend', reject_if_missing: false, weight: 10 }],
            p0_weights: [{ rule_id: 'P1', signal: 'Owned a service', weight: 100 }],
        },
    });
    const r1 = config.rubric_dsl.rules.find((r) => r.rule_id === 'R1');
    r1.hard_filter = true; r1.weight = null;
    const forModel = rubricForModel(config);
    assert.equal(forModel.baseline_checks.find((c) => c.rule_id === 'R1').reject_if_missing, true);
});

test('a deterministic rule at weight 0 is not evaluated in code either', () => {
    const config = compiled();
    config.rubric_dsl.rules.find((r) => r.rule_id === 'R1').weight = 0;
    config.rubric_dsl.rules.find((r) => r.rule_id === 'R1').hard_filter = false;
    assert.deepEqual(deterministicRulesOf(config).map((r) => r.rule_id), []);
});
