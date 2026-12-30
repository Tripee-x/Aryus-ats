/**
 * Consensus also clusters by the JD line a rule was quoted from.
 *
 * Quorum on claim-vocabulary Jaccard alone (threshold 0.28) lets three differently worded readings of one JD line land in
 * three clusters and each be dropped at 1/3. In a recorded compile a datastore requirement was lost that way, and what
 * survived was an n_of_m counting rules nobody kept. Two rules of one type that were quoted from the same span of the
 * description are the same requirement when they also share some vocabulary or some named skill; two rules quoted from one line
 * that ask for different named skills are not merged ("Python (Django/FastAPI) and/or Node.js" is one line with three checks).
 * No model is called.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { consensusRubric, sameRequirement, quoteOverlap } = require('./rubricConsensus');
const { compileRubric } = require('./rubricCompiler');
const { quoteTokenRange } = require('./jdQuote');

const JD = [
    'Required Skills And Experience',
    '7-10 years of experience in backend/software engineering roles.',
    'Strong proficiency in Python, with hands-on experience in Django and/or FastAPI; experience with Node.js is a plus.',
    'Solid understanding of both relational and NoSQL databases - PostgreSQL, MongoDB, and Cassandra.',
    'Practical experience with Docker and Kubernetes for containerization and orchestration.',
].join('\n');
const STORES = 'Solid understanding of both relational and NoSQL databases - PostgreSQL, MongoDB, and Cassandra';
const PYTHON_LINE = 'Strong proficiency in Python, with hands-on experience in Django and/or FastAPI';

const rule = (text, jd_quote, extra = {}) => ({
    label: text.slice(0, 30), check: `${text}. PARTIAL if: less. FAILS if: none.`, jd_quote, resume_field: 'work_experience', weight: 10, ...extra,
});
const compileOf = (baseline, p0 = [{ signal: 'Owns a service end to end. PARTIAL if: contributes.', weight: 100, jd_quote: 'Strong proficiency in Python', resume_field: 'work_experience' }]) => compileRubric({
    scoring_calibration: { top: 't', mid: 'm', weak: 'w' },
    scoring_rubric: { baseline_checks: baseline, p0_weights: p0, red_flag_checks: [] },
});
const consensus = (configs) => consensusRubric(configs, { jdText: JD, requested: configs.length });

test('the same JD line worded three different ways is ONE requirement kept, not three dropped at 1/3', () => {
    const configs = [
        compileOf([rule('Has run PostgreSQL, MongoDB or Cassandra in production services', STORES)]),
        compileOf([rule('Shows relational and NoSQL database design across PostgreSQL and MongoDB', STORES)]),
        compileOf([rule('Chose the right datastore for each access pattern: PostgreSQL, MongoDB or Cassandra', STORES)]),
    ];
    const out = consensus(configs);
    assert.equal(out.report.kept >= 2, true);
    const stores = out.config.rubric_dsl.rules.filter((r) => r.type === 'baseline' && r.jd_quote === STORES);
    assert.equal(stores.length, 1, JSON.stringify(out.config.rubric_dsl.rules.map((r) => [r.rule_id, r.jd_quote])));
    assert.equal(out.report.droppedClaims.filter((d) => d.type === 'baseline').length, 0, 'nothing was dropped at 1/3');
});

test('by word overlap alone the same three readings are three clusters, none of them at quorum', () => {
    // The word-overlap rule alone cannot join them, which is why the span rule exists.
    const [a, b, c] = ['Has run PostgreSQL, MongoDB or Cassandra in production services', 'Shows relational and NoSQL database design across PostgreSQL and MongoDB', 'Chose the right datastore for each access pattern: PostgreSQL, MongoDB or Cassandra']
        .map((t) => compileOf([rule(t, STORES)]).rubric_dsl.rules.find((r) => r.type === 'baseline'));
    for (const [x, y] of [[a, b], [b, c], [a, c]]) assert.equal(sameRequirement(x, y, { jdText: '' }), false);
    assert.equal(sameRequirement(a, b, { jdText: JD }), true);
});

test('GUARD: one JD line, three different named skills, is not merged', () => {
    const configs = [
        compileOf([rule('Python is used in production services', PYTHON_LINE, { predicate: { type: 'corroborated', any_of: ['Python'], in: 'work_experience' } })]),
        compileOf([rule('Django or FastAPI is used to build the service layer', PYTHON_LINE, { predicate: { type: 'corroborated', any_of: ['Django', 'FastAPI'], in: 'work_experience' } })]),
        compileOf([rule('Node.js is used for services', PYTHON_LINE, { predicate: { type: 'corroborated', any_of: ['Node.js'], in: 'work_experience' } })]),
    ];
    const out = consensus(configs);
    const kept = out.config.rubric_dsl.rules.filter((r) => r.type === 'baseline');
    // Each is its own cluster at 1/3: none reaches quorum, and none absorbs another.
    assert.equal(out.report.kept + out.report.dropped >= 3, true);
    assert.ok(kept.length <= 1, 'the three checks are not welded into one');
    const [python, django] = configs.map((c) => c.rubric_dsl.rules.find((r) => r.type === 'baseline'));
    assert.equal(sameRequirement(python, django, { jdText: JD }), false);
});

test('rules that name intersecting skills and share the JD line ARE the same requirement, whatever their wording', () => {
    const [a, b] = [
        compileOf([rule('A service layer built with Python', PYTHON_LINE, { predicate: { type: 'corroborated', any_of: ['Python', 'Django'], in: 'work_experience' } })]),
        compileOf([rule('Shipped features on Django and FastAPI', PYTHON_LINE, { predicate: { type: 'corroborated', any_of: ['Django', 'FastAPI'], in: 'work_experience' } })]),
    ].map((c) => c.rubric_dsl.rules.find((r) => r.type === 'baseline'));
    assert.equal(sameRequirement(a, b, { jdText: JD }), true);
});

test('two rules of different types are never the same requirement, quote or no quote', () => {
    const baseline = compileOf([rule('Runs PostgreSQL in production', STORES)]).rubric_dsl.rules.find((r) => r.type === 'baseline');
    const p0 = compileOf([], [{ signal: 'Runs PostgreSQL in production. PARTIAL if: some.', weight: 100, jd_quote: STORES, resume_field: 'work_experience' }]).rubric_dsl.rules.find((r) => r.type === 'p0');
    assert.equal(sameRequirement(baseline, p0, { jdText: JD }), false);
});

test('two years rules always cluster, so the years requirement is never dropped for being worded differently', () => {
    const years = (text, predicate) => compileOf([rule(text, '7-10 years of experience', { predicate })]).rubric_dsl.rules.find((r) => r.type === 'baseline');
    const a = years('At least 7 years of experience', { type: 'min_years', field: 'total_experience_years', value: 7 });
    const b = years('Seasoned career, seven to ten years', { type: 'range', field: 'total_experience_years', min: 7, max: 10 });
    assert.equal(sameRequirement(a, b, { jdText: '' }), true);
    const configs = [compileOf([rule('At least 7 years of experience', '7-10 years of experience', { predicate: a.predicate })]),
        compileOf([rule('Seasoned career, seven to ten years', '7-10 years of experience', { predicate: b.predicate })]),
        compileOf([rule('Has spent a long career in backend roles', '7-10 years of experience', { predicate: { type: 'range', field: 'total_experience_years', min: 7, max: 10 } })])];
    const out = consensus(configs);
    assert.equal(out.config.rubric_dsl.rules.filter((r) => r.type === 'baseline' && r.predicate && ['min_years', 'range'].includes(r.predicate.type)).length, 1);
});

test('a span that barely overlaps does not join two rules', () => {
    const a = compileOf([rule('Uses Docker and Kubernetes for containerization', 'Practical experience with Docker and Kubernetes for containerization and orchestration')]).rubric_dsl.rules.find((r) => r.type === 'baseline');
    const b = compileOf([rule('Owns databases in production', STORES)]).rubric_dsl.rules.find((r) => r.type === 'baseline');
    assert.equal(sameRequirement(a, b, { jdText: JD }), false);
    assert.equal(quoteOverlap(quoteTokenRange(a.jd_quote, JD), quoteTokenRange(b.jd_quote, JD)), 0);
});

test('a quote that is not in the description has no span, so it can only cluster the old way', () => {
    assert.equal(quoteTokenRange('a phrase the description never wrote', JD), null);
    assert.equal(quoteTokenRange('', JD), null);
    assert.equal(quoteTokenRange(STORES, ''), null);
    assert.equal(quoteOverlap(null, quoteTokenRange(STORES, JD)), 0);
});

test('a quote joined with an ellipsis covers both of its spans, and overlap is measured against the shorter one', () => {
    const whole = quoteTokenRange(STORES, JD);
    const joined = quoteTokenRange('Solid understanding … PostgreSQL, MongoDB, and Cassandra', JD);
    assert.ok(joined && joined.size < whole.size);
    assert.equal(quoteOverlap(joined, whole), 1, 'the shorter one lies wholly inside the longer');
});

// ── Measured on the recorded rules of the fixture job ───────────────────────────────────────────────────────────

test('measured on a recorded compile: the span rule never merges what that compile kept apart', () => {
    const dir = path.join(__dirname, '..', '..', 'evals', 'fixtures', 'audit-2026-09-29');
    const recorded = JSON.parse(fs.readFileSync(path.join(dir, 'rubric.json'), 'utf8'));
    const jdText = fs.readFileSync(path.join(dir, 'jd.txt'), 'utf8');
    const rules = recorded.rubricDsl.rubric_dsl.rules.filter((r) => r.status !== 'disabled' && r.type !== 'interview_probe');
    // Every pair of the recorded active rules of one type: the recorded compile kept them as separate requirements without a
    // span rule, so any pair that merges here has to be one a reader would accept.
    const withTokens = rules;
    const merged = [];
    for (let i = 0; i < withTokens.length; i += 1) {
        for (let j = i + 1; j < withTokens.length; j += 1) {
            const a = withTokens[i]; const b = withTokens[j];
            if (a.type !== b.type) continue;
            if (sameRequirement(a, b, { jdText })) merged.push([a.rule_id, b.rule_id, a.jd_quote === b.jd_quote]);
        }
    }
    // The only merges allowed are the years rules (always one requirement) and rules quoted from the very same line.
    for (const [x, y, sameQuote] of merged) {
        const yearsPair = [x, y].every((id) => /years|HF-MIN/i.test(id) || (rules.find((r) => r.rule_id === id).predicate || {}).type === 'min_years' || (rules.find((r) => r.rule_id === id).predicate || {}).type === 'range');
        assert.ok(yearsPair || sameQuote, `${x} and ${y} merged although quoted from different lines`);
    }
});
