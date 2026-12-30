'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseOverrides, applyOverrides } = require('./replayStored');
const { scoringConfigOf } = require('../services/screening/scoreModel');

const rubric = () => ({
    rubricDsl: {
        scoring_config: { scale_version: 3, must_have_weight_share: 50 },
        rubric_dsl: { rules: [
            { rule_id: 'P1', type: 'p0', weight: 40, status: 'active', evaluator: 'llm', jd_quote: 'Own event-driven architectures' },
            { rule_id: 'P2', type: 'p0', weight: 5, status: 'active', evaluator: 'llm', jd_quote: 'Mentor engineers' },
            { rule_id: 'P3', type: 'p0', weight: 5, status: 'active', evaluator: 'llm', jd_quote: 'Design APIs' },
            { rule_id: 'R1', type: 'baseline', weight: 20, status: 'active', evaluator: 'llm', jd_quote: 'Write Go' },
            { rule_id: 'R2', type: 'baseline', weight: 10, status: 'active', evaluator: 'llm', jd_quote: 'Use Kafka' },
            { rule_id: 'R3', type: 'baseline', weight: 10, status: 'active', evaluator: 'llm', jd_quote: 'Run services' },
            { rule_id: 'R4', type: 'baseline', weight: 10, status: 'active', evaluator: 'llm', jd_quote: 'Debug incidents' },
        ] },
    },
    rules: [{ ruleId: 'P1', weight: 40 }],
});

test('rubric_postprocess=w3 caps the stored rubric\'s weights and does not leak into scoring_config', () => {
    const overrides = parseOverrides(['rubric_postprocess=w3', 'p0_partial_credit=0.7']);
    assert.deepEqual(overrides, { rubric_postprocess: 'w3', p0_partial_credit: 0.7 });
    const out = applyOverrides(rubric(), overrides, { jdText: 'Own event-driven architectures. Mentor engineers. Design APIs. Write Go. Use Kafka. Run services. Debug incidents.' });
    const weights = out.rubricDsl.rubric_dsl.rules.map((r) => r.weight);
    assert.ok(Math.max(...weights) <= 20);
    assert.equal(out.rubricDsl.scoring_config.rubric_postprocess, undefined);
    assert.equal(out.rubricDsl.scoring_config.p0_partial_credit, 0.7);
    assert.equal(out.rules[0].weight, out.rubricDsl.rubric_dsl.rules[0].weight, 'the RubricRule row follows');
    assert.throws(() => parseOverrides(['rubric_postprocess=w9']));
    assert.throws(() => parseOverrides(['p0_partial_credit=2']));
});

test('p0_partial_credit is read on the new scale only', () => {
    assert.equal(scoringConfigOf({ scoring_config: { scale_version: 3, p0_partial_credit: 0.75 } }).p0PartialCredit, 0.75);
    assert.equal(scoringConfigOf({ scoring_config: { p0_threshold: 70, p0_partial_credit: 0.75 } }).p0PartialCredit, null, 'a v2 rubric ignores it');
    assert.equal(scoringConfigOf({ scoring_config: { scale_version: 3 } }).p0PartialCredit, null);
});
