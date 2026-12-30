/**
 * The build prompt's output contract, as compileRubric reads it.
 *
 * The build prompt asks for `claim` / `partial` / `fails` as separate fields and for model-written ids
 * (R1, P1, RF1) that an n_of_m can name. compileRubric must accept that and also the older shape without them,
 * because stored rows, the synthesis path and older fixtures still arrive in it. No model is called.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { compileRubric } = require('./rubricCompiler');
const { slimRubricForScorer } = require('./promptPayload');

const legacy = () => ({
    scoring_rubric: {
        baseline_checks: [{
            label: 'Runs a production service',
            check: 'Runs a backend service in production. PARTIAL if: deployed, ownership unclear. FAILS if: only side projects.',
            jd_quote: 'production services', resume_field: 'work_experience', reject_if_missing: false, weight: 10,
        }],
        p0_weights: [{
            label: 'Owned a payments service', signal: 'Owns a payments service end to end. PARTIAL if: contributed. FAILS if: none.',
            jd_quote: 'own critical components', resume_field: 'work_experience', weight: 40,
        }],
        red_flag_checks: [],
    },
});

const structured = () => ({
    scoring_rubric: {
        baseline_checks: [{
            rule_id: 'R1', label: 'Runs a production service',
            claim: 'Runs a backend service in production', partial: 'deployed, ownership unclear', fails: 'only side projects',
            jd_quote: 'production services', resume_field: 'work_experience', reject_if_missing: false, weight: 10, predicate: null,
        }],
        p0_weights: [{
            rule_id: 'P1', label: 'Owned a payments service',
            claim: 'Owns a payments service end to end', partial: 'contributed', fails: 'none',
            jd_quote: 'own critical components', resume_field: 'work_experience', weight: 40, predicate: null,
        }],
        red_flag_checks: [],
    },
});

const descriptionsOf = (config) => config.rubric_dsl.rules.map((r) => r.description);

test('claim / partial / fails compile to the same description as the legacy check string', () => {
    assert.deepEqual(descriptionsOf(compileRubric(structured())), descriptionsOf(compileRubric(legacy())));
});

test('the composed text is written back to check / signal, and claim / partial / fails never reach the scorer\'s rubric', () => {
    const out = compileRubric(structured());
    const [baseline] = out.scoring_rubric.baseline_checks;
    const [p0] = out.scoring_rubric.p0_weights;
    assert.match(baseline.check, /^Runs a backend service in production\. PARTIAL if: deployed, ownership unclear\. FAILS if: only side projects\.$/);
    assert.match(p0.signal, /^Owns a payments service end to end\. PARTIAL if: contributed\. FAILS if: none\.$/);
    for (const item of [baseline, p0]) {
        for (const key of ['claim', 'partial', 'fails']) assert.equal(item[key], undefined, `${key} would reach the scorer`);
    }
    const sent = JSON.stringify(slimRubricForScorer(out));
    assert.doesNotMatch(sent, /"(claim|partial|fails)"/);
});

test('a claim with no partial and no fails is just the claim (a rule decided in code carries no clause)', () => {
    const out = compileRubric({
        scoring_rubric: { baseline_checks: [{
            rule_id: 'R1', label: 'Uses Kafka', claim: 'A role describes using Kafka or a similar broker', partial: '', fails: '',
            jd_quote: 'Kafka', resume_field: 'work_experience',
            predicate: { type: 'corroborated', any_of: ['Kafka', 'Pulsar', 'RabbitMQ'], in: 'work_experience' },
        }], p0_weights: [], red_flag_checks: [] },
    });
    const [rule] = out.rubric_dsl.rules;
    assert.equal(rule.description, 'A role describes using Kafka or a similar broker');
    assert.equal(rule.evaluator, 'deterministic', 'no clause: code decides');
});

test('a legacy check string wins when both shapes are present', () => {
    const both = structured();
    both.scoring_rubric.baseline_checks[0].check = 'LEGACY TEXT. PARTIAL if: a. FAILS if: b.';
    const out = compileRubric(both);
    assert.equal(out.rubric_dsl.rules[0].description, 'LEGACY TEXT. PARTIAL if: a. FAILS if: b.');
    assert.equal(out.scoring_rubric.baseline_checks[0].claim, undefined);
});

test('dead output fields the old prompt asked for are tolerated and ignored', () => {
    const out = compileRubric({
        ...structured(), required_resume_fields: ['work_experience'], screening_summary: 'a summary', deprioritize_if_present: true,
    });
    assert.equal(out.rubric_dsl.rules.length, 2);
    assert.ok(out.required_resume_fields.includes('work_experience') && out.required_resume_fields.includes('name'));
});

test('a model-written id R1 / P1 / RF1 is kept as written: every consumer, fixture and stored verdict addresses a rule by it', () => {
    const cfg = structured();
    cfg.scoring_rubric.red_flag_checks = [{ rule_id: 'RF1', label: 'Job hopping', check: 'Three roles under six months each', resume_field: 'work_experience', score_penalty: 0 }];
    assert.deepEqual(compileRubric(cfg).rubric_dsl.rules.map((r) => r.rule_id), ['R1', 'P1', 'RF1']);
    // An unnumbered rule still gets the minted shape.
    assert.match(compileRubric(legacy()).rubric_dsl.rules[0].rule_id, /^R1-[a-z0-9-]+$/);
});

test('an n_of_m naming R3, R4 and R5 resolves against those rules in the same compile', () => {
    const rule = (id, claim, extra = {}) => ({ rule_id: id, label: claim, claim, partial: 'p', fails: '', jd_quote: claim, resume_field: 'work_experience', weight: 10, ...extra });
    const cfg = {
        scoring_rubric: {
            baseline_checks: [
                rule('R1', 'Uses Docker in production'),
                rule('R2', 'Any two of the datastores', { predicate: { type: 'n_of_m', n: 2, rule_ids: ['R3', 'R4', 'R5'] }, partial: '' }),
                rule('R3', 'Has run PostgreSQL in production'),
                rule('R4', 'Has run MongoDB in production'),
                rule('R5', 'Has run Cassandra in production'),
            ],
            p0_weights: [], red_flag_checks: [],
        },
    };
    const out = compileRubric(cfg);
    const ids = new Set(out.rubric_dsl.rules.map((r) => r.rule_id));
    const nOfM = out.rubric_dsl.rules.find((r) => r.rule_id === 'R2');
    assert.deepEqual(nOfM.predicate.rule_ids, ['R3', 'R4', 'R5']);
    assert.ok(nOfM.predicate.rule_ids.every((id) => ids.has(id)), 'every counted rule exists');
    assert.equal(nOfM.evaluator, 'deterministic');
});

test('an n_of_m id that names no rule is left as written, for the repair step to see', () => {
    const cfg = {
        scoring_rubric: { baseline_checks: [
            { rule_id: 'R1', label: 'Any two', claim: 'Any two of these', jd_quote: 'x', resume_field: 'work_experience', weight: 10, predicate: { type: 'n_of_m', n: 1, rule_ids: ['R9'] } },
        ], p0_weights: [], red_flag_checks: [] },
    };
    const [rule] = compileRubric(cfg).rubric_dsl.rules;
    assert.deepEqual(rule.predicate.rule_ids, ['R9']);
});

// ── A verb pair is one activity ───────────────────────────────────────────────────────────────────────────────

const { isCompoundClaim } = require('./rubricCompiler');

test('"designed and built" and "built and operated" are one activity, not two requirements', () => {
    assert.equal(isCompoundClaim('Has designed and built REST APIs that ran in production'), false);
    assert.equal(isCompoundClaim('Owned and shipped a payments service'), false);
    assert.equal(isCompoundClaim('Built and operated a backend service with live traffic'), false);
});

test('two requirements welded with "and" are still two things', () => {
    assert.equal(isCompoundClaim('work_experience shows shipping in a typed language and production Postgres schema work'), true);
    assert.equal(isCompoundClaim('Docker and Kubernetes and CI/CD pipelines in production'), false, 'capitalised names are a listing, as before');
    assert.equal(isCompoundClaim('Has run services in production and mentored other engineers on incident response'), true);
});
