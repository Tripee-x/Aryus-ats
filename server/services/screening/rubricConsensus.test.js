const test = require('node:test');
const assert = require('node:assert/strict');

const { consensusRubric } = require('./rubricConsensus');
const { compileRubric } = require('./rubricCompiler');

// Three compiles of the same JD, worded differently each time — which is what the
// model actually does: measured at 41% rule-text overlap between compiles.
const compileA = () => compileRubric({
    final_evaluation_prompt: 'SCORING CALIBRATION: anchors here.',
    scoring_calibration: { top: 'owned a service end to end', mid: 'contributed to one', weak: 'no ownership evidence' },
    scoring_rubric: {
        baseline_checks: [
            { check: 'work_experience shows ownership of a reconciliation or settlement platform', resume_field: 'work_experience', reject_if_missing: true },
            { check: 'work_experience shows production Postgres schema design under load. PARTIAL if: schema work at a smaller scale, not clearly under load.', resume_field: 'work_experience', reject_if_missing: true },
        ],
        p0_weights: [
            { signal: 'work_experience shows end-to-end ownership of a reconciliation ledger. PARTIAL if: contributed to a reconciliation ledger someone else owned.', weight: 60, resume_field: 'work_experience' },
            { signal: 'work_experience shows regulatory audit exposure such as RBI inspection. PARTIAL if: exposure to a different regulator, not RBI specifically.', weight: 40, resume_field: 'work_experience' },
        ],
    },
});

const compileB = () => compileRubric({
    final_evaluation_prompt: 'SCORING CALIBRATION: anchors here.',
    scoring_calibration: { top: 'owned a service end to end', mid: 'contributed to one', weak: 'no ownership evidence' },
    scoring_rubric: {
        baseline_checks: [
            { check: 'work_experience describes owning a settlement reconciliation platform directly', resume_field: 'work_experience', reject_if_missing: true },
            { check: 'work_experience describes Postgres schema design at production scale. PARTIAL if: schema changes at a moderate scale, not clearly production load.', resume_field: 'work_experience', reject_if_missing: false },
        ],
        p0_weights: [
            { signal: 'work_experience describes owning a reconciliation ledger from design to operation. PARTIAL if: helped build a reconciliation ledger someone else owned.', weight: 70, resume_field: 'work_experience' },
            { signal: 'work_experience describes audit exposure to RBI inspection or statutory audit. PARTIAL if: statutory audit exposure without a named regulator.', weight: 30, resume_field: 'work_experience' },
        ],
    },
});

// The third compile invents a requirement the other two never mention.
const compileC = () => compileRubric({
    final_evaluation_prompt: 'SCORING CALIBRATION: anchors here.',
    scoring_calibration: { top: 'owned a service end to end', mid: 'contributed to one', weak: 'no ownership evidence' },
    scoring_rubric: {
        baseline_checks: [
            { check: 'work_experience shows owning a reconciliation settlement platform end to end', resume_field: 'work_experience', reject_if_missing: true },
            { check: 'work_experience shows Kubernetes cluster administration certification', resume_field: 'work_experience', reject_if_missing: true },
        ],
        p0_weights: [
            { signal: 'work_experience shows ownership of the reconciliation ledger through operation. PARTIAL if: assisted on a reconciliation ledger led by someone else.', weight: 55, resume_field: 'work_experience' },
            { signal: 'work_experience shows exposure to RBI regulatory inspection and audit. PARTIAL if: internal audit exposure rather than a named regulatory body.', weight: 45, resume_field: 'work_experience' },
        ],
    },
});

test('a requirement only one compile invented is dropped', () => {
    // The Kubernetes certification appears in exactly one of three compiles. It is
    // that compile's idiosyncrasy, and dropping it is the entire point.
    const { config, report } = consensusRubric([compileA(), compileB(), compileC()]);
    const claims = config.rubric_dsl.rules.map(r => r.description).join(' | ');
    assert.equal(/Kubernetes/.test(claims), false, claims);
    assert.ok(report.dropped >= 1);
    assert.ok(report.droppedClaims.some(d => /Kubernetes/.test(d.claim)));
});

test('consensus compiles the merged rubric on the level it is given', () => {
    // Without a scoring_config on any compile, the level passed to consensus is
    // the only source of the thresholds; the richest compile cannot supply them.
    const bare = (c) => {
        const copy = { ...c };
        delete copy.scoring_config;
        return copy;
    };
    const configs = () => [compileA(), compileB(), compileC()].map(bare);

    const entry = consensusRubric(configs(), { level: 'entry' }).config.scoring_config;
    assert.equal(entry.p0_threshold, 65);
    assert.equal(entry.min_coverage, 0.5);

    const noLevel = consensusRubric(configs()).config.scoring_config;
    assert.equal(noLevel.p0_threshold, 75);
    assert.equal(noLevel.min_coverage, 0.6);
});

test('a requirement every compile agreed on survives', () => {
    const { config } = consensusRubric([compileA(), compileB(), compileC()]);
    const claims = config.rubric_dsl.rules.map(r => r.description).join(' | ');
    assert.ok(/reconciliation/i.test(claims), claims);
    assert.ok(/audit|RBI/i.test(claims), claims);
});

test('hard-filter status is majority-voted, not taken from whichever compile ran first', () => {
    // Postgres schema design: hard in A, soft in B, absent from C. Two of three
    // compiles saw it at all; of those, one called it disqualifying. No majority.
    const { config } = consensusRubric([compileA(), compileB(), compileC()]);
    const pg = config.rubric_dsl.rules.find(r => /postgres/i.test(r.description));
    if (pg) assert.equal(pg.hard_filter, false, 'a 1-of-2 hard vote must not become a hard filter');
});

test('scored weights are renormalised to exactly 100 across both pools', () => {
    // Medians of medians do not sum, so consensus rescales. The pool being
    // rescaled is P0 signals PLUS graded must-haves — the two together are the
    // rubric, and it is their total that has to be 100.
    const { config } = consensusRubric([compileA(), compileB(), compileC()]);
    const scored = config.rubric_dsl.rules.filter(
        (r) => r.type === 'p0' || (r.type === 'baseline' && !r.hard_filter)
    );
    const total = scored.reduce((a, r) => a + Number(r.weight), 0);
    assert.equal(Number(total.toFixed(2)), 100);
});

test('the consensus rubric passes its own validation', () => {
    const { validateRubric } = require('./rubricCompiler');
    const { config } = consensusRubric([compileA(), compileB(), compileC()]);
    assert.deepEqual(validateRubric(config), []);
});

test('a single compile passes through unchanged rather than being mangled', () => {
    const one = compileA();
    const { config, report } = consensusRubric([one]);
    assert.equal(report.consensus, false);
    assert.equal(config.rubric_dsl.rules.length, one.rubric_dsl.rules.length);
});

test('consensus refuses to invent a rubric out of nothing', () => {
    assert.throws(() => consensusRubric([]), /zero usable compiles/);
    assert.throws(() => consensusRubric([{}, null]), /zero usable compiles/);
});

test('the report exposes the variance it was built to suppress', () => {
    const { report } = consensusRubric([compileA(), compileB(), compileC()]);
    assert.equal(report.compiles, 3);
    assert.equal(report.quorum, 2);
    assert.deepEqual(report.ruleCountsPerCompile, [4, 4, 4]);
    assert.ok(Array.isArray(report.hardFilterCountsPerCompile));
});

// ── The scorer's instruction is assembled, not selected ─────────────────────
test('the final evaluation prompt is built from the RECONCILED rules, not copied from one compile', () => {
    const { config } = consensusRubric([compileA(), compileB(), compileC()], {
        jdAnalysis: {
            one_liner: 'An engineer who has owned a settlement reconciliation platform.',
            role_context: { role: 'Senior Backend Engineer', seniority_level: 'senior', org_stage: 'growth' },
        },
    });

    // None of the three compiles wrote this text; the assembler did.
    assert.match(config.final_evaluation_prompt, /SCREENING OBJECTIVE: An engineer who has owned/);
    assert.match(config.final_evaluation_prompt, /Senior Backend Engineer/);
    assert.match(config.final_evaluation_prompt, /Seniority: senior/);
    assert.match(config.final_evaluation_prompt, /STRENGTHS/);
    assert.match(config.final_evaluation_prompt, /SCORING CALIBRATION:/);
    assert.match(config.final_evaluation_prompt, /owned a service end to end/, 'model-written anchors must survive');
});

test('a rule consensus did NOT make a hard filter is never presented to the scorer as one', () => {
    const { config } = consensusRubric([compileA(), compileB(), compileC()]);

    const hardFilterIds = config.rubric_dsl.rules
        .filter((r) => r.type === 'baseline' && r.hard_filter === true)
        .map((r) => r.rule_id);
    const scoredIds = config.rubric_dsl.rules
        .filter((r) => r.type === 'baseline' && r.hard_filter !== true)
        .map((r) => r.rule_id);

    const hardSection = config.final_evaluation_prompt.split('SCORED REQUIREMENTS')[0];
    for (const id of hardFilterIds) assert.ok(hardSection.includes(id), `${id} is a hard filter but was not listed as one`);
    // The scorer must not be told to treat EVERY baseline check as "reject
    // immediately if missing".
    for (const id of scoredIds) {
        assert.ok(!hardSection.includes(id), `${id} is a scored requirement but reached the scorer as a hard filter`);
    }
});

test('consensus does not depend on any compile having written a prompt', () => {
    // Builds do not have to emit final_evaluation_prompt; the rubric must still
    // come out with a complete instruction.
    const strip = (c) => { const copy = { ...c }; delete copy.final_evaluation_prompt; return copy; };
    const { config } = consensusRubric([strip(compileA()), strip(compileB()), strip(compileC())]);

    assert.ok(config.final_evaluation_prompt.length > 200);
    assert.match(config.final_evaluation_prompt, /ABSOLUTE EVALUATION RULE/);
});

// ── A single surviving compile still gets a scorer instruction ───────────────
// If the other two compiles failed, the scorer must not receive a blank
// instruction: no hard-filter list, no WHAT COUNTS, no calibration, no ABSOLUTE
// EVALUATION RULE.

test('a rubric built from ONE surviving compile still carries a complete scorer instruction', () => {
    const { config } = consensusRubric([compileA()], { jdAnalysis: { role: 'Backend Engineer' } });

    assert.ok(
        typeof config.final_evaluation_prompt === 'string' && config.final_evaluation_prompt.length > 200,
        'a degraded compile must not send the scorer an empty instruction'
    );
    assert.match(config.final_evaluation_prompt, /ABSOLUTE EVALUATION RULE/);
    assert.match(config.final_evaluation_prompt, /SCORING CALIBRATION/);
    assert.match(config.final_evaluation_prompt, /HARD FILTERS/);
});

test('every compile count produces the same report shape, so a consumer never has to branch', () => {
    const shapes = [1, 2, 3].map((n) => {
        const { report } = consensusRubric(
            Array.from({ length: n }, (_, i) => [compileA, compileB, compileC][i]()),
            { jdAnalysis: { role: 'Backend Engineer' } }
        );
        return report;
    });

    for (const report of shapes) {
        for (const key of ['compiles', 'compilesRequested', 'consensus', 'quorum', 'kept', 'dropped',
            'agreementScore', 'ruleCountsPerCompile', 'hardFilterCountsPerCompile', 'droppedClaims']) {
            assert.ok(key in report, `report is missing "${key}" at ${report.compiles} compile(s)`);
        }
    }
    assert.equal(shapes[0].degraded, true, 'one surviving compile is a degraded rubric and must say so');
    assert.equal(shapes[2].degraded, false);
});

// ── Losing a compile must not make the rubric stricter ───────────────────────
// A quorum of `max(2, ceil(n * 0.5))` would demand unanimity from two surviving
// compiles and silently thin the rubric. Degradation must loosen, never tighten:
// a machine does not reject an unproven candidate.

test('losing a compile does not silently make the rubric stricter', () => {
    const three = consensusRubric([compileA(), compileB(), compileC()], { jdAnalysis: {} });
    const two = consensusRubric([compileA(), compileC()], { jdAnalysis: {} });

    assert.ok(
        two.report.quorum <= three.report.quorum,
        `two compiles demanded quorum ${two.report.quorum} where three demanded ${three.report.quorum}`
    );
    assert.notEqual(two.report.quorum, two.report.compiles, 'two compiles must not require unanimity');
});

test('a hard filter only ONE of two compiles asked for does not become a hard filter', () => {
    // compileC alone invents the Kubernetes certification and marks it a knockout.
    // Voting against `members.length / 2` would let a cluster of size 1 pass (1 > 0.5).
    const { config } = consensusRubric([compileA(), compileC()], { jdAnalysis: {} });

    const kubernetes = config.rubric_dsl.rules.find((r) => /kubernetes/i.test(r.description || ''));
    if (kubernetes) {
        assert.notEqual(
            kubernetes.hard_filter, true,
            'a requirement a single compile invented must never end a candidacy'
        );
    }
});

// ── Lens attribution ─────────────────────────────────────────────────────────

test('the report records which reading stances survived', () => {
    const { report } = consensusRubric([compileA(), compileB()], {
        jdAnalysis: {},
        requested: 3,
        lenses: ['literalist', 'equivalence'],
    });

    assert.deepEqual(report.lenses, ['literalist', 'equivalence']);
    assert.equal(report.compiles, 2);
    assert.equal(report.compilesRequested, 3);
    // Two of three asked for: weaker than intended, and the report says so.
    assert.equal(report.degraded, true);
});

test('a lens discarded by the usable filter (not just a failed build) is not misreported', () => {
    // Three builds were launched and lenses is parallel to them in build order.
    // The MIDDLE one ('equivalence') compiled fine at the transport layer — it
    // has a slot in `lenses` — but its config here has no usable rubric_dsl, so
    // it is filtered out by the `usable` check, not by screeningPipeline's own
    // try/catch. That is a different failure point from "lens 3 never compiled",
    // and a positional slice(0, usable.length) cannot tell the two apart: it
    // just keeps the first N lens names regardless of which ones survived.
    const { report } = consensusRubric([compileA(), null, compileC()], {
        jdAnalysis: {},
        requested: 3,
        lenses: ['literalist', 'equivalence', 'risk'],
    });

    assert.equal(report.compiles, 2);
    // literalist (compileA) and risk (compileC) survived; equivalence did not.
    assert.deepEqual(report.lenses, ['literalist', 'risk']);
});

test('a full three-lens reconciliation is not marked degraded', () => {
    const { report } = consensusRubric([compileA(), compileB(), compileC()], {
        jdAnalysis: {},
        requested: 3,
        lenses: ['literalist', 'equivalence', 'risk'],
    });
    assert.equal(report.degraded, false);
    assert.equal(report.compiles, 3);
    assert.ok(report.agreementScore > 0 && report.agreementScore <= 100);
});

// ── agreementScore has to measure agreement, not survival ───────────────────
//
// The module header documents ~41% rule-text overlap across three compiles of
// one JD. These three fixtures (compileA/B/C) model that: four candidate
// requirements per compile, three of which are the same claim reworded and one
// (Kubernetes) that only compileC invented.
//
// Averaging membership over the kept clusters only would never see the
// Kubernetes cluster and would report 92, which contradicts the 41%.
test('agreementScore measures real cross-compile agreement, not survivors-of-a-filter agreement', () => {
    const { report } = consensusRubric([compileA(), compileB(), compileC()]);

    // Dropped clusters (the Kubernetes claim, agreement 1/3) must pull the score
    // down, not disappear from it. 92 is what a survivors-only formula gives on
    // these fixtures.
    assert.ok(
        report.agreementScore < 60,
        `agreementScore ${report.agreementScore} still reads like it ignored the dropped, disagreeing cluster`
    );
    // Pinned to this file's own fixtures: in the neighbourhood of the ~41% the
    // module header documents, not above 90 as a survivors-only formula would give.
    // Every scored rule here carries a "PARTIAL if:" clause. claimOf ends the claim
    // at the first PARTIAL-if or FAILS-if anchor, so that wording does not feed the
    // Jaccard comparison or move this score.
    assert.equal(report.agreementScore, 46);
});

// ── The surviving rule keeps a quote that is really in the JD ────────────────
test('consensus keeps a cluster member\'s traceable jd_quote over the exemplar\'s paraphrase', () => {
    // The three compiles cite the same P0 requirement; only one copies the JD.
    const jd = 'You will own the reconciliation ledger end to end, from design to operation.';
    const quoteBy = ['owns reconciliation ledgers end to end', 'own the reconciliation ledger end to end', 'ledger ownership end to end'];
    const withQuote = (compile, q) => {
        for (const r of compile.rubric_dsl.rules) if (r.type === 'p0' && /reconciliation ledger/.test(r.description)) r.jd_quote = q;
        return compile;
    };
    const compiles = [withQuote(compileA(), quoteBy[0]), withQuote(compileB(), quoteBy[1]), withQuote(compileC(), quoteBy[2])];
    const ledger = (config) => config.rubric_dsl.rules.find((r) => r.type === 'p0' && /reconciliation ledger/.test(r.description));

    assert.equal(ledger(consensusRubric(compiles, { jdText: jd }).config).jd_quote, quoteBy[1]);
    // With no JD to check against, the exemplar's own quote is kept.
    assert.notEqual(ledger(consensusRubric(compiles).config).jd_quote, undefined);
});

// ── What the description requires is not lost at quorum ──────────────────────
//
// Two ways a compile can lose a requirement. Consensus drops the main datastore
// claim (agreement 1/3), and the survivor is an n_of_m counting rules B4a and B4b
// that only one compile wrote, so it cannot be evaluated. Or no compile writes a
// Python rule at all. The compiles below build both shapes.

// The lines of the description these tests are about, under its own heading.
const requiredSection = (...lines) => ['Required Skills And Experience', '', ...lines].join('\n');
const KAFKA_LINE = 'Hands-on experience with Kafka or similar message brokers/event streaming platforms.';
const PYTHON_LINE = 'Strong proficiency in Python, with hands-on experience in Django and/or FastAPI.';
const STORES_LINE = 'Solid understanding of both relational and NoSQL databases - PostgreSQL, MongoDB, and Cassandra.';
const REQUIRED_SKILLS_JD = requiredSection(KAFKA_LINE, PYTHON_LINE, STORES_LINE);
const skillGaps = (report) => report.coverage.uncovered.filter((u) => u.kind === 'skill').map((u) => u.text);

const anchors = {
    scoring_calibration: { top: 'owned a service end to end', mid: 'contributed to one', weak: 'no ownership evidence' },
};

const kafkaRule = (extra = {}) => ({
    label: 'Kafka', check: 'work_experience describes building event-driven systems on Kafka or a similar broker. PARTIAL if: consumer only. FAILS if: skills list only.',
    jd_quote: 'Hands-on experience with Kafka or similar message brokers/event streaming platforms.', resume_field: 'work_experience', weight: 10, ...extra,
});
const pgRule = (extra = {}) => ({
    rule_id: 'B4a', label: 'PostgreSQL', check: 'work_experience shows production PostgreSQL schema design under load. PARTIAL if: smaller scale. FAILS if: skills list only.',
    jd_quote: 'PostgreSQL, MongoDB, and Cassandra', resume_field: 'work_experience', weight: 10, ...extra,
});
const noSqlRule = (extra = {}) => ({
    rule_id: 'B4b', label: 'NoSQL', check: 'work_experience shows production MongoDB or Cassandra data modelling. PARTIAL if: one store only. FAILS if: skills list only.',
    jd_quote: 'PostgreSQL, MongoDB, and Cassandra', resume_field: 'work_experience', weight: 10, ...extra,
});
const storesMeta = (extra = {}) => ({
    rule_id: 'B4', label: 'Datastore choice',
    check: 'work_experience or projects shows the candidate chose between relational and NoSQL stores for specific access patterns.',
    jd_quote: 'relational and NoSQL databases - PostgreSQL, MongoDB, and Cassandra', resume_field: ['work_experience', 'projects'], weight: 10,
    predicate: { type: 'n_of_m', n: 2, rule_ids: ['B4a', 'B4b'] }, ...extra,
});
const ownershipP0 = (words) => ({
    signal: `work_experience shows ${words}. PARTIAL if: contributed to one owned by someone else.`, resume_field: 'work_experience', weight: 100,
});
const compileOf = ({ baseline = [], p0 = [ownershipP0('end-to-end ownership of a reconciliation ledger')] } = {}) => compileRubric({
    ...anchors, final_evaluation_prompt: 'SCORING CALIBRATION: anchors here.',
    scoring_rubric: { baseline_checks: baseline, p0_weights: p0 },
});

test('an n_of_m whose members only one compile wrote gets its members back as plain rules', () => {
    // Compile 1 wrote the n_of_m and the two rules it counts; compile 2 wrote the same
    // requirement as one plain rule, which is what lets the n_of_m cluster reach
    // quorum; compile 3 never mentioned datastores. The two members sit in one compile
    // and are dropped at quorum 2.
    const plain = { label: 'Datastores', check: 'work_experience or projects shows the candidate chose between relational and NoSQL stores (PostgreSQL, MongoDB, Cassandra) for access patterns. PARTIAL if: used two stores. FAILS if: one store.', resume_field: 'work_experience', weight: 10 };
    const compiles = [
        compileOf({ baseline: [pgRule(), noSqlRule(), storesMeta(), kafkaRule()] }),
        compileOf({ baseline: [plain, kafkaRule()] }),
        compileOf({ baseline: [kafkaRule()] }),
    ];
    const jd = requiredSection(KAFKA_LINE, STORES_LINE);
    const { config, report } = consensusRubric(compiles, { jdText: jd, requiredSkills: ['PostgreSQL', 'MongoDB', 'Cassandra', 'Kafka'] });
    const rules = config.rubric_dsl.rules;
    const meta = rules.find((r) => r.predicate && r.predicate.type === 'n_of_m');
    assert.ok(meta, 'the n_of_m survived');
    assert.equal(meta.status, 'active');
    // Its members are rules of this rubric, and it points at them by the ids they now carry.
    const memberIds = meta.predicate.rule_ids;
    assert.equal(memberIds.length, 2);
    for (const id of memberIds) assert.ok(rules.some((r) => r.rule_id === id && r.status === 'active'), `member ${id} is in the rubric`);
    // Nothing is left dangling for the compile's repair step to disable.
    const { repairMetaPredicates } = require('./rubricCompiler');
    assert.deepEqual(repairMetaPredicates(config).repaired, []);
    assert.ok(report.coverage.rescued.some((r) => r.reason === 'n_of_m_member'), JSON.stringify(report.coverage));
    // And the datastores are covered.
    const { jdCoverage } = require('./jdCoverage');
    const covered = jdCoverage({ jdText: jd, requiredSkills: ['PostgreSQL', 'MongoDB', 'Cassandra', 'Kafka'], config });
    assert.deepEqual(covered.uncovered, []);
});

test('rescued members never become hard filters or outweigh the rules the compiles agreed on', () => {
    const compiles = [
        compileOf({ baseline: [pgRule({ reject_if_missing: true }), noSqlRule({ reject_if_missing: true }), storesMeta(), kafkaRule()] }),
        compileOf({ baseline: [{ label: 'Datastores', check: 'work_experience shows the candidate chose between relational and NoSQL stores. PARTIAL if: x. FAILS if: y.', resume_field: 'work_experience', weight: 10 }, kafkaRule()] }),
        compileOf({ baseline: [kafkaRule()] }),
    ];
    const { config } = consensusRubric(compiles, { jdText: requiredSection(KAFKA_LINE, STORES_LINE) });
    for (const id of ['B4a', 'B4b']) {
        const member = config.rubric_dsl.rules.find((r) => r.rule_id === id);
        assert.ok(member, `${id} rescued`);
        assert.equal(member.hard_filter, false, 'one compile out of three cannot mint a knockout');
    }
    const total = config.rubric_dsl.rules.filter((r) => r.type !== 'red_flag' && !r.hard_filter && r.status === 'active').reduce((a, r) => a + (Number(r.weight) || 0), 0);
    assert.ok(Math.abs(total - 100) <= 1, `weights still sum to 100, got ${total}`);
});

test('an n_of_m naming ids that never existed becomes a plain rule instead of a disabled one', () => {
    const { repairMetaPredicates } = require('./rubricCompiler');
    const ghost = storesMeta({ predicate: { type: 'n_of_m', n: 2, rule_ids: ['GHOST1', 'GHOST2'] } });
    const compiles = [
        compileOf({ baseline: [ghost, kafkaRule()] }),
        compileOf({ baseline: [{ ...ghost, predicate: undefined, check: `${ghost.check} PARTIAL if: x. FAILS if: y.` }, kafkaRule()] }),
        compileOf({ baseline: [kafkaRule()] }),
    ];
    const { config } = consensusRubric(compiles, { jdText: REQUIRED_SKILLS_JD });
    const { converted } = repairMetaPredicates(config);
    const datastores = config.rubric_dsl.rules.find((r) => /relational and NoSQL/.test(r.description));
    assert.ok(datastores);
    assert.equal(datastores.status, 'active');
    if (converted.length) assert.equal(datastores.evaluator, 'llm');
});

test('a claim dropped at 1/3 that is the only coverage of a required skill is kept', () => {
    const pythonRule = {
        label: 'Python', check: 'work_experience shows production Python services built with Django or FastAPI, described as the candidate\'s own work. PARTIAL if: Python only in scripts. FAILS if: Python in the skills list only.',
        jd_quote: 'Strong proficiency in Python, with hands-on experience in Django and/or FastAPI.', resume_field: 'work_experience', weight: 10,
    };
    const compiles = [
        compileOf({ baseline: [pythonRule, kafkaRule()] }),
        compileOf({ baseline: [kafkaRule()] }),
        compileOf({ baseline: [kafkaRule()] }),
    ];
    // Without the job's requirements there is no rescue: one compile's idiosyncrasy
    // is dropped.
    const before = consensusRubric(compiles);
    assert.ok(!before.config.rubric_dsl.rules.some((r) => /Python/.test(r.description)));

    const { config, report } = consensusRubric(compiles, { jdText: requiredSection(KAFKA_LINE, PYTHON_LINE), requiredSkills: ['Python', 'Django', 'Kafka'] });
    const python = config.rubric_dsl.rules.find((r) => /Python/.test(r.description));
    assert.ok(python, 'the only rule that checks Python is kept');
    assert.equal(python.status, 'active');
    assert.equal(python.hard_filter, false);
    const rescued = report.coverage.rescued.find((r) => /Python/.test(r.claim));
    assert.ok(rescued, JSON.stringify(report.coverage));
    assert.equal(rescued.reason, 'jd_coverage');
    assert.equal(rescued.agreement, 1 / 3);
    assert.deepEqual(report.coverage.uncovered, []);
    // The report's dropped list no longer carries it.
    assert.ok(!report.droppedClaims.some((d) => /Python/.test(d.claim)));
});

test('a dropped claim that covers no required line stays dropped', () => {
    const invented = { label: 'K8s cert', check: 'work_experience shows Kubernetes cluster administration certification. PARTIAL if: x. FAILS if: y.', resume_field: 'work_experience', weight: 10 };
    const compiles = [
        compileOf({ baseline: [invented, kafkaRule()] }),
        compileOf({ baseline: [kafkaRule()] }),
        compileOf({ baseline: [kafkaRule()] }),
    ];
    const { config, report } = consensusRubric(compiles, { jdText: requiredSection(KAFKA_LINE), requiredSkills: ['Kafka'] });
    assert.ok(!config.rubric_dsl.rules.some((r) => /Kubernetes/.test(r.description)));
    assert.deepEqual(report.coverage.rescued, []);
});

test('a dropped red flag that names a required skill is not coverage and is not rescued', () => {
    const flag = { label: 'Python padding', check: 'skills lists Python but no work_experience role describes writing it', resume_field: 'skills', deprioritize_if_present: true };
    const withFlag = (extra) => compileRubric({
        ...anchors, final_evaluation_prompt: 'x',
        scoring_rubric: { baseline_checks: [kafkaRule()], p0_weights: [ownershipP0('ownership of a reconciliation ledger')], red_flag_checks: extra },
    });
    const { config, report } = consensusRubric([withFlag([flag]), withFlag([]), withFlag([])], { jdText: requiredSection(KAFKA_LINE), requiredSkills: ['Python'] });
    assert.ok(!config.rubric_dsl.rules.some((r) => r.type === 'red_flag'));
    assert.deepEqual(skillGaps(report), ['Python']);
});

test('a required skill no compile covered is reported as uncovered, and nothing is invented for it', () => {
    const compiles = [compileOf({ baseline: [kafkaRule()] }), compileOf({ baseline: [kafkaRule()] }), compileOf({ baseline: [kafkaRule()] })];
    const { config, report } = consensusRubric(compiles, { jdText: requiredSection(KAFKA_LINE), requiredSkills: ['Python', 'Kafka'] });
    assert.deepEqual(skillGaps(report), ['Python']);
    assert.ok(!config.rubric_dsl.rules.some((r) => /Python/.test(r.description)));
});

test('without a description or a skills list the report says coverage was not checked', () => {
    const { report } = consensusRubric([compileA(), compileB(), compileC()]);
    assert.deepEqual(report.coverage, { checked: false, rescued: [], uncovered: [] });
});

test('coverage rescue is deterministic: the same compiles give the same rubric', () => {
    const pythonRule = { label: 'Python', check: 'work_experience shows production Python services. PARTIAL if: scripts only. FAILS if: skills list only.', resume_field: 'work_experience', weight: 10 };
    const build = () => [compileOf({ baseline: [pythonRule, kafkaRule()] }), compileOf({ baseline: [kafkaRule()] }), compileOf({ baseline: [kafkaRule()] })];
    const a = consensusRubric(build(), { jdText: REQUIRED_SKILLS_JD, requiredSkills: ['Python'] });
    const b = consensusRubric(build(), { jdText: REQUIRED_SKILLS_JD, requiredSkills: ['Python'] });
    assert.deepEqual(a.config.rubric_dsl.rules.map((r) => r.rule_id), b.config.rubric_dsl.rules.map((r) => r.rule_id));
    assert.deepEqual(a.report.coverage, b.report.coverage);
});
