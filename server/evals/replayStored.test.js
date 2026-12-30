'use strict';

// The pure parts of evals/replayStored.js (metrics, CSV key, overrides, old-vs-new comparison) and its replay loop
// driven without a database. No psql, no .env, no model: the database loaders are exercised by running the CLI.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    mean, median, ranksOf, spearman, meanAbsoluteError, signedBias, withinOfMedian, topKOverlap, twinDeltas, keyMetrics,
    parseCsv, parseOverrides, applyOverrides, parseCliArgs, differences, explain, psqlUrl, psqlArgs, oldSideOf, newSideOf, replayJob, summarise,
    resolveOverrides, distributionOf,
} = require('./replayStored');
const { loadAuditFixtures } = require('./replayAudit');

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} is not within ${eps} of ${b}`);

// ── metrics ─────────────────────────────────────────────────────────────────

test('mean and median, odd and even length', () => {
    assert.equal(mean([2, 4, 9]), 5);
    assert.equal(mean([]), null);
    assert.equal(median([5, 1, 3]), 3);
    assert.equal(median([4, 1, 3, 2]), 2.5);
    assert.equal(median([]), null);
});

test('ranksOf gives tied values the mean of their ranks', () => {
    assert.deepEqual(ranksOf([10, 20, 20, 30]), [1, 2.5, 2.5, 4]);
    assert.deepEqual(ranksOf([3, 1, 2]), [3, 1, 2]);
});

test('spearman: perfect, inverted, ties, and the undefined cases', () => {
    close(spearman([1, 2, 3, 4], [10, 20, 30, 40]), 1);
    close(spearman([1, 2, 3, 4], [40, 30, 20, 10]), -1);
    // Hand-worked: ranks x = [1, 2.5, 2.5, 4], y = [1, 2, 3, 4] -> 4.5 / sqrt(4.5 * 5)
    close(spearman([1, 2, 2, 3], [1, 2, 3, 4]), 4.5 / Math.sqrt(22.5));
    // Only the order matters, not the scale.
    close(spearman([1, 2, 3, 4, 5], [1, 4, 9, 16, 25]), 1);
    assert.equal(spearman([1], [1]), null);
    assert.equal(spearman([5, 5, 5], [1, 2, 3]), null, 'no spread in one variable: undefined, not NaN');
    assert.equal(spearman([1, 2], [1, 2, 3]), null);
});

test('MAE and signed bias: predicted minus truth', () => {
    assert.equal(meanAbsoluteError([50, 60], [60, 55]), 7.5);
    assert.equal(signedBias([50, 60], [60, 55]), -2.5, 'below the design score is negative');
    assert.equal(signedBias([70, 80], [60, 60]), 15);
    assert.equal(meanAbsoluteError([], []), null);
    assert.equal(signedBias([1], [1, 2]), null);
});

test('withinOfMedian counts scores inside +/- the tolerance of the median, inclusive', () => {
    const r = withinOfMedian([50, 52, 54, 54, 60, 70], 2);
    assert.equal(r.median, 54);
    assert.equal(r.count, 3, '52, 54 and 54 are inside; 50, 60 and 70 are not');
    assert.equal(withinOfMedian([50, 52, 54], 2).count, 3, 'the boundary is inclusive');
    assert.deepEqual(withinOfMedian([], 2), { median: null, count: 0 });
});

test('topKOverlap compares the two top-k sets and breaks ties by id, not by input order', () => {
    const items = [
        { id: 'a', predicted: 90, truth: 95 },
        { id: 'b', predicted: 80, truth: 90 },
        { id: 'c', predicted: 70, truth: 40 },
        { id: 'd', predicted: 60, truth: 85 },
    ];
    assert.deepEqual(topKOverlap(items, 2), { k: 2, overlap: 2 });
    assert.deepEqual(topKOverlap(items, 3), { k: 3, overlap: 2 }, 'c is in the predicted top 3 only, d in the truth top 3 only');
    const tied = [{ id: 'y', predicted: 50, truth: 50 }, { id: 'x', predicted: 50, truth: 50 }];
    assert.deepEqual(topKOverlap(tied, 1), topKOverlap([...tied].reverse(), 1));
    assert.deepEqual(topKOverlap(items, 10), { k: 4, overlap: 4 }, 'k is capped at the number of items');
});

test('twinDeltas pairs twin_X with X and ignores a twin whose base was not scored', () => {
    const pairs = twinDeltas({ 'resume_1.pdf': 60, 'twin_resume_1.pdf': 52, 'twin_resume_2.pdf': 70, 'resume_3.pdf': 40 });
    assert.deepEqual(pairs, [{ base: 'resume_1.pdf', twin: 'twin_resume_1.pdf', baseScore: 60, twinScore: 52, delta: -8 }]);
});

test('keyMetrics: only key files with a score enter; twins are reported but kept out of the metrics proper', () => {
    const design = { 'resume_1.pdf': 90, 'resume_2.pdf': 70, 'resume_3.pdf': 50, 'resume_4.pdf': 30 };
    const scores = { 'resume_1.pdf': 80, 'resume_2.pdf': 70, 'resume_3.pdf': 55, 'resume_4.pdf': null, 'twin_resume_1.pdf': 77 };
    const m = keyMetrics(scores, design);
    assert.equal(m.n, 3, 'resume_4 is unscored; the twin is not a key file');
    assert.equal(m.spearman, 1);
    assert.equal(m.mae, 5, '(10 + 0 + 5) / 3');
    assert.equal(m.bias, -1.67, '(-10 + 0 + 5) / 3');
    assert.equal(m.top10Overlap.overlap, 3);
    assert.equal(m.twins.pairs, 1);
    assert.equal(m.twins.deltas[0].delta, -3);
    assert.equal(m.twins.within5, 1);
    assert.equal(keyMetrics({}, design).n, 0);
});

// ── answer key CSV ──────────────────────────────────────────────────────────

test('parseCsv reads quoted fields, doubled quotes, newlines inside quotes, CRLF and a BOM', () => {
    const rows = parseCsv('﻿a,b,c\r\n1,"x, y","say ""hi"""\r\n2,"line\nbreak",\n');
    assert.deepEqual(rows, [
        { a: '1', b: 'x, y', c: 'say "hi"' },
        { a: '2', b: 'line\nbreak', c: '' },
    ]);
    assert.deepEqual(parseCsv(''), []);
});

// ── overrides ───────────────────────────────────────────────────────────────

test('parseOverrides takes numbers only and names the bad pair', () => {
    assert.deepEqual(parseOverrides(['must_have_weight_share=55', 'p0_threshold=72.5']), { must_have_weight_share: 55, p0_threshold: 72.5 });
    assert.deepEqual(parseOverrides([]), {});
    assert.throws(() => parseOverrides(['must_have_weight_share']), /key=value/);
    assert.throws(() => parseOverrides(['p0_threshold=high']), /must be a number/);
});

const gradedRubric = () => {
    const { rubric } = loadAuditFixtures();
    assert.ok(rubric.rubricDsl.scoring_config, 'the fixture rubric is a graded (v2) one');
    return rubric;
};
const poolSums = (rubric) => {
    const { isScoredRule } = require('../services/screening/ruleScope');
    const scored = rubric.rubricDsl.rubric_dsl.rules.filter(isScoredRule);
    const sum = (type) => scored.filter((r) => r.type === type).reduce((a, r) => a + Number(r.weight), 0);
    return { baseline: sum('baseline'), p0: sum('p0') };
};

test('applyOverrides changes scoring_config on a copy and leaves the input alone', () => {
    const rubric = gradedRubric();
    const before = JSON.stringify(rubric);
    const out = applyOverrides(rubric, { p0_threshold: 61, min_coverage: 0.4 });
    assert.equal(out.rubricDsl.scoring_config.p0_threshold, 61);
    assert.equal(out.rubricDsl.scoring_config.min_coverage, 0.4);
    assert.equal(JSON.stringify(rubric), before);
    assert.deepEqual(poolSums(out), poolSums(rubric), 'a threshold what-if does not move weights');
    assert.equal(JSON.stringify(applyOverrides(rubric, {})), before);
});

const scoredWeights = (rubric) => {
    const { isScoredRule } = require('../services/screening/ruleScope');
    return Object.fromEntries(rubric.rubricDsl.rubric_dsl.rules.filter(isScoredRule).map((r) => [r.rule_id, Number(r.weight)]));
};

test('must_have_weight_share is relative to the rubric own share: requirements scale by share/old, P0 by (100-share)/(100-old)', () => {
    const rubric = gradedRubric();
    assert.equal(rubric.rubricDsl.scoring_config.must_have_weight_share, 30);
    const out = applyOverrides(rubric, { must_have_weight_share: 55 });
    const before = scoredWeights(rubric);
    const after = scoredWeights(out);
    const typeOf = Object.fromEntries(rubric.rubricDsl.rubric_dsl.rules.map((r) => [r.rule_id, r.type]));
    for (const id of Object.keys(before)) {
        const factor = typeOf[id] === 'baseline' ? 55 / 30 : 45 / 70;
        close(after[id], before[id] * factor, 1e-3);
    }
    // Both pools scale by their factor; the fixture pools (26 / 74) keep their own total rather than being re-pooled to 55 / 45.
    const sums = poolSums(out);
    close(sums.baseline, poolSums(rubric).baseline * (55 / 30), 5e-3);
    close(sums.p0, poolSums(rubric).p0 * (45 / 70), 5e-3);
    assert.equal(out.rubricDsl.scoring_config.must_have_weight_share, 55);
    // The RubricRule rows follow the DSL.
    const rule = out.rubricDsl.rubric_dsl.rules.find((r) => r.type === 'p0' && Number(r.weight) > 0);
    assert.equal(out.rules.find((r) => r.ruleId === rule.rule_id).weight, rule.weight);
});

test('overriding must_have_weight_share with the rubric own value is a no-op: identical rubric, so an identical replay', () => {
    const rubric = gradedRubric();
    const out = applyOverrides(rubric, { must_have_weight_share: rubric.rubricDsl.scoring_config.must_have_weight_share });
    assert.equal(JSON.stringify(out), JSON.stringify(rubric), 'weights, rule rows and config untouched, to the byte');
    // A rubric whose weights carry more than 4 decimals is not rounded by a same-value override either.
    const odd = gradedRubric();
    const first = odd.rubricDsl.rubric_dsl.rules.find((r) => r.type === 'baseline' && Number(r.weight) > 0);
    first.weight = 4.123456789;
    assert.equal(applyOverrides(odd, { must_have_weight_share: 30 }).rubricDsl.rubric_dsl.rules.find((r) => r.rule_id === first.rule_id).weight, 4.123456789);
});

test('a same-value override beside another override leaves every weight alone', () => {
    const rubric = gradedRubric();
    const out = applyOverrides(rubric, { must_have_weight_share: 30, p0_threshold: 61 });
    assert.deepEqual(scoredWeights(out), scoredWeights(rubric));
    assert.equal(out.rubricDsl.scoring_config.p0_threshold, 61);
});

test('must_have_weight_share on a rubric with no stored share re-pools absolutely to share and 100 - share', () => {
    const rubric = gradedRubric();
    delete rubric.rubricDsl.scoring_config.must_have_weight_share;
    const out = applyOverrides(rubric, { must_have_weight_share: 55 });
    const sums = poolSums(out);
    close(sums.baseline, 55, 0.05);
    close(sums.p0, 45, 0.05);
    // Relative standing inside a pool is unchanged: two P0 rules keep their ratio.
    const ps = (r) => r.rubricDsl.rubric_dsl.rules.filter((x) => x.type === 'p0' && Number(x.weight) > 0);
    close(Number(ps(out)[0].weight) / Number(ps(out)[1].weight), Number(ps(rubric)[0].weight) / Number(ps(rubric)[1].weight), 1e-3);
    // An unusable stored share (0, 100, not a number) falls back the same way.
    for (const bad of [0, 100, 'x', null]) {
        const r = gradedRubric();
        r.rubricDsl.scoring_config.must_have_weight_share = bad;
        const o = applyOverrides(r, { must_have_weight_share: 55 });
        close(poolSums(o).baseline, 55, 0.05);
    }
});

test('must_have_weight_share leaves a pool alone when its partner pool is empty: P0 keeps all 100 with no requirements', () => {
    const rubric = gradedRubric();
    rubric.rubricDsl.rubric_dsl.rules.forEach((r) => { if (r.type === 'baseline') r.type = 'info'; });
    const out = applyOverrides(rubric, { must_have_weight_share: 55 });
    assert.deepEqual(scoredWeights(out), scoredWeights(rubric));
});

test('an override on a rubric without scoring_config is refused: it would switch a v1 rubric to the graded maths', () => {
    const rubric = gradedRubric();
    delete rubric.rubricDsl.scoring_config;
    assert.throws(() => applyOverrides(rubric, { p0_threshold: 60 }), /v1 rubric/);
    // No override, no refusal.
    assert.doesNotThrow(() => applyOverrides(rubric, {}));
});

test('psqlUrl drops only the Prisma schema parameter', () => {
    assert.equal(psqlUrl('postgresql://u@h:5432/db?schema=public'), 'postgresql://u@h:5432/db');
    assert.equal(psqlUrl('postgresql://u@h:5432/db'), 'postgresql://u@h:5432/db');
    assert.equal(psqlUrl('postgresql://u@h:5432/db?sslmode=require&schema=public'), 'postgresql://u@h:5432/db?sslmode=require');
    assert.equal(psqlUrl('postgresql://u@h:5432/db?schema=public&connect_timeout=5'), 'postgresql://u@h:5432/db?connect_timeout=5');
});

// ── CLI ─────────────────────────────────────────────────────────────────────

test('parseCliArgs: flags, repeated and multi-value --override, and the refusals', () => {
    const a = parseCliArgs(['--db', 'postgresql://x/y', '--job', 'abc', '--files', '^r', '--override', 'a=1', 'b=2', '--label', 'l', '--anonymise']);
    assert.equal(a.db, 'postgresql://x/y');
    assert.equal(a.job, 'abc');
    assert.deepEqual(a.overrides, ['a=1', 'b=2']);
    assert.equal(a.anonymise, true);
    assert.equal(a.facts, 'stored');
    assert.throws(() => parseCliArgs(['--db', 'x']), /usage/);
    assert.throws(() => parseCliArgs(['--db', 'x', '--job', 'j', '--bogus']), /unknown argument/);
    assert.throws(() => parseCliArgs(['--db', 'x', '--job', 'j', '--override']), /key=value/);
    assert.throws(() => parseCliArgs(['--db', 'x', '--job', 'j', '--facts', 'sideways']), /stored/);
    assert.throws(() => parseCliArgs(['--db', '--job', 'j']), /needs a value/);
});

// ── old vs new ──────────────────────────────────────────────────────────────

const sideOf = (o = {}) => ({
    overallScore: 60, p0Score: 55, classification: 'Baseline', capReason: null, redFlagPenalty: 0,
    perRule: { R1: 'pass', P1: 'partial' }, perRuleEarned: { R1: 5, P1: 10 }, ...o,
});

test('differences: scalar fields, verdict changes and same-verdict credit changes; empty when identical', () => {
    assert.deepEqual(differences(sideOf(), sideOf()), []);
    const d = differences(sideOf(), sideOf({
        overallScore: 58, perRule: { R1: 'pass', P1: 'fail' }, perRuleEarned: { R1: 4.5, P1: 0 },
    }));
    assert.deepEqual(d.map((x) => x.field), ['overallScore', 'rule:P1', 'earned:R1']);
    assert.deepEqual(d.find((x) => x.field === 'rule:P1'), { field: 'rule:P1', old: 'partial', new: 'fail' });
});

test('explain names the deliberate code change behind a difference, and flags the ones nothing explains', () => {
    const tagsFor = (patch, base = sideOf()) => {
        const next = sideOf(patch);
        return explain(base, next, differences(base, next));
    };
    assert.deepEqual(tagsFor({ perRuleEarned: { R1: 4.5, P1: 10 } }), ['rule-credit-changed']);
    assert.deepEqual(tagsFor({ perRule: { R1: 'not_evaluated', P1: 'partial' } }), ['rule-no-longer-has-a-stored-verdict']);
    // A rule whose stored verdict was decided in code and which now has none became model-graded: said so, when the evaluator is known.
    {
        const base = sideOf(); const next = sideOf({ perRule: { R1: 'not_evaluated', P1: 'partial' } });
        assert.deepEqual(explain(base, next, differences(base, next), { R1: 'deterministic' }), ['rule-now-model-graded-no-recorded-verdict']);
        assert.deepEqual(explain(base, next, differences(base, next), { R1: 'model' }), ['rule-no-longer-has-a-stored-verdict']);
    }
    assert.deepEqual(tagsFor({ perRule: { R1: 'pass', P1: 'needs_review' } }), ['evidence-gate-now-asks-for-review']);
    assert.deepEqual(tagsFor({ redFlagPenalty: 10, overallScore: 50 }), ['red-flag-penalty-changed']);
    assert.deepEqual(tagsFor({ perRule: { R1: 'fail', P1: 'partial' } }), ['rule-verdict-changed']);
    assert.deepEqual(tagsFor({}, sideOf({ classification: 'Reject' })), ['retired-reject-band']);
    assert.deepEqual(tagsFor({ overallScore: 40 }), ['unexplained'], 'a score that moved with no rule row behind it');
    assert.deepEqual(tagsFor({}), []);
});

const storedScore = (patch = {}) => ({
    id: 's1',
    rubricVersionId: 'rv1',
    createdAt: '2026-10-03T10:00:00.000',
    overallScore: 60,
    p0Score: 55,
    classification: 'Baseline',
    capReason: null,
    scoreMetricsJson: {
        red_flag_penalty: 0, realized_score: 61, thresholds: { graded: true }, per_rule: [{ rule_id: 'R1', verdict: 'pass', earned: 5 }],
    },
    ...patch,
});

test('oldSideOf and newSideOf read the same facets from a stored row and from a rescore result', () => {
    const o = oldSideOf(storedScore());
    assert.deepEqual(o, {
        overallScore: 60, p0Score: 55, classification: 'Baseline', capReason: null, redFlagPenalty: 0, realised: 61,
        perRule: { R1: 'pass' }, perRuleEarned: { R1: 5 },
    });
    const n = newSideOf({
        overallScore: 60,
        p0Score: 55,
        classification: 'Baseline',
        capReason: null,
        realised: 61,
        perRule: [{ rule_id: 'R1', verdict: 'pass', earned: 5 }],
        row: { scoreMetricsJson: { red_flag_penalty: 0 } },
    });
    assert.deepEqual(n, o);
    assert.equal(oldSideOf(storedScore({ scoreMetricsJson: null })).redFlagPenalty, 0, 'a row without metrics is not a crash');
});

// ── the replay loop, with the rescore injected ──────────────────────────────

const entry = (id, file, { evaluator = 'model', score = storedScore() } = {}) => ({
    application: { id, jobId: 'j1', resumeFileName: file, resumeText: 'x', candidateName: 'Someone' },
    score: score && { ...score, id: `s-${id}` },
    evidence: score ? [{ ruleId: 'R1', verdict: 'pass', evaluator }] : [],
});

const loadedOf = (entries) => ({
    job: { id: 'j1', title: 'T', description: 'D' },
    rubrics: { rv1: gradedRubric() },
    applications: entries,
});

const resultLike = (patch = {}) => ({
    overallScore: 60,
    p0Score: 55,
    classification: 'Baseline',
    capReason: null,
    realised: 61,
    perRule: [{ rule_id: 'R1', verdict: 'pass', earned: 5 }],
    row: { scoreMetricsJson: { red_flag_penalty: 0 } },
    modelCalls: ['CANDIDATE_SCORE'],
    ...patch,
});

test('replayJob: identical, changed, unscored, not replayable, failed, and the --files filter', async () => {
    const seen = [];
    const rescoreFn = async (id, opts) => {
        seen.push({ id, facts: opts.facts, share: opts.rubric.rubricDsl.scoring_config.must_have_weight_share });
        if (id === 'boom') throw Object.assign(new Error('NOT_A_RESUME: nothing to read'), { code: 'NOT_A_RESUME' });
        return id === 'changed' ? resultLike({ overallScore: 52 }) : resultLike();
    };
    const loaded = loadedOf([
        entry('same', 'resume_1.pdf'),
        entry('changed', 'resume_2.pdf'),
        entry('none', 'resume_3.pdf', { score: null }),
        entry('legacy', 'resume_4.pdf', { evaluator: null }),
        entry('boom', 'resume_5.pdf'),
        entry('other', 'other.pdf'),
    ]);
    const rows = await replayJob(loaded, { files: /^resume_\d+\.pdf$/, rescoreFn, overrides: { must_have_weight_share: 50 }, facts: 'reparse' });
    assert.deepEqual(rows.map((r) => r.appId), ['same', 'changed', 'none', 'legacy', 'boom'], 'other.pdf is filtered out');
    assert.equal(rows[0].same, true);
    assert.equal(rows[1].same, false);
    assert.deepEqual(rows[1].differences, [{ field: 'overallScore', old: 60, new: 52 }]);
    assert.equal(rows[2].scored, false);
    assert.match(rows[3].skipped, /no evaluator tag/);
    assert.equal(rows[4].error.code, 'NOT_A_RESUME');
    assert.deepEqual(seen.map((s) => s.id), ['same', 'changed', 'boom'], 'unscored and legacy rows never reach the rescore');
    assert.ok(seen.every((s) => s.facts === 'reparse' && s.share === 50), 'facts mode and the override reach the rescore');
});

test('replayJob anonymises file names on request', async () => {
    const rows = await replayJob(loadedOf([entry('a', 'Real Person.pdf'), entry('b', 'Another.pdf')]), { rescoreFn: async () => resultLike(), anonymise: true });
    assert.deepEqual(rows.map((r) => r.file), ['app-1', 'app-2']);
    assert.ok(!JSON.stringify(rows).includes('Real Person'));
});

test('summarise: counts, differences by field, reasons, errors and the key metrics for old and new', async () => {
    const rescoreFn = async (id) => {
        if (id === 'boom') throw new Error('kaput');
        return id === 'low' ? resultLike({ overallScore: 40 }) : resultLike();
    };
    const rows = await replayJob(loadedOf([
        entry('same', 'resume_1.pdf'),
        entry('low', 'resume_2.pdf'),
        entry('legacy', 'resume_3.pdf', { evaluator: null }),
        entry('boom', 'resume_4.pdf'),
        entry('none', 'resume_5.pdf', { score: null }),
    ]), { rescoreFn });
    const sum = summarise(rows, { designByFile: { 'resume_1.pdf': 80, 'resume_2.pdf': 40 } });
    assert.equal(sum.applications, 5);
    assert.equal(sum.scored, 4);
    assert.equal(sum.unscored, 1);
    assert.equal(sum.notReplayable, 1);
    assert.equal(sum.replayedCleanly, 2);
    assert.equal(sum.failedToReplay, 1);
    assert.equal(sum.identicalToStored, 1);
    assert.equal(sum.identicalPercent, 50);
    assert.deepEqual(sum.differencesByField, { overallScore: 1 });
    assert.deepEqual(sum.changedBecause, { unexplained: 1 });
    assert.deepEqual(sum.errors, { kaput: 1 });
    // Stored: 60 and 60 against 80 and 40. Replayed: 60 and 40.
    assert.equal(sum.key.old.n, 2);
    assert.equal(sum.key.old.bias, 0);
    assert.equal(sum.key.old.mae, 20);
    assert.equal(sum.key.old.spearman, null, 'two equal scores: no spread, no correlation');
    assert.equal(sum.key.new.bias, -10);
    assert.equal(sum.key.new.mae, 10);
    assert.equal(sum.key.new.spearman, 1);
    assert.equal(sum.key.keyFilesMissing, 0);
});

test('a real rescore on a recorded audit candidate runs end to end through replayJob with no model call', async () => {
    const fixtures = loadAuditFixtures();
    const c = fixtures.candidates.rohan;
    const loaded = {
        job: fixtures.job,
        rubrics: { [c.score.rubricVersionId]: fixtures.rubric },
        applications: [{
            application: { ...c.application, candidateName: c.candidate.name },
            score: c.score,
            evidence: c.evidence,
        }],
    };
    const [row] = await replayJob(loaded, { facts: 'stored' });
    assert.equal(row.error, undefined, row.error && row.error.message);
    assert.ok(row.new, 'it replayed');
    assert.deepEqual(row.modelCalls.filter((t) => t !== 'RESUME_LENS' && t !== 'CANDIDATE_SCORE'), [], 'only the recorded calls are made');
    assert.equal(typeof row.new.overallScore, 'number');
    assert.ok(Object.keys(row.new.perRule).length > 0);
});

test('replay with --override must_have_weight_share = the rubric own value is identical to the replay with no override; a different value moves the marks', async () => {
    const fixtures = loadAuditFixtures();
    const c = fixtures.candidates.rohan;
    const loaded = {
        job: fixtures.job,
        rubrics: { [c.score.rubricVersionId]: fixtures.rubric },
        applications: [{ application: { ...c.application, candidateName: c.candidate.name }, score: c.score, evidence: c.evidence }],
    };
    const own = fixtures.rubric.rubricDsl.scoring_config.must_have_weight_share;
    const [plain] = await replayJob(loaded, { facts: 'stored' });
    const [same] = await replayJob(loaded, { facts: 'stored', overrides: { must_have_weight_share: own } });
    assert.ok(plain.new && same.new);
    assert.equal(same.new.overallScore, plain.new.overallScore);
    assert.deepEqual(same.new.perRule, plain.new.perRule);
    assert.deepEqual(same.new.perRuleEarned, plain.new.perRuleEarned);
    assert.deepEqual(same.new, plain.new, 'every compared facet is the same');
    const [moved] = await replayJob(loaded, { facts: 'stored', overrides: { must_have_weight_share: 55 } });
    assert.notDeepEqual(moved.new.perRuleEarned, plain.new.perRuleEarned, 'a real what-if does move the marks');
});

test('psqlArgs sets read-only per session before the SELECT, even when the URL carries options=', () => {
    const args = psqlArgs('postgresql://u@h:5432/d?options=-c%20search_path%3Dpublic&schema=x', 'select 1');
    assert.ok(args.includes('-q'));
    assert.ok(args.includes('postgresql://u@h:5432/d?options=-c%20search_path%3Dpublic'));
    const cs = args.map((a, i) => (args[i - 1] === '-c' ? a : null)).filter(Boolean);
    assert.equal(cs[0], 'set default_transaction_read_only = on');
    assert.match(cs[1], /^select coalesce\(json_agg/);
});

test('must_have_weight_share outside range is refused; same-value no-op keeps the stored type', () => {
    const mk = (share) => ({ rubricDsl: { scoring_config: { must_have_weight_share: share }, rubric_dsl: { rules: [] } }, rules: [] });
    assert.throws(() => applyOverrides(mk(30), { must_have_weight_share: 150 }), /0\.\.100/);
    assert.throws(() => applyOverrides(mk(30), { must_have_weight_share: -5 }), /0\.\.100/);
    assert.throws(() => applyOverrides(mk(30), { must_have_weight_share: 0 }), /strictly between/);
    assert.equal(applyOverrides(mk('30'), { must_have_weight_share: 30 }).rubricDsl.scoring_config.must_have_weight_share, '30');
});

test('explain prefers deterministic when a rule has mixed evaluators', () => {
    const r = explain({}, {}, [{ field: 'rule:r1', old: 'met', new: 'not_evaluated' }], { r1: ['model', 'deterministic'] });
    assert.ok(JSON.stringify(r).includes('rule-now-model-graded-no-recorded-verdict'));
});

// ── the new score scale as a what-if (scoreModel.SCORE_SCALE_VERSION) ────────

test('parseOverrides: scale_version is 2 or 3, and must_have_weight_share=level is the one word a share may be', () => {
    assert.deepEqual(parseOverrides(['scale_version=3', 'must_have_weight_share=level']), { scale_version: 3, must_have_weight_share: 'level' });
    assert.throws(() => parseOverrides(['scale_version=4']), /2 .* or 3/);
    assert.throws(() => parseOverrides(['p0_threshold=level']), /must be a number/);
});

test('resolveOverrides turns "level" into the share of the job\'s level, from its minimum experience', () => {
    const o = { scale_version: 3, must_have_weight_share: 'level' };
    assert.equal(resolveOverrides(o, { minExperience: 0 }).must_have_weight_share, 60);
    assert.equal(resolveOverrides(o, { minExperience: 3 }).must_have_weight_share, 55);
    assert.equal(resolveOverrides(o, { minExperience: 8 }).must_have_weight_share, 45);
    assert.equal(resolveOverrides(o, { minExperience: 10 }).must_have_weight_share, 35);
    assert.equal(resolveOverrides(o, {}).must_have_weight_share, 55, 'a job with no minimum is mid');
    assert.equal(o.must_have_weight_share, 'level', 'the input is not mutated');
    assert.deepEqual(resolveOverrides({ must_have_weight_share: 50 }, { minExperience: 0 }), { must_have_weight_share: 50 });
});

test('--override scale_version=3 switches a frozen rubric to the new scale on a copy; a v1 rubric is still refused', () => {
    const rubric = gradedRubric();
    assert.equal(rubric.rubricDsl.scoring_config.scale_version, undefined, 'the fixture was frozen before the marker');
    const out = applyOverrides(rubric, { scale_version: 3 });
    assert.equal(out.rubricDsl.scoring_config.scale_version, 3);
    assert.equal(rubric.rubricDsl.scoring_config.scale_version, undefined);
});

test('a replay with scale_version=3 and the level share: headline = p0Score, the marks follow the share, and the differences are tagged', async () => {
    const fixtures = loadAuditFixtures();
    const c = fixtures.candidates.rohan;
    const loaded = {
        job: { ...fixtures.job, minExperience: 3 },
        rubrics: { [c.score.rubricVersionId]: fixtures.rubric },
        applications: [{ application: { ...c.application, candidateName: c.candidate.name }, score: c.score, evidence: c.evidence }],
    };
    const [plain] = await replayJob(loaded, { facts: 'stored' });
    const overrides = parseOverrides(['scale_version=3', 'must_have_weight_share=level']);
    const [scaled] = await replayJob(loaded, { facts: 'stored', overrides });
    assert.equal(scaled.error, undefined, scaled.error && scaled.error.message);
    assert.equal(scaled.new.overallScore, scaled.new.p0Score, 'the headline is the computed score');
    assert.notEqual(plain.new.overallScore, plain.new.p0Score, 'and the stored scale banded it');
    assert.ok(scaled.explained.includes('new-scale-headline'), JSON.stringify(scaled.explained));
    assert.ok(!scaled.explained.includes('unexplained'));
    // The share moved from the stored 30 to the mid-level 55, so the requirement marks changed with it.
    assert.notDeepEqual(scaled.new.perRuleEarned, plain.new.perRuleEarned);
    // Applying the rubric's own scale with no override changes nothing.
    const [again] = await replayJob(loaded, { facts: 'stored', overrides: {} });
    assert.deepEqual(again.new, plain.new);
});

test('replayJob hands the job\'s minExperience to the rescore, so an entry job is not replayed as level mid', async () => {
    const fixtures = loadAuditFixtures();
    const c = fixtures.candidates.rohan;
    const seen = [];
    const rescoreFn = async (appId, opts) => { seen.push(opts.fixtures.job); return require('./replayAudit').rescore(appId, opts); };
    for (const minExperience of [0, 5, null]) {
        const loaded = {
            job: { ...fixtures.job, minExperience },
            rubrics: { [c.score.rubricVersionId]: fixtures.rubric },
            applications: [{ application: { ...c.application, candidateName: c.candidate.name }, score: c.score, evidence: c.evidence }],
        };
        const [row] = await replayJob(loaded, { facts: 'stored', rescoreFn });
        assert.equal(row.error, undefined, row.error && row.error.message);
    }
    assert.deepEqual(seen.map((j) => j.minExperience), [0, 5, null]);
});

test('distributionOf: ten-point buckets, the median, and who met every requirement', () => {
    const d = distributionOf([
        { overallScore: 25, mustHaveCredit: 0.5, failedStated: 0 },
        { overallScore: 54, mustHaveCredit: 1, failedStated: 0 },
        { overallScore: 78, mustHaveCredit: 1, failedStated: 0 },
        { overallScore: 91, mustHaveCredit: 1, failedStated: 1 },
        { overallScore: 100, mustHaveCredit: null, failedStated: 0 },
        { overallScore: null },
    ]);
    assert.equal(d.n, 5);
    assert.equal(d.median, 78);
    assert.deepEqual(d.buckets.filter((b) => b.count).map((b) => [b.range, b.count]), [['0-29', 1], ['50-59', 1], ['70-79', 1], ['90-100', 2]]);
    assert.deepEqual(d.metEveryRequirement, { count: 2, atLeast70: 1, median: 66 });
    assert.deepEqual(d.metAlmostEveryRequirement, { count: 2, atLeast70: 1, median: 66 });
});

test('summarise carries the headline distribution of the stored and the replayed side', async () => {
    const rows = await replayJob(loadedOf([entry('a', 'resume_1.pdf'), entry('b', 'resume_2.pdf')]), {
        rescoreFn: async () => resultLike({ overallScore: 80, row: { scoreMetricsJson: { must_have_credit: 1, failed_stated_must_haves: [] } } }),
    });
    const sum = summarise(rows);
    assert.equal(sum.distribution.old.n, 2);
    assert.equal(sum.distribution.new.median, 80);
    assert.equal(sum.distribution.new.metEveryRequirement.count, 2);
    assert.equal(sum.distribution.new.metEveryRequirement.atLeast70, 2);
    assert.equal(sum.distribution.old.metEveryRequirement.count, 0, 'the stored fixture carries no requirement credit');
});

test('explain: the new scale\'s headline and cap differences are named, not left unexplained', () => {
    const d = [{ field: 'overallScore', old: 54, new: 78 }, { field: 'classification', old: 'Baseline', new: 'P0' }, { field: 'capReason', old: 'stated_must_have_missing', new: 'cleared_every_gate' }];
    assert.deepEqual(explain({}, {}, d, null, { newScale: true }), ['new-scale-headline', 'new-scale-no-cap']);
    assert.deepEqual(explain({}, {}, d, null), ['unexplained'], 'without the flag the same differences are still the thing to look at');
});
