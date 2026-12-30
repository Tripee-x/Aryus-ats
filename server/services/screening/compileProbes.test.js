/**
 * Interview probes through the compile pipeline.
 *
 * The three build calls are scripted (no model is called). What is proven: every build
 * prompt carries the probe brief, the `interview_probes` each build returns are unioned
 * into rubric_dsl.rules as unscored rules, and none of it reaches the scorer's rubric, the
 * 100-point pool, the scorer's instruction or the JD-coverage check.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { compileRubricForJob } = require('./screeningPipeline');
const { INTERVIEW_PROBE_BRIEF } = require('./interviewProbes');
const { isInterviewProbe } = require('./ruleScope');
const { jdCoverage } = require('./jdCoverage');
const { rubricForModel } = require('./deterministicRules');

const FIXTURES = path.join(__dirname, '..', '..', 'evals', 'fixtures', 'audit-2026-09-29');
const job = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'job.json'), 'utf8'));
const recorded = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'rubric.json'), 'utf8'));
const jdText = fs.readFileSync(path.join(FIXTURES, 'jd.txt'), 'utf8');

const STAMPED = ['rule_id', 'status', 'source', 'provenance', '_agreement', 'hard_filter_votes', 'field_targets', 'field_target'];
const strip = (item) => Object.fromEntries(Object.entries(item).filter(([key]) => !STAMPED.includes(key)));
const buildOf = (probes) => {
    const rubric = JSON.parse(JSON.stringify(recorded.rubricDsl.scoring_rubric));
    return {
        scoring_calibration: recorded.rubricDsl.scoring_calibration,
        required_resume_fields: recorded.rubricDsl.required_resume_fields,
        scoring_rubric: {
            baseline_checks: rubric.baseline_checks.filter((r) => r.source !== 'job_fields' && r.status !== 'disabled').map(strip),
            p0_weights: rubric.p0_weights.map(strip),
            red_flag_checks: rubric.red_flag_checks.map(strip),
        },
        screening_summary: recorded.rubricDsl.screening_summary,
        ...(probes ? { interview_probes: probes } : {}),
    };
};

const seen = [];
const compile = (builds) => compileRubricForJob({
    jdText,
    compiles: 3,
    jobFacts: { minExperience: job.minExperience, maxExperience: job.maxExperience, requiredSkills: [] },
    runCall: async ({ callType, prompt }) => {
        if (callType === 'JD_ANALYSIS') return { data: recorded.jdAnalysisJson, model: 'f', provider: 'f', latencyMs: 1 };
        seen.push(prompt);
        const lens = /STRICT LITERALIST/.test(prompt) ? 0 : /EQUIVALENCE-AWARE/.test(prompt) ? 1 : 2;
        return { data: builds[lens], model: 'f', provider: 'f', latencyMs: 1 };
    },
});

// The probe brief is part of the build prompt's static head, before the job and the lens, so every lens shares it and
// `interview_probes` is a key of the one schema instead of a late add-on to "return this exact JSON".
test('every build prompt carries the probe brief in its static head, before the job and the lens; the number of build calls is unchanged', async () => {
    seen.length = 0;
    await compile([buildOf(), buildOf(), buildOf()]);
    assert.equal(seen.length, 3, 'three builds, no extra call for probes');
    for (const prompt of seen) {
        assert.ok(prompt.includes(INTERVIEW_PROBE_BRIEF));
        assert.ok(prompt.indexOf(INTERVIEW_PROBE_BRIEF) < prompt.indexOf('<<<JOB_DESCRIPTION\n'), 'before the job');
        assert.ok(prompt.indexOf(INTERVIEW_PROBE_BRIEF) < prompt.indexOf('READING STANCE'), 'before the lens');
        assert.match(prompt, /"interview_probes":\[""\]/, 'the key is in the one output schema');
    }
});

test('the probes the builds return become unscored rules; the scored rubric is exactly what it was', async () => {
    const plain = await compile([buildOf(), buildOf(), buildOf()]);
    const out = await compile([
        buildOf(['What did you try and drop on the settlement service?', 'Why did you choose Cassandra over Postgres for that store?']),
        buildOf(['What was tried and dropped on the settlement service?']),
        buildOf(),
    ]);
    const rules = out.config.rubric_dsl.rules;
    const probes = rules.filter(isInterviewProbe);
    assert.equal(probes.length, 2, 'the repeated question is kept once');
    assert.ok(probes.every((p) => p.weight === null && p.hard_filter === false));
    const scoredOf = (o) => o.config.rubric_dsl.rules.filter((r) => !isInterviewProbe(r)).map((r) => [r.rule_id, r.weight]);
    assert.deepEqual(scoredOf(out), scoredOf(plain), 'no rule id or weight moved');
    assert.deepEqual(out.config.scoring_rubric, plain.config.scoring_rubric, 'the scorer\'s rubric copy carries no probe');
    assert.deepEqual(out.warnings, plain.warnings, 'a probe adds no warning');
    assert.equal(out.config.final_evaluation_prompt, plain.config.final_evaluation_prompt, 'the scorer is never told about a probe');
    assert.ok(!JSON.stringify(rubricForModel(out.config)).includes('settlement service'), 'never sent to the scorer');
});

test('a probe covers no JD requirement', async () => {
    const out = await compile([buildOf(['How do you use Python in production?']), buildOf(), buildOf()]);
    const gaps = jdCoverage({ jdText, requiredSkills: ['Python'], config: out.config }).uncovered.map((g) => g.text);
    assert.ok(gaps.includes('Python'), 'asking about Python in an interview is not checking it');
});
