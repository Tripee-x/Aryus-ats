/**
 * Scorer output, end to end through the gate and the score model. No model is called: RECORDED_*
 * below are the JSON a scorer returns, typed in the shape the
 * prompt asks for (candidateScore.js), once with the matched clause and once without it, as in
 * older stored scores. The tests prove three things at the seam the unit tests cannot: a clause that
 * contradicts its verdict is not scored, a verdict without a clause scores the same as before clauses
 * existed, and an interview probe changes nothing whatever the scorer says about it.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { validateScoringEvidence } = require('./evidenceGate');
const { computeScore } = require('./scoreModel');
const { buildFinalEvaluationPrompt } = require('./finalEvaluationPrompt');
const { compileRubric } = require('./rubricCompiler');

const RESUME = `Meera Raghavan. Backend engineer.
Owned the settlement reconciliation service end to end for four years, including its Postgres schema and its on-call rotation.
Rebuilt the matching engine in Go so partial settlement files reconcile against the ledger.
Tuned Postgres queries and indexes for the exception queue.`;

const rubric = () => {
    const config = compileRubric({
        scoring_rubric: {
            baseline_checks: [{ rule_id: 'R1', check: 'Shipped a backend service. FAILS if: only coursework', reject_if_missing: false }],
            p0_weights: [
                { rule_id: 'P1', signal: 'Owned a service end to end. FAILS if: only contributed', weight: 60, resume_field: 'work_experience' },
                { rule_id: 'P2', signal: 'Owned schema and partitioning decisions. FAILS if: only tuned queries', weight: 40, resume_field: 'work_experience' },
            ],
        },
    });
    return config;
};
const withProbe = (config, over = {}) => ({
    ...config,
    rubric_dsl: {
        ...config.rubric_dsl,
        rules: [...config.rubric_dsl.rules, {
            rule_id: 'IP1', type: 'interview_probe', status: 'active', weight: null, hard_filter: false,
            description: 'Ask what was tried and abandoned on the settlement engine, and why.', ...over,
        }],
    },
});

const ids = (config) => new Set(config.rubric_dsl.rules.map((r) => r.rule_id));
const weighted = (config) => new Set(config.rubric_dsl.rules.filter((r) => r.type === 'p0' || r.type === 'baseline').map((r) => r.rule_id));

// What the scorer returned (parsed JSON). P2 is the interesting one: the resume only tuned queries,
// which is the rule's own FAILS-if pattern.
const RECORDED_WITH_CLAUSES = JSON.parse(`{
  "candidate_name": "Meera Raghavan",
  "field_matches": [
    { "rule_id": "R1", "field": "work_experience", "value_from_resume": "Rebuilt the matching engine in Go so partial settlement files reconcile against the ledger.",
      "match": "pass", "matched_clause": "pass", "clause_excerpt": "Shipped a backend service", "note": "Shipped the matching engine." },
    { "rule_id": "P1", "field": "work_experience", "value_from_resume": "Owned the settlement reconciliation service end to end for four years",
      "match": "pass", "matched_clause": "pass", "clause_excerpt": "Owned a service end to end", "note": "Owned it." },
    { "rule_id": "P2", "field": "work_experience", "value_from_resume": "Tuned Postgres queries and indexes for the exception queue.",
      "match": "pass", "matched_clause": "fails", "clause_excerpt": "only tuned queries", "note": "Tuned queries; no schema decisions." },
    { "rule_id": "IP1", "field": "work_experience", "value_from_resume": "Rebuilt the matching engine in Go so partial settlement files reconcile against the ledger.",
      "match": "fail", "matched_clause": "fails", "clause_excerpt": "", "note": "Not on the resume." }
  ],
  "baseline_pass": true, "baseline_failures": [], "p0_score": 100, "overall_score": 80, "classification": "P0", "confidence": "high"
}`);

// The very same answers with the clause fields removed: the shape of older stored scores.
const withoutClauses = (recorded) => ({
    ...recorded,
    field_matches: recorded.field_matches.map((m) => {
        const copy = { ...m };
        delete copy.matched_clause;
        delete copy.clause_excerpt;
        return copy;
    }),
});
const RECORDED_OLD = withoutClauses(RECORDED_WITH_CLAUSES);

const run = (recorded, config) => {
    const { result, evidenceItems } = validateScoringEvidence(recorded, {
        validRuleIds: ids(config), weightedRuleIds: weighted(config), resumeText: RESUME,
    });
    const computed = computeScore({ result, rubricConfig: config, evidenceItems });
    return { result, evidenceItems, computed };
};

test('a recorded verdict that contradicts its own clause is not scored: P2 is sent to a person', () => {
    const { evidenceItems, computed, result } = run(RECORDED_WITH_CLAUSES, withProbe(rubric()));
    const p2 = evidenceItems.find((e) => e.rule_id === 'P2');
    assert.equal(p2.verdict, 'needs_review');
    assert.equal(p2.matched_clause, 'fails');
    const row = computed.perRule.find((r) => r.rule_id === 'P2');
    assert.equal(row.counted, false, 'an undecided rule earns nothing and is not counted');
    assert.equal(row.matched_clause, 'fails');
    // P2 undecided instead of credited: the score says so, rather than crediting a pass the scorer's
    // own clause disowned.
    assert.equal(row.earned, 0);
    assert.ok(computed.realizedScore < run(RECORDED_OLD, withProbe(rubric())).computed.realizedScore);
    assert.equal(computed.coverage < 1, true);
    // The rule is unscored and low confidence; the answer as a whole is not marked low, so no repeat is bought.
    assert.notEqual(result.confidence, 'low');
});

test('the same answers with no clause fields (every score stored before) still load and score as they did', () => {
    const { evidenceItems, computed } = run(RECORDED_OLD, withProbe(rubric()));
    assert.equal(evidenceItems.find((e) => e.rule_id === 'P2').verdict, 'pass');
    assert.equal(computed.realizedScore, 100);
    for (const row of computed.perRule) {
        assert.equal(Object.prototype.hasOwnProperty.call(row, 'matched_clause'), false, row.rule_id);
    }
});

test('agreeing clauses change no number: the annotated run equals the old-shape run', () => {
    const agreeing = {
        ...RECORDED_WITH_CLAUSES,
        field_matches: RECORDED_WITH_CLAUSES.field_matches.map((m) => (m.rule_id === 'P2'
            ? { ...m, match: 'fail', matched_clause: 'fails' }
            : m)),
    };
    const old = withoutClauses(agreeing);
    const a = run(agreeing, withProbe(rubric())).computed;
    const b = run(old, withProbe(rubric())).computed;
    for (const key of ['p0Score', 'overallScore', 'classification', 'coverage', 'realizedScore', 'evaluatedScore', 'confidence', 'capReason']) {
        assert.equal(a[key], b[key], key);
    }
});

test('whatever the scorer says about a probe, the score is what it is without the probe', () => {
    const plain = run(RECORDED_OLD, rubric()).computed;
    const probed = run(RECORDED_OLD, withProbe(rubric(), { weight: 50, hard_filter: true })).computed;
    for (const key of ['p0Score', 'overallScore', 'classification', 'coverage', 'realizedScore', 'evaluatedScore', 'totalWeight', 'capReason']) {
        assert.equal(probed[key], plain[key], key);
    }
    assert.equal(probed.perRule.some((r) => r.rule_id === 'IP1'), false);
});

test('the scorer is never briefed on the probe, so it has no reason to answer one', () => {
    const prompt = buildFinalEvaluationPrompt({ rubric: withProbe(rubric()), jdAnalysis: {} });
    assert.ok(!prompt.includes('IP1'));
    assert.ok(!prompt.includes('abandoned'));
});
