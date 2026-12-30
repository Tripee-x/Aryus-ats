/**
 * The post-step of a new compile (rubricPostprocess.js): a JD line is not paid twice and no rule holds more than 20 of the 100.
 * No model is called: the compile tests feed compileRubricForJob a canned runCall.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { applyRubricPostprocess, sharedJdLinePairs, largestShare, COMPILER_VERSION, MAX_RULE_SHARE } = require('./rubricPostprocess');
const { compileRubricForJob, synthesizeRubricForJob, finishRubric } = require('./screeningPipeline');
const { validateRubric } = require('./rubricCompiler');
const { isScoredRule } = require('./ruleScope');
const jdAnalysisPrompt = require('./prompts/jdAnalysis');
const { slimRubricForScorer } = require('./promptPayload');

const JD = [
    'Own event-driven architectures end to end across the payments platform.',
    'Build and optimize distributed systems that serve millions of requests.',
    'Review code, mentor engineers and raise the quality bar for the team.',
    'Run services in production with real uptime responsibility and on-call.',
    'Design APIs and data models that other teams build on.',
    'Work with PostgreSQL and Redis for storage and caching.',
    'Debug incidents across services using logs, traces and metrics.',
    'Partner with product to turn ambiguous problems into shipped work.',
].join('\n');

const rule = (rule_id, type, weight, jd_quote, extra = {}) => ({
    rule_id, type, weight, jd_quote, status: 'active', evaluator: 'llm', hard_filter: false, ...extra,
});
const sum = (rules) => Math.round(rules.filter(isScoredRule).reduce((a, r) => a + Number(r.weight), 0) * 10) / 10;
const configOf = (rules) => ({ scoring_config: { scale_version: 3 }, rubric_dsl: { rules } });
const byId = (config, id) => config.rubric_dsl.rules.find((r) => r.rule_id === id);

// Eight scored rules (a baseline pool of 4 and a P0 pool of 4), flat weights as normaliseWeights leaves them.
const eight = (over = {}) => configOf([
    rule('R1', 'baseline', 14, 'Run services in production with real uptime responsibility and on-call'),
    rule('R2', 'baseline', 14, 'Work with PostgreSQL and Redis for storage and caching'),
    rule('R3', 'baseline', 14, 'Debug incidents across services using logs, traces and metrics'),
    rule('R4', 'baseline', 13, 'Design APIs and data models that other teams build on'),
    rule('P1', 'p0', over.p1 ?? 15, over.p1quote ?? 'Own event-driven architectures end to end across the payments platform'),
    rule('P2', 'p0', over.p2 ?? 10, over.p2quote ?? 'Build and optimize distributed systems that serve millions of requests'),
    rule('P3', 'p0', over.p3 ?? 10, 'Review code, mentor engineers and raise the quality bar for the team'),
    rule('P4', 'p0', over.p4 ?? 10, 'Partner with product to turn ambiguous problems into shipped work'),
]);

test('sharedJdLinePairs: overlapping quote spans pair, different words of one line and untraceable quotes do not', () => {
    const rules = [
        rule('R1', 'baseline', 10, 'Run services in production with real uptime responsibility and on-call'),
        rule('P1', 'p0', 10, 'services in production with real uptime responsibility'),
        rule('P2', 'p0', 10, 'Work with PostgreSQL'),
        rule('P3', 'p0', 10, 'Redis for storage and caching'),
        rule('P4', 'p0', 10, 'a sentence the description never says'),
        rule('P5', 'p0', 10, ''),
    ];
    const pairs = sharedJdLinePairs(rules, JD).map((p) => `${p.a.rule_id}-${p.b.rule_id}`);
    assert.deepEqual(pairs, ['R1-P1']);
});

test('the P0 rule that shares a line with a requirement drops to the lowest weight of the P0 pool and says why', () => {
    const config = eight({ p2quote: 'Run services in production with real uptime responsibility', p2: 25, p1: 25, p3: 10, p4: 10 });
    // normalise like the pipeline's last pass: sum to 100 first
    const total = sum(config.rubric_dsl.rules);
    for (const r of config.rubric_dsl.rules) r.weight = Math.round((r.weight / total) * 1000) / 10;
    const result = applyRubricPostprocess(config, { jdText: JD });
    const p2 = byId(config, 'P2');
    assert.equal(p2.jd_line_shared, 'R1');
    assert.ok(['P1', 'P3', 'P4'].every((id) => p2.weight < byId(config, id).weight), 'the payer holds the lowest weight of the P0 pool');
    assert.equal(result.sharedLines[0].rule_id, 'P2');
    assert.equal(result.sharedLines[0].shared_with, 'R1');
    assert.ok(result.warnings.some((w) => /P2 quotes the same line of the description as rule R1/.test(w)));
    assert.equal(byId(config, 'R1').jd_line_shared, undefined, 'the requirement is the first payer and is not labelled');
    assert.ok(Math.abs(sum(config.rubric_dsl.rules) - 100) <= 0.1);
});

test('two P0 rules on one line: the lighter one pays', () => {
    const config = eight({ p1: 18, p2: 12, p2quote: 'Own event-driven architectures end to end across the payments platform' });
    const result = applyRubricPostprocess(config, { jdText: JD });
    assert.equal(byId(config, 'P2').jd_line_shared, 'P1');
    assert.equal(byId(config, 'P1').jd_line_shared, undefined);
    assert.equal(result.sharedLines.length, 1);
});

test('no scored rule is left above 20, the total stays 100, and the excess goes to the same pool in proportion', () => {
    const config = eight({ p1: 100, p2: 20, p3: 20, p4: 20 });
    const rules = config.rubric_dsl.rules;
    // P0 pool 100 of 155 total; flat rescale like finishRubric
    const total = sum(rules);
    for (const r of rules) r.weight = Math.round((r.weight / total) * 1000) / 10;
    const before = Object.fromEntries(rules.map((r) => [r.rule_id, r.weight]));
    const result = applyRubricPostprocess(config, { jdText: JD });
    assert.ok(Math.max(...rules.map((r) => r.weight)) <= MAX_RULE_SHARE, 'cap held');
    assert.ok(Math.abs(sum(rules) - 100) <= 0.1, `sums to ${sum(rules)}`);
    assert.ok(result.capped.some((c) => c.rule_id === 'P1'));
    assert.equal(byId(config, 'P1').weight_capped_from, before.P1);
    // The P0 pool (4 x 20 = 80) can hold its own total, so the baseline rules only move by the 1 dp rounding drift.
    for (const id of ['R1', 'R2', 'R3', 'R4']) assert.ok(Math.abs(byId(config, id).weight - before[id]) <= 0.3, `${id} untouched when its own pool absorbed the excess`);
});

test('water-filling: a rule that reaches the cap stops receiving and the rest carry on', () => {
    const rules = [
        rule('P1', 'p0', 50, 'q1'), rule('P2', 'p0', 19, 'q2'), rule('P3', 'p0', 10, 'q3'), rule('P4', 'p0', 6, 'q4'),
        rule('R1', 'baseline', 5, 'q5'), rule('R2', 'baseline', 5, 'q6'), rule('R3', 'baseline', 5, 'q7'),
    ];
    const config = configOf(rules);
    applyRubricPostprocess(config, { jdText: JD });
    assert.ok(Math.max(...rules.map((r) => r.weight)) <= MAX_RULE_SHARE);
    assert.ok(Math.abs(sum(rules) - 100) <= 0.1);
    assert.equal(byId(config, 'P1').weight, 20);
    assert.equal(byId(config, 'P2').weight, 20, 'P2 reached the cap and kept it');
});

test('knockouts, the years floor and probes keep exactly the weight they have; a small rubric is left alone', () => {
    const years = rule('R0', 'baseline', 30, 'years', { hard_filter: true, predicate: { type: 'min_years', field: 'total_experience_years', min: 5 } });
    const probe = { rule_id: 'IP1', type: 'interview_probe', weight: null, status: 'active' };
    const knockout = rule('K1', 'baseline', null, 'k', { hard_filter: true });
    const config = eight();
    config.rubric_dsl.rules.push(years, probe, knockout);
    applyRubricPostprocess(config, { jdText: JD });
    assert.equal(byId(config, 'R0').weight, 30, 'the years floor is not capped');
    assert.equal(byId(config, 'K1').weight, null);
    const small = configOf([rule('R1', 'baseline', 40, 'q'), rule('P1', 'p0', 60, 'q2')]);
    const result = applyRubricPostprocess(small, { jdText: JD });
    assert.equal(result.applied, false);
    assert.equal(byId(small, 'P1').weight, 60);
});

// ── through the pipeline, with a canned model ─────────────────────────────────────────────────────────────

const analysis = {
    role: 'Backend engineer', role_type: 'engineering',
    role_context: { seniority_level: 'mid', archetype: 'builder', people_management: false, org_stage: 'unknown', domain_constraints: '' },
    one_liner: 'Someone who has owned backend services in production.',
    baseline_signals: ['Runs services in production.'], p0_signals: ['Has owned a service.', 'Has led a design.', 'Has mentored.', 'Has shipped ambiguous work.'],
    red_flags: [], jd_quality_score: 8, vague_requirements: [], conflicting_requirements: [], gap_questions: [],
};
const prose = (id, label, quote, weight, extra = {}) => ({
    rule_id: id, label, claim: `${label} in a concrete role`, partial: 'the same at a smaller scope', fails: '',
    jd_quote: quote, resume_field: 'work_experience', weight, predicate: null, ...extra,
});
const build = {
    scoring_calibration: { top: 'a', mid: 'b', weak: 'c' },
    scoring_rubric: {
        baseline_checks: [
            prose('R1', 'Runs production services', 'Run services in production with real uptime responsibility and on-call', 40, { reject_if_missing: false }),
            prose('R2', 'Uses PostgreSQL and Redis', 'Work with PostgreSQL and Redis for storage and caching', 10),
            prose('R3', 'Debugs incidents across services', 'Debug incidents across services using logs, traces and metrics', 10),
            prose('R4', 'Designs APIs other teams use', 'Design APIs and data models that other teams build on', 10),
        ],
        p0_weights: [
            prose('P1', 'Owned event-driven architectures', 'Own event-driven architectures end to end across the payments platform', 40),
            prose('P2', 'Runs production with uptime duty', 'Run services in production with real uptime responsibility', 10),
            prose('P3', 'Mentors engineers', 'Review code, mentor engineers and raise the quality bar for the team', 10),
            prose('P4', 'Ships ambiguous work', 'Partner with product to turn ambiguous problems into shipped work', 10),
        ],
        red_flag_checks: [],
    },
    interview_probes: [],
};
const fakeRun = (calls = []) => async (call) => {
    calls.push(call);
    return { data: call.callType === 'JD_ANALYSIS' ? analysis : build, usage: {} };
};

test('a fresh compile: shared line labelled, no rule above 20, total 100, valid, stamped, level and title reach the analysis prompt', async () => {
    const calls = [];
    const out = await compileRubricForJob({ jdText: JD, jobFacts: { minExperience: 4 }, jobTitle: 'Backend Engineer', runCall: fakeRun(calls), compiles: 1 });
    const rules = out.config.rubric_dsl.rules;
    assert.equal(out.config.scoring_config.compiler_version, COMPILER_VERSION);
    assert.equal(out.config.scoring_config.scale_version, 3);
    const p2 = rules.find((r) => r.jd_quote && /uptime responsibility$/.test(r.jd_quote) && r.type === 'p0');
    assert.ok(p2 && p2.jd_line_shared, 'P0 rule on the requirement\'s line is labelled');
    const scored = rules.filter(isScoredRule);
    assert.ok(Math.max(...scored.map((r) => r.weight)) <= MAX_RULE_SHARE, `largest ${largestShare(rules).weight}`);
    assert.ok(Math.abs(sum(rules) - 100) <= 1);
    const errors = validateRubric(out.config, { jdText: JD });
    assert.deepEqual(errors.filter((e) => /sum to|expected 100/.test(e)), []);
    assert.ok(out.warnings.some((w) => /same line of the description/.test(w)));
    assert.ok(out.consensus.rubricPostprocess.sharedLines.length >= 1);
    const analysisCall = calls.find((c) => c.callType === 'JD_ANALYSIS');
    assert.match(analysisCall.prompt, /JOB LEVEL: mid \(the recruiter asks for 4 years\)\nJOB TITLE: Backend Engineer\n\n<job_description>/);
    assert.ok(analysisCall.prompt.indexOf('JOB LEVEL:') > analysisCall.prompt.indexOf('Return this exact JSON structure'), 'the level sits after the static text, before the JD');
    // What the scorer is sent is the slimmed rubric_dsl (screeningPipeline.scoreCandidate); scoring_rubric never carries these keys.
    assert.ok(rules.some((r) => r.jd_line_shared), 'the stored rules carry the label, so the check below is not vacuous');
    const sent = JSON.stringify(slimRubricForScorer(out.config.rubric_dsl));
    assert.doesNotMatch(sent, /jd_line_shared|weight_capped_from/);
    assert.match(sent, /"rule_id"/);
});

test('the analysis prompt names the level and has no outlier wording', () => {
    const text = jdAnalysisPrompt.system + jdAnalysisPrompt.build({ JOB_LEVEL: 'senior', JOB_TITLE: 'Staff Go engineer', JD_TEXT: 'x' });
    assert.doesNotMatch(text, /top 10%|top 50%|inflection point/i);
    assert.match(text, /STRONG HIRE AT THIS JOB'S LEVEL/);
    assert.match(text, /3 to 4 strings/);
    assert.match(text, /JOB LEVEL: senior\nJOB TITLE: Staff Go engineer/);
    assert.match(jdAnalysisPrompt.build({ JD_TEXT: 'x' }), /JOB LEVEL: not stated/);
});

// ── who receives the weight, spills and small rubrics ────────────────────────────────────────────────────

test('weight no pool can hold under the cap is spread in proportion, never onto one rule, and the 1 dp drift step does not carry it', () => {
    // 6 scored rules: years floor 10 (locked), R1 20, R2 20, P1 25, P2 5, P3 20 with P3 quoting R1's line.
    const years = rule('R0', 'baseline', 10, 'years', { hard_filter: true, predicate: { type: 'min_years', field: 'total_experience_years', min: 5 } });
    const config = configOf([
        years,
        rule('R1', 'baseline', 20, 'Run services in production with real uptime responsibility and on-call'),
        rule('R2', 'baseline', 20, 'Work with PostgreSQL and Redis for storage and caching'),
        rule('P1', 'p0', 25, 'Own event-driven architectures end to end across the payments platform'),
        rule('P2', 'p0', 5, 'Build and optimize distributed systems that serve millions of requests'),
        rule('P3', 'p0', 20, 'Run services in production with real uptime responsibility'),
    ]);
    const result = applyRubricPostprocess(config, { jdText: JD });
    const free = ['R1', 'R2', 'P1', 'P2'].map((id) => byId(config, id).weight);
    // P3 stays at its floor, so R1 alone must not take the 5 points (which would put it at 25).
    assert.ok(byId(config, 'R1').weight < 22, `R1 ${byId(config, 'R1').weight} is not above the cap by the whole excess`);
    assert.ok(Math.max(...free) - Math.min(...free) <= 6, `spread evenly: ${free.join(', ')}`);
    assert.ok(result.unplaced > 0);
    assert.equal(byId(config, 'R0').weight, 10);
    assert.ok(Math.abs(sum(config.rubric_dsl.rules) - 100) <= 0.1);
    assert.ok(result.warnings.some((w) => /could not be placed under the 20-point cap.*spread over the free rules in proportion/.test(w)));
    assert.ok(!result.warnings.some((w) => /could not be moved/.test(w)));
});

test('weight that spills from one pool to the other is reported with the requirements\' share before and after', () => {
    // A P0 pool of 3 rules holding 65 cannot stay under 20 each (60): the excess spills into the requirements.
    const config = configOf([
        rule('R1', 'baseline', 7, 'Work with PostgreSQL and Redis for storage and caching'),
        rule('R2', 'baseline', 7, 'Debug incidents across services using logs, traces and metrics'),
        rule('R3', 'baseline', 7, 'Design APIs and data models that other teams build on'),
        rule('R4', 'baseline', 7, 'Partner with product to turn ambiguous problems into shipped work'),
        rule('R5', 'baseline', 7, 'Review code, mentor engineers and raise the quality bar for the team'),
        rule('P1', 'p0', 25, 'Own event-driven architectures end to end across the payments platform'),
        rule('P2', 'p0', 20, 'Build and optimize distributed systems that serve millions of requests'),
        rule('P3', 'p0', 20, 'Run services in production with real uptime responsibility and on-call'),
    ]);
    const result = applyRubricPostprocess(config, { jdText: JD });
    assert.equal(result.requirementShare.before, 35);
    assert.equal(result.requirementShare.after, 40);
    assert.ok(result.warnings.some((w) => /requirements' share of the 100 points from 35 to 40/.test(w)));
    // Nothing spilled: no share note.
    const quiet = applyRubricPostprocess(eight({ p1: 20 }), { jdText: JD });
    assert.ok(!quiet.warnings.some((w) => /requirements' share/.test(w)));
    assert.equal(quiet.requirementShare.before, quiet.requirementShare.after);
});

test('a payer that already holds the lowest weight is not described as reduced', () => {
    const config = eight({ p1: 10, p2: 10, p3: 10, p4: 10, p2quote: 'Run services in production with real uptime responsibility' });
    config.rubric_dsl.rules.find((r) => r.rule_id === 'R4').weight = 17; // keep the total at 100
    const result = applyRubricPostprocess(config, { jdText: JD });
    const note = result.warnings.find((w) => /Rule P2 quotes the same line/.test(w));
    assert.ok(note, 'the pair is still reported');
    assert.equal(result.sharedLines[0].from, result.sharedLines[0].to);
    assert.doesNotMatch(note, /set to the lowest weight|\(\d+(\.\d)? to \d+(\.\d)?\)/);
    assert.match(note, /already held the lowest weight/);
    assert.equal(byId(config, 'P2').jd_line_shared, 'R1', 'the label stays');
});

test('a one- or two-word quote never pairs, even when its first occurrence lies inside a longer quote', () => {
    const jd = [
        'Run Kafka pipelines that feed the billing platform every night.',
        'Build dashboards for finance and keep Kafka consumers healthy under load.',
    ].join('\n');
    const rules = [
        rule('R1', 'baseline', 10, 'Kafka'),
        rule('P1', 'p0', 10, 'Run Kafka pipelines that feed the billing platform'),
        rule('P2', 'p0', 10, 'keep Kafka consumers healthy under load'),
        rule('R2', 'baseline', 10, 'Kafka consumers'),
    ];
    const pairs = sharedJdLinePairs(rules, jd).map((p) => `${p.a.rule_id}-${p.b.rule_id}`);
    // R1/R2 are too short to say which line they meant; P1 and P2 cover different words of the description.
    assert.deepEqual(pairs, []);
});

test('the post-step is gated: finishRubric without postprocess, or on a config without scale_version 3, leaves weights alone and writes no stamp', () => {
    const make = (scale) => {
        const config = eight({ p1: 100, p2: 20, p3: 20, p4: 20 });
        const rules = config.rubric_dsl.rules;
        const total = sum(rules);
        for (const r of rules) r.weight = Math.round((r.weight / total) * 1000) / 10;
        if (scale === undefined) delete config.scoring_config.scale_version;
        return config;
    };
    for (const [label, scale, postprocess] of [['synthesis path', 3, false], ['old scale', undefined, true]]) {
        const config = make(scale);
        const before = JSON.stringify(config.rubric_dsl.rules.map((r) => r.weight));
        finishRubric(config, { jdText: JD, jobFacts: {}, postprocess });
        // finishRubric's own normaliseWeights may re-round; the cap must not have been applied (P1 still above 20) and no label written.
        assert.ok(byId(config, 'P1').weight > MAX_RULE_SHARE, `${label}: cap not applied (${before})`);
        assert.equal(config.scoring_config.compiler_version, undefined, `${label}: no stamp`);
        assert.ok(config.rubric_dsl.rules.every((r) => r.jd_line_shared === undefined && r.weight_capped_from === undefined), `${label}: no labels`);
    }
});

test('a resynthesis keeps the stamp of the rubric it was anchored on, and writes none when the anchor has none', async () => {
    const previous = (await compileRubricForJob({ jdText: JD, jobFacts: { minExperience: 4 }, runCall: fakeRun(), compiles: 1 })).config;
    assert.equal(previous.scoring_config.compiler_version, COMPILER_VERSION);
    const run = async () => ({ data: build, usage: {} });
    const again = await synthesizeRubricForJob({ baseCriteria: previous, previousRubric: previous, recruiterParams: [{ instructions: 'x' }], candidateFeedback: [], jdAnalysis: analysis, jdText: JD, runCall: run });
    assert.equal(again.config.scoring_config.compiler_version, COMPILER_VERSION);
    const old = JSON.parse(JSON.stringify(previous));
    delete old.scoring_config.compiler_version;
    const unstamped = await synthesizeRubricForJob({ baseCriteria: old, previousRubric: old, recruiterParams: [{ instructions: 'x' }], candidateFeedback: [], jdAnalysis: analysis, jdText: JD, runCall: run });
    assert.equal(unstamped.config.scoring_config.compiler_version, undefined);
});
