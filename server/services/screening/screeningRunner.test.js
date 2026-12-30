const test = require('node:test');
const assert = require('node:assert/strict');

const { createScreeningRunner, buildFieldCoverage, measureJdSubstance } = require('./screeningRunner');
const { compileRubric } = require('./rubricCompiler');
const { REVIEW_REASON } = require('./reviewReasons');

// Minimal in-memory repo/deps — just enough to exercise the synthesis DB wiring.
const makeDeps = (over = {}) => {
    const created = [];
    const logged = [];
    const previous = compileRubric({
        final_evaluation_prompt: 'SCORING CALIBRATION anchors.',
        required_resume_fields: ['name', 'work_experience'],
        scoring_rubric: {
            baseline_checks: [{ check: 'Fintech required. FAILS if: no fintech.', resume_field: 'work_experience', reject_if_missing: true }],
            p0_weights: [{ signal: 'Owned a service', weight: 100, resume_field: 'work_experience' }],
            red_flag_checks: [],
        },
    });
    previous.version = 3;
    previous.jdHash = 'hash-1';
    previous.jdAnalysisJson = { role_context: { seniority_level: 'senior' } };
    previous.rubricDsl = previous;

    const screeningRepo = {
        latestRubric: async () => previous,
        logsForJob: async (jobId, action) => {
            const all = [
                { action: 'recruiter_param', detailJson: { instructions: 'fintech not required' } },
                { action: 'review_approved', applicationId: 'app-1', detailJson: { note: 'ownership over domain' } },
            ];
            return action ? all.filter((l) => l.action === action) : all;
        },
        scoresForJob: async () => ([
            { applicationId: 'app-1', classification: 'Reject', baselinePass: false, p0Score: 0, reasoning: 'no fintech', application: { user: { name: 'Jane Doe' } } },
        ]),
        createRubric: async (data, rules) => { const row = { id: 'new', ...data, rules }; created.push(row); return row; },
        log: async (entry) => { logged.push(entry); return { id: `log-${logged.length}` }; },
        ...over.screeningRepo,
    };

    const synthesized = {
        final_evaluation_prompt: 'SCORING CALIBRATION anchors. RECRUITER OVERRIDES: fintech relaxed.',
        required_resume_fields: ['name', 'work_experience'],
        scoring_rubric: {
            baseline_checks: [{ check: 'PREFERRED: fintech; adjacent domains accepted.', resume_field: 'work_experience', reject_if_missing: false }],
            p0_weights: [{ signal: 'Owned a service', weight: 100, resume_field: 'work_experience' }],
            red_flag_checks: [],
        },
    };

    const deps = {
        screeningRepo,
        jobRepo: { findById: async () => ({ id: 'job-1', description: 'jd' }) },
        applicationRepo: {},
        compileRubricForJob: async () => ({}),
        synthesizeRubricForJob: async (args) => {
            deps._synthArgs = args;
            return { config: compileRubric(synthesized), warnings: [], synthesis_notes: 'relaxed fintech' };
        },
        scoreCandidate: async () => ({}),
        toEngineFacts: (x) => x,
        parseResume: (x) => ({ raw: x }),
        enrichTimeline: (x) => x,
        scanIntegrity: () => ({ findings: [], needsReview: false }),
        _created: created,
        _logged: logged,
    };
    return deps;
};

test('synthesizeForJob feeds full param + feedback history into the engine', async () => {
    const deps = makeDeps();
    const runner = createScreeningRunner(deps);
    await runner.synthesizeForJob({ jobId: 'job-1', actorId: 'mgr-1' });

    const args = deps._synthArgs;
    assert.equal(args.recruiterParams.length, 1);
    assert.equal(args.recruiterParams[0].instructions, 'fintech not required');
    assert.equal(args.candidateFeedback.length, 1);
    assert.equal(args.candidateFeedback[0].action, 'approved');       // review_ stripped
    assert.equal(args.candidateFeedback[0].reason, 'ownership over domain');
    // The synthesis model is sent the band a recruiter reads, not the stored enum, so a row that still says "Reject" cannot
    // put that word into a rule or a note.
    assert.equal(args.candidateFeedback[0].current_result.classification, 'Low match');
    // The job's own facts go with it, so the years rule and coverage are decided as on compile.
    assert.ok(args.jobFacts && 'minExperience' in args.jobFacts && Array.isArray(args.jobFacts.requiredSkills));
    // The feedback item's handle for the model is its applicationId, never the
    // candidate's real name. The fixture's score row carries a real name
    // (application.user.name: 'Jane Doe'), and it must not surface here.
    assert.equal(args.candidateFeedback[0].file_name, 'app-1');
    assert.notEqual(args.candidateFeedback[0].file_name, 'Jane Doe');
    // Stability anchor is passed through.
    assert.ok(args.previousRubric);
    // The JD itself, so a synthesized rule's jd_quote can be copied from it rather
    // than paraphrased.
    assert.equal(args.jdText, 'jd');
});

test('synthesizeForJob persists a NEW DRAFT version — never auto-frozen', async () => {
    const deps = makeDeps();
    const runner = createScreeningRunner(deps);
    const { rubric } = await runner.synthesizeForJob({ jobId: 'job-1', actorId: 'mgr-1' });

    assert.equal(deps._created.length, 1);
    assert.equal(rubric.version, 4);            // previous was 3
    assert.equal(rubric.status, 'draft');       // human must re-freeze before it scores
    assert.equal(rubric.jdHash, 'hash-1');      // JD unchanged, hash carried
    assert.ok(deps._logged.some((l) => l.action === 'rubric_synthesized'));
});

test('synthesizeForJob refuses when no rubric exists yet', async () => {
    const deps = makeDeps({ screeningRepo: { latestRubric: async () => null } });
    const runner = createScreeningRunner(deps);
    await assert.rejects(
        () => runner.synthesizeForJob({ jobId: 'job-1', actorId: 'mgr-1' }),
        /Compile a rubric from the JD first/
    );
});

test('synthesizeForJob scrubs the real name, email and phone out of the recruiter note and stored reasoning before they reach the engine', async () => {
    const deps = makeDeps({
        screeningRepo: {
            logsForJob: async (jobId, action) => {
                const all = [
                    { action: 'recruiter_param', detailJson: { instructions: 'fintech not required' } },
                    {
                        action: 'review_approved',
                        applicationId: 'app-1',
                        detailJson: { note: 'Met Jane Doe at the conference (jane.doe@example.com, +1 555 867 5309) — great fit.' },
                    },
                ];
                return action ? all.filter((l) => l.action === action) : all;
            },
            scoresForJob: async () => ([{
                applicationId: 'app-1',
                classification: 'Reject',
                baselinePass: false,
                p0Score: 0,
                reasoning: 'Jane Doe has no fintech background but shows strong ownership signals.',
                application: { user: { name: 'Jane Doe' } },
            }]),
        },
    });
    const runner = createScreeningRunner(deps);
    await runner.synthesizeForJob({ jobId: 'job-1', actorId: 'mgr-1' });

    const feedback = deps._synthArgs.candidateFeedback[0];

    // applicationId is the item's handle, never the real name.
    assert.equal(feedback.file_name, 'app-1');

    // The recruiter's free-form note is scrubbed like any other model-facing
    // text: name, email and phone all gone, non-identifying content preserved.
    assert.equal(/Jane/.test(feedback.reason), false, 'recruiter note must not carry the real name to the model');
    assert.equal(/Doe/.test(feedback.reason), false, 'recruiter note must not carry the real name to the model');
    assert.equal(feedback.reason.includes('jane.doe@example.com'), false, 'email in the recruiter note must be scrubbed');
    assert.equal(feedback.reason.includes('867'), false, 'phone in the recruiter note must be scrubbed');
    assert.ok(feedback.reason.includes('[[NAME]]'), 'masked token stands in for the scrubbed name');
    assert.match(feedback.reason, /great fit/, 'non-identifying content survives scrubbing');

    // The stored, already-unmasked recruiter-facing reasoning is re-masked
    // before a synthesis call ships it back to the model.
    assert.equal(/Jane/.test(feedback.current_result.reasoning), false, 'stored reasoning must not carry the real name to the model');
    assert.equal(/Doe/.test(feedback.current_result.reasoning), false, 'stored reasoning must not carry the real name to the model');
    assert.ok(feedback.current_result.reasoning.includes('[[NAME]]'), 'masked token stands in for the scrubbed name');
    assert.match(feedback.current_result.reasoning, /no fintech background/, 'non-identifying content survives scrubbing');
});

test('synthesizeForJob still scrubs contact details out of feedback text when no candidate name is available', async () => {
    const deps = makeDeps({
        screeningRepo: {
            logsForJob: async (jobId, action) => {
                const all = [
                    {
                        action: 'review_rejected',
                        applicationId: 'app-9',
                        detailJson: { note: 'Reach them at reject9@example.com if we revisit — otherwise pass.' },
                    },
                ];
                return action ? all.filter((l) => l.action === action) : all;
            },
            // No matching score row for app-9: current_result must be null, and
            // the reason must still be scrubbed (email/phone/url), just without
            // name-token masking, since no name is available to mask against.
            scoresForJob: async () => ([]),
        },
    });
    const runner = createScreeningRunner(deps);
    await runner.synthesizeForJob({ jobId: 'job-1', actorId: 'mgr-1' });

    const feedback = deps._synthArgs.candidateFeedback[0];
    assert.equal(feedback.file_name, 'app-9');
    assert.equal(feedback.current_result, null);
    assert.equal(feedback.reason.includes('reject9@example.com'), false, 'email must be scrubbed even with no name in scope');
    assert.match(feedback.reason, /otherwise pass/, 'non-identifying content survives scrubbing');
});

test('addRecruiterParam appends to the log without overwriting history', async () => {
    const deps = makeDeps();
    const runner = createScreeningRunner(deps);
    await runner.addRecruiterParam({ jobId: 'job-1', actorId: 'mgr-1', param: { exclude: 'agencies' } });
    const entry = deps._logged.find((l) => l.action === 'recruiter_param');
    assert.ok(entry);
    assert.deepEqual(entry.detailJson, { exclude: 'agencies' });
});

/**
 * Field coverage — the part of "does this checklist cover the job" that counting
 * signals against rules cannot answer.
 *
 * The rubric below has the shape of a typical frozen one for a senior product
 * manager role (17 rules): 11 scored rules, every one reading work_experience, six
 * of them also reading projects, three also reading skills, and nothing at all
 * reading education or certifications. Its count-based coverage is perfect —
 * 7 baseline signals to 7 baseline rules, 5 p0 to 5 p0.
 */
const dslRubric = (rules) => ({ rubricDsl: { rubric_dsl: { rules } } });

test('a section every scored rule reads is reported, without a threshold to argue about', () => {
    const coverage = buildFieldCoverage(dslRubric([
        { rule_id: 'R1', weight: null, hard_filter: true, field_targets: ['work_experience', 'total_experience_years'] },
        { rule_id: 'R2', weight: 30, field_targets: ['work_experience', 'skills'] },
        { rule_id: 'P1', weight: 70, field_targets: ['work_experience', 'projects'] },
    ]));

    assert.deepEqual(coverage.everyRuleReads, ['work_experience']);
    assert.equal(coverage.scoredRuleCount, 2);
});

test('weight is counted against every section a rule can be evidenced from', () => {
    // A rule worth 30 readable from work_experience OR skills puts 30 beside both:
    // either section earns it. So the shares sum past 100 on purpose.
    const coverage = buildFieldCoverage(dslRubric([
        { rule_id: 'R2', weight: 30, field_targets: ['work_experience', 'skills'] },
        { rule_id: 'P1', weight: 70, field_targets: ['work_experience'] },
    ]));

    assert.deepEqual(coverage.sections, [
        { field: 'work_experience', ruleCount: 2, weight: 100, weightShare: 100 },
        { field: 'skills', ruleCount: 1, weight: 30, weightShare: 30 },
    ]);
});

test('a resume section no rule opens is named', () => {
    const coverage = buildFieldCoverage(dslRubric([
        { rule_id: 'P1', weight: 100, field_targets: ['work_experience', 'projects', 'skills'] },
    ]));

    assert.deepEqual(coverage.unread, ['education', 'certifications']);
});

test('an unweighted hard filter still counts as reading its section', () => {
    // A knockout carries no weight by design. It is still the thing that ends a
    // candidacy, so a rubric whose only education check is a hard filter has not
    // ignored education.
    const coverage = buildFieldCoverage(dslRubric([
        { rule_id: 'R1', weight: null, hard_filter: true, field_targets: ['education'] },
        { rule_id: 'P1', weight: 100, field_targets: ['work_experience'] },
    ]));

    assert.equal(coverage.unread.includes('education'), false);
    assert.equal(coverage.sections.some((s) => s.field === 'education'), false);
});

test('coverage is read from the DSL, not from the scalar field_target kept for storage', () => {
    // Each stored rule row keeps field_targets[0] only. Counting from that would
    // report projects as unread here, which is the opposite of true.
    const coverage = buildFieldCoverage(dslRubric([
        { rule_id: 'P1', weight: 100, field_target: 'work_experience', field_targets: ['work_experience', 'projects'] },
    ]));

    assert.deepEqual(coverage.unread, ['education', 'skills', 'certifications']);
    assert.equal(coverage.sections.length, 2);
});

test('a disabled rule reads nothing', () => {
    const coverage = buildFieldCoverage(dslRubric([
        { rule_id: 'P1', weight: 100, field_targets: ['work_experience'] },
        { rule_id: 'P2', weight: 50, status: 'disabled', field_targets: ['education'] },
    ]));

    assert.equal(coverage.unread.includes('education'), true);
    assert.equal(coverage.scoredRuleCount, 1);
});

test('a hard-filter-only rubric reports no shares rather than dividing by zero', () => {
    const coverage = buildFieldCoverage(dslRubric([
        { rule_id: 'R1', weight: null, hard_filter: true, field_targets: ['work_experience'] },
    ]));

    assert.deepEqual(coverage.sections, []);
    assert.deepEqual(coverage.everyRuleReads, []);
    assert.equal(coverage.scoredRuleCount, 0);
});

/**
 * JD substance — the part of "is this description any good" that a model's 1-to-10
 * self-rating cannot answer.
 *
 * A low jd_quality_score alone must not be shown as "this description is thin". A
 * description of 2,696 characters with 17 listed requirements can score 7 because the
 * model misjudged its length, while three of its asks cannot be screened from a
 * resume and the score says nothing about them.
 */
const LISTED_REQUIREMENTS_JD = `Senior Product Manager - Credit Management
Summary: Nice to have skills: AI/ML. Must have skills: O2C, ERP, Fintech.

Responsibilities
- Ability to articulate and write good functional design document
- Own product metrics and user journeys and implement ways to improve
- Keep backlog of N+1 sprint ready

Requirements
- 7+ years of experience in Product Management.
- Should have worked on B2B products, preferably in the finance domain
- Should have excellent documentation & communication skills in order to document the requirements.
`;

test('a description that lists its requirements is not thin, whatever the model scored it', () => {
    const jd = measureJdSubstance(LISTED_REQUIREMENTS_JD, {
        jd_quality_score: 6,
        inferred_not_explicit: true,
    });

    assert.equal(jd.listedRequirements, 6);
    assert.equal(jd.isThin, false);
    // The opinion is still reported. It does not decide a claim about length.
    assert.equal(jd.modelScore, 6);
});

test('a description with nothing to build on IS thin, whatever the model scored it', () => {
    const jd = measureJdSubstance(
        'Product Manager\n\nWe are looking for a rockstar PM to join our fast-paced team.',
        { jd_quality_score: 9, inferred_not_explicit: true }
    );

    assert.equal(jd.listedRequirements, 0);
    assert.equal(jd.isThin, true);
});

test('requirements stated in prose are not thin — a description need not be a list', () => {
    const jd = measureJdSubstance(
        'You will need at least seven years in product management, ownership of a module in a B2B '
        + 'finance context, and experience mapping order-to-cash processes onto an ERP.',
        { jd_quality_score: 8, inferred_not_explicit: false }
    );

    assert.equal(jd.listedRequirements, 0);
    assert.equal(jd.isThin, false);
});

test('an unscreenable ask is only shown when the description actually contains it', () => {
    const jd = measureJdSubstance(LISTED_REQUIREMENTS_JD, {
        vague_requirements: [
            'excellent documentation & communication skills',
            'High ownership and visibility',
        ],
    });

    // Case-insensitive, because it is the employer's phrase either way. The second
    // is the model paraphrasing a different part of the description; quoting it back
    // to a recruiter would put words in the employer's mouth.
    assert.deepEqual(jd.unscreenable, ['excellent documentation & communication skills']);
});

test('a description with no text reports nothing rather than reporting thin', () => {
    const jd = measureJdSubstance(null, { jd_quality_score: 7, inferred_not_explicit: true });

    assert.equal(jd.isThin, false);
    assert.equal(jd.listedRequirements, 0);
    assert.deepEqual(jd.unscreenable, []);
});

test('numbered and bulleted requirement lines both count', () => {
    const jd = measureJdSubstance(
        'Requirements\n1. Seven years in product\n2) Owned a module\n• B2B finance\n- ERP exposure\nWe offer growth.',
        {}
    );

    assert.equal(jd.listedRequirements, 4);
});

// ── A candidate whose file was refused still has a card ────────────────────────

test('getScreening falls back to the recorded ingestion refusal when there is no score', async () => {
    // A refused file never produces a score. A 404 here would make the panel show
    // "Not screened yet" beside a Run screening button that can only ever fail —
    // the least useful thing to show about a candidate the system turned away.
    const refusal = {
        code: 'INTEGRITY_HIDDEN_TEXT',
        reason: 'This resume contains text hidden from a human reader and was not accepted.',
        fileName: 'stuffed.pdf',
        refusedAt: '2026-08-25T10:00:00.000Z',
        summary: { keyPoints: ['one', 'two', 'three', 'four', 'five'], score: null, verdictLabel: 'Not assessed' },
    };

    const deps = makeDeps({ screeningRepo: { latestScoreForApplication: async () => null } });
    deps.applicationRepo = { findById: async () => ({ id: 'app-9', ingestionRefusalJson: refusal }) };

    const result = await createScreeningRunner(deps).getScreening('app-9');

    assert.ok(result, 'a refused candidate is not a 404');
    assert.equal(result.classification, 'Not assessed');
    assert.equal(result.overallScore, null, 'null, not 0 — they were never assessed');
    assert.equal(result.needsHumanReview, true, 'a refusal is exactly what a person has to decide');
    assert.equal(result.summaryJson.keyPoints.length, 5);
    assert.equal(result.ingestionRefusal.code, 'INTEGRITY_HIDDEN_TEXT');
    assert.match(result.reasoning, /hidden from a human reader/);
});

test('getScreening is still null for an application with neither a score nor a refusal', async () => {
    const deps = makeDeps({ screeningRepo: { latestScoreForApplication: async () => null } });
    deps.applicationRepo = { findById: async () => ({ id: 'app-9', ingestionRefusalJson: null }) };

    assert.equal(await createScreeningRunner(deps).getScreening('app-9'), null);
});

// ── The ingestion hard stops apply to text that is already in the database ─────

const HINDI_RESUME = 'मैंने पांच वर्षों तक सॉफ्टवेयर इंजीनियर के रूप में काम किया है और मैंने बैकएंड '
    + 'सिस्टम विकसित किए हैं जो स्केलेबल और विश्वसनीय हैं। मैंने एक छोटी टीम का नेतृत्व किया।';

const runnerWithStoredResume = (resumeText) => {
    const deps = makeDeps({
        screeningRepo: {
            frozenRubric: async () => ({ id: 'rv-1', rubricDsl: {}, jdAnalysisJson: {} }),
        },
    });
    deps.applicationRepo = {
        findById: async () => ({ id: 'app-1', jobId: 'job-1', resumeText, resumeFileName: 'r.pdf', user: { name: 'X' } }),
    };
    return createScreeningRunner(deps);
};

test('a stored resume in an unsupported language is refused, not scored', async () => {
    // The two upload routes check this before storage. A row written before that
    // check existed, or by any other path, reaches scoreApplication with the text
    // straight out of the database and nothing behind it. The prompts are written
    // and tuned in English, so scoring other languages is not a lenient
    // assessment, it is a meaningless one.
    await assert.rejects(
        () => runnerWithStoredResume(HINDI_RESUME).scoreApplication({ applicationId: 'app-1', actorId: 'u1' }),
        (err) => {
            assert.equal(err.name, 'DomainError');
            assert.equal(err.code, 'LANGUAGE_UNSUPPORTED');
            assert.equal(err.status, 422);
            return true;
        }
    );
});

test('an English resume already in the database is not refused by the stored-text check', async () => {
    // The guard must not become a second, quieter way to turn people away. An
    // English resume reaches scoring normally -- here it fails later, on the empty
    // fake rubric, which is proof it got past this check.
    //
    // The stub must itself score as a resume under resumeSignals (a heading and
    // a contact line, not a bare one-line sentence). Otherwise the NOT_A_RESUME
    // check refuses it and the assertion below passes without testing anything.
    const runner = runnerWithStoredResume(
        'Jane Doe · jane@example.com\nEXPERIENCE\nBackend Engineer, Fintech Co\n'
        + 'Built backend systems and owned the reconciliation service end to end '
        + 'for a mid-sized fintech.'
    );

    await assert.rejects(
        () => runner.scoreApplication({ applicationId: 'app-1', actorId: 'u1' }),
        (err) => {
            assert.notEqual(err.code, 'LANGUAGE_UNSUPPORTED');
            assert.notEqual(err.code, 'NOT_A_RESUME');
            return true;
        }
    );
});

// ── The consensus ledger ─────────────────────────────────────────────────────
// Every compile computes a reconciliation report. It has to be stored, or nothing
// downstream can tell a rubric three lenses agreed on from one salvaged out of a
// single surviving build.

test('the consensus report is persisted with the rubric, not discarded', async () => {
    const deps = makeDeps();
    const consensus = {
        compiles: 2,
        compilesRequested: 3,
        degraded: true,
        lenses: ['literalist', 'equivalence'],
        quorum: 1,
        kept: 4,
        dropped: 2,
        agreementScore: 75,
        ruleCountsPerCompile: [5, 4],
        hardFilterCountsPerCompile: [2, 1],
        droppedClaims: [
            { agreement: 0.5, type: 'baseline', claim: 'Kubernetes cluster administration' },
        ],
    };
    deps.compileRubricForJob = async () => ({
        jdAnalysis: { role: 'Backend Engineer' },
        config: compileRubric({
            scoring_calibration: { top: 'owned it', mid: 'contributed', weak: 'nothing' },
            scoring_rubric: {
                baseline_checks: [{ check: 'work_experience shows production ownership', resume_field: 'work_experience', reject_if_missing: true }],
                p0_weights: [{ signal: 'work_experience shows delivery', weight: 100, resume_field: 'work_experience' }],
            },
        }),
        warnings: [],
        consensus,
    });

    const runner = createScreeningRunner(deps);
    await runner.compileForJob({ jobId: 'job-1', actorId: 'user-1', force: true });

    const row = deps._created.at(-1);
    assert.deepEqual(row.consensusJson, consensus);
    // Denormalised so a list of rubrics can be filtered without opening every blob.
    assert.equal(row.compilesUsed, 2);
    assert.equal(row.agreementScore, 75);
    // The dropped requirement a recruiter might want back survives the trip.
    assert.equal(row.consensusJson.droppedClaims[0].claim, 'Kubernetes cluster administration');
});

test("compileForJob hands the job's minimum experience to the compile as a structured fact", async () => {
    // Knockouts come from what the recruiter typed into the job, never from a
    // model's reading of the JD (knockouts.js).
    const seen = [];
    const compileWith = async (args) => {
        seen.push(args.jobFacts);
        return {
            jdAnalysis: {},
            config: compileRubric({
                scoring_calibration: { top: 'owned it', mid: 'contributed', weak: 'nothing' },
                scoring_rubric: { p0_weights: [{ signal: 'work_experience shows delivery', weight: 100, resume_field: 'work_experience' }] },
            }),
            warnings: [],
        };
    };
    for (const [minExperience, maxExperience] of [[4, 8], [undefined, undefined]]) {
        const deps = makeDeps();
        deps.jobRepo = { findById: async () => ({ id: 'job-1', description: 'jd', minExperience, maxExperience }) };
        deps.compileRubricForJob = compileWith;
        await createScreeningRunner(deps).compileForJob({ jobId: 'job-1', actorId: 'user-1', force: true });
    }
    // requiredSkills rides along (an empty list when the job lists none).
    assert.deepEqual(seen, [
        { minExperience: 4, maxExperience: 8, requiredSkills: [] },
        { minExperience: null, maxExperience: null, requiredSkills: [] },
    ]);
});

test("the job's required skills reach the compile through the real job repository", async () => {
    // The tests around this one hand the runner a job object, but the repository returns the column as `skills`. Reading
    // only `requiredSkills` would make every rubric prompt in the app say "REQUIRED SKILLS: None".
    const { createJobRepository } = require('../../db/repositories/jobRepository');
    let facts;
    const deps = makeDeps();
    deps.jobRepo = createJobRepository({ job: { findUnique: async () => ({ id: 'job-1', description: 'jd', requiredSkills: '["Python","Kafka"]' }) } });
    deps.compileRubricForJob = async ({ jobFacts }) => { facts = jobFacts; throw new Error('stop here'); };
    await assert.rejects(createScreeningRunner(deps).compileForJob({ jobId: 'job-1', actorId: 'user-1', force: true }), /stop here/);
    assert.deepEqual(facts.requiredSkills, ['Python', 'Kafka']);
});

test('a compile with no consensus report stores null rather than a fabricated figure', async () => {
    const deps = makeDeps();
    deps.compileRubricForJob = async () => ({
        jdAnalysis: {},
        config: compileRubric({
            scoring_calibration: { top: 'owned it', mid: 'contributed', weak: 'nothing' },
            scoring_rubric: {
                baseline_checks: [{ check: 'work_experience shows production ownership', resume_field: 'work_experience', reject_if_missing: true }],
                p0_weights: [{ signal: 'work_experience shows delivery', weight: 100, resume_field: 'work_experience' }],
            },
        }),
        warnings: [],
    });

    const runner = createScreeningRunner(deps);
    await runner.compileForJob({ jobId: 'job-1', actorId: 'user-1', force: true });

    const row = deps._created.at(-1);
    assert.equal(row.consensusJson, null);
    assert.equal(row.compilesUsed, null, 'an unknown compile count must not read as zero');
    assert.equal(row.agreementScore, null, 'an unknown agreement must not read as no agreement');
});

test('a degraded compile is findable in the audit log', async () => {
    const deps = makeDeps();
    deps.compileRubricForJob = async () => ({
        jdAnalysis: {},
        config: compileRubric({
            scoring_calibration: { top: 'owned it', mid: 'contributed', weak: 'nothing' },
            scoring_rubric: {
                baseline_checks: [{ check: 'work_experience shows production ownership', resume_field: 'work_experience', reject_if_missing: true }],
                p0_weights: [{ signal: 'work_experience shows delivery', weight: 100, resume_field: 'work_experience' }],
            },
        }),
        warnings: [],
        consensus: { compiles: 1, compilesRequested: 3, degraded: true, lenses: ['literalist'], agreementScore: 100, dropped: 0 },
    });

    const runner = createScreeningRunner(deps);
    await runner.compileForJob({ jobId: 'job-1', actorId: 'user-1', force: true });

    const entry = deps._logged.find((l) => l.action === 'rubric_compiled');
    assert.equal(entry.detailJson.consensus.degraded, true);
    assert.equal(entry.detailJson.consensus.compiles, 1);
    assert.deepEqual(entry.detailJson.consensus.lenses, ['literalist']);
});


// scoreApplication reaches further into the dependency graph than compileForJob:
// an application row, a FROZEN rubric, and a score writer.
const scoringDeps = ({ onScore, result, previousScores = [], rubricDsl = { rubric_dsl: { rules: [] } } }) => {
    const base = makeDeps();
    return {
        ...base,
        applicationRepo: {
            findById: async () => ({
                id: 'app-1',
                jobId: 'job-1',
                resumeText: 'Jane Doe · jane@example.com\nEXPERIENCE\nFrontend engineer, two years. Built dashboards in React.',
                parsedResumeJson: { name: 'Jane Doe', work_experience: [], skills: ['React'] },
                user: { name: 'Jane Doe' },
                // findById's real LATEST_SCORE include is what makes the previous run
                // visible to scoreApplication without an extra query — mocked the same
                // shape here rather than a second query hook.
                scores: previousScores,
            }),
        },
        screeningRepo: {
            ...base.screeningRepo,
            frozenRubric: async () => ({ id: 'rub-1', version: 3, rubricDsl, rules: [] }),
            createScore: async (data, evidence) => { onScore(data, evidence); return { id: 'score-1', ...data }; },
        },
        scoreCandidate: async () => result,
    };
};

// ── The auto-reject ladder's own record ──────────────────────────────────────
// The ladder is the one place in this system where a bug costs someone a job
// silently. Every input it reads must be stored with the score, so that a stored
// rejection can be re-checked against the rule that permitted it.

const scoredResult = (over = {}) => ({
    classification: 'Reject',
    overall_score: 31,
    p0_score: 20,
    baseline_pass: false,
    confidence: 'high',
    reasoning: 'Missed an essential requirement.',
    recruiter_summary: { verdictLabel: 'Below the bar' },
    resume_quality: {},
    evidence_items: [
        {
            rule_id: 'R1',
            verdict: 'fail',
            evidence_quote: 'Two years of frontend work',
            quote_verified: true,
            verification_level: 'exact',
            evaluator: 'model',
            review_reasons: [{ code: 'HARD_FILTER_FAILED' }],
        },
        {
            rule_id: 'R2',
            verdict: 'pass',
            evidence_quote: 'total_experience_years = 5.4, required 4',
            quote_verified: null,
            verification_level: 'computed',
            evaluator: 'deterministic',
        },
    ],
    score_metrics: {
        per_rule: [{ rule_id: 'R1', verdict: 'fail', weight: 40, earned: 0 }],
        cap_reason: 'hard_requirement_failed',
        must_have_credit: 0.25,
        must_have_weight: 40,
        must_have_evaluated_weight: 40,
        coverage: 0.9,
        verified_quote_rate: 1,
    },
    gate_ceiling: 'Reject',
    hard_filter_coverage: { total: 2, proven: 2, unproven: 0, ratio: 1, forced_review: false, structurally_unprovable: false },
    edge_case_flags: [],
    second_opinion: { ran: true, agreed: true, rules_compared: 2, rules_disagreed: 0 },
    prompt_snapshot: { hash: 'a1b2c3d4e5f60718', estimatedTokens: 4210 },
    ...over,
});

test('every input the auto-reject ladder read survives onto the score row', async () => {
    const stored = [];
    const deps = scoringDeps({
        onScore: (data, evidence) => stored.push({ data, evidence }),
        result: scoredResult(),
    });

    const runner = createScreeningRunner(deps);
    await runner.scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });

    const { data } = stored.at(-1);
    assert.equal(data.capReason, 'hard_requirement_failed', 'the one thing that decided the band must be queryable');
    assert.equal(data.mustHaveCredit, 0.25);
    assert.equal(data.mustHaveWeight, 40, 'the numerator and denominator behind the credit fraction');
    assert.equal(data.mustHaveEvaluatedWeight, 40);
    assert.deepEqual(data.gateJson, {
        ceiling: 'Reject',
        coverage: { total: 2, proven: 2, unproven: 0, ratio: 1, forced_review: false, structurally_unprovable: false },
    });
    assert.deepEqual(data.edgeCaseFlags, [], 'an empty array is a real answer and differs from null');
    assert.equal(data.secondOpinionJson.ran, true);
    assert.equal(data.promptHash, 'a1b2c3d4e5f60718', 'which prompt actually produced this');
    assert.equal(data.promptTokens, 4210);
});

// ── The score row records which resume text it was computed from ────────────
// POST /ats/score reuses the latest score when the rubric and this hash are
// unchanged (services/screening/scoreReuse.js), so the hash has to be written
// from the same text the scorer read.
test('the score row carries the sha256 of the resume text it scored', async () => {
    const stored = [];
    const deps = scoringDeps({ onScore: (data) => stored.push(data), result: scoredResult() });
    const runner = createScreeningRunner(deps);
    await runner.scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });

    const { resumeHashOf } = require('./scoreReuse');
    const app = await deps.applicationRepo.findById('app-1');
    assert.equal(stored.at(-1).resumeHash, resumeHashOf(app.resumeText));
});

// ── Hidden-text findings recorded at upload time reach scoring ──────────────
//
// styledRuns never reach this function (they are never persisted — see
// integrityGate.js's header), so the ONLY way a stored application's hidden-
// text finding can influence scoring is if the upload controller already
// recorded it on Application.ingestionIntegrityJson, and scoreApplication
// reads it back and hands it to scanIntegrity as `precomputedHiddenTextFindings`.

test('scoreApplication passes the application\'s recorded hidden-text findings into scanIntegrity', async () => {
    const recordedFindings = [{ type: 'hidden_text_color', severity: 'high', message: 'recorded at upload time' }];
    let scanIntegrityArgs = null;
    const deps = scoringDeps({ onScore: () => {}, result: scoredResult() });
    deps.applicationRepo = {
        findById: async () => ({
            id: 'app-1',
            jobId: 'job-1',
            resumeText: 'Jane Doe · jane@example.com\nEXPERIENCE\nFrontend engineer.',
            parsedResumeJson: { name: 'Jane Doe', work_experience: [], skills: [] },
            ingestionIntegrityJson: { hiddenTextFindings: recordedFindings },
            user: { name: 'Jane Doe' },
            scores: [],
        }),
    };
    deps.scanIntegrity = (args) => {
        scanIntegrityArgs = args;
        return { findings: recordedFindings, needsReview: true };
    };

    const runner = createScreeningRunner(deps);
    await runner.scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });

    assert.ok(scanIntegrityArgs, 'scanIntegrity must be called');
    assert.deepEqual(scanIntegrityArgs.precomputedHiddenTextFindings, recordedFindings);
});

test('scoreApplication passes undefined precomputed findings when the application recorded none', async () => {
    let scanIntegrityArgs = null;
    const deps = scoringDeps({ onScore: () => {}, result: scoredResult() });
    deps.scanIntegrity = (args) => {
        scanIntegrityArgs = args;
        return { findings: [], needsReview: false };
    };

    const runner = createScreeningRunner(deps);
    await runner.scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });

    assert.ok(scanIntegrityArgs, 'scanIntegrity must be called');
    assert.equal(scanIntegrityArgs.precomputedHiddenTextFindings, undefined);
});

test('an unmeasurable must-have credit stores null, never zero', async () => {
    // null < 0.60 is true in JavaScript. The ladder guards with Number.isFinite
    // precisely so it does not auto-reject the candidates it could not measure, and
    // a column that coerced null to 0 would make the stored row contradict that.
    const stored = [];
    const deps = scoringDeps({
        onScore: (data) => stored.push({ data }),
        result: scoredResult({
            score_metrics: { per_rule: [], cap_reason: 'coverage_below_minimum', must_have_credit: null },
        }),
    });

    const runner = createScreeningRunner(deps);
    await runner.scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });

    assert.equal(stored.at(-1).data.mustHaveCredit, null);
});

test('how a claim was established survives onto each evidence row', async () => {
    const stored = [];
    const deps = scoringDeps({
        onScore: (data, evidence) => stored.push({ data, evidence }),
        result: scoredResult(),
    });

    const runner = createScreeningRunner(deps);
    await runner.scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });

    const rows = stored.at(-1).evidence;
    const failed = rows.find((r) => r.ruleId === 'R1');
    const computed = rows.find((r) => r.ruleId === 'R2');

    // What the ladder branches on. Without it a stored rejection cannot be
    // re-checked against the rule that permitted it.
    assert.equal(failed.verificationLevel, 'exact');
    assert.equal(failed.evaluator, 'model');
    assert.ok(Array.isArray(failed.reviewReasons));

    // quoteVerified is null for BOTH "not checked" and "nothing to check". Only
    // evaluator separates them after the fact.
    assert.equal(computed.quoteVerified, null);
    assert.equal(computed.evaluator, 'deterministic');
    assert.equal(computed.verificationLevel, 'computed');
});

// ── Persisting the enrichment ─────────────────────────────────────────────────
//
// scoreApplication runs structureResume (a real model call) and enrichTimeline
// (real date math). The result must be written back to application.parsedResumeJson:
// the candidate detail page and the applicants table read that column directly, so
// without the write they show an empty work history, and every re-score pays for
// the same structuring call again.

test('enrichment that actually changes the facts is persisted onto the application', async () => {
    const updates = [];
    const deps = scoringDeps({ onScore: () => {}, result: scoredResult() });
    deps.applicationRepo.update = async (id, data) => { updates.push({ id, data }); };
    // Simulates the LLM fallback filling in what the deterministic parser missed.
    deps.structureResume = async ({ deterministic }) => ({
        ...deterministic,
        work_experience: [{ company: 'Ciena', role: 'Architect', start_date: '2020-03', end_date: 'present' }],
    });
    deps.enrichTimeline = (facts) => ({ ...facts, total_experience_years: 6.5 });

    const runner = createScreeningRunner(deps);
    await runner.scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });

    assert.equal(updates.length, 1, 'the enriched facts must reach the application row exactly once');
    assert.equal(updates[0].id, 'app-1');
    assert.equal(updates[0].data.parsedResumeJson.work_experience[0].company, 'Ciena');
    assert.equal(updates[0].data.parsedResumeJson.total_experience_years, 6.5);
});

test('the structuring fallback is handed the Candidate row name to mask, not only the parsed one', async () => {
    let seen = null;
    const deps = scoringDeps({ onScore: () => {}, result: scoredResult() });
    deps.structureResume = async (args) => { seen = args; return args.deterministic; };

    const runner = createScreeningRunner(deps);
    await runner.scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });

    assert.equal(seen.knownName, 'Jane Doe');
});

test('nothing is written when the enrichment changes nothing — the common case costs no extra write', async () => {
    const updates = [];
    const deps = scoringDeps({ onScore: () => {}, result: scoredResult() });
    deps.applicationRepo.update = async (id, data) => { updates.push({ id, data }); };
    // No structureResume, identity enrichTimeline — facts end up byte-identical to
    // what was already stored, as for any resume that never needs the fallback.

    const runner = createScreeningRunner(deps);
    await runner.scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });

    assert.equal(updates.length, 0);
});

test('a failed persistence write never costs the candidate their score', async () => {
    const stored = [];
    const deps = scoringDeps({ onScore: (data) => stored.push(data), result: scoredResult() });
    deps.applicationRepo.update = async () => { throw new Error('db unavailable'); };
    deps.structureResume = async ({ deterministic }) => ({ ...deterministic, work_experience: [{ company: 'Ciena' }] });

    const runner = createScreeningRunner(deps);
    const score = await runner.scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });

    // Scoring completed and was stored despite the write above throwing.
    assert.equal(stored.length, 1);
    assert.ok(score);
});

// ── Run-to-run drift ───────────────────────────────────────────────────────────
//
// The same resume and the same frozen rubric at
// temperature 0 can come back with a different classification and a score that moves
// by double digits between consecutive runs. The drift must be visible, not silently
// overwritten. These tests check that without a live model call.

test('a classification change from the previous run forces review and is named in reviewNeeded', async () => {
    const stored = [];
    const deps = scoringDeps({
        onScore: (data) => stored.push(data),
        result: scoredResult({ classification: 'P0', overall_score: 80, recruiter_summary: { verdictLabel: 'Strong match', reviewNeeded: [] } }),
        previousScores: [{ classification: 'Baseline', overallScore: 60, rubricVersionId: 'rub-1', createdAt: new Date('2026-08-01') }],
    });

    const runner = createScreeningRunner(deps);
    await runner.scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });

    const data = stored.at(-1);
    assert.equal(data.needsHumanReview, true);
    const note = data.summaryJson.reviewNeeded.find((n) => /differs from the previous run/.test(n));
    // The band is read in the words a recruiter reads; the stored enum is a code.
    assert.ok(note && /Partial match.*Strong match/.test(note), note);
    assert.ok(!/\b(?:Baseline|P0|Reject)\b/.test(note), `an enum reached the recruiter: ${note}`);
});

test('the drift note names a move into a low match as "Low match" and never prints Reject', async () => {
    const stored = [];
    const deps = scoringDeps({
        onScore: (data) => stored.push(data),
        result: scoredResult({ classification: 'Reject', overall_score: 30, p0_score: 3, recruiter_summary: { verdictLabel: 'Low match', reviewNeeded: [] } }),
        previousScores: [{ classification: 'P0', overallScore: 80, p0Score: 82, rubricVersionId: 'rub-1', createdAt: new Date('2026-08-01') }],
    });
    await createScreeningRunner(deps).scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });
    const note = stored.at(-1).summaryJson.reviewNeeded.find((n) => /differs from the previous run/.test(n));
    assert.ok(/Strong match.*Low match/.test(note), note);
    assert.ok(!/Reject|P0|Baseline/.test(note), note);
    // The numbers are the headline the ring shows (p0Score), not the banded overall.
    assert.ok(/82.*3\b/.test(note) && !/80/.test(note) && !/\b30\b/.test(note), note);
});

test('a same-band move is worded on the headline scores when both runs have one', async () => {
    const stored = [];
    const deps = scoringDeps({
        onScore: (data) => stored.push(data),
        result: scoredResult({ classification: 'Baseline', overall_score: 45, p0_score: 60, recruiter_summary: { verdictLabel: 'Partial match', reviewNeeded: [] } }),
        previousScores: [{ classification: 'Baseline', overallScore: 57, p0Score: 68, rubricVersionId: 'rub-1', createdAt: new Date('2026-08-01') }],
    });
    await createScreeningRunner(deps).scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });
    const note = stored.at(-1).summaryJson.reviewNeeded.find((n) => /moved/.test(n));
    assert.ok(/moved -8 points/.test(note) && /68 → 60/.test(note), note);
});

test('a score move of 5+ points with the SAME classification still forces review', async () => {
    const stored = [];
    const deps = scoringDeps({
        onScore: (data) => stored.push(data),
        result: scoredResult({ classification: 'Baseline', overall_score: 37, recruiter_summary: { verdictLabel: 'Meets the bar', reviewNeeded: [] } }),
        previousScores: [{ classification: 'Baseline', overallScore: 32, rubricVersionId: 'rub-1', createdAt: new Date('2026-08-01') }],
    });

    const runner = createScreeningRunner(deps);
    await runner.scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });

    const data = stored.at(-1);
    assert.equal(data.needsHumanReview, true);
    assert.ok(data.summaryJson.reviewNeeded.some((n) => /moved \+5 points/.test(n)));
});

test('a move under the 5-point floor is NOT reported as drift — real noise, not an alarm on every rerun', async () => {
    const stored = [];
    const deps = scoringDeps({
        onScore: (data) => stored.push(data),
        result: scoredResult({ classification: 'Baseline', overall_score: 62, recruiter_summary: { verdictLabel: 'Meets the bar', reviewNeeded: [] } }),
        previousScores: [{ classification: 'Baseline', overallScore: 60, rubricVersionId: 'rub-1', createdAt: new Date('2026-08-01') }],
    });

    const runner = createScreeningRunner(deps);
    await runner.scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });

    const data = stored.at(-1);
    assert.equal(data.summaryJson.reviewNeeded.some((n) => /previous run/.test(n)), false);
});

test('a previous score on a DIFFERENT rubric version is not drift — the rubric changed, not the engine', async () => {
    // After a rubric is re-frozen, most scores change because the rubric did.
    // Flagging those as "re-scoring is not fully deterministic" would be false:
    // drift is only drift when the inputs were the same.
    const stored = [];
    const deps = scoringDeps({
        onScore: (data) => stored.push(data),
        result: scoredResult({ classification: 'P0', overall_score: 80, recruiter_summary: { verdictLabel: 'Strong match', reviewNeeded: [] } }),
        previousScores: [{ classification: 'Baseline', overallScore: 60, rubricVersionId: 'rub-0', createdAt: new Date('2026-08-01') }],
    });

    const runner = createScreeningRunner(deps);
    await runner.scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });

    const data = stored.at(-1);
    assert.equal(data.needsHumanReview, false);
    assert.equal(data.summaryJson.reviewNeeded.some((n) => /previous run/.test(n)), false);
});

test('a previous score from a DIFFERENT model is not drift either', async () => {
    const stored = [];
    const deps = scoringDeps({
        onScore: (data) => stored.push(data),
        result: scoredResult({ classification: 'P0', overall_score: 80, model_info: { model: 'deepseek-v4-flash' }, recruiter_summary: { verdictLabel: 'Strong match', reviewNeeded: [] } }),
        previousScores: [{ classification: 'Baseline', overallScore: 60, rubricVersionId: 'rub-1', modelInfo: { model: 'deepseek-v4-pro' }, createdAt: new Date('2026-08-01') }],
    });

    const runner = createScreeningRunner(deps);
    await runner.scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });

    const data = stored.at(-1);
    assert.equal(data.needsHumanReview, false);
});

test('the first score for an application has nothing to drift from', async () => {
    const stored = [];
    const deps = scoringDeps({
        onScore: (data) => stored.push(data),
        result: scoredResult({ classification: 'Baseline', overall_score: 60, recruiter_summary: { verdictLabel: 'Meets the bar', reviewNeeded: [] } }),
        previousScores: [], // nothing stored yet — findById's LATEST_SCORE include is empty
    });

    const runner = createScreeningRunner(deps);
    await runner.scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });

    const data = stored.at(-1);
    assert.equal(data.summaryJson.reviewNeeded.some((n) => /previous run/.test(n)), false);
});

// ── Run drift on the new scale: the bar is not a verdict ───────────────────────

const NEW_SCALE_DSL = { rubric_dsl: { rules: [] }, scoring_config: { scale_version: 3, p0_threshold: 72 } };
const OLD_SCALE_DSL = { rubric_dsl: { rules: [] }, scoring_config: { p0_threshold: 72 } };

// The reason codes live only on the candidate_scored audit-log row, not on the score row.
const scoredReasonCodes = (deps) => {
    const entry = deps._logged.filter((l) => l.action === 'candidate_scored').at(-1);
    assert.ok(entry, 'candidate_scored was logged');
    return entry.detailJson.reviewReasons.map((r) => r.code);
};

test('new scale: 71 Baseline -> 72 P0 around the bar is not drift and adds no RUN_DRIFT reason', async () => {
    const stored = [];
    const deps = scoringDeps({
        onScore: (data) => stored.push(data),
        rubricDsl: NEW_SCALE_DSL,
        result: scoredResult({ classification: 'P0', overall_score: 72, p0_score: 72, recruiter_summary: { reviewNeeded: [] } }),
        previousScores: [{ classification: 'Baseline', overallScore: 71, p0Score: 71, rubricVersionId: 'rub-1', createdAt: new Date('2026-08-01') }],
    });
    await createScreeningRunner(deps).scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });
    const data = stored.at(-1);
    assert.equal(data.needsHumanReview, false);
    assert.equal(data.summaryJson.reviewNeeded.some((n) => /previous run/.test(n)), false);
    assert.equal(scoredReasonCodes(deps).includes(REVIEW_REASON.RUN_DRIFT), false);
});

test('new scale: a 6-point move still flags, with the score sentence and no band words', async () => {
    const stored = [];
    const deps = scoringDeps({
        onScore: (data) => stored.push(data),
        rubricDsl: NEW_SCALE_DSL,
        result: scoredResult({ classification: 'P0', overall_score: 77, p0_score: 77, recruiter_summary: { reviewNeeded: [] } }),
        previousScores: [{ classification: 'Baseline', overallScore: 71, p0Score: 71, rubricVersionId: 'rub-1', createdAt: new Date('2026-08-01') }],
    });
    await createScreeningRunner(deps).scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });
    const data = stored.at(-1);
    assert.equal(data.needsHumanReview, true);
    const note = data.summaryJson.reviewNeeded.find((n) => /previous run/.test(n));
    assert.ok(/moved \+6 points/.test(note) && /71 → 77/.test(note), note);
    assert.ok(!/differs from the previous run|match/i.test(note), note);
    assert.ok(!/band/i.test(note), note);
    assert.ok(scoredReasonCodes(deps).includes(REVIEW_REASON.RUN_DRIFT));
});

test('old scale (scoring_config without the marker): a band crossing still forces review', async () => {
    const stored = [];
    const deps = scoringDeps({
        onScore: (data) => stored.push(data),
        rubricDsl: OLD_SCALE_DSL,
        result: scoredResult({ classification: 'P0', overall_score: 72, p0_score: 72, recruiter_summary: { reviewNeeded: [] } }),
        previousScores: [{ classification: 'Baseline', overallScore: 71, p0Score: 71, rubricVersionId: 'rub-1', createdAt: new Date('2026-08-01') }],
    });
    await createScreeningRunner(deps).scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });
    const data = stored.at(-1);
    assert.equal(data.needsHumanReview, true);
    assert.ok(data.summaryJson.reviewNeeded.some((n) => /differs from the previous run/.test(n)));
});

// ── Rule rows carry the red-flag penalty ───────────────────────────────────────

test('ruleRowsFromConfig gives a red-flag rule its penalty and every other type null', () => {
    const { ruleRowsFromConfig } = require('./screeningRunner');
    const rows = ruleRowsFromConfig({
        rubric_dsl: {
            rules: [
                { rule_id: 'P1', type: 'p0', description: 'x', weight: 60.4, hard_filter: false, score_penalty: 99 },
                { rule_id: 'RF1', type: 'red_flag', description: 'y', weight: null, hard_filter: false, score_penalty: 12.4 },
                { rule_id: 'RF2', type: 'red_flag', description: 'z', weight: null, hard_filter: false },
            ],
        },
    });
    assert.equal(rows[0].scorePenalty, null, 'a p0 rule never carries a penalty, whatever the DSL says');
    assert.equal(rows[0].weight, 60);
    assert.equal(rows[1].scorePenalty, 12);
    assert.equal(rows[2].scorePenalty, null, 'no penalty compiled means none on the row');
});


// ── A degraded consensus at the freeze gate ──────────────────────────────────
//
// Quorum is max(1, ceil(survivors × minShare)) — at one surviving lens that is 1,
// so a rule ONE read proposed becomes the rubric's position on the role. The person
// authorising it to judge people must be told, because otherwise the rubric looks
// exactly like a 3-of-3 one.

const consensusRow = (report, over = {}) => ({
    id: 'rub-c', jobId: 'job-1', version: 2, status: 'draft',
    jdHash: 'hash-1',
    jdAnalysisJson: { role_context: { seniority_level: 'senior' } },
    warnings: [], proxyWarnings: [],
    consensusJson: report,
    compilesUsed: report ? report.compiles : null,
    agreementScore: report ? report.agreementScore : null,
    rubricDsl: {
        rubric_dsl: {
            version: 'rubric-dsl-v2',
            rules: [
                { rule_id: 'R1', type: 'baseline', description: 'Owned a payments service', weight: null, hard_filter: true },
                { rule_id: 'P1', type: 'p0', description: 'Shipped to production', weight: 100, hard_filter: false },
            ],
        },
    },
    rules: [
        { id: 'r1', ruleId: 'R1', type: 'baseline', description: 'Owned a payments service', weight: null, hardFilter: true, status: 'active' },
        { id: 'p1', ruleId: 'P1', type: 'p0', description: 'Shipped to production', weight: 100, hardFilter: false, status: 'active' },
    ],
    ...over,
});

// Writes land on the row the way they land in Postgres, so a read after the
// freeze sees what the freeze wrote.
const consensusRunner = (row) => {
    const logged = [];
    const screeningRepo = {
        latestRubric: async () => row,
        rubricById: async () => row,
        updateRubric: async (_id, data) => { Object.assign(row, data); },
        updateRule: async () => {},
        supersedePreviousRubrics: async () => {},
        log: async (entry) => { logged.push(entry); return { id: `log-${logged.length}` }; },
    };
    const runner = createScreeningRunner({
        screeningRepo,
        jobRepo: { findById: async () => ({ id: 'job-1', description: 'Own a payments service. Ship to production.' }) },
        applicationRepo: {},
    });
    return { runner, row, logged };
};

const oneLensSurvived = {
    compiles: 1,
    compilesRequested: 3,
    degraded: true,
    lenses: ['literalist'],
    consensus: false,
    quorum: 1,
    kept: 2,
    dropped: 1,
    agreementScore: 100,
    ruleCountsPerCompile: [2],
    hardFilterCountsPerCompile: [1],
    droppedClaims: [
        { agreement: 1, type: 'baseline', claim: 'Kubernetes cluster administration' },
    ],
};

test('a degraded consensus refuses the freeze until it is acknowledged, and says how thin the agreement was', async () => {
    const { runner } = consensusRunner(consensusRow(oneLensSurvived));

    await assert.rejects(
        () => runner.freezeRubric({ jobId: 'job-1', actorId: 'mgr-1' }),
        (err) => {
            assert.equal(err.code, 'CONSENSUS_DEGRADED');
            // The two numbers that decide whether quorum meant anything, and the
            // stance that supplied the surviving read.
            assert.match(err.message, /1 of 3/);
            assert.match(err.message, /literalist/);
            assert.equal(err.details.compiles, 1);
            assert.equal(err.details.compilesRequested, 3);
            assert.deepEqual(err.details.lenses, ['literalist']);
            return true;
        }
    );
});

test('the acknowledged freeze goes through, and what was acknowledged is logged against the actor', async () => {
    const { runner, row, logged } = consensusRunner(consensusRow(oneLensSurvived));

    await runner.freezeRubric({ jobId: 'job-1', actorId: 'mgr-1', acknowledgedDegradedConsensus: true });

    assert.equal(row.status, 'frozen');
    const entry = logged.find((l) => l.action === 'rubric_frozen');
    assert.ok(entry, 'the freeze was logged');
    // The flag alone does not say what the person accepted, and a recompile
    // replaces the row's own consensusJson — so the counts travel with the name.
    assert.equal(entry.detailJson.acknowledgedDegradedConsensus.by, 'mgr-1');
    assert.equal(entry.detailJson.acknowledgedDegradedConsensus.compiles, 1);
    assert.equal(entry.detailJson.acknowledgedDegradedConsensus.compilesRequested, 3);
    assert.deepEqual(entry.detailJson.acknowledgedDegradedConsensus.lenses, ['literalist']);
});

test('a one-read rubric is refused too, and is not told reads went missing', async () => {
    // SCREENING_RUBRIC_COMPILES=1 is a supported configuration, and consensusRubric
    // calls that degraded as well (usable.length < 2) — there was no second read to
    // agree with. Nothing failed, so the message must not offer "rebuild to get the
    // missing reads back" as the remedy; rebuilding would produce one read again.
    const { runner } = consensusRunner(consensusRow({
        compiles: 1, compilesRequested: 1, degraded: true, lenses: ['literalist'],
        consensus: false, quorum: 1, kept: 2, dropped: 0, agreementScore: 100, droppedClaims: [],
    }));

    await assert.rejects(
        () => runner.freezeRubric({ jobId: 'job-1', actorId: 'mgr-1' }),
        (err) => {
            assert.equal(err.code, 'CONSENSUS_DEGRADED');
            assert.match(err.message, /a single independent read/);
            assert.doesNotMatch(err.message, /missing reads/);
            assert.doesNotMatch(err.message, /1 of 1/, 'a count nobody lost is not a tally worth printing');
            return true;
        }
    );
});

test('a rubric every requested lens compiled is never asked to acknowledge anything', async () => {
    const { runner, row, logged } = consensusRunner(consensusRow({
        ...oneLensSurvived,
        compiles: 3,
        degraded: false,
        lenses: ['literalist', 'equivalence', 'risk'],
        consensus: true,
        quorum: 2,
    }));

    await runner.freezeRubric({ jobId: 'job-1', actorId: 'mgr-1' });

    assert.equal(row.status, 'frozen');
    const entry = logged.find((l) => l.action === 'rubric_frozen');
    // Null, not false: an ordinary freeze must not carry a field that reads as a
    // degraded one, the same way hardFilterCapOverride does not.
    assert.equal(entry.detailJson.acknowledgedDegradedConsensus, null);
});

test('a rubric compiled before the report was persisted still freezes — an absent report is not a degraded one', async () => {
    const { runner, row } = consensusRunner(consensusRow(null));
    await runner.freezeRubric({ jobId: 'job-1', actorId: 'mgr-1' });
    assert.equal(row.status, 'frozen');
});

test('getRubric hands the client one flat consensus object, and leaves consensusJson for the audit view', async () => {
    const { runner, row } = consensusRunner(consensusRow(oneLensSurvived));

    const read = await runner.getRubric('job-1');

    assert.deepEqual(read.consensus, {
        degraded: true,
        compiles: 1,
        compilesRequested: 3,
        lenses: ['literalist'],
        agreementScore: 100,
        droppedClaims: [{ agreement: 1, type: 'baseline', claim: 'Kubernetes cluster administration' }],
    });
    // Beside the existing acknowledgement flag, not instead of it.
    assert.equal(read.requiresAcknowledgment, false);
    assert.deepEqual(read.consensusJson, row.consensusJson, 'the raw report is still there');
});

test('a rubric with no consensus report reads as null, never as an undegraded one', async () => {
    const { runner } = consensusRunner(consensusRow(null));
    const read = await runner.getRubric('job-1');
    assert.equal(read.consensus, null, 'an unknown reconciliation must not read as a clean one');
});

test('freeze scans the rule rows as they stand, not the list stored at compile', async () => {
    // rubricGovernance.test.js already covers the proxy introduced THROUGH
    // updateRubric — that path rescans and stores the finding, so freeze then reads
    // a stored list that is already right. This is the other case, and the one the
    // freeze-time rescan exists for: rows whose wording no scan has ever seen (a
    // draft edited before edits were rescanned). The stored list says clean; the
    // rows say "under 30 years old" and mandatory.
    const row = consensusRow(null, {
        proxyWarnings: [],
        rules: [
            { id: 'r1', ruleId: 'R1', type: 'baseline', description: 'Must be under 30 years old', weight: null, hardFilter: true, status: 'active' },
            { id: 'p1', ruleId: 'P1', type: 'p0', description: 'Shipped to production', weight: 100, hardFilter: false, status: 'active' },
        ],
    });
    const { runner, logged } = consensusRunner(row);

    await assert.rejects(
        () => runner.freezeRubric({ jobId: 'job-1', actorId: 'mgr-1', acknowledgedProxies: true }),
        (err) => {
            assert.equal(err.code, 'PROXY_BLOCKED');
            assert.deepEqual(err.details.ruleIds, ['R1']);
            return true;
        }
    );
    assert.equal(row.status, 'draft', 'the rubric was not frozen');
    assert.ok(logged.some((l) => l.action === 'rubric_freeze_blocked'));
});

// ── Reuse an unchanged rubric, and never throw a compile away ───────────────
// A full compile is three model builds, so a click that changed nothing must not
// pay for one. A compile reuses the latest rubric when the JD, the gap answers,
// the recruiter's priorities and the job's experience facts are all unchanged;
// only an explicit Rebuild (force) compiles again.
const crypto = require('node:crypto');
const compileDeps = () => {
    const deps = makeDeps();
    let calls = 0;
    deps.compileRubricForJob = async () => {
        calls += 1;
        return {
            jdAnalysis: {},
            config: compileRubric({
                scoring_calibration: { top: 'owned it', mid: 'contributed', weak: 'nothing' },
                scoring_rubric: { p0_weights: [{ signal: 'work_experience shows delivery', weight: 100, resume_field: 'work_experience' }] },
            }),
            warnings: [],
        };
    };
    // The latest rubric is whatever this runner last wrote.
    deps.screeningRepo.latestRubric = async () => deps._created.at(-1) || null;
    deps._calls = () => calls;
    return deps;
};
const GAP = [{ question: 'Is fintech required?', answer: 'No' }];

test('an unchanged compile request reuses the latest rubric with no model call', async () => {
    const deps = compileDeps();
    const runner = createScreeningRunner(deps);
    const first = await runner.compileForJob({ jobId: 'job-1', actorId: 'u', gapAnswers: GAP, recruiterEdits: 'ownership first' });
    assert.equal(first.reused, false);
    assert.ok(first.rubric.compileInputHash, 'the inputs a compile was built from are recorded on the row');

    const again = await runner.compileForJob({ jobId: 'job-1', actorId: 'u', gapAnswers: [...GAP], recruiterEdits: ' ownership first ' });
    assert.equal(again.reused, true);
    assert.equal(again.rubric.id, first.rubric.id);
    assert.equal(deps._calls(), 1);
});

test('a changed gap answer, changed priorities or an explicit Rebuild compiles again', async () => {
    const deps = compileDeps();
    const runner = createScreeningRunner(deps);
    await runner.compileForJob({ jobId: 'job-1', actorId: 'u', gapAnswers: GAP, recruiterEdits: 'ownership first' });

    let r = await runner.compileForJob({ jobId: 'job-1', actorId: 'u', gapAnswers: [{ question: 'Is fintech required?', answer: 'Yes' }], recruiterEdits: 'ownership first' });
    assert.equal(r.reused, false);
    r = await runner.compileForJob({ jobId: 'job-1', actorId: 'u', gapAnswers: [{ question: 'Is fintech required?', answer: 'Yes' }], recruiterEdits: 'delivery first' });
    assert.equal(r.reused, false);
    r = await runner.compileForJob({ jobId: 'job-1', actorId: 'u', gapAnswers: [{ question: 'Is fintech required?', answer: 'Yes' }], recruiterEdits: 'delivery first', force: true });
    assert.equal(r.reused, false);
    assert.equal(deps._calls(), 4);
    assert.deepEqual(deps._created.map((row) => row.version), [1, 2, 3, 4]);
});

test('a rubric written before compile inputs were recorded is not reused', async () => {
    const deps = compileDeps();
    const legacy = { id: 'legacy', version: 3, jdHash: crypto.createHash('sha256').update('jd').digest('hex'), compileInputHash: null, rules: [] };
    deps.screeningRepo.latestRubric = async () => deps._created.at(-1) || legacy;
    const r = await createScreeningRunner(deps).compileForJob({ jobId: 'job-1', actorId: 'u' });
    assert.equal(r.reused, false);
    assert.equal(r.rubric.version, 4);
});

test('two compiles that read the same version do not throw the loser away: it takes the next version', async () => {
    const deps = compileDeps();
    const stored = [{ id: 'v3', version: 3 }];
    let reads = 0;
    deps.screeningRepo.latestRubric = async () => {
        reads += 1;
        const seen = stored.at(-1);
        // A concurrent compile lands v4 right after this one read v3.
        if (reads === 1) stored.push({ id: 'v4', version: 4 });
        return seen;
    };
    deps.screeningRepo.createRubric = async (data, rules) => {
        if (stored.some((s) => s.version === data.version)) {
            throw Object.assign(new Error('Unique constraint failed on the fields: (`jobId`,`version`)'), { code: 'P2002', meta: { target: ['jobId', 'version'] } });
        }
        const row = { id: `v${data.version}`, ...data, rules };
        stored.push(row);
        return row;
    };
    const runner = createScreeningRunner(deps);
    const r = await runner.compileForJob({ jobId: 'job-1', actorId: 'u', force: true });
    assert.equal(r.rubric.version, 5);
    assert.equal(deps._calls(), 1, 'the paid compile is saved, not repeated');
});

// ── A compile's usage rows can be grouped and counted ───────────────────────
// The version row does not exist until the JD_ANALYSIS and RUBRIC_BUILD calls
// finish, so their usage rows start with rubricVersionId NULL. Every call of one
// compile carries a correlation id, and once the version row exists the rows are
// back-filled with its id, so the usage page can count compiles.
test('every call of a compile carries one correlation id, back-filled with the new version id', async () => {
    const deps = compileDeps();
    const seenMeta = [];
    const inner = deps.compileRubricForJob;
    deps.compileRubricForJob = async (args) => { seenMeta.push(args.meta); return inner(args); };
    const attributed = [];
    deps.screeningRepo.attributeUsageToRubric = async (correlationId, rubricVersionId) => { attributed.push([correlationId, rubricVersionId]); };

    const r = await createScreeningRunner(deps).compileForJob({ jobId: 'job-1', actorId: 'u' });
    const [meta] = seenMeta;
    assert.match(meta.correlationId, /^[0-9a-f-]{36}$/);
    assert.equal(meta.jobId, 'job-1');
    assert.deepEqual(attributed, [[meta.correlationId, r.rubric.id]]);
    const logged = deps._logged.find((l) => l.action === 'rubric_compiled');
    assert.equal(logged.detailJson.correlationId, meta.correlationId, 'the decision log names the same id');
});

test('two compiles get different correlation ids, and a reused rubric makes no calls to attribute', async () => {
    const deps = compileDeps();
    const seen = [];
    const inner = deps.compileRubricForJob;
    deps.compileRubricForJob = async (args) => { seen.push(args.meta.correlationId); return inner(args); };
    const attributed = [];
    deps.screeningRepo.attributeUsageToRubric = async (...a) => { attributed.push(a); };
    const runner = createScreeningRunner(deps);
    await runner.compileForJob({ jobId: 'job-1', actorId: 'u' });
    await runner.compileForJob({ jobId: 'job-1', actorId: 'u', force: true });
    await runner.compileForJob({ jobId: 'job-1', actorId: 'u' }); // reused
    assert.equal(seen.length, 2);
    assert.notEqual(seen[0], seen[1]);
    assert.equal(attributed.length, 2);
});

test('a failed back-fill never fails the compile that already succeeded', async () => {
    const deps = compileDeps();
    deps.screeningRepo.attributeUsageToRubric = async () => { throw new Error('db down'); };
    const r = await createScreeningRunner(deps).compileForJob({ jobId: 'job-1', actorId: 'u' });
    assert.equal(r.reused, false);
    assert.ok(r.rubric.id);
});

test('a synthesis carries its own correlation id and back-fills it too', async () => {
    const deps = makeDeps();
    const attributed = [];
    deps.screeningRepo.attributeUsageToRubric = async (...a) => { attributed.push(a); };
    await createScreeningRunner(deps).synthesizeForJob({ jobId: 'job-1', actorId: 'u' });
    assert.match(deps._synthArgs.meta.correlationId, /^[0-9a-f-]{36}$/);
    assert.deepEqual(attributed, [[deps._synthArgs.meta.correlationId, 'new']]);
});

// The review queue's row headline is the raw P0 score, its band and the rubric
// threshold — the same three fields the applicants table reads — not only the
// banded overallScore.
test('reviewQueue rows carry the raw P0 score, band and threshold for the headline', async () => {
    const deps = makeDeps({
        screeningRepo: {
            reviewQueue: async () => ([{
                id: 'score-9', applicationId: 'app-9', classification: 'Baseline', overallScore: 61, p0Score: 68,
                confidence: 'low', createdAt: new Date('2026-09-20T00:00:00Z'),
                summaryJson: { reviewNeeded: ['Check the dates'], scoreExplanation: { higher: ['a quote'] }, contributions: ['a quote'] },
                scoreMetricsJson: { thresholds: { p0_threshold: 75 } },
                application: { jobId: 'job-1', job: { id: 'job-1', title: 'Role' }, user: { name: 'A', email: 'a@example.com' } },
            }]),
        },
    });
    const { data } = await createScreeningRunner(deps).reviewQueue({ jobId: 'job-1' });
    assert.equal(data[0].p0Score, 68);
    assert.equal(data[0].band, 'Baseline');
    assert.equal(data[0].p0Threshold, 75);
    // The banded number stays on the row (other readers), it is just not the headline.
    assert.equal(data[0].overallScore, 61);
    assert.deepEqual(data[0].recruiterSummary, { reviewNeeded: ['Check the dates'] }, 'the reasons, not the full explanation');
    assert.deepEqual(data[0].reviewReasons, ['Check the dates']);
});

// ── JD coverage at the freeze gate ────────────────────────────────────────────
//
// A rubric can compile with no rule that mentions a required skill, or with the only
// rule for it disabled. Freeze names what the job requires and no rule checks, and a
// named person can accept that.

const coverageRunner = ({ job, row }) => {
    const logged = [];
    const screeningRepo = {
        latestRubric: async () => row,
        rubricById: async () => row,
        updateRubric: async (_id, data) => { Object.assign(row, data); },
        updateRule: async () => {},
        supersedePreviousRubrics: async () => {},
        log: async (entry) => { logged.push(entry); return { id: `log-${logged.length}` }; },
    };
    const runner = createScreeningRunner({ screeningRepo, jobRepo: { findById: async () => job }, applicationRepo: {} });
    return { runner, row, logged };
};
const pythonJob = { id: 'job-1', description: 'Own a payments service.', requiredSkills: '["Python","Kafka"]' };
const kafkaRow = (over = {}) => {
    const row = consensusRow(null, over);
    row.rubricDsl.rubric_dsl.rules[0].description = 'Shows production Kafka event pipelines';
    row.rules[0].description = 'Shows production Kafka event pipelines';
    return row;
};

test('freeze refuses a rubric whose rules do not check a required skill, and names it', async () => {
    const { runner, row, logged } = coverageRunner({ job: pythonJob, row: kafkaRow() });
    await assert.rejects(
        () => runner.freezeRubric({ jobId: 'job-1', actorId: 'mgr-1' }),
        (err) => {
            assert.equal(err.code, 'JD_COVERAGE_GAPS');
            assert.equal(err.status ?? err.statusCode, 422);
            assert.match(err.message, /Python is required by the JD but no rule checks it\./);
            assert.doesNotMatch(err.message, /Kafka is required/);
            assert.deepEqual(err.details.gaps, ['Python is required by the JD but no rule checks it.']);
            return true;
        }
    );
    assert.equal(row.status, 'draft', 'the rubric was not frozen');
    assert.equal(logged.some((l) => l.action === 'rubric_frozen'), false);
});

test('a named person can accept the gap, and the freeze logs what they accepted', async () => {
    const { runner, row, logged } = coverageRunner({ job: pythonJob, row: kafkaRow() });
    await runner.freezeRubric({ jobId: 'job-1', actorId: 'mgr-1', acknowledgedCoverageGaps: true });
    assert.equal(row.status, 'frozen');
    const entry = logged.find((l) => l.action === 'rubric_frozen');
    assert.deepEqual(entry.detailJson.acknowledgedCoverageGaps, { by: 'mgr-1', gaps: ['Python is required by the JD but no rule checks it.'] });
});

test('a rubric whose rules check every required skill freezes without being asked anything', async () => {
    const row = kafkaRow();
    row.rules[1].description = 'Shows production Python services';
    row.rubricDsl.rubric_dsl.rules[1].description = 'Shows production Python services';
    const { runner, logged } = coverageRunner({ job: pythonJob, row });
    await runner.freezeRubric({ jobId: 'job-1', actorId: 'mgr-1' });
    assert.equal(row.status, 'frozen');
    assert.equal(logged.find((l) => l.action === 'rubric_frozen').detailJson.acknowledgedCoverageGaps, null);
});

test('rewording a rule in the draft closes the gap: freeze re-checks the rows, not the stored warnings', async () => {
    // The compile-time warnings still say Python is unchecked; the recruiter has since
    // reworded a rule (a row edit). Freeze reads the synced rows.
    const row = kafkaRow({ warnings: ['BLOCKING: JD coverage: Python is required by the JD but no rule checks it.'] });
    row.rules[1].description = 'Shows production Python services';
    const { runner } = coverageRunner({ job: pythonJob, row });
    await runner.freezeRubric({ jobId: 'job-1', actorId: 'mgr-1' });
    assert.equal(row.status, 'frozen');
});

test('a disabled rule does not cover the skill, so switching the only Python rule off reopens the gap', async () => {
    const row = kafkaRow();
    row.rules[1].description = 'Shows production Python services';
    row.rules[1].status = 'disabled';
    const { runner } = coverageRunner({ job: pythonJob, row });
    await assert.rejects(() => runner.freezeRubric({ jobId: 'job-1', actorId: 'mgr-1' }), (err) => err.code === 'JD_COVERAGE_GAPS');
});

test('a Required line no rule checks blocks the freeze too, in the recruiter\'s words', async () => {
    const job = { id: 'job-1', description: 'About\nWe build payments.\n\nRequired\n- Strong PostgreSQL schema design experience.\n', requiredSkills: '[]' };
    const { runner } = coverageRunner({ job, row: kafkaRow() });
    await assert.rejects(
        () => runner.freezeRubric({ jobId: 'job-1', actorId: 'mgr-1' }),
        (err) => {
            assert.equal(err.code, 'JD_COVERAGE_GAPS');
            assert.match(err.message, /The JD requires "Strong PostgreSQL schema design experience\." but no rule checks it\./);
            return true;
        }
    );
});

test('a job with no required skills and no Required section freezes as it always did', async () => {
    const { runner, row } = coverageRunner({ job: { id: 'job-1', description: 'Own a payments service.', requiredSkills: '[]' }, row: consensusRow(null) });
    await runner.freezeRubric({ jobId: 'job-1', actorId: 'mgr-1' });
    assert.equal(row.status, 'frozen');
});

test('compileForJob hands the job\'s required skills to the compile, and keeps them out of the reuse hash', async () => {
    const seen = [];
    const deps = makeDeps();
    deps.jobRepo = { findById: async () => ({ id: 'job-1', description: 'jd text', requiredSkills: '["Python"," Redis ",""]', minExperience: 7, maxExperience: 10 }) };
    deps.compileRubricForJob = async (args) => {
        seen.push(args);
        return { jdAnalysis: {}, config: compileRubric({ scoring_rubric: { baseline_checks: [], p0_weights: [{ signal: 'x', weight: 100, resume_field: 'work_experience' }], red_flag_checks: [] } }), warnings: [], consensus: null };
    };
    deps.screeningRepo.latestRubric = async () => null;
    deps.screeningRepo.createRubric = async (data, rules) => ({ id: 'new', version: 1, ...data, rules });
    const runner = createScreeningRunner(deps);
    const { rubric } = await runner.compileForJob({ jobId: 'job-1', actorId: 'mgr-1', force: true });
    assert.deepEqual(seen[0].jobFacts.requiredSkills, ['Python', 'Redis']);
    assert.equal(seen[0].jobFacts.minExperience, 7);

    // Same inputs but different skills: same hash, so a skill edit alone never triggers a paid recompile.
    deps.jobRepo = { findById: async () => ({ id: 'job-1', description: 'jd text', requiredSkills: '["Go"]', minExperience: 7, maxExperience: 10 }) };
    const again = await createScreeningRunner(deps).compileForJob({ jobId: 'job-1', actorId: 'mgr-1', force: true });
    assert.equal(again.rubric.compileInputHash, rubric.compileInputHash);
});
