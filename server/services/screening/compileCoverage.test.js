/**
 * The compile pipeline end to end against a recorded job.
 *
 * What is recorded and what is reconstructed. Recorded, in evals/fixtures/audit-2026-09-29:
 * the job (with Job.requiredSkills), the description, the JD analysis and the frozen
 * rubric five candidates were scored against. Not recorded: the three raw builds
 * consensus reconciled into it (only what survived, and the 120-character claims of what
 * it dropped, were stored). The three builds below are rebuilt from the recorded
 * survivors plus exactly what the recorded consensus report proves existed: an n_of_m
 * over two rules ("B4a, B4b") that consensus dropped, and a plain datastore claim it
 * dropped at 1/3. No build contains a Python rule, because none of the recorded ones did.
 *
 * No model is called: runCall is scripted.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { compileRubricForJob } = require('./screeningPipeline');
const { jdCoverage, coverageGaps } = require('./jdCoverage');
const { isCoverageError, blockingErrors } = require('./rubricCompiler');

const FIXTURES = path.join(__dirname, '..', '..', 'evals', 'fixtures', 'audit-2026-09-29');
const job = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'job.json'), 'utf8'));
const recorded = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'rubric.json'), 'utf8'));
const jdText = fs.readFileSync(path.join(FIXTURES, 'jd.txt'), 'utf8');

const REQUIRED_SKILLS = JSON.parse(job.requiredSkills ? JSON.stringify(job.requiredSkills) : '[]');
const STORES_QUOTE = 'Pick and tune the right store for each job, whether that is PostgreSQL, MongoDB, or Cassandra.';
const LINE = (needle) => jdText.split('\n').find((l) => l.includes(needle));

// The recorded survivors as a build's own output: what a compile writes, before ids,
// status and provenance are stamped on it. The knockout the job fields add and the
// disabled n_of_m are not the model's, so they are left out.
const survivors = () => {
    const STAMPED = ['rule_id', 'status', 'source', 'provenance', '_agreement', 'hard_filter_votes', 'field_targets', 'field_target'];
    const strip = (item) => Object.fromEntries(Object.entries(item).filter(([key]) => !STAMPED.includes(key)));
    const rubric = JSON.parse(JSON.stringify(recorded.rubricDsl.scoring_rubric));
    return {
        baseline: rubric.baseline_checks
            .filter((r) => r.source !== 'job_fields' && r.status !== 'disabled')
            .map(strip),
        p0: rubric.p0_weights.map(strip),
        redFlags: rubric.red_flag_checks.map(strip),
    };
};
const buildOf = (extraBaseline = []) => {
    const s = survivors();
    return {
        scoring_calibration: recorded.rubricDsl.scoring_calibration,
        required_resume_fields: recorded.rubricDsl.required_resume_fields,
        scoring_rubric: { baseline_checks: [...s.baseline, ...extraBaseline], p0_weights: s.p0, red_flag_checks: s.redFlags },
        screening_summary: recorded.rubricDsl.screening_summary,
    };
};

const recordedDisabled = recorded.rubricDsl.rubric_dsl.rules.find((r) => r.status === 'disabled');
const storesClaim = recordedDisabled.description; // the datastore requirement as the recorded compile worded it

const member = (id, label, check) => ({
    rule_id: id, label, check: `${check} PARTIAL if: used one store only. FAILS if: appears only in the skills list.`,
    jd_quote: STORES_QUOTE, resume_field: ['work_experience'], weight: 6, reject_if_missing: false,
});
const nOfM = {
    label: 'Deliberate multi-datastore selection', check: storesClaim.split(' PARTIAL if:')[0], jd_quote: STORES_QUOTE,
    resume_field: ['work_experience', 'projects', 'skills'], weight: 6, reject_if_missing: false,
    predicate: { type: 'n_of_m', n: 2, rule_ids: ['B4a', 'B4b'] },
};
const plainStores = { ...nOfM, predicate: undefined, check: storesClaim };

// What a build that obeyed the must-cover list would add. This only shows that the
// pipeline keeps and reports what a build gives it, not that a model obeys.
const obedientExtras = () => [
    { label: 'Python', check: 'work_experience shows production Python services built with Django or FastAPI as the candidate\'s own work. PARTIAL if: Python only in scripts. FAILS if: Python in the skills list only.', jd_quote: LINE('Build the REST services'), resume_field: ['work_experience'], weight: 6, reject_if_missing: false },
    { label: 'Redis', check: 'work_experience shows a Redis caching layer the candidate designed to cut latency. PARTIAL if: used a cache someone else built. FAILS if: Redis in the skills list only.', jd_quote: LINE('Use Redis where'), resume_field: ['work_experience'], weight: 6, reject_if_missing: false },
    { label: 'CI/CD', check: 'work_experience shows the candidate owned CI/CD pipeline work with a named tool. PARTIAL if: used a pipeline someone else owned. FAILS if: CI/CD in the skills list only.', jd_quote: LINE('Keep the CI/CD pipelines'), resume_field: ['work_experience'], weight: 6, reject_if_missing: false },
];

const seenPrompts = [];
const runCallFor = (builds) => async ({ callType, prompt }) => {
    if (callType === 'JD_ANALYSIS') return { data: recorded.jdAnalysisJson, model: 'f', provider: 'f', latencyMs: 1 };
    seenPrompts.push(prompt);
    const lens = /STRICT LITERALIST/.test(prompt) ? 0 : /EQUIVALENCE-AWARE/.test(prompt) ? 1 : 2;
    return { data: builds[lens], model: 'f', provider: 'f', latencyMs: 1 };
};

const compile = (builds, jobFacts) => compileRubricForJob({
    jdText,
    compiles: 3,
    jobFacts: { minExperience: job.minExperience, maxExperience: job.maxExperience, ...jobFacts },
    runCall: runCallFor(builds),
});
const rules = (out) => out.config.rubric_dsl.rules;
const skillGaps = (out, skills = REQUIRED_SKILLS) => jdCoverage({ jdText, requiredSkills: skills, config: out.config })
    .uncovered.filter((i) => i.kind === 'skill').map((i) => i.text);

// ── The must-cover list reaches every compile ─────────────────────────────────

// The required skills are a line of the build prompt's JOB block (REQUIRED SKILLS), the same for every lens and before
// the stance, and the instruction that goes with the list is part of the static head. Appended after the stance they
// would sit in the part of the prompt that differs between builds and cannot be cached.
test('every build prompt carries the job\'s required skills as a REQUIRED SKILLS line, before the reading stance', async () => {
    seenPrompts.length = 0;
    await compile([buildOf(), buildOf(), buildOf()], { requiredSkills: REQUIRED_SKILLS });
    assert.equal(seenPrompts.length, 3);
    for (const prompt of seenPrompts) {
        const line = prompt.split('\n').find((l) => l.startsWith('REQUIRED SKILLS (job record):'));
        assert.ok(line, 'the job block has the line');
        for (const skill of ['Python', 'Postgresql', 'Mongodb', 'Cassandra', 'Redis']) assert.ok(line.includes(skill), skill);
        assert.ok(prompt.indexOf('REQUIRED SKILLS (job record):') < prompt.indexOf('READING STANCE'));
    }
    assert.equal(new Set(seenPrompts.map((p) => p.slice(0, p.indexOf('READING STANCE')))).size, 1, 'the three builds share every byte before the stance');
});

test('a job that lists no required skills says so in the same line, and nothing else changes', async () => {
    seenPrompts.length = 0;
    await compile([buildOf(), buildOf(), buildOf()], {});
    for (const prompt of seenPrompts) assert.match(prompt, /REQUIRED SKILLS \(job record\): None\./);
});

// ── The recorded loss ─────────────────────────────────────────────────────────

test('the recorded datastore loss: the n_of_m is kept with its members, not disabled', async () => {
    const out = await compile(
        [buildOf([member('B4a', 'PostgreSQL', 'work_experience shows production PostgreSQL schema design under load.'),
            member('B4b', 'NoSQL', 'work_experience shows production MongoDB or Cassandra data modelling.'), nOfM]),
        buildOf([plainStores]),
        buildOf()],
        { requiredSkills: REQUIRED_SKILLS }
    );
    const all = rules(out);
    // Nothing is switched off but the years band the recorded compile carried beside the job-field gate: a rubric has one
    // years rule, and the other is kept, disabled, with its reason.
    const off = all.filter((r) => r.status === 'disabled');
    assert.deepEqual(off.filter((r) => r.disabled_reason !== 'Merged into the one years rule').map((r) => r.rule_id), [], 'nothing was switched off');
    assert.equal(off.length, 1, 'the merged years band');
    const meta = all.find((r) => r.predicate && r.predicate.type === 'n_of_m');
    assert.ok(meta);
    for (const id of meta.predicate.rule_ids) assert.ok(all.some((r) => r.rule_id === id && r.status === 'active'), id);
    assert.equal(out.consensus.repairedMetaPredicates, undefined, 'consensus left nothing for the repair step');
    for (const skill of ['Postgresql', 'Mongodb', 'Cassandra']) assert.ok(!skillGaps(out).includes(skill), `${skill} is covered`);
    assert.ok(out.consensus.coverage.rescued.some((r) => r.reason === 'n_of_m_member'));
});

test('an n_of_m whose members never existed is a plain rule, and says so', async () => {
    // The recorded n_of_m named "B4a, B4b" and NO compile had rules under those ids.
    const out = await compile([buildOf([nOfM]), buildOf([plainStores]), buildOf()], { requiredSkills: REQUIRED_SKILLS });
    const stores = rules(out).find((r) => /relational and NoSQL/.test(r.description));
    assert.ok(stores, 'the datastore requirement is still a rule');
    assert.equal(stores.status, 'active');
    assert.equal(stores.evaluator, 'llm');
    assert.equal(stores.converted_from, 'n_of_m');
    assert.deepEqual(out.consensus.convertedMetaPredicates, [stores.rule_id]);
});

test('Python: a build that obeyed the brief but was outvoted 1/3 is kept, and the freeze gate is clear', async () => {
    const out = await compile(
        [buildOf(obedientExtras()), buildOf([plainStores]), buildOf([plainStores])],
        { requiredSkills: REQUIRED_SKILLS }
    );
    assert.ok(rules(out).some((r) => /Python/.test(r.description) && r.status === 'active'));
    assert.ok(out.consensus.coverage.rescued.some((r) => r.reason === 'jd_coverage' && /Python/.test(r.claim)));
    assert.deepEqual(skillGaps(out), [], JSON.stringify(skillGaps(out)));
    const coverageErrors = blockingErrors(out.warnings).filter(isCoverageError);
    // What remains is a line about debugging skills that no skill list explains: the
    // recorded rubric has no rule for it either, and the freeze gate says so by name.
    assert.deepEqual(coverageErrors.map((e) => e.replace(/^BLOCKING: JD coverage: /, '')), [
        'The JD requires "Patience for debugging: you find the cause before you change the code." but no rule checks it.',
    ]);
});

test('the same compiles WITHOUT the job\'s required skills leave Python uncovered', async () => {
    const builds = () => [buildOf(obedientExtras()), buildOf([plainStores]), buildOf([plainStores])];
    const without = await compile(builds(), {});
    // Nothing asked for Python at compile, so its lone rule was dropped at quorum...
    assert.ok(!rules(without).some((r) => /Python/.test(r.description)));
    // ...and measured against the job record it is a named gap.
    assert.ok(skillGaps(without).includes('Python'));
    const gaps = coverageGaps(jdCoverage({ jdText, requiredSkills: REQUIRED_SKILLS, config: without.config })).map((g) => g.message);
    assert.ok(gaps.includes('Python is required by the JD but no rule checks it.'));
});

test('when no build covered Python the compile says so as a blocking error and invents nothing', async () => {
    const out = await compile([buildOf([plainStores]), buildOf([plainStores]), buildOf([plainStores])], { requiredSkills: REQUIRED_SKILLS });
    assert.ok(!rules(out).some((r) => /Python/.test(r.description)));
    const errors = blockingErrors(out.warnings).filter(isCoverageError).map((e) => e.replace(/^BLOCKING: JD coverage: /, ''));
    assert.ok(errors.includes('Python is required by the JD but no rule checks it.'), JSON.stringify(errors));
    assert.ok(out.consensus.coverage.uncovered.some((u) => u.kind === 'skill' && u.text === 'Python'));
});

test('no rescued rule is ever a knockout', async () => {
    const hardPython = obedientExtras().map((r) => ({ ...r, reject_if_missing: true }));
    const out = await compile([buildOf(hardPython), buildOf([plainStores]), buildOf([plainStores])], { requiredSkills: REQUIRED_SKILLS });
    const python = rules(out).find((r) => /Python/.test(r.description));
    assert.ok(python);
    assert.equal(python.hard_filter, false);
    // The only knockout is the one the job's own minimum-experience field adds.
    assert.deepEqual(rules(out).filter((r) => r.hard_filter).map((r) => r.rule_id), ['HF-MIN-YEARS-7']);
});
