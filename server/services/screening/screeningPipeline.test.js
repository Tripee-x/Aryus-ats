const test = require('node:test');
const assert = require('node:assert/strict');

const { normalizeScoredWeights } = require('./rubricCompiler');
const {
    compileRubricForJob,
    scoreCandidate,
    mustHaveCreditSubstantiatesMiss,
    MIN_MUST_HAVE_CREDIT_FOR_CLEAR_MISS,
    MIN_SHORTFALL_RATIO_FOR_CLEAR_MISS,
} = require('./screeningPipeline');

const RESUME = 'Jane Doe. Staff Engineer at Acme. Owned the payments service end to end for four years. '
    + 'Led the migration of the checkout platform to a service oriented architecture, improving '
    + 'reliability during peak holiday traffic. Mentored several engineers on distributed systems '
    + 'design and incident response. Partnered with product and design teams to scope roadmap '
    + 'priorities and drove adoption of automated testing. Comfortable working across the stack, '
    + 'from database schema design to frontend performance tuning.';

const JD_ANALYSIS = {
    role: 'Senior Backend Engineer',
    role_type: 'engineering',
    role_context: { seniority_level: 'senior' },
    one_liner: 'Backend engineer who has owned a service.',
    baseline_signals: ['3+ years backend'],
    p0_signals: ['Owned a service end to end'],
    red_flags: [],
    gap_questions: [],
    jd_quality_score: 8,
};

// Every fixture rule's jd_quote is a verbatim piece of this (knockouts.js
// disables a rule whose quote is not in the description; the match is case- and
// punctuation-insensitive, see evidenceGate.js foldForCompare). Written without
// "must have" / "nice to have" style markers, so markRequiredSignals and
// demoteOptionalSignals leave every fixture's weights as the test set them.
const JD_TEXT = 'Senior Backend Engineer. You have at least 3 years of backend experience '
    + 'and have owned a service end to end. You have run on-call for it and mentored '
    + 'engineers on distributed systems. Hands-on backend engineering is your core '
    + 'discipline, using a typed backend language in production. You hold a GPA above 8.5. '
    + 'You have written a Rust blog.';

const RUBRIC = {
    final_evaluation_prompt: 'Evaluate against the rubric. SCORING CALIBRATION: 80–100 owned a service; 50–79 contributed; <50 no ownership.',
    scoring_calibration: { top: 'owned a service end to end', mid: 'contributed to one', weak: 'no ownership evidence' },
    required_resume_fields: ['name', 'work_experience'],
    scoring_rubric: {
        // A compile promotes a prose years claim ("At least 3 years backend experience") to the min_years predicate it states, because
        // years are computed from role dates, never from the resume's own sentence. These tests are about scoring a model-judged
        // knockout, not about years, so the claim carries no number; its jd_quote still points at the same line of JD_TEXT.
        baseline_checks: [{ check: 'Has hands-on backend engineering experience', reject_if_missing: true, jd_quote: 'at least 3 years of backend experience' }],
        p0_weights: [{ signal: 'Owned a service end to end', weight: 100, jd_quote: 'owned a service end to end' }],
        red_flag_checks: [],
    },
    screening_summary: 'Backend ownership screen.',
};

// Returns a fake runCall that answers each call type from a script.
const scriptedRunCall = (script) => async ({ callType }) => {
    if (!(callType in script)) throw new Error(`unexpected call: ${callType}`);
    return { data: script[callType], model: 'fake-model', provider: 'fake', latencyMs: 1, usage: {} };
};

// A stored rubric can still carry a model-judged knockout, although a new
// compile takes knockouts from the job's fields (knockouts.js), and the scorer
// has to handle it. The scoring tests below are about scoring, not about
// where a knockout comes from, so they score against one: the compile's demotion
// undone in both copies, and the pools put back the way they were.
const withModelKnockouts = (compiled) => {
    const { config } = compiled;
    for (const rule of config.rubric_dsl.rules) {
        if (!rule.demoted_from_hard_filter) continue;
        rule.hard_filter = true;
        rule.weight = null;
        delete rule.demoted_from_hard_filter;
        const check = config.scoring_rubric.baseline_checks.find((c) => c.rule_id === rule.rule_id);
        if (check) check.reject_if_missing = true;
    }
    normalizeScoredWeights(config.rubric_dsl.rules, config.scoring_config);
    return compiled;
};
const compileScored = async (args) => withModelKnockouts(await compileRubricForJob(args));
// A frozen v2 rubric: a scoring_config with no scale marker. A fresh compile is v3; the tests that pin the earlier
// second-opinion rules (the 12-point margin, a three-way split goes to needs_review) run on this, because a frozen rubric keeps them.
const asFrozenV2 = (config) => {
    const frozen = JSON.parse(JSON.stringify(config));
    delete frozen.scoring_config.scale_version;
    return frozen;
};

test('compileRubricForJob returns an analysis and a compiled rubric with rule IDs', async () => {
    // A JD the fixture's quotes are really in. Against one they are not in, every
    // rule is disabled and the compile reports it.
    const out = await compileRubricForJob({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });

    assert.equal(out.jdAnalysis.role, 'Senior Backend Engineer');
    assert.ok(out.config.rubric_dsl.rules.length >= 2);
    assert.ok(out.config.rubric_dsl.rules[0].rule_id);
    // Nothing that stops a freeze. (This fixture's rules carry no PARTIAL-if
    // anchors, which is advisory.)
    assert.deepEqual(out.warnings.filter((w) => /^BLOCKING: /.test(w)), []);
});

test('compileRubricForJob surfaces rubric validation problems as warnings, not errors', async () => {
    const badRubric = JSON.parse(JSON.stringify(RUBRIC));
    // A defect consensus cannot silently repair: a field the parser never emits.
    // (Weight sums ARE repaired — consensus renormalises to 100 — so a bad weight
    // total would not work as a probe here.)
    badRubric.scoring_rubric.baseline_checks = [
        { check: 'GPA above 8.5', resume_field: 'gpa', reject_if_missing: true, jd_quote: 'a GPA above 8.5' },
    ];

    const out = await compileRubricForJob({
        jdText: JD_TEXT,
        compiles: 1,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: badRubric }),
    });

    assert.ok(out.warnings.some(w => /unknown resume_field "gpa"/.test(w)), out.warnings.join(' | '));
    assert.ok(out.config, 'a warning must not prevent returning a usable rubric');
});

test('compileRubricForJob reconciles several compiles into one rubric', async () => {
    let builds = 0;
    const out = await compileRubricForJob({
        jdText: JD_TEXT,
        compiles: 3,
        runCall: async ({ callType }) => {
            if (callType === 'JD_ANALYSIS') {
                return { data: JD_ANALYSIS, model: 'f', provider: 'f', latencyMs: 1 };
            }
            builds += 1;
            return { data: RUBRIC, model: 'f', provider: 'f', latencyMs: 1 };
        },
    });

    assert.equal(builds, 3, 'compilation is once per job and then frozen — pay for agreement here');
    assert.equal(out.consensus.compiles, 3);
    assert.equal(out.consensus.consensus, true);
    assert.ok(out.config.rubric_dsl.rules.length > 0);
});

test('a failed extra compile never costs the rubric', async () => {
    const out = await compileRubricForJob({
        jdText: JD_TEXT,
        compiles: 3,
        runCall: async ({ callType }) => {
            if (callType === 'JD_ANALYSIS') return { data: JD_ANALYSIS, model: 'f', provider: 'f', latencyMs: 1 };
            if (callType === 'RUBRIC_BUILD') {
                if (out_calls++ > 0) throw new Error('provider down');
                return { data: RUBRIC, model: 'f', provider: 'f', latencyMs: 1 };
            }
            throw new Error('unexpected');
        },
    });
    assert.ok(out.config.rubric_dsl.rules.length > 0, 'one good compile still yields a usable rubric');
});
let out_calls = 0;

test('a runCall that throws SYNCHRONOUSLY on the first build still lets the remaining builds run', async () => {
    // Array.from's mapper runs synchronously for every element before
    // Promise.allSettled sees a single promise. A naive `Array.from({...}, () =>
    // runCall(...))` would let a synchronous throw from build 1 abort
    // construction entirely, so builds 2 and 3 would never even be attempted.
    // The degradation contract (warn-and-skip on partial failure) must hold
    // regardless of whether a failure arrives as a rejected promise or a raw
    // synchronous throw.
    let builds = 0;
    const out = await compileRubricForJob({
        jdText: JD_TEXT,
        compiles: 3,
        runCall: ({ callType }) => {
            if (callType === 'JD_ANALYSIS') {
                return Promise.resolve({ data: JD_ANALYSIS, model: 'f', provider: 'f', latencyMs: 1 });
            }
            builds += 1;
            if (builds === 1) {
                throw new Error('synchronous provider failure');
            }
            return Promise.resolve({ data: RUBRIC, model: 'f', provider: 'f', latencyMs: 1 });
        },
    });

    assert.equal(builds, 3, 'all 3 builds must be attempted even though the first threw synchronously');
    assert.ok(out.config.rubric_dsl.rules.length > 0, 'the surviving builds still produce a usable rubric');
});

test('all rubric compiles, including the first, run concurrently, not one after another', async () => {
    // Independent by construction — that independence is the whole point of
    // consensus. Running the first build separately before batching the rest would
    // add its whole duration to job setup (measured 560.5s instead of 463.1s), which
    // only needs to take as long as the slowest build. Asserting the full
    // in-flight count (not just >= 2) pins down that the first build is in the same
    // batch as the rest, not just that some batching exists.
    let inFlight = 0;
    let maxInFlight = 0;

    const runCall = async ({ callType }) => {
        if (callType === 'JD_ANALYSIS') {
            return { data: { role_context: { seniority_level: 'senior' }, baseline_signals: ['x'], p0_signals: ['y'] } };
        }
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 20));
        inFlight -= 1;
        return {
            data: {
                final_evaluation_prompt: 'p',
                required_resume_fields: ['name'],
                scoring_rubric: {
                    baseline_checks: [{ check: 'c', resume_field: 'name', reject_if_missing: false }],
                    p0_weights: [{ signal: 's', resume_field: 'name', weight: 100 }],
                },
            },
        };
    };

    await compileRubricForJob({ jdText: 'a job description', compiles: 3, runCall });

    assert.equal(maxInFlight, 3, `expected all 3 compiles concurrently, saw max ${maxInFlight} in flight`);
});

test('when every rubric build fails, compileRubricForJob throws a clear error instead of reaching consensus with nothing', async () => {
    await assert.rejects(
        () => compileRubricForJob({
            jdText: JD_TEXT,
            compiles: 3,
            runCall: async ({ callType }) => {
                if (callType === 'JD_ANALYSIS') return { data: JD_ANALYSIS, model: 'f', provider: 'f', latencyMs: 1 };
                throw new Error('provider down');
            },
        }),
        /all 3 rubric builds failed/i
    );
});

test('compileRubricForJob rejects an empty JD before spending a model call', async () => {
    await assert.rejects(
        () => compileRubricForJob({ jdText: '   ', runCall: async () => { throw new Error('must not be called'); } }),
        /job description/i
    );
});

test('scoreCandidate returns an evidence-gated result for a clean candidate', async () => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });
    const ruleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'baseline').rule_id;
    // The scoring prompt requires one field_match per baseline_check AND one per
    // p0_weight. A response that answers only the baseline has not evaluated the
    // P0 signal, so it cannot earn P0 — the score is computed from the verdicts,
    // not read off the model's own `classification`.
    const p0RuleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'p0').rule_id;

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments service.', domain_proximity: 'Fintech adjacent.' }],
            CANDIDATE_SCORE: {
                results: [{
                    candidate_name: 'Jane Doe',
                    baseline_pass: true,
                    p0_score: 90,
                    overall_score: 90,
                    classification: 'P0',
                    confidence: 'high',
                    reasoning: 'Clear ownership.',
                    field_matches: [
                        {
                            rule_id: ruleId,
                            match: 'pass',
                            criteria_checked: '3 years backend',
                            value_from_resume: 'Owned the payments service end to end for four years',
                        },
                        {
                            rule_id: p0RuleId,
                            match: 'pass',
                            criteria_checked: 'Owned a service end to end',
                            value_from_resume: 'Owned the payments service end to end for four years',
                        },
                    ],
                }],
            },
        }),
    });

    assert.equal(result.classification, 'P0');
    assert.equal(result.needs_human_review, undefined);
    assert.equal(result.evidence_items[0].verdict, 'pass');
    assert.equal(result.evidence_items[0].quote_verified, true);
    // The score is computed from the rubric's weights, not taken from the model.
    assert.equal(result.p0_score, 100);
    assert.equal(result.score_metrics.coverage, 1);
});

test('scoreCandidate routes a fabricated evidence quote to human review', async () => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });
    const ruleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'baseline').rule_id;

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'x' }],
            CANDIDATE_SCORE: {
                results: [{
                    candidate_name: 'Jane Doe',
                    baseline_pass: true,
                    p0_score: 90,
                    overall_score: 90,
                    classification: 'P0',
                    confidence: 'high',
                    field_matches: [{
                        rule_id: ruleId,
                        match: 'pass',
                        criteria_checked: '3 years backend',
                        value_from_resume: 'Directed a 200-person engineering organisation',
                    }],
                }],
            },
        }),
    });

    assert.equal(result.needs_human_review, true);
    assert.notEqual(result.classification, 'Reject');
    assert.equal(result.confidence, 'low');
});

test('scoreCandidate refuses to score an empty resume instead of guessing', async () => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });

    await assert.rejects(
        () => scoreCandidate({
            rubricConfig: compiled.config,
            candidate: { fileName: 'blank.pdf', name: '', resumeText: '', structured: {} },
            runCall: async () => { throw new Error('must not be called'); },
        }),
        /resume text/i
    );
});

test('scoreCandidate survives a lens failure and still scores the candidate', async () => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });
    const ruleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'baseline').rule_id;
    const p0RuleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'p0').rule_id;

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: async ({ callType }) => {
            if (callType === 'RESUME_LENS') throw new Error('lens provider down');
            return {
                data: {
                    results: [{
                        candidate_name: 'Jane Doe', baseline_pass: true, p0_score: 80,
                        overall_score: 80, classification: 'P0', confidence: 'medium',
                        field_matches: [
                            {
                                rule_id: ruleId, match: 'pass', criteria_checked: '3 years',
                                value_from_resume: 'Owned the payments service end to end',
                            },
                            {
                                rule_id: p0RuleId, match: 'pass', criteria_checked: 'Owned a service end to end',
                                value_from_resume: 'Owned the payments service end to end',
                            },
                        ],
                    }],
                },
                model: 'fake', provider: 'fake', latencyMs: 1, usage: {},
            };
        },
    });

    assert.equal(result.classification, 'P0');
    assert.ok(result.lens_degraded, 'a degraded lens must be recorded on the result');
});

test('SCREENING_SKIP_LENS skips the lens call entirely', async () => {
    process.env.SCREENING_SKIP_LENS = 'true';
    try {
        const compiled = await compileScored({
            jdText: JD_TEXT,
            runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
        });
        const ruleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'baseline').rule_id;
        const p0RuleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'p0').rule_id;

        const seen = [];
        const result = await scoreCandidate({
            rubricConfig: compiled.config,
            candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
            escalation: { enabled: false },
            runCall: async ({ callType }) => {
                seen.push(callType);
                if (callType === 'RESUME_LENS') throw new Error('the lens call must not be made');
                return {
                    data: {
                        results: [{
                            candidate_name: 'Jane Doe', baseline_pass: true, p0_score: 80,
                            overall_score: 80, classification: 'P0', confidence: 'medium',
                            field_matches: [
                                {
                                    rule_id: ruleId, match: 'pass', criteria_checked: '3 years',
                                    value_from_resume: 'Owned the payments service end to end',
                                },
                                {
                                    rule_id: p0RuleId, match: 'pass', criteria_checked: 'Owned a service end to end',
                                    value_from_resume: 'Owned the payments service end to end',
                                },
                            ],
                        }],
                    },
                    model: 'fake', provider: 'fake', latencyMs: 1, usage: {},
                };
            },
        });

        assert.ok(!seen.includes('RESUME_LENS'), 'the lens call must not be made');
        assert.equal(result.lens_degraded, true, 'skipping must be recorded, never silent');
    } finally {
        delete process.env.SCREENING_SKIP_LENS;
    }
});

test('SCREENING_SKIP_LENS caps confidence below high even with a pristine result', async () => {
    // Same shape as the "skips the lens call entirely" test above, but this one
    // is about the CONSEQUENCE of the skip: a candidate who would otherwise
    // qualify for 'high' confidence (full coverage, every quote verified, no
    // integrity flags, no red flags) must not receive it once the pipeline
    // scored them without the resume lens's second, independent read.
    process.env.SCREENING_SKIP_LENS = 'true';
    try {
        const compiled = await compileScored({
            jdText: JD_TEXT,
            runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
        });
        const ruleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'baseline').rule_id;
        const p0RuleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'p0').rule_id;

        const result = await scoreCandidate({
            rubricConfig: compiled.config,
            candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
            escalation: { enabled: false },
            runCall: async ({ callType }) => {
                if (callType === 'RESUME_LENS') throw new Error('the lens call must not be made');
                return {
                    data: {
                        results: [{
                            candidate_name: 'Jane Doe', baseline_pass: true, p0_score: 90,
                            overall_score: 90, classification: 'P0', confidence: 'high',
                            field_matches: [
                                {
                                    rule_id: ruleId, match: 'pass', criteria_checked: '3 years',
                                    value_from_resume: 'Owned the payments service end to end for four years',
                                },
                                {
                                    rule_id: p0RuleId, match: 'pass', criteria_checked: 'Owned a service end to end',
                                    value_from_resume: 'Owned the payments service end to end for four years',
                                },
                            ],
                        }],
                    },
                    model: 'fake', provider: 'fake', latencyMs: 1, usage: {},
                };
            },
        });

        assert.equal(result.lens_degraded, true);
        assert.notEqual(result.confidence, 'high', 'a degraded lens must cap confidence below high');
    } finally {
        delete process.env.SCREENING_SKIP_LENS;
    }
});

test('the lens runs by default', async () => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });
    const ruleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'baseline').rule_id;
    const p0RuleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'p0').rule_id;

    const seen = [];
    await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        escalation: { enabled: false },
        runCall: async ({ callType }) => {
            seen.push(callType);
            if (callType === 'RESUME_LENS') {
                return {
                    data: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }],
                    model: 'fake', provider: 'fake', latencyMs: 1, usage: {},
                };
            }
            return {
                data: {
                    results: [{
                        candidate_name: 'Jane Doe', baseline_pass: true, p0_score: 80,
                        overall_score: 80, classification: 'P0', confidence: 'medium',
                        field_matches: [
                            {
                                rule_id: ruleId, match: 'pass', criteria_checked: '3 years',
                                value_from_resume: 'Owned the payments service end to end',
                            },
                            {
                                rule_id: p0RuleId, match: 'pass', criteria_checked: 'Owned a service end to end',
                                value_from_resume: 'Owned the payments service end to end',
                            },
                        ],
                    }],
                },
                model: 'fake', provider: 'fake', latencyMs: 1, usage: {},
            };
        },
    });

    assert.ok(seen.includes('RESUME_LENS'));
});

test('a model result naming a different candidate is routed to human review', async () => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });
    const ruleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'baseline').rule_id;

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: { name: 'Jane Doe' } },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }],
            CANDIDATE_SCORE: { results: [{
                candidate_name: 'Sam Lee',
                baseline_pass: true, p0_score: 90, overall_score: 90,
                classification: 'P0', confidence: 'high',
                field_matches: [{
                    rule_id: ruleId, match: 'pass', criteria_checked: '3 years backend',
                    value_from_resume: 'Owned the payments service end to end',
                }],
            }] },
        }),
    });

    assert.equal(result.needs_human_review, true);
    assert.equal(result.confidence, 'low');
    assert.ok(result.baseline_review_notes.some(n => /identity could not be confirmed/i.test(n)));
    assert.ok(result.baseline_review_notes.some(n => /Sam Lee/.test(n)));
});

test('a differently formatted name for the same candidate is NOT flagged', async () => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });
    const ruleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'baseline').rule_id;
    // The p0 rule is answered too: a result that decides none of the rubric's
    // weight goes to a person on coverage alone, whatever the name says.
    const p0Id = compiled.config.rubric_dsl.rules.find(r => r.type === 'p0').rule_id;

    for (const returned of ['jane  doe', 'Doe, Jane', 'Jane A. Doe', 'JANE DOE']) {
        const result = await scoreCandidate({
            rubricConfig: compiled.config,
            candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: { name: 'Jane Doe' } },
            runCall: scriptedRunCall({
                RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }],
                CANDIDATE_SCORE: { results: [{
                    candidate_name: returned,
                    baseline_pass: true, p0_score: 90, overall_score: 90,
                    classification: 'P0', confidence: 'high',
                    field_matches: [{
                        rule_id: ruleId, match: 'pass', criteria_checked: '3 years backend',
                        value_from_resume: 'Owned the payments service end to end',
                    }, {
                        rule_id: p0Id, match: 'pass', criteria_checked: 'ownership',
                        value_from_resume: 'Owned the payments service end to end',
                    }],
                }] },
            }),
        });

        assert.notEqual(result.needs_human_review, true, `"${returned}" should not be flagged`);
        assert.ok(
            !(result.baseline_review_notes || []).some(n => /identity could not be confirmed/i.test(n)),
            `"${returned}" should not produce an identity note`
        );
    }
});

test('a missing candidate_name in the model response is not treated as a mismatch', async () => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });
    const ruleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'baseline').rule_id;

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: { name: 'Jane Doe' } },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }],
            CANDIDATE_SCORE: { results: [{
                candidate_name: '',
                baseline_pass: true, p0_score: 90, overall_score: 90,
                classification: 'P0', confidence: 'high',
                field_matches: [{
                    rule_id: ruleId, match: 'pass', criteria_checked: '3 years backend',
                    value_from_resume: 'Owned the payments service end to end',
                }],
            }] },
        }),
    });

    assert.ok(
        !(result.baseline_review_notes || []).some(n => /identity could not be confirmed/i.test(n)),
        'an absent name cannot be a mismatch'
    );
});

test('scoreCandidate throws when the scoring call returns no result for the candidate', async () => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });

    await assert.rejects(() => scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf' }],
            CANDIDATE_SCORE: { results: [] },
        }),
    }), /no scoring result/i);
});

test('scoreCandidate refuses an unreadable resume without spending a model call', async () => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });

    await assert.rejects(
        () => scoreCandidate({
            rubricConfig: compiled.config,
            candidate: { fileName: 'scan.pdf', name: '', resumeText: 'Jane Doe 2018', structured: {} },
            runCall: async () => { throw new Error('must not be called for an unreadable resume'); },
        }),
        /not readable|unreadable|too little text/i
    );
});

test('scoreCandidate carries resume ambiguities onto the result and forces review', async () => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });
    const ruleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'baseline').rule_id;

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: {
            fileName: 'jane.pdf',
            name: 'Jane Doe',
            resumeText: RESUME + ' '.repeat(1) + 'Additional filler text to clear the extractable threshold for this test case, describing responsibilities and achievements across several roles at various companies.',
            // Undated roles: tenure cannot be verified.
            structured: { name: 'Jane Doe', work_experience: [{ company: 'Acme', role: 'Engineer' }] },
        },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments service.' }],
            CANDIDATE_SCORE: {
                results: [{
                    candidate_name: 'Jane Doe',
                    baseline_pass: true, p0_score: 90, overall_score: 90,
                    classification: 'P0', confidence: 'high',
                    field_matches: [{
                        rule_id: ruleId, match: 'pass', criteria_checked: '3 years backend',
                        value_from_resume: 'Owned the payments service end to end',
                    }],
                }],
            },
        }),
    });

    assert.ok(result.resume_quality, 'quality assessment must be attached to the result');
    assert.ok(result.resume_quality.ambiguities.some(a => /dates/i.test(a)));
    assert.equal(result.needs_human_review, true, 'unverifiable tenure must route to a human');
});

test('scoreCandidate sends compacted text to the lens and compacted facts to the scorer', async () => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });
    const ruleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'baseline').rule_id;

    const noisyResume = [
        'Jane Doe - Curriculum Vitae',
        'Page 1 of 2',
        RESUME,
        'Jane Doe - Curriculum Vitae',
        'Page 2 of 2',
        'Additional relevant achievements delivered across several engineering teams and products.',
        'Jane Doe - Curriculum Vitae',
        'References available upon request',
    ].join('\n');

    const prompts = {};
    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: {
            fileName: 'jane.pdf',
            name: 'Jane Doe',
            resumeText: noisyResume,
            structured: {
                name: 'Jane Doe',
                email: 'jane@example.com',
                phone: '555-0100',
                total_experience_years: 6,
                work_experience: [{ company: 'Acme', role: 'Staff Engineer', start_date: '2021-03', end_date: 'present' }],
            },
        },
        runCall: async ({ callType, prompt }) => {
            prompts[callType] = prompt;
            if (callType === 'RESUME_LENS') {
                return { data: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }], model: 'm', provider: 'p', latencyMs: 1, usage: {} };
            }
            return {
                data: { results: [{
                    candidate_name: 'Jane Doe', baseline_pass: true, p0_score: 85,
                    overall_score: 85, classification: 'P0', confidence: 'high',
                    field_matches: [{
                        rule_id: ruleId, match: 'pass', criteria_checked: '3 years',
                        value_from_resume: 'Owned the payments service end to end',
                    }],
                }] },
                model: 'm', provider: 'p', latencyMs: 1, usage: {},
            };
        },
    });

    // Redundant page furniture must not be paid for twice.
    assert.equal((prompts.RESUME_LENS.match(/Curriculum Vitae/g) || []).length, 1);
    assert.doesNotMatch(prompts.RESUME_LENS, /References available/i);

    // Contact details are unusable by any rubric rule and must not be sent to the scorer.
    assert.doesNotMatch(prompts.CANDIDATE_SCORE, /jane@example\.com/);
    assert.doesNotMatch(prompts.CANDIDATE_SCORE, /555-0100/);

    // Quote verification still runs against the FULL original text, not the compacted copy.
    assert.equal(result.evidence_items[0].quote_verified, true);
    assert.ok(result.token_estimate, 'the result must report what the call cost in tokens');
});

test('scoreCandidate sends the compacted resume text to the scorer so a verbatim quote is possible', async () => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });
    const ruleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'baseline').rule_id;

    const noisyResume = [
        'Jane Doe - Curriculum Vitae',
        'Page 1 of 2',
        RESUME,
        'Jane Doe - Curriculum Vitae',
        'Page 2 of 2',
        'Additional relevant achievements delivered across several engineering teams.',
        'Jane Doe - Curriculum Vitae',
        'References available upon request',
    ].join('\n');

    const prompts = {};
    await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: noisyResume, structured: {} },
        runCall: async ({ callType, prompt }) => {
            prompts[callType] = prompt;
            if (callType === 'RESUME_LENS') {
                return { data: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }], model: 'm', provider: 'p', latencyMs: 1, usage: {} };
            }
            return {
                data: { results: [{
                    candidate_name: 'Jane Doe', baseline_pass: true, p0_score: 85,
                    overall_score: 85, classification: 'P0', confidence: 'high',
                    field_matches: [{
                        rule_id: ruleId, match: 'pass', criteria_checked: '3 years',
                        value_from_resume: 'Owned the payments service end to end for four years',
                    }],
                }] },
                model: 'm', provider: 'p', latencyMs: 1, usage: {},
            };
        },
    });

    // The model is required to quote resume_text verbatim, so resume_text must
    // actually be present in the CANDIDATE_SCORE prompt.
    assert.match(prompts.CANDIDATE_SCORE, /resume_text/);
    assert.match(prompts.CANDIDATE_SCORE, /Owned the payments service end to end for four years/);

    // It must be the COMPACTED text (page furniture collapsed), not the raw original —
    // reusing the value already computed for the lens call, not a fresh recomputation.
    assert.equal((prompts.CANDIDATE_SCORE.match(/Curriculum Vitae/g) || []).length, 1);
    assert.doesNotMatch(prompts.CANDIDATE_SCORE, /References available/i);
});

test('scoreCandidate attaches a recruiter-readable summary to the result', async () => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });
    const ruleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'baseline').rule_id;

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: {
            fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME,
            structured: { name: 'Jane Doe', total_experience_years: 4, work_experience: [{ company: 'Acme', role: 'Staff Engineer', start_date: '2021-03', end_date: 'present' }] },
        },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }],
            CANDIDATE_SCORE: { results: [{
                candidate_name: 'Jane Doe', baseline_pass: true, p0_score: 90,
                overall_score: 90, classification: 'P0', confidence: 'high',
                field_matches: [{
                    rule_id: ruleId, match: 'pass', criteria_checked: '3 years backend',
                    value_from_resume: 'Owned the payments service end to end for four years',
                }],
            }] },
        }),
    });

    assert.ok(result.recruiter_summary, 'summary must be present on the result');
    assert.match(result.recruiter_summary.headline, /Jane Doe/);
    assert.doesNotMatch(result.recruiter_summary.headline, /\bP0\b/);
    assert.ok(result.recruiter_summary.mustHaves.length > 0);
});

// --- End to end: a machine must never reject on evidence it did not verify. ---

test('scoreCandidate does not auto-reject on a hard-filter fail backed only by a content-free, unverifiable quote', async () => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });
    const ruleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'baseline').rule_id;

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }],
            CANDIDATE_SCORE: {
                results: [{
                    candidate_name: 'Jane Doe',
                    baseline_pass: false,
                    p0_score: 20,
                    overall_score: 10,
                    classification: 'Reject',
                    confidence: 'high',
                    reasoning: 'Insufficient experience.',
                    field_matches: [{
                        rule_id: ruleId,
                        match: 'fail',
                        criteria_checked: '3 years backend',
                        value_from_resume: 'N/A',
                    }],
                }],
            },
        }),
    });

    assert.equal(result.needs_human_review, true);
    assert.notEqual(result.classification, 'Reject');
});

test('scoreCandidate records the miss when an explicit fail is backed by a genuine, verifiable quote', async () => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });
    const ruleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'baseline').rule_id;

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }],
            CANDIDATE_SCORE: {
                results: [{
                    candidate_name: 'Jane Doe',
                    baseline_pass: false,
                    p0_score: 20,
                    overall_score: 10,
                    classification: 'Reject',
                    confidence: 'high',
                    reasoning: 'Explicitly falls short.',
                    field_matches: [{
                        rule_id: ruleId,
                        match: 'fail',
                        criteria_checked: '3 years backend',
                        value_from_resume: 'Owned the payments service end to end for four years',
                    }],
                }],
            },
        }),
    });

    assert.equal(result.baseline_pass, false, 'the miss is recorded');
    assert.notEqual(result.classification, 'Reject', 'and it is not a band of its own');
    // Realised is 0 here (the one scored rule was never answered), so the ordinary headline is 0 — the numbers come from the
    // verdicts, not from the miss. This compile is on the v3 scale, where the sort key IS the headline.
    assert.equal(result.score_metrics.realized_score, 0);
    assert.equal(result.p0_score, 0);
    assert.equal(result.overall_score, 0);
    // A model-judged miss is queued for a person, on the pipeline's own result.
    assert.equal(result.needs_human_review, true);
});

test('scoreCandidate recruiter_summary agrees with needs_human_review for a substantiated miss', async () => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });
    const ruleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'baseline').rule_id;

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }],
            CANDIDATE_SCORE: {
                results: [{
                    candidate_name: 'Jane Doe',
                    baseline_pass: false,
                    p0_score: 20,
                    overall_score: 10,
                    classification: 'Reject',
                    confidence: 'high',
                    reasoning: 'Explicitly falls short.',
                    field_matches: [{
                        rule_id: ruleId,
                        match: 'fail',
                        criteria_checked: '3 years backend',
                        value_from_resume: 'Owned the payments service end to end for four years',
                    }],
                }],
            },
        }),
    });

    assert.equal(result.needs_human_review, true);
    // The badge names the state and the band it is waiting on. This run's score is far below the
    // bar (0.4 x the bar is the low-match line), so the band it waits on reads "Low match".
    assert.equal(result.recruiter_summary.verdictLabel, 'Needs review · 0/100 · Low match');
    assert.ok(result.recruiter_summary.reviewNeeded.length > 0, 'reviewNeeded must not be empty for a flagged miss');
});

test('scoreCandidate leaves needs_human_review undefined for a clean, non-Reject candidate', async () => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });
    const ruleId = compiled.config.rubric_dsl.rules.find(r => r.type === 'baseline').rule_id;
    // "Clean" includes deciding the rubric: answering only the unweighted baseline
    // leaves 0% of the weight decided, which goes to a person on coverage.
    const p0Id = compiled.config.rubric_dsl.rules.find(r => r.type === 'p0').rule_id;

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }],
            CANDIDATE_SCORE: {
                results: [{
                    candidate_name: 'Jane Doe',
                    baseline_pass: true,
                    p0_score: 90,
                    overall_score: 90,
                    classification: 'P0',
                    confidence: 'high',
                    reasoning: 'Clear ownership.',
                    field_matches: [{
                        rule_id: ruleId,
                        match: 'pass',
                        criteria_checked: '3 years backend',
                        value_from_resume: 'Owned the payments service end to end for four years',
                    }, {
                        rule_id: p0Id,
                        match: 'pass',
                        criteria_checked: 'ownership',
                        value_from_resume: 'Owned the payments service end to end for four years',
                    }],
                }],
            },
        }),
    });

    assert.notEqual(result.classification, 'Reject');
    assert.equal(result.needs_human_review, undefined);
});

// ── Recruiter-feedback synthesis loop ───────────────────────────────────────

const { synthesizeRubricForJob } = require('./screeningPipeline');
const { compileRubric } = require('./rubricCompiler');

// A capturing runCall records the prompt it was handed, then answers from a script.
const capturingRunCall = (script, sink) => async ({ callType, prompt }) => {
    sink.prompts = sink.prompts || {};
    sink.prompts[callType] = prompt;
    if (!(callType in script)) throw new Error(`unexpected call: ${callType}`);
    return { data: script[callType], model: 'fake', provider: 'fake', latencyMs: 1, usage: {} };
};

test('synthesizeRubricForJob wires previous rubric + feedback into the prompt and preserves unaffected rules byte-identically', async () => {
    // The previous rubric is a FINISHED one (compileRubricForJob), as in production: a synthesis re-runs the same finishing chain, and a
    // finished rubric is a fixed point of it. A raw compileRubric result with model-judged knockouts and a prose years rule would be
    // demoted and promoted by that chain, as it is on compile.
    const JD = 'Senior Backend Engineer. You need fintech domain experience and to have owned a service end to end. '
        + 'You need Kubernetes in production.';
    const previousBuild = {
        scoring_calibration: { top: 'owned a service', mid: 'contributed', weak: 'none' },
        scoring_rubric: {
            baseline_checks: [
                { check: 'A: fintech domain experience. PARTIAL if: adjacent finance domain. FAILS if: no fintech.', resume_field: 'work_experience', reject_if_missing: false, weight: 20, jd_quote: 'fintech domain experience' },
                { check: 'B: runs Kubernetes in production. PARTIAL if: used it. FAILS if: none.', resume_field: 'work_experience', reject_if_missing: false, weight: 20, jd_quote: 'Kubernetes in production' },
            ],
            p0_weights: [{ signal: 'Owned a service end to end. PARTIAL if: contributed. FAILS if: none.', weight: 60, resume_field: 'work_experience', jd_quote: 'owned a service end to end' }],
            red_flag_checks: [],
        },
    };
    const previous = (await compileRubricForJob({ jdText: JD, compiles: 1, runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: previousBuild }) })).config;

    // What the synthesis model returns: A relaxed to a preference, B returned exactly as it was sent.
    const sent = require('./prompts/compileShared').rubricForSynthesis(previous).scoring_rubric;
    const byPrefix = (list, prefix) => list.find((r) => r.check.startsWith(prefix));
    const untouchedB = { ...byPrefix(sent.baseline_checks, 'B:') };
    const relaxedA = { ...byPrefix(sent.baseline_checks, 'A:'), check: 'A: PREFERRED: fintech domain experience; adjacent domains also accepted. PARTIAL if: adjacent regulated-finance domain (payments, lending). FAILS if: no finance-adjacent domain at all.', reject_if_missing: false };
    const synthesized = {
        scoring_calibration: previous.scoring_calibration,
        scoring_rubric: { baseline_checks: [relaxedA, untouchedB], p0_weights: sent.p0_weights, red_flag_checks: [] },
        synthesis_notes: 'Lesson: strong_yes on Jane. Applied: relaxed the fintech check to a preference.',
    };

    const feedback = [{
        file_name: 'jane.pdf',
        action: 'strong_yes',
        reason: 'Payments ownership is exactly our bar; fintech title is not required.',
        current_result: { classification: 'Low match', baseline_failures: ['A: fintech domain experience'] },
    }];

    const sink = {};
    const out = await synthesizeRubricForJob({
        baseCriteria: previous,
        previousRubric: previous,
        recruiterParams: [{ instructions: 'fintech is preferred, not required' }],
        candidateFeedback: feedback,
        jdAnalysis: JD_ANALYSIS,
        jdText: JD,
        runCall: capturingRunCall({ RUBRIC_BUILD: synthesized }, sink),
    });

    // Stability + accumulation are actually wired: the prompt carries the previous rubric and the recruiter's feedback reason.
    assert.match(sink.prompts.RUBRIC_BUILD, /fintech domain experience/);
    assert.match(sink.prompts.RUBRIC_BUILD, /Payments ownership is exactly our bar/);
    // The previous rubric is sent ONCE, as a projection: no stored DSL, no second copy as "base criteria".
    assert.equal(sink.prompts.RUBRIC_BUILD.split('B: runs Kubernetes in production').length, 2);
    assert.doesNotMatch(sink.prompts.RUBRIC_BUILD, /BASE RUBRIC/);
    assert.doesNotMatch(sink.prompts.RUBRIC_BUILD, /rubric_dsl|final_evaluation_prompt|field_targets/);

    // A relaxed; B preserved byte-identical to the previous compiled rule.
    const rules = out.config.rubric_dsl.rules;
    const a = rules.find((r) => r.description.startsWith('A:'));
    const b = rules.find((r) => r.description.startsWith('B:'));
    const prevB = previous.rubric_dsl.rules.find((r) => r.description.startsWith('B:'));
    assert.equal(a.hard_filter, false);          // relaxed
    assert.equal(a.description.includes('PREFERRED'), true);
    const keys = ['rule_id', 'type', 'description', 'label', 'jd_quote', 'field_targets', 'hard_filter', 'evaluator', 'predicate', 'status'];
    const pick = (r) => Object.fromEntries(keys.map((k) => [k, r[k]]));
    assert.deepEqual(pick(b), pick(prevB));   // every key the model returns is byte-identical; only the weight pass every finish runs can move a weight
    assert.ok(Math.abs(b.weight - prevB.weight) < 1.5, `B's weight moved ${prevB.weight} -> ${b.weight}`);
    assert.equal(out.synthesis_notes.startsWith('Lesson:'), true);
    assert.deepEqual(out.warnings.filter((w) => /^BLOCKING/.test(w)), []);
    assert.equal(out.recruiter_profile, undefined, 'dropped: the runner never read it');
    assert.equal(out.lessons_learned, undefined);
});

test('a candidate the base rubric rejected passes after synthesis relaxes the offending filter', async () => {
    // Base rubric hard-requires fintech; candidate has payments ownership but no
    // literal "fintech" — base scoring rejects.
    const base = compileRubric({
        final_evaluation_prompt: 'SCORING CALIBRATION anchors.',
        required_resume_fields: ['name', 'work_experience'],
        scoring_rubric: {
            baseline_checks: [{ check: 'Fintech domain required. FAILS if: no fintech.', resume_field: 'work_experience', reject_if_missing: true }],
            p0_weights: [{ signal: 'Owned a service end to end', weight: 100, resume_field: 'work_experience' }],
            red_flag_checks: [],
        },
    });

    const synthesized = {
        final_evaluation_prompt: 'SCORING CALIBRATION anchors. RECRUITER OVERRIDES: fintech relaxed.',
        required_resume_fields: ['name', 'work_experience'],
        scoring_rubric: {
            baseline_checks: [{ check: 'PREFERRED: fintech domain; adjacent domains also accepted.', resume_field: 'work_experience', reject_if_missing: false }],
            p0_weights: [{ signal: 'Owned a service end to end', weight: 100, resume_field: 'work_experience' }],
            red_flag_checks: [],
        },
    };

    const { config: newRubric } = await synthesizeRubricForJob({
        baseCriteria: base,
        previousRubric: base,
        recruiterParams: [{ instructions: 'fintech not required' }],
        candidateFeedback: [{ file_name: 'jane.pdf', action: 'strong_yes', reason: 'ownership over domain' }],
        jdAnalysis: JD_ANALYSIS,
        runCall: scriptedRunCall({ RUBRIC_BUILD: synthesized }),
    });

    const softRuleId = newRubric.rubric_dsl.rules[0].rule_id;
    const result = await scoreCandidate({
        rubricConfig: newRubric,
        jdAnalysis: JD_ANALYSIS,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: { name: 'Jane Doe' } },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Owned the payments service end to end for four years.' }],
            CANDIDATE_SCORE: {
                results: [{
                    candidate_name: 'Jane Doe',
                    baseline_pass: true,
                    p0_score: 88,
                    overall_score: 88,
                    classification: 'P0',
                    confidence: 'high',
                    reasoning: 'Ownership meets the bar; fintech now a preference.',
                    field_matches: [{
                        rule_id: softRuleId,
                        match: 'pass',
                        criteria_checked: 'fintech preference',
                        value_from_resume: 'Owned the payments service end to end for four years',
                    }],
                }],
            },
        }),
    });

    assert.notEqual(result.classification, 'Reject');
    assert.equal(result.baseline_pass, true);
});

// The synthesis output schema has no scoring_config, so a resynthesis that did
// not carry the thresholds over would recompile on the senior defaults and move
// an entry-level job from 65 / 0.5 to 75 / 0.6 on its first feedback round.
const LEVEL_SYNTH_OUTPUT = {
    final_evaluation_prompt: 'SCORING CALIBRATION anchors. RECRUITER OVERRIDES: none.',
    required_resume_fields: ['name', 'work_experience', 'projects'],
    scoring_rubric: {
        baseline_checks: [
            { check: 'work_experience or projects shows a shipped backend service', resume_field: ['work_experience', 'projects'], reject_if_missing: false, weight: 50 },
            { check: 'projects shows a typed backend language used in a real build', resume_field: 'projects', reject_if_missing: false, weight: 50 },
            { check: 'skills lists a relational database', resume_field: 'skills', reject_if_missing: false, weight: 50 },
        ],
        p0_weights: [{ signal: 'Owned a service end to end', weight: 100, resume_field: ['work_experience', 'projects'] }],
        red_flag_checks: [],
    },
};

const entryLevelBase = () => compileRubric({
    final_evaluation_prompt: 'SCORING CALIBRATION anchors.',
    required_resume_fields: ['name', 'work_experience', 'projects'],
    scoring_rubric: {
        baseline_checks: [
            { check: 'work_experience or projects shows a shipped backend service', resume_field: ['work_experience', 'projects'], reject_if_missing: false, weight: 50 },
            { check: 'projects shows a typed backend language used in a real build', resume_field: 'projects', reject_if_missing: false, weight: 50 },
        ],
        p0_weights: [{ signal: 'Owned a service end to end', weight: 100, resume_field: ['work_experience', 'projects'] }],
        red_flag_checks: [],
    },
}, { level: 'entry' });

test('synthesis keeps the frozen rubric\'s level thresholds when the model returns no scoring_config', async () => {
    const base = entryLevelBase();
    assert.equal(base.scoring_config.p0_threshold, 65);
    assert.equal(base.scoring_config.min_coverage, 0.5);

    const { config } = await synthesizeRubricForJob({
        baseCriteria: base,
        previousRubric: base,
        candidateFeedback: [{ file_name: 'sample.pdf', action: 'approve', reason: 'projects are enough' }],
        jdAnalysis: JD_ANALYSIS,
        runCall: scriptedRunCall({ RUBRIC_BUILD: LEVEL_SYNTH_OUTPUT }),
    });

    assert.equal(config.scoring_config.p0_threshold, 65);
    assert.equal(config.scoring_config.min_coverage, 0.5);
    assert.equal(config.scoring_config.must_have_weight_share, base.scoring_config.must_have_weight_share);
    // The floor is NOT carried: it is scaled to this rubric's own graded
    // must-have count. The base (two graded must-haves) and the synthesized rubric
    // (three) land on different floors.
    assert.notEqual(config.scoring_config.must_have_credit_floor, base.scoring_config.must_have_credit_floor);
    assert.equal(config.scoring_config.must_have_credit_floor, compileRubric(LEVEL_SYNTH_OUTPUT).scoring_config.must_have_credit_floor);
});

test('synthesis anchors on the previous rubric\'s thresholds before the base criteria\'s', async () => {
    const base = entryLevelBase();
    const previous = { ...base, scoring_config: { ...base.scoring_config, p0_threshold: 68 } };

    const { config } = await synthesizeRubricForJob({
        baseCriteria: base,
        previousRubric: previous,
        runCall: scriptedRunCall({ RUBRIC_BUILD: LEVEL_SYNTH_OUTPUT }),
    });

    assert.equal(config.scoring_config.p0_threshold, 68);
    assert.equal(config.scoring_config.min_coverage, 0.5);
});

test('a scoring_config value the synthesis model does return still wins over the anchor', async () => {
    const base = entryLevelBase();
    const { config } = await synthesizeRubricForJob({
        baseCriteria: base,
        previousRubric: base,
        runCall: scriptedRunCall({ RUBRIC_BUILD: { ...LEVEL_SYNTH_OUTPUT, scoring_config: { p0_threshold: 70 } } }),
    });

    assert.equal(config.scoring_config.p0_threshold, 70);
    assert.equal(config.scoring_config.min_coverage, 0.5, 'fields the model omitted still come from the anchor');
});

test('synthesis from an anchor with no scoring_config keeps the old senior default', async () => {
    const base = entryLevelBase();
    const bare = { ...base };
    delete bare.scoring_config;
    const { config } = await synthesizeRubricForJob({
        baseCriteria: bare,
        runCall: scriptedRunCall({ RUBRIC_BUILD: LEVEL_SYNTH_OUTPUT }),
    });

    assert.equal(config.scoring_config.p0_threshold, 75);
    assert.equal(config.scoring_config.min_coverage, 0.6);
});

// ── PII masking ─────────────────────────────────────────────────────────────

test('scoreCandidate masks identifiers in every model prompt and restores the name in the result', async () => {
    const RESUME_PII = 'Jane Doe. jane.doe@example.com. +1 555 867 5309. '
        + 'Staff Engineer at Acme. Owned the payments service end to end for four years, '
        + 'shipping to real users with on-call responsibility and measurable reliability gains.';

    const sentPrompts = [];
    const runCall = async ({ callType, prompt }) => {
        sentPrompts.push(prompt);
        if (callType === 'RESUME_LENS') {
            return { data: [{ file_name: 'jane.pdf', ownership_arc: 'Owned the payments service end to end for four years.' }], model: 'm', provider: 'p', latencyMs: 1 };
        }
        // Model sees masked text, so it echoes the mask token as the name.
        return { data: { results: [{
            candidate_name: '[[NAME]]',
            baseline_pass: true, p0_score: 88, overall_score: 88, classification: 'P0', confidence: 'high',
            reasoning: 'Strong ownership.',
            field_matches: [{ rule_id: ruleIdFor(RUBRIC), match: 'pass', criteria_checked: '3y backend',
                value_from_resume: 'Owned the payments service end to end for four years' }],
        }] }, model: 'm', provider: 'p', latencyMs: 1 };
    };

    const rubric = compileRubric(RUBRIC);
    const result = await scoreCandidate({
        rubricConfig: rubric, jdAnalysis: JD_ANALYSIS,
        // An uploaded filename often embeds the candidate's own name, in a way that
        // survives independently of body/structured masking.
        candidate: { fileName: '01_jane_doe_excellent_match.pdf', name: 'Jane Doe', resumeText: RESUME_PII, structured: { name: 'Jane Doe' } },
        runCall,
    });

    const allPrompts = sentPrompts.join('\n');
    assert.equal(/Jane/.test(allPrompts), false, 'first name must not reach the model');
    assert.equal(/Doe/.test(allPrompts), false, 'last name must not reach the model');
    assert.equal(allPrompts.includes('jane.doe@example.com'), false, 'email must not reach the model');
    assert.equal(allPrompts.includes('867'), false, 'phone must not reach the model');
    // The real, uploaded filename must never reach the model — not even when the
    // candidate's own name is embedded only in the filename, not in the body text
    // a case-sensitive /Jane/ or /Doe/ check would already catch.
    assert.equal(allPrompts.includes('jane_doe'), false, 'the real filename must not reach the model');
    assert.equal(allPrompts.includes('01_jane_doe_excellent_match.pdf'), false, 'the real filename must not reach the model');
    // Neither the score payload nor the lens prompt carries a filename at all, not even a placeholder.
    assert.equal(/\.(?:pdf|docx?)\b/i.test(allPrompts), false, 'no filename of any kind is sent, not even a placeholder');
    assert.ok(allPrompts.includes('[[NAME]]'), 'masked token is what the model sees');
    // Result restores the real name for the recruiter.
    assert.equal(result.candidate_name, 'Jane Doe');
    assert.notEqual(result.classification, 'Reject');
});

function ruleIdFor(cfg) {
    return compileRubric(cfg).rubric_dsl.rules.find((r) => r.type === 'baseline').rule_id;
}

// ─── Second opinion on borderline candidates ───────────────────────────────
//
// Asking again is cheap next to a person's time, and two passes that disagree is a
// far sharper signal of a genuinely hard case than any single-pass heuristic.

const compiledRubric = () => compileScored({
    jdText: JD_TEXT,
    runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
});

// A scoring response whose per-rule verdicts produce the classification we want.
const scoreResponse = ({ baselineVerdict, p0Verdict, ruleId, p0RuleId, extra = {} }) => ({
    results: [{
        candidate_name: 'Jane Doe',
        baseline_pass: true,
        p0_score: 80,
        overall_score: 80,
        classification: 'P0',
        confidence: 'high',
        field_matches: [
            {
                rule_id: ruleId, match: baselineVerdict, criteria_checked: '3 years backend',
                value_from_resume: 'Owned the payments service end to end for four years',
            },
            {
                rule_id: p0RuleId, match: p0Verdict, criteria_checked: 'Owned a service end to end',
                value_from_resume: 'Owned the payments service end to end for four years',
            },
        ],
        ...extra,
    }],
});

const ids = (compiled) => ({
    ruleId: compiled.config.rubric_dsl.rules.find(r => r.type === 'baseline').rule_id,
    p0RuleId: compiled.config.rubric_dsl.rules.find(r => r.type === 'p0').rule_id,
});

// The two-pass reconciliation (escalation.js reconcileVerdict) still runs when
// SCREENING_BORDERLINE_SAMPLES=2, when an extra pass fails, and for a rule only
// two of three passes answered. The tests that pin its semantics run with it.
// The default mode, `near_threshold`, does not escalate on a low-confidence, flagged or unsettled first pass.
// The tests below exercise the reconciliation machinery THROUGH such a first pass, so they pin the mode that does.
const withAlwaysMode = async (fn) => {
    const saved = process.env.SCREENING_SECOND_OPINION_MODE;
    process.env.SCREENING_SECOND_OPINION_MODE = 'always';
    try {
        return await fn();
    } finally {
        if (saved === undefined) delete process.env.SCREENING_SECOND_OPINION_MODE;
        else process.env.SCREENING_SECOND_OPINION_MODE = saved;
    }
};

const withTwoSamples = (fn) => withAlwaysMode(async () => {
    process.env.SCREENING_BORDERLINE_SAMPLES = '2';
    try {
        return await fn();
    } finally {
        delete process.env.SCREENING_BORDERLINE_SAMPLES;
    }
});

test('a clean, confident candidate is not scored twice', async () => {
    const compiled = await compiledRubric();
    const { ruleId, p0RuleId } = ids(compiled);
    let scoreCalls = 0;

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: async ({ callType }) => {
            if (callType === 'RESUME_LENS') {
                return { data: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }], model: 'f', provider: 'f', latencyMs: 1 };
            }
            scoreCalls += 1;
            return {
                data: scoreResponse({ baselineVerdict: 'pass', p0Verdict: 'pass', ruleId, p0RuleId }),
                model: 'f', provider: 'f', latencyMs: 1,
            };
        },
    });

    assert.equal(result.classification, 'P0');
    assert.equal(scoreCalls, 1, 'a settled candidate must not cost a second call');
    assert.equal(result.second_opinion, null);
});

test('a borderline candidate IS scored again — three passes, for a majority vote', () => withAlwaysMode(async () => {
    const compiled = await compiledRubric();
    const { ruleId, p0RuleId } = ids(compiled);
    let scoreCalls = 0;

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: async ({ callType }) => {
            if (callType === 'RESUME_LENS') {
                return { data: [{ file_name: 'jane.pdf', ownership_arc: 'x' }], model: 'f', provider: 'f', latencyMs: 1 };
            }
            scoreCalls += 1;
            // A partial verdict leaves the result unsettled — the definition of borderline.
            return {
                data: scoreResponse({ baselineVerdict: 'pass', p0Verdict: 'partial', ruleId, p0RuleId, extra: { confidence: 'low' } }),
                model: 'f', provider: 'f', latencyMs: 1,
            };
        },
    });

    assert.equal(scoreCalls, 3);
    assert.equal(result.second_opinion.samples, 3);
    assert.equal(result.second_opinion.ran, true);
    assert.equal(result.second_opinion.agreed, true);
    // Concurrency was never requested, so the second pass was launched only
    // after pass 1 turned out borderline.
    assert.equal(result.second_opinion.mode, 'conditional');
    // Agreement is not a reason to involve a human.
    assert.notEqual(result.needs_human_review, true);
}));

test('pass vs fail across two passes is a real contradiction and goes to a human', () => withTwoSamples(async () => {
    const compiled = await compiledRubric();
    const { ruleId, p0RuleId } = ids(compiled);
    let scoreCalls = 0;

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: async ({ callType }) => {
            if (callType === 'RESUME_LENS') {
                return { data: [{ file_name: 'jane.pdf', ownership_arc: 'x' }], model: 'f', provider: 'f', latencyMs: 1 };
            }
            scoreCalls += 1;
            const p0Verdict = scoreCalls === 1 ? 'partial' : 'fail';  // pass 1 borderline
            const baselineVerdict = scoreCalls === 1 ? 'pass' : 'fail'; // two steps apart
            return {
                data: scoreResponse({ baselineVerdict, p0Verdict, ruleId, p0RuleId, extra: { confidence: 'low' } }),
                model: 'f', provider: 'f', latencyMs: 1,
            };
        },
    });

    assert.equal(scoreCalls, 2);
    assert.equal(result.second_opinion.agreed, false);
    assert.ok(result.second_opinion.rules_disagreed >= 1);
    assert.ok(result.second_opinion.disagreements.some(d => d.includes(ruleId)));
    assert.equal(result.needs_human_review, true);
}));

test('pass vs partial is a shading difference: the first pass stands, NOT sent to a human', () => withTwoSamples(async () => {
    // Treating a one-notch difference as unresolved would cost a strong candidate
    // coverage and queue them for review when both passes agreed the evidence was
    // present.
    const compiled = await compiledRubric();
    const { ruleId, p0RuleId } = ids(compiled);
    let scoreCalls = 0;

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: async ({ callType }) => {
            if (callType === 'RESUME_LENS') {
                return { data: [{ file_name: 'jane.pdf', ownership_arc: 'x' }], model: 'f', provider: 'f', latencyMs: 1 };
            }
            scoreCalls += 1;
            const p0Verdict = scoreCalls === 1 ? 'partial' : 'pass';
            return {
                data: scoreResponse({ baselineVerdict: 'pass', p0Verdict, ruleId, p0RuleId, extra: { confidence: 'low' } }),
                model: 'f', provider: 'f', latencyMs: 1,
            };
        },
    });

    assert.equal(scoreCalls, 2);
    assert.equal(result.second_opinion.rules_disagreed, 0);
    assert.equal(result.second_opinion.rules_softened, 1);
    assert.equal(result.second_opinion.agreed, true);

    // The rule stays JUDGED — coverage is not lost to a shading difference — and
    // keeps the FIRST pass's reading: both quotes traced, so neither is better
    // evidenced, and the second pass is a check rather than a sample to take the
    // minimum of (see escalation.js, WHICH READING WINS).
    const rule = result.evidence_items.find(e => e.rule_id === p0RuleId);
    assert.equal(rule.verdict, 'partial');
    assert.equal(result.score_metrics.coverage, 1);
    assert.notEqual(result.needs_human_review, true);
}));

test('passes that AGREE cost nothing and keep full coverage', () => withAlwaysMode(async () => {
    const compiled = await compiledRubric();
    const { ruleId, p0RuleId } = ids(compiled);
    let scoreCalls = 0;

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: async ({ callType }) => {
            if (callType === 'RESUME_LENS') {
                return { data: [{ file_name: 'jane.pdf', ownership_arc: 'x' }], model: 'f', provider: 'f', latencyMs: 1 };
            }
            scoreCalls += 1;
            return {
                data: scoreResponse({ baselineVerdict: 'pass', p0Verdict: 'partial', ruleId, p0RuleId, extra: { confidence: 'low' } }),
                model: 'f', provider: 'f', latencyMs: 1,
            };
        },
    });

    assert.equal(scoreCalls, 3);
    assert.equal(result.second_opinion.agreed, true);
    assert.equal(result.second_opinion.rules_disagreed, 0);
    assert.equal(result.score_metrics.coverage, 1);
    assert.notEqual(result.needs_human_review, true);
}));

test('a failed second opinion never costs the first result', () => withAlwaysMode(async () => {
    const compiled = await compiledRubric();
    const { ruleId, p0RuleId } = ids(compiled);
    let scoreCalls = 0;

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: async ({ callType }) => {
            if (callType === 'RESUME_LENS') {
                return { data: [{ file_name: 'jane.pdf', ownership_arc: 'x' }], model: 'f', provider: 'f', latencyMs: 1 };
            }
            scoreCalls += 1;
            // Every extra pass fails; one surviving pass would still be reconciled.
            if (scoreCalls >= 2) throw new Error('provider down');
            return {
                data: scoreResponse({ baselineVerdict: 'pass', p0Verdict: 'partial', ruleId, p0RuleId, extra: { confidence: 'low' } }),
                model: 'f', provider: 'f', latencyMs: 1,
            };
        },
    });

    assert.equal(result.second_opinion.ran, false);
    assert.match(result.second_opinion.failed, /provider down/);
    assert.ok(result.classification, 'the first-pass verdict must survive');
}));

test('the second opinion can be switched off', async () => {
    const compiled = await compiledRubric();
    const { ruleId, p0RuleId } = ids(compiled);
    let scoreCalls = 0;

    await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        escalation: { enabled: false },
        runCall: async ({ callType }) => {
            if (callType === 'RESUME_LENS') {
                return { data: [{ file_name: 'jane.pdf', ownership_arc: 'x' }], model: 'f', provider: 'f', latencyMs: 1 };
            }
            scoreCalls += 1;
            return {
                data: scoreResponse({ baselineVerdict: 'pass', p0Verdict: 'partial', ruleId, p0RuleId }),
                model: 'f', provider: 'f', latencyMs: 1,
            };
        },
    });

    assert.equal(scoreCalls, 1);
});

test('concurrent second opinion issues both scoring passes at once', () => withAlwaysMode(async () => {
    process.env.SCREENING_SECOND_OPINION_CONCURRENT = 'true';
    try {
        const compiled = await compiledRubric();
        const { ruleId, p0RuleId } = ids(compiled);
        let inFlight = 0;
        let maxInFlight = 0;

        const result = await scoreCandidate({
            rubricConfig: compiled.config,
            candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
            runCall: async ({ callType }) => {
                if (callType === 'RESUME_LENS') {
                    return { data: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }], model: 'f', provider: 'f', latencyMs: 1 };
                }
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await new Promise((r) => setTimeout(r, 20));
                inFlight -= 1;
                // 'partial' on the P0 rule lands the computed score near the
                // threshold, so the borderline branch is the one under test.
                return {
                    data: scoreResponse({ baselineVerdict: 'pass', p0Verdict: 'partial', ruleId, p0RuleId, extra: { confidence: 'low' } }),
                    model: 'f', provider: 'f', latencyMs: 1,
                };
            },
        });

        assert.equal(maxInFlight, 2, `expected both passes in flight, saw ${maxInFlight}`);
        // The flag was on, so the second pass was launched unconditionally rather
        // than only after pass 1 turned out borderline.
        assert.equal(result.second_opinion.mode, 'concurrent');
    } finally {
        delete process.env.SCREENING_SECOND_OPINION_CONCURRENT;
    }
}));

test('concurrent mode does not make a non-borderline candidate wait for the unused second pass', async () => {
    // In concurrent mode both passes launch together. For the majority of
    // candidates — the non-borderline ones — nothing ever consumes the second
    // pass, and scoreCandidate must resolve as soon as pass 1 is done rather than
    // blocking on it. If scoreCandidate awaited the discarded pass, it would pay
    // max(pass1, pass2) instead of pass1 for every settled candidate, defeating
    // the reason the flag exists. Pass 1 resolves fast; the unused pass 2 resolves
    // on a much longer timer, so scoreCandidate winning a race against a timer
    // shorter than that long delay proves it never waited.
    process.env.SCREENING_SECOND_OPINION_CONCURRENT = 'true';
    try {
        const compiled = await compiledRubric();
        const { ruleId, p0RuleId } = ids(compiled);
        let scoreCalls = 0;
        const FAST_MS = 5;
        const SLOW_MS = 70;
        const RACE_MS = 25; // between FAST_MS and SLOW_MS, with margin both ways

        const scoreCandidatePromise = scoreCandidate({
            rubricConfig: compiled.config,
            candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
            runCall: async ({ callType }) => {
                if (callType === 'RESUME_LENS') {
                    return { data: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }], model: 'f', provider: 'f', latencyMs: 1 };
                }
                scoreCalls += 1;
                // First scoring call (concurrentSecond's) resolves slow; second
                // scoring call (the awaited `pass`) resolves fast. Both agree the
                // candidate is a clean pass, so the borderline branch never fires
                // and the second pass is discarded outright.
                const delay = scoreCalls === 1 ? SLOW_MS : FAST_MS;
                await new Promise((r) => setTimeout(r, delay));
                return {
                    data: scoreResponse({ baselineVerdict: 'pass', p0Verdict: 'pass', ruleId, p0RuleId }),
                    model: 'f', provider: 'f', latencyMs: 1,
                };
            },
        });

        const TIMER_TOKEN = Symbol('race-timer');
        let raceTimer;
        const raceTimerPromise = new Promise((resolve) => {
            raceTimer = setTimeout(() => resolve(TIMER_TOKEN), RACE_MS);
        });

        const winner = await Promise.race([scoreCandidatePromise, raceTimerPromise]);
        clearTimeout(raceTimer);
        assert.notEqual(winner, TIMER_TOKEN, 'scoreCandidate must resolve before the unused second pass settles');

        // Let scoreCandidate itself finish resolving (it already won the race) and
        // let the slow, discarded second pass run to completion so no timer or
        // pending promise leaks into a later test.
        const result = await scoreCandidatePromise;
        assert.equal(result.second_opinion, null, 'a non-borderline candidate has no second opinion to report');
        await new Promise((r) => setTimeout(r, SLOW_MS));
    } finally {
        delete process.env.SCREENING_SECOND_OPINION_CONCURRENT;
    }
});

test('concurrent mode is OFF by default — cost is an explicit decision', async () => {
    // Deliberately does NOT pass an `escalation` override: that would short-circuit
    // before escalationSettings() is ever consulted, and the test would stay green
    // even if the concurrent default were `true`. SCREENING_SECOND_OPINION_CONCURRENT
    // is left unset so the real default is what's under test, and the candidate is a
    // clean, non-borderline pass so the escalation path itself never fires — a
    // second call here could only come from concurrent mode being on by default.
    delete process.env.SCREENING_SECOND_OPINION_CONCURRENT;
    try {
        const compiled = await compiledRubric();
        const { ruleId, p0RuleId } = ids(compiled);
        let scoreCalls = 0;

        await scoreCandidate({
            rubricConfig: compiled.config,
            candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
            runCall: async ({ callType }) => {
                if (callType === 'RESUME_LENS') {
                    return { data: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }], model: 'f', provider: 'f', latencyMs: 1 };
                }
                scoreCalls += 1;
                return {
                    data: scoreResponse({ baselineVerdict: 'pass', p0Verdict: 'pass', ruleId, p0RuleId }),
                    model: 'f', provider: 'f', latencyMs: 1,
                };
            },
        });

        assert.equal(scoreCalls, 1, 'default must not double spend');
    } finally {
        delete process.env.SCREENING_SECOND_OPINION_CONCURRENT;
    }
});

test('recruiter answers to gap questions reach the rubric build', async () => {
    let rubricPrompt = null;
    await compileRubricForJob({
        jdText: JD_TEXT,
        gapAnswers: [
            { question: 'Is this role hands-on or managerial?', answer: 'Hands-on; no reports.' },
            { question: 'Unanswered so far', answer: '' },
        ],
        recruiterEdits: 'Treat payments and lending as the same domain.',
        runCall: async ({ callType, prompt }) => {
            if (callType === 'RUBRIC_BUILD') rubricPrompt = prompt;
            return { data: callType === 'JD_ANALYSIS' ? JD_ANALYSIS : RUBRIC, model: 'f', provider: 'f', latencyMs: 1 };
        },
    });

    assert.match(rubricPrompt, /Is this role hands-on or managerial\?/);
    assert.match(rubricPrompt, /Hands-on; no reports\./);
    assert.match(rubricPrompt, /Treat payments and lending as the same domain\./);
    // A question with no answer is not passed off as answered.
    assert.equal(/Unanswered so far/.test(rubricPrompt), false);
});

test('with no recruiter answers the rubric build is told so plainly', async () => {
    let rubricPrompt = null;
    await compileScored({
        jdText: JD_TEXT,
        runCall: async ({ callType, prompt }) => {
            if (callType === 'RUBRIC_BUILD') rubricPrompt = prompt;
            return { data: callType === 'JD_ANALYSIS' ? JD_ANALYSIS : RUBRIC, model: 'f', provider: 'f', latencyMs: 1 };
        },
    });
    assert.match(rubricPrompt, /None provided\./);
});

// ─── Red flags ─────────────────────────────────────────────────────────────

// The rubric these tests score against carries one risk check; '$RF' in a flag's rule_id stands for
// its compiled id (the compiler appends a content hash to the id it is given).
const RF_RUBRIC = {
    ...RUBRIC,
    scoring_rubric: {
        ...RUBRIC.scoring_rubric,
        red_flag_checks: [{ check: 'Coordination language, no ownership', score_penalty: 0 }],
    },
};
const withFlags = async (redFlagsFound) => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS: { ...JD_ANALYSIS, red_flags: ['Coordination language, no ownership'] }, RUBRIC_BUILD: RF_RUBRIC }),
    });
    const { ruleId, p0RuleId } = ids(compiled);
    const flagRuleId = compiled.config.rubric_dsl.rules.find((r) => r.type === 'red_flag').rule_id;
    const flags = redFlagsFound.map((f) => (f && f.rule_id === '$RF' ? { ...f, rule_id: flagRuleId } : f));
    return scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        escalation: { enabled: false },
        runCall: async ({ callType }) => callType === 'RESUME_LENS'
            ? { data: [{ file_name: 'jane.pdf', ownership_arc: 'x' }], model: 'f', provider: 'f', latencyMs: 1 }
            : {
                data: scoreResponse({
                    baselineVerdict: 'pass', p0Verdict: 'pass', ruleId, p0RuleId,
                    extra: { red_flags_found: flags },
                }),
                model: 'f', provider: 'f', latencyMs: 1,
            },
    });
};

test('a quote-verified red flag routes the candidate to a human', () => withFlags([
    {
        rule_id: '$RF',
        note: 'Describes contribution rather than ownership.',
        value_from_resume: 'Partnered with product and design teams to scope roadmap',
    },
]).then((result) => {
    assert.equal(result.red_flags.length, 1);
    assert.match(result.red_flags[0].rule_id, /^RF1-/);
    assert.equal(result.needs_human_review, true);
    // Never a rejection on its own.
    assert.notEqual(result.classification, 'Reject');
}));

test('a verified red flag the rubric priced costs its points, and below P0 does not summon a human', async () => {
    // Two p0 signals at 50/50, pass + partial -> 75, exactly the threshold. One
    // red-flag rule with a 40-point penalty (clamped by the compiler to the
    // per-flag maximum, 15) drops the candidate to 60. The flag did its work in
    // the score; it is reported, not escalated. This needs the pipeline to attach
    // the rubric's penalty to the flag, which the model's own flag never carries.
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({
            JD_ANALYSIS: {
                ...JD_ANALYSIS,
                p0_signals: ['Owned a service end to end', 'Ran on-call for it'],
                red_flags: ['Coordination language, no ownership'],
            },
            RUBRIC_BUILD: {
                ...RUBRIC,
                scoring_rubric: {
                    ...RUBRIC.scoring_rubric,
                    p0_weights: [
                        { signal: 'Owned a service end to end', weight: 50, jd_quote: 'owned a service end to end' },
                        { signal: 'Ran on-call for it', weight: 50, jd_quote: 'run on-call for it' },
                    ],
                    red_flag_checks: [{ check: 'Coordination language, no ownership', score_penalty: 40 }],
                },
            },
        }),
    });
    const { ruleId, p0RuleId } = ids(compiled);
    const [p0A, p0B] = compiled.config.rubric_dsl.rules.filter((r) => r.type === 'p0').map((r) => r.rule_id);
    const flagRule = compiled.config.rubric_dsl.rules.find((r) => r.type === 'red_flag');
    assert.ok(flagRule, 'fixture sanity: the compiler kept the red-flag rule');
    assert.ok(flagRule.score_penalty > 0, 'fixture sanity: the rule carries a penalty');

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        escalation: { enabled: false },
        runCall: async ({ callType }) => callType === 'RESUME_LENS'
            ? { data: [{ file_name: 'jane.pdf', ownership_arc: 'x' }], model: 'f', provider: 'f', latencyMs: 1 }
            : {
                data: scoreResponse({
                    baselineVerdict: 'pass', p0Verdict: 'pass', ruleId, p0RuleId,
                    extra: {
                        field_matches: [
                            { rule_id: ruleId, match: 'pass', criteria_checked: '3 years backend', value_from_resume: 'Owned the payments service end to end for four years' },
                            { rule_id: p0A, match: 'pass', criteria_checked: 'Owned a service end to end', value_from_resume: 'Owned the payments service end to end' },
                            { rule_id: p0B, match: 'partial', criteria_checked: 'Ran on-call for it', value_from_resume: 'Mentored several engineers on distributed systems design and incident response' },
                        ],
                        red_flags_found: [{
                            rule_id: flagRule.rule_id,
                            note: 'Describes contribution rather than ownership.',
                            value_from_resume: 'Partnered with product and design teams to scope roadmap',
                        }],
                    },
                }),
                model: 'f', provider: 'f', latencyMs: 1,
            },
    });

    assert.equal(result.red_flags.length, 1);
    assert.equal(result.red_flags[0].score_penalty, flagRule.score_penalty);
    assert.equal(result.p0_score, 75 - flagRule.score_penalty, 'the penalty reached the score');
    assert.equal(result.classification, 'Baseline');
    assert.notEqual(result.needs_human_review, true, 'priced flag below P0 is reported, not escalated');
});

test('an UNEVIDENCED red flag is discarded, never shown', () => withFlags([
    { rule_id: 'RF1', note: 'Feels junior.', value_from_resume: '' },
    { rule_id: 'RF2', note: 'Invented.', value_from_resume: 'Ran a 200-person organisation' },
]).then((result) => {
    // An accusation about a named person with nothing behind it must not reach a
    // recruiter.
    assert.deepEqual(result.red_flags, []);
    assert.equal(result.red_flags_dropped, 2);
    assert.notEqual(result.needs_human_review, true);
}));

// A red flag is shown only when it FIRED against a risk check the rubric has, with
// quoted evidence, and once. A verified quote alone is not enough: the model can attach a real sentence
// from the resume to a flag that names no risk check at all (or a requirement, or nothing), and that
// flag would be listed as a concern and summon a human for a risk nobody defined.
test('a flag that names no risk check of this rubric is dropped even with a real quote', () => withFlags([
    { rule_id: 'RF-INVENTED', note: 'Invented risk.', value_from_resume: 'Partnered with product and design teams to scope roadmap' },
    { rule_id: null, note: 'No rule at all.', value_from_resume: 'Partnered with product and design teams to scope roadmap' },
    { note: 'No rule key.', value_from_resume: 'Partnered with product and design teams to scope roadmap' },
]).then((result) => {
    assert.deepEqual(result.red_flags, []);
    assert.equal(result.red_flags_dropped, 3);
    assert.notEqual(result.needs_human_review, true, 'nothing fired, so nobody is summoned');
}));

test('a flag naming a requirement (not a risk check) is dropped', () => withFlags([
    { rule_id: 'P1', note: 'Not a risk check.', value_from_resume: 'Partnered with product and design teams to scope roadmap' },
]).then((result) => {
    assert.deepEqual(result.red_flags, []);
    assert.equal(result.red_flags_dropped, 1);
}));

test('the same risk check reported twice fires once, so its penalty is never counted twice', async () => {
    const flag = { rule_id: '$RF', note: 'Describes contribution rather than ownership.', value_from_resume: 'Partnered with product and design teams to scope roadmap' };
    const result = await withFlags([flag, { ...flag, note: 'Same pattern, worded again.' }]);
    assert.equal(result.red_flags.length, 1);
    assert.equal(result.red_flags[0].note, 'Describes contribution rather than ownership.');
});

test('the resume\'s claimed years, repeated as fact by the model, become the dated figure in every generated sentence', async () => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS: { ...JD_ANALYSIS, red_flags: ['Coordination language, no ownership'] }, RUBRIC_BUILD: RF_RUBRIC }),
    });
    const { ruleId, p0RuleId } = ids(compiled);
    const flagRuleId = compiled.config.rubric_dsl.rules.find((r) => r.type === 'red_flag').rule_id;
    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: {
            fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME,
            structured: { total_experience_years: 5.2, total_experience_source: 'role_dates', stated_experience_years: 4 },
        },
        escalation: { enabled: false },
        runCall: async ({ callType }) => callType === 'RESUME_LENS'
            ? { data: [{ file_name: 'jane.pdf', ownership_arc: 'Four years total, all as an individual contributor.' }], model: 'f', provider: 'f', latencyMs: 1 }
            : {
                data: scoreResponse({
                    baselineVerdict: 'pass', p0Verdict: 'pass', ruleId, p0RuleId,
                    extra: {
                        reasoning: 'Four years total and no ownership.',
                        red_flags_found: [{ rule_id: flagRuleId, note: 'Four years of backend roles, none owned.', value_from_resume: 'Partnered with product and design teams to scope roadmap' }],
                    },
                }),
                model: 'f', provider: 'f', latencyMs: 1,
            },
    });
    assert.match(result.reasoning, /5\.2 years total/);
    assert.doesNotMatch(result.reasoning, /Four years/);
    assert.equal(result.red_flags[0].note, '5.2 years of backend roles, none owned.');
    assert.equal(result.red_flags[0].evidence_quote, 'Partnered with product and design teams to scope roadmap', 'the quote is verbatim');
    assert.match(JSON.stringify(result.lens_json), /5\.2 years total/);
});

test('no red flags leaves a clean candidate clean', () => withFlags([]).then((result) => {
    assert.deepEqual(result.red_flags, []);
    assert.equal(result.red_flags_dropped, 0);
    assert.equal(result.confidence, 'high');
}));

test('a computed score near the P0 threshold triggers a second opinion', async () => {
    // The model's own numbers can look settled while the computed score sits on the
    // threshold. The published number is the one whose stability matters.
    //
    // Two p0 signals at 50/50: pass + partial computes to exactly 75, ON the
    // threshold — the model meanwhile claims a confident 88. Nothing else here
    // is borderline (no needs_review, confidence high, model score outside the
    // band), so only the computed-threshold check can be what buys the second
    // pass.
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({
            JD_ANALYSIS: { ...JD_ANALYSIS, p0_signals: ['Owned a service end to end', 'Ran on-call for it'] },
            RUBRIC_BUILD: {
                ...RUBRIC,
                scoring_rubric: {
                    ...RUBRIC.scoring_rubric,
                    p0_weights: [
                        { signal: 'Owned a service end to end', weight: 50, jd_quote: 'owned a service end to end' },
                        { signal: 'Ran on-call for it', weight: 50, jd_quote: 'run on-call for it' },
                    ],
                },
            },
        }),
    });
    const { ruleId } = ids(compiled);
    const [p0A, p0B] = compiled.config.rubric_dsl.rules.filter((r) => r.type === 'p0').map((r) => r.rule_id);
    let scoreCalls = 0;
    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: async ({ callType }) => {
            if (callType === 'RESUME_LENS') {
                return { data: [{ file_name: 'jane.pdf', ownership_arc: 'x' }], model: 'f', provider: 'f', latencyMs: 1 };
            }
            scoreCalls += 1;
            return {
                data: scoreResponse({
                    baselineVerdict: 'pass', p0Verdict: 'pass', ruleId, p0RuleId: p0A,
                    extra: {
                        confidence: 'high',
                        overall_score: 88, p0_score: 88, classification: 'P0',
                        field_matches: [
                            { rule_id: ruleId, match: 'pass', criteria_checked: '3 years backend', value_from_resume: 'Owned the payments service end to end for four years' },
                            { rule_id: p0A, match: 'pass', criteria_checked: 'Owned a service end to end', value_from_resume: 'Owned the payments service end to end' },
                            { rule_id: p0B, match: 'partial', criteria_checked: 'Ran on-call for it', value_from_resume: 'Mentored several engineers on distributed systems design and incident response' },
                        ],
                    },
                }),
                model: 'f', provider: 'f', latencyMs: 1,
            };
        },
    });
    assert.equal(result.p0_score, 75, 'fixture sanity: pass + partial at 50/50 sits on the threshold');
    assert.equal(scoreCalls, 3, 'a borderline computed score must buy a second opinion (majority of three)');
    assert.equal(result.second_opinion.ran, true);
    assert.match(result.second_opinion.reason, /threshold/);
});

// ── criteria_checked rubric-fill, exercised through the real pipeline ──────
//
// Every mocked CANDIDATE_SCORE response elsewhere in this file supplies
// criteria_checked, but the scoring prompt does not ask for it, so the fallback in
// scorePayloadSlimmer's rehydrateFieldMatches is the normal path. This proves the
// fill reaches the final result through compileRubric -> scoreCandidate -> gates.

test('when the model omits criteria_checked entirely, the final result carries the rubric text instead of a blank', async () => {
    const compiled = await compiledRubric();
    const { ruleId, p0RuleId } = ids(compiled);

    const baselineRule = compiled.config.rubric_dsl.rules.find((r) => r.type === 'baseline');
    const p0Rule = compiled.config.rubric_dsl.rules.find((r) => r.type === 'p0');
    assert.ok(baselineRule.description, 'fixture sanity: the compiled rubric must carry description text');
    assert.ok(p0Rule.description, 'fixture sanity: the compiled rubric must carry description text');

    // Built inline rather than via scoreResponse(): scoreResponse hardcodes
    // criteria_checked on every field_match, which is exactly the shape this
    // test must NOT have — the model here sends nothing for that field at all.
    const responseWithoutCriteriaChecked = {
        results: [{
            candidate_name: 'Jane Doe',
            baseline_pass: true,
            p0_score: 80,
            overall_score: 80,
            classification: 'P0',
            confidence: 'high',
            field_matches: [
                {
                    rule_id: ruleId,
                    match: 'pass',
                    value_from_resume: 'Owned the payments service end to end for four years',
                },
                {
                    rule_id: p0RuleId,
                    match: 'pass',
                    value_from_resume: 'Owned the payments service end to end for four years',
                },
            ],
        }],
    };

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        escalation: { enabled: false },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments service.' }],
            CANDIDATE_SCORE: responseWithoutCriteriaChecked,
        }),
    });

    // Nothing about the verdict weakened by the fill: evidence still verifies
    // and the candidate still clears P0. This is purely a display-text fill.
    assert.equal(result.classification, 'P0');

    const baselineEvidence = result.evidence_items.find((e) => e.rule_id === ruleId);
    const p0Evidence = result.evidence_items.find((e) => e.rule_id === p0RuleId);

    // reason_code (evidenceGate.js) is built from criteria_checked. With the
    // model sending nothing, it must show the RUBRIC's own description text —
    // not the 'model_field_match' fallback, which only fires when the criteria
    // string is genuinely empty end to end.
    assert.equal(baselineEvidence.reason_code, baselineRule.description);
    assert.equal(p0Evidence.reason_code, p0Rule.description);
    assert.notEqual(baselineEvidence.reason_code, 'model_field_match');
    assert.notEqual(p0Evidence.reason_code, 'model_field_match');
});

// ─── What the reconciled result is allowed to SAY ──────────────────────────
//
// Reconciliation decides the verdicts. What these tests hold it to is the other
// half: the evidence those verdicts are stated in. A reconciled verdict that
// ships welded to the OTHER pass's quote, or to a quote the evidence gate could
// not find in the resume, puts a fabricated sentence in front of the human being
// asked to confirm a hiring decision — and, on a hard filter, makes that sentence
// the stated grounds for a machine rejection.

// Absent from RESUME in both wording and vocabulary, so classifyQuote can only
// return NOT_FOUND for it: the fabrication guard's own definition.
const FABRICATED_QUOTE = 'Managed a 400 person division across nine countries';
// Contiguous spans of RESUME, so they verify.
const REAL_P0_QUOTE = 'Led the migration of the checkout platform to a service oriented architecture';
const REAL_BASELINE_QUOTE = 'Owned the payments service end to end for four years';
const REAL_WEAKNESS_QUOTE = 'Comfortable working across the stack';

const jane = () => ({ fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} });

// Scripted scoring passes over the same candidate (an escalated candidate gets
// three: majority of three), each supplying its own field_matches. Built on scoreResponse: `extra` is spread last, so handing it
// `field_matches` replaces the fixture's own.
const twoPassRunCall = (matchesForPass, extraForPass = () => ({})) => {
    let scoreCalls = 0;
    const fn = async ({ callType }) => {
        if (callType === 'RESUME_LENS') {
            return { data: [{ file_name: 'jane.pdf', ownership_arc: 'x' }], model: 'f', provider: 'f', latencyMs: 1 };
        }
        scoreCalls += 1;
        return {
            data: scoreResponse({
                baselineVerdict: 'pass',
                p0Verdict: 'pass',
                ruleId: 'unused',
                p0RuleId: 'unused',
                extra: { field_matches: matchesForPass(scoreCalls), ...extraForPass(scoreCalls) },
            }),
            model: 'f', provider: 'f', latencyMs: 1,
        };
    };
    fn.calls = () => scoreCalls;
    return fn;
};

test('the merged field_match carries the evidence of the pass that supplied the verdict', () => withAlwaysMode(async () => {
    // Pass 1 says `pass` on a quote that is nowhere in
    // the resume — the evidence gate downgrades it to needs_review with
    // quote_verified false. Pass 2 says `pass` on a real one. Reconciliation keeps
    // `pass`, because the decided-and-traced verdict is the better evidenced of
    // the two — and the quote shipped with it must be pass 2's, not pass 1's.
    const compiled = await compiledRubric();
    const { ruleId, p0RuleId } = ids(compiled);

    const runCall = twoPassRunCall((n) => ([
        {
            rule_id: ruleId, match: 'pass', criteria_checked: '3 years backend',
            value_from_resume: REAL_BASELINE_QUOTE,
        },
        {
            rule_id: p0RuleId, match: 'pass', criteria_checked: 'Owned a service end to end',
            value_from_resume: n === 1 ? FABRICATED_QUOTE : REAL_P0_QUOTE,
        },
    ]));

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: jane(),
        runCall,
    });

    assert.equal(runCall.calls(), 3, 'a fabricated quote on pass 1 leaves the result unsettled');
    assert.equal(result.second_opinion.ran, true);

    const p0Match = result.field_matches.find((m) => m.rule_id === p0RuleId);
    assert.equal(p0Match.match, 'pass', 'fixture sanity: the reconciled verdict is pass 2\'s');
    assert.equal(
        p0Match.value_from_resume,
        REAL_P0_QUOTE,
        'the verdict came from pass 2, so the quote stated as its grounds must too'
    );

    // recruiterSummary reads field_matches to build whyStrong and the must-have
    // quotes, and screeningRunner persists that summary. The fabricated sentence
    // must not survive anywhere in what a human is shown.
    assert.equal(
        JSON.stringify(result).includes(FABRICATED_QUOTE),
        false,
        'a quote the gate could not find in the resume must not reach the recruiter'
    );
    assert.equal(
        JSON.stringify(result.recruiter_summary).includes(REAL_P0_QUOTE),
        true,
        'the real evidence should be what the recruiter reads'
    );
}));

test('a reconciled partial on a fabricated quote is downgraded and the quote is never presented', () => withAlwaysMode(async () => {
    // Both passes agree on `partial`, so there is no disagreement to resolve. A
    // partial IS quote-checked (evidenceGate: half the credit, same duty to quote),
    // and this one's quote is invented — so the fabrication guard fires exactly as
    // it would on a pass: needs_review, quote_verified false, and the invented
    // string must not be printed as the grounds for anything.
    const compiled = await compiledRubric();
    const { ruleId, p0RuleId } = ids(compiled);
    const runCall = twoPassRunCall(() => ([
        {
            rule_id: ruleId, match: 'pass', criteria_checked: '3 years backend',
            value_from_resume: REAL_BASELINE_QUOTE,
        },
        {
            rule_id: p0RuleId, match: 'partial', criteria_checked: 'Owned a service end to end',
            value_from_resume: FABRICATED_QUOTE,
        },
    ]));
    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: jane(),
        runCall,
    });
    assert.equal(runCall.calls(), 3);
    const p0Match = result.field_matches.find((m) => m.rule_id === p0RuleId);
    assert.equal(p0Match.match, 'needs_review', 'a partial on an invented quote is no more trustworthy than a pass on one');
    assert.equal(p0Match.value_from_resume, '');
    assert.equal(p0Match.evidence_quote, '', 'the fallback field must be blanked too, or readers just read that instead');
    // Nothing recruiter-facing may state it. (evidence_items still records it, as
    // the raw audit trail of what the model said — carrying quote_verified: false
    // right beside it, so it describes itself as unverified instead of being
    // presented as fact.)
    assert.equal(JSON.stringify(result.field_matches).includes(FABRICATED_QUOTE), false);
    assert.equal(JSON.stringify(result.recruiter_summary).includes(FABRICATED_QUOTE), false);
    assert.equal(JSON.stringify(result.baseline_failures || []).includes(FABRICATED_QUOTE), false);
    assert.equal(JSON.stringify(result.baseline_review_notes || []).includes(FABRICATED_QUOTE), false);
    const unverified = result.evidence_items.find((e) => e.rule_id === p0RuleId);
    assert.equal(unverified.quote_verified, false, 'the gate checked it and it was not there');
}));

test('a machine rejection never states its grounds in a quote the gate could not verify', () => withAlwaysMode(async () => {
    // The mirror case, and the worse one. Pass 1 fails the hard filter on a
    // fabricated quote (downgraded to needs_review); pass 2 fails it on a real one.
    // Reconciliation keeps `fail` — the decided, traced verdict — and the miss
    // stands. What it must NOT do is state that miss in pass 1's invented
    // sentence.
    const compiled = await compiledRubric();
    const { ruleId, p0RuleId } = ids(compiled);

    const runCall = twoPassRunCall((n) => ([
        {
            rule_id: ruleId, match: 'fail', criteria_checked: '3 years backend',
            value_from_resume: n === 1 ? FABRICATED_QUOTE : REAL_WEAKNESS_QUOTE,
        },
        {
            rule_id: p0RuleId, match: 'pass', criteria_checked: 'Owned a service end to end',
            value_from_resume: REAL_P0_QUOTE,
        },
    ]));

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: jane(),
        runCall,
    });

    assert.equal(runCall.calls(), 3);
    assert.equal(result.baseline_pass, false, 'fixture sanity: a substantiated hard failure is still recorded');

    const failures = (result.baseline_failures || []).join(' | ');
    assert.equal(
        failures.includes(FABRICATED_QUOTE),
        false,
        'a machine rejection must never cite an unverified quote as its grounds'
    );
    assert.ok(
        failures.includes(REAL_WEAKNESS_QUOTE),
        'it must cite the verified quote the surviving verdict actually rests on'
    );
    assert.equal(JSON.stringify(result).includes(FABRICATED_QUOTE), false);

    // The fabrication is NOT why this goes to a person, and that distinction is the
    // whole point of the assertion. The verdict rests on the quote that survived
    // reconciliation, and that one verified: a fabricated quote that was caught,
    // discarded and replaced is the evidence gate working as designed, not a
    // separate reason to doubt the result. No passFabricatedQuote flag exists and
    // none should.
    //
    // What sends it to a person is the ladder's confidence condition.
    // This fixture's model claimed `classification: 'P0'` at high confidence while
    // simultaneously marking a knockout rule `fail`. Its confidence is therefore
    // confidence in a P0 verdict — the model never claimed a rejection, the gate
    // computed one from the model's own contradictory per-rule answer. A model
    // that contradicts itself on a knockout requirement is exactly the case a
    // human should see, so the ladder holds and review stands.
    assert.equal(result.needs_human_review, true);
}));

test('a Reject the second pass retracts carries no failure text and no gate reasoning', () => withAlwaysMode(async () => {
    // Pass 1 fails the hard filter; pass 2 passes it
    // and pass 3 calls it partial. No verdict wins a majority, so the rule becomes
    // needs_review and the failure is correctly retracted. The rationale written
    // for the retracted failure must go with it — screeningRunner persists
    // baseline_failures and reasoning verbatim, and the stored record must not
    // assert a failure the engine withdrew.
    const compiled = await compiledRubric();
    const { ruleId, p0RuleId } = ids(compiled);

    const runCall = twoPassRunCall((n) => ([
        {
            // fail / pass / partial: a three-way split, so no majority settles
            // it (under two passes, pass 1 vs pass 2 was the contradiction).
            rule_id: ruleId, match: ['fail', 'pass', 'partial'][n - 1], criteria_checked: '3 years backend',
            value_from_resume: n === 1 ? REAL_WEAKNESS_QUOTE : REAL_BASELINE_QUOTE,
        },
        {
            rule_id: p0RuleId, match: 'pass', criteria_checked: 'Owned a service end to end',
            value_from_resume: REAL_P0_QUOTE,
        },
    ]));

    const result = await scoreCandidate({
        rubricConfig: asFrozenV2(compiled.config), // earlier scale: a three-way split is needs_review
        candidate: jane(),
        runCall,
    });

    assert.equal(runCall.calls(), 3);
    assert.equal(result.second_opinion.agreed, false, 'fixture sanity: pass vs fail is a real contradiction');
    assert.notEqual(result.classification, 'Reject', 'the rejection was retracted');
    assert.equal(result.baseline_pass, true);
    assert.equal(result.needs_human_review, true, 'an unresolved hard requirement is a question for a person');

    assert.deepEqual(
        result.baseline_failures || [],
        [],
        'a retracted Reject must not keep the failure list it was stated in'
    );
    assert.equal(
        /hard-filter gate/i.test(String(result.reasoning || '')),
        false,
        'nor the reasoning prefix the retracted Reject was written with'
    );
    assert.equal(
        JSON.stringify(result).includes('explicitly failed a hard baseline filter'),
        false
    );
}));

test('model_reported records what the MODEL said, not what the gate wrote over it', async () => {
    // The hard-filter gate overwrites classification / p0_score / overall_score /
    // confidence in place. model_reported must hold what the model claimed, not the
    // gate's own numbers, or score_drift reports no change on the results where the
    // drift matters most.
    const compiled = await compiledRubric();
    const { ruleId, p0RuleId } = ids(compiled);

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: jane(),
        escalation: { enabled: false },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'x' }],
            CANDIDATE_SCORE: scoreResponse({
                baselineVerdict: 'fail', p0Verdict: 'pass', ruleId, p0RuleId,
                extra: { classification: 'P0', p0_score: 82, overall_score: 78, confidence: 'high' },
            }),
        }),
    });

    assert.equal(result.baseline_pass, false, 'fixture sanity: the gate recorded a hard-filter miss');

    assert.deepEqual(result.model_reported, {
        classification: 'P0',
        p0Score: 82,
        overallScore: 78,
        confidence: 'high',
    });
    // The model said P0 and the engine, scoring the verdicts normally (the miss costs only its own
    // marks), agrees or not by score — the drift record follows the computed band.
    assert.equal(result.score_drift.classificationChanged, result.classification !== 'P0');
    assert.equal(result.score_drift.p0Delta, result.p0_score - 82);
    assert.equal(result.score_drift.overallDelta, result.overall_score - 78);
});

test('an evidence item with no rule_id survives reconciliation', () => withAlwaysMode(async () => {
    // Both reconciliation maps are keyed by rule_id, so replacing evidenceItems
    // wholesale with the reconciled set would lose an item the single-pass path
    // keeps — as needs_review, warned about by name in evidence_warnings — whenever
    // a second opinion happened to run, shifting quotesChecked and with it the
    // derived confidence.
    const compiled = await compiledRubric();
    const { ruleId, p0RuleId } = ids(compiled);

    const runCall = twoPassRunCall(() => ([
        {
            rule_id: ruleId, match: 'pass', criteria_checked: '3 years backend',
            value_from_resume: REAL_BASELINE_QUOTE,
        },
        {
            rule_id: p0RuleId, match: 'partial', criteria_checked: 'Owned a service end to end',
            value_from_resume: REAL_P0_QUOTE,
        },
        {
            // No rule_id at all — the shape the evidence gate warns about.
            match: 'pass', criteria_checked: 'Mentorship',
            value_from_resume: 'Mentored several engineers on distributed systems',
        },
    ]));

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: jane(),
        runCall,
    });

    assert.equal(runCall.calls(), 3, 'fixture sanity: a partial verdict makes this borderline');

    const orphans = result.evidence_items.filter((e) => !e.rule_id);
    assert.equal(orphans.length, 1, 'the item must survive — exactly once, not duplicated per pass');
    assert.equal(orphans[0].verdict, 'needs_review', 'and still as the undecided item the gate made it');
    assert.ok(
        (result.evidence_warnings || []).some((w) => /Missing rule_id/.test(w)),
        'the warning that names it must still have something to name'
    );

    // The rules that DID reconcile are untouched by keeping it.
    assert.ok(result.evidence_items.some((e) => e.rule_id === ruleId));
    assert.ok(result.evidence_items.some((e) => e.rule_id === p0RuleId));
}));

// ─── Strengths ─────────────────────────────────────────────────────────────
//
// Without strengths a recruiter reads only a list of what was wrong and an
// integer. Strengths are held
// to exactly the same evidence standard as red flags: a claim about a named person
// must be traceable to that person's own document.

const withStrengths = async (strengths) => {
    const compiled = await compiledRubric();
    const { ruleId, p0RuleId } = ids(compiled);
    return scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        escalation: { enabled: false },
        runCall: async ({ callType }) => callType === 'RESUME_LENS'
            ? { data: [{ file_name: 'jane.pdf', ownership_arc: 'x' }], model: 'f', provider: 'f', latencyMs: 1 }
            : {
                data: scoreResponse({
                    baselineVerdict: 'pass', p0Verdict: 'pass', ruleId, p0RuleId,
                    extra: { strengths },
                }),
                model: 'f', provider: 'f', latencyMs: 1,
            },
    });
};

test('a quote-verified strength is kept and reported', () => withStrengths([
    {
        rule_id: 'R1',
        claim: 'Owned the reconciliation platform end to end.',
        value_from_resume: 'Partnered with product and design teams to scope roadmap',
    },
]).then((result) => {
    assert.equal(result.strengths.length, 1);
    assert.equal(result.strengths[0].claim, 'Owned the reconciliation platform end to end.');
    assert.equal(result.strengths_dropped, 0);
}));

test('an UNEVIDENCED strength is discarded, exactly like an unevidenced red flag', () => withStrengths([
    { rule_id: 'R1', claim: 'Seems strong.', value_from_resume: '' },
    { rule_id: 'R2', claim: 'Invented.', value_from_resume: 'Ran a 200-person organisation' },
    { rule_id: 'R3', claim: '', value_from_resume: 'Partnered with product and design teams to scope roadmap' },
]).then((result) => {
    assert.deepEqual(result.strengths, []);
    assert.equal(result.strengths_dropped, 3);
}));

test('strengths never move the score — it stays computed from rule verdicts', () => Promise.all([
    withStrengths([]),
    withStrengths([{ rule_id: 'R1', claim: 'Owned it.', value_from_resume: 'Partnered with product and design teams to scope roadmap' }]),
]).then(([without, withOne]) => {
    assert.equal(withOne.overall_score, without.overall_score);
    assert.equal(withOne.p0_score, without.p0_score);
    assert.equal(withOne.classification, without.classification);
}));

test('a requirement miss computed from the dates is a clear miss: recorded and named, not queued', async () => {
    // The most objective miss the engine can find: 2 years against a hard 5-year
    // floor, decided by predicates.js, with no model judgement in it. A computed
    // verdict has no quote to trace, so isTraced() alone must not send it to review.
    // A clear miss is not a rejection: it is recorded and named
    // and the candidate stays in the ranked list, at the ordinary score, for the recruiter.
    const JD = {
        role: 'Senior Backend Engineer', role_type: 'engineering',
        role_context: { seniority_level: 'senior' }, one_liner: 'x',
        baseline_signals: ['5+ years'], p0_signals: ['Owned a service'],
        red_flags: [], gap_questions: [], jd_quality_score: 8,
    };
    const RUBRIC_WITH_PREDICATE = {
        final_evaluation_prompt: 'Evaluate.', scoring_calibration: {},
        required_resume_fields: ['name', 'work_experience', 'total_experience_years'],
        scoring_rubric: {
            baseline_checks: [{
                check: 'At least 5 years of experience', reject_if_missing: true,
                evaluator: 'deterministic',
                predicate: { type: 'min_years', field: 'total_experience_years', value: 5 },
            }],
            p0_weights: [{ signal: 'Owned a service', weight: 100, jd_quote: 'owned a service end to end' }],
            red_flag_checks: [],
        },
        screening_summary: 'x',
    };

    const compiled = await compileScored({
        jdText: JD_TEXT,
        // Where a years knockout's threshold comes from (knockouts.js).
        jobFacts: { minExperience: 5 },
        runCall: scriptedRunCall({ JD_ANALYSIS: JD, RUBRIC_BUILD: RUBRIC_WITH_PREDICATE }),
    });
    const p0RuleId = compiled.config.rubric_dsl.rules.find((r) => r.type === 'p0').rule_id;

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: {
            fileName: 'jane.pdf', name: 'Jane Doe',
            // Padded past resumeQuality's 30-word MIN_WORDS_EXTRACTABLE floor: below it the
            // resume is flagged `documentTooThin`, which trips the clear-miss ladder's
            // separate edge-case interlock and would block the assertion below for a reason
            // unrelated to the computed verdict this test checks.
            resumeText: 'Jane Doe. Backend Engineer at Acme from 2023-01 to 2024-12. '
                + 'Built billing services. Worked on payment reconciliation pipelines '
                + 'and mentored one junior engineer during that time. Partnered with '
                + 'the finance team on the monthly close process and wrote automated '
                + 'tests for the reconciliation service.',
            structured: {
                name: 'Jane Doe',
                total_experience_years: 2,
                work_experience: [{
                    company: 'Acme', role: 'Backend Engineer',
                    start_date: '2023-01', end_date: '2024-12',
                }],
            },
        },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Built billing.' }],
            CANDIDATE_SCORE: {
                results: [{
                    candidate_name: 'Jane Doe', baseline_pass: true, p0_score: 60,
                    overall_score: 60, classification: 'Baseline', confidence: 'high',
                    reasoning: 'x',
                    field_matches: [{
                        rule_id: p0RuleId, match: 'pass', criteria_checked: 'ownership',
                        value_from_resume: 'Built billing services',
                    }],
                }],
            },
        }),
    });

    assert.equal(result.baseline_pass, false, 'the miss is recorded; it is not a band');
    assert.equal(result.needs_human_review, undefined,
        'a miss the engine computed itself needs no human to confirm the arithmetic');
    assert.ok(result.baseline_review_notes.some((n) => /^Requirement not met: .*\(2 years computed, 5 required: 3 years short\)\. Only its marks were withheld; the recruiter decides\.$/.test(n)),
        JSON.stringify(result.baseline_review_notes));
});

// ── Knockouts from job fields; rules trace to the JD ─────────────────────────

test('a compile keeps no model-judged knockout; the one knockout is the job minimum, in both copies', async () => {
    const { hardFilterRules } = require('./rubricCompiler');
    // RUBRIC's own baseline check and p0 signal carry no PARTIAL-if descriptor; here
    // the model-judged knockout is demoted to a scored must-have and stays traceable
    // (JD_TEXT contains its jd_quote), so it would otherwise trip the "no PARTIAL if"
    // advisory. That is a fixture gap, not the behaviour under test, which is the
    // demotion/added-knockout mechanics below.
    const rubricWithPartialAnchors = {
        ...RUBRIC,
        scoring_rubric: {
            ...RUBRIC.scoring_rubric,
            baseline_checks: [{
                ...RUBRIC.scoring_rubric.baseline_checks[0],
                check: 'Has hands-on backend engineering experience. PARTIAL if: some backend work, close to the bar. FAILS if: none.',
            }],
            p0_weights: [{
                ...RUBRIC.scoring_rubric.p0_weights[0],
                signal: 'Owned a service end to end. PARTIAL if: contributed heavily to a service someone else owned. FAILS if: never mentioned.',
            }],
        },
    };
    const out = await compileRubricForJob({
        jdText: JD_TEXT,
        jobFacts: { minExperience: 3 },
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: rubricWithPartialAnchors }),
    });
    const rules = out.config.rubric_dsl.rules;
    const judged = rules.find((r) => r.type === 'baseline' && r.evaluator === 'llm');
    assert.equal(judged.hard_filter, false, 'the model-judged knockout is a scored must-have now');
    assert.deepEqual(out.consensus.structuredKnockouts.demoted, [judged.rule_id]);
    // hardFilterRules is what applies a knockout at scoring time; it reads the second copy.
    assert.deepEqual(hardFilterRules(out.config).map((r) => r.ruleId), out.consensus.structuredKnockouts.added);
    const added = rules.find((r) => r.rule_id === out.consensus.structuredKnockouts.added[0]);
    assert.equal(added.predicate.value, 3);
    // The demoted rule joined the pools the way compile places any must-have.
    assert.deepEqual(out.warnings, []);
    // The scorer's stored brief does not call the demoted rule a hard filter
    // (the job-field knockout is computed, so the model is never shown it).
    assert.match(out.config.final_evaluation_prompt, /HARD FILTERS: none\./);
});

test('the job minimum is enforced on arithmetic when the model wrote no years rule at all', async () => {
    const onlyP0 = { ...RUBRIC, scoring_rubric: { ...RUBRIC.scoring_rubric, baseline_checks: [] } };
    const compiled = await compileRubricForJob({
        jdText: JD_TEXT,
        jobFacts: { minExperience: 5 },
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: onlyP0 }),
    });
    const p0RuleId = compiled.config.rubric_dsl.rules.find((r) => r.type === 'p0').rule_id;
    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: {
            fileName: 'jane.pdf', name: 'Jane Doe',
            resumeText: 'Jane Doe. Backend Engineer at Acme from 2023-01 to 2024-12. '
                + 'Built billing services. Worked on payment reconciliation pipelines '
                + 'and mentored one junior engineer during that time. Partnered with '
                + 'the finance team on the monthly close process and wrote automated '
                + 'tests for the reconciliation service.',
            structured: {
                name: 'Jane Doe', total_experience_years: 2,
                work_experience: [{ company: 'Acme', role: 'Backend Engineer', start_date: '2023-01', end_date: '2024-12' }],
            },
        },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Built billing.' }],
            CANDIDATE_SCORE: { results: [{
                candidate_name: 'Jane Doe', baseline_pass: true, p0_score: 60, overall_score: 60,
                classification: 'Baseline', confidence: 'high', reasoning: 'x',
                field_matches: [{ rule_id: p0RuleId, match: 'pass', criteria_checked: 'ownership', value_from_resume: 'Built billing services' }],
            }] },
        }),
    });
    assert.equal(result.baseline_pass, false);
    assert.notEqual(result.classification, 'Reject');
    assert.equal(result.needs_human_review, undefined, 'the job said 5 years; the dates say 2');
});

test('a rule citing a line the JD does not contain starts disabled, with the reason on it', async () => {
    const invented = { ...RUBRIC, scoring_rubric: { ...RUBRIC.scoring_rubric, p0_weights: [
        { signal: 'Owned a service end to end', weight: 50, jd_quote: 'owned a service end to end' },
        { signal: 'Product company background', weight: 50, jd_quote: 'at a product company, not services firms' },
    ] } };
    const out = await compileRubricForJob({ jdText: JD_TEXT, runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: invented }) });
    const rule = out.config.rubric_dsl.rules.find((r) => /Product company/.test(r.description));
    assert.equal(rule.status, 'disabled');
    assert.match(rule.disabled_reason, /not in the job description/);
    assert.deepEqual(out.consensus.untraceable, [rule.rule_id]);
});

test('a description too vague to screen is refused as a DomainError the API can render', async () => {
    // The API error handler passes a message through to the client only for
    // name === 'DomainError'. A plain Error hits the generic branch and the
    // recruiter reads "Something went wrong. Please try again." -- so the
    // carefully-written list of unscreenable phrases never reaches the one
    // person who can act on it.
    await assert.rejects(
        () => compileRubricForJob({
            jdText: 'We want a rockstar who is passionate about synergy.',
            runCall: scriptedRunCall({
                JD_ANALYSIS: {
                    role: 'Rockstar', role_type: 'unknown', role_context: {},
                    one_liner: 'x', baseline_signals: [], p0_signals: [],
                    red_flags: [], gap_questions: [], jd_quality_score: 2,
                    vague_requirements: ['rockstar', 'passionate about synergy'],
                },
            }),
        }),
        (err) => {
            assert.equal(err.name, 'DomainError');
            assert.equal(err.code, 'JD_QUALITY_TOO_LOW');
            assert.equal(err.status, 422);
            assert.match(err.message, /rockstar/);
            return true;
        }
    );
});

// ── Clear-miss ladder: confidence and margin ────────────────────────────────────
//
// A miss skips the Review Queue only when it is certain and wide (10 years
// required and the resume has 6 or 7), or the candidate is unrelated to the role.

const MARGIN_JD = {
    role: 'Principal Engineer', role_type: 'engineering',
    role_context: { seniority_level: 'principal' }, one_liner: 'x',
    baseline_signals: ['10+ years'], p0_signals: ['Owned a service'],
    red_flags: [], gap_questions: [], jd_quality_score: 8,
};

const MARGIN_RUBRIC = {
    final_evaluation_prompt: 'Evaluate.', scoring_calibration: {},
    required_resume_fields: ['name', 'work_experience', 'total_experience_years'],
    scoring_rubric: {
        baseline_checks: [{
            check: 'At least 10 years of experience', reject_if_missing: true,
            evaluator: 'deterministic',
            predicate: { type: 'min_years', field: 'total_experience_years', value: 10 },
        }],
        p0_weights: [{ signal: 'Owned a service', weight: 100, jd_quote: 'owned a service end to end' }],
        red_flag_checks: [],
    },
    screening_summary: 'x',
};

// >= 30 words, or resumeQuality's documentTooThin floor raises an edge-case flag
// and keeps the miss queued for a reason unrelated to what these tests measure.
const MARGIN_RESUME = 'Jane Doe. Backend Engineer at Acme. Built billing services and worked on '
    + 'payment reconciliation pipelines, mentoring one junior engineer during that time. Partnered '
    + 'with the finance team on the monthly close process and wrote automated tests for the '
    + 'reconciliation service every quarter.';

// The dates must agree with total_experience_years. A resume claiming nine years
// over a six-year work history is a genuine inconsistency, and it routes to a
// human on that ground alone — which would make a margin test pass for the wrong
// reason.
const scoreWithExperience = async ({ years, startDate }) => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        jobFacts: { minExperience: 10 },
        runCall: scriptedRunCall({ JD_ANALYSIS: MARGIN_JD, RUBRIC_BUILD: MARGIN_RUBRIC }),
    });
    const p0RuleId = compiled.config.rubric_dsl.rules.find((r) => r.type === 'p0').rule_id;

    return scoreCandidate({
        rubricConfig: compiled.config,
        candidate: {
            fileName: 'jane.pdf', name: 'Jane Doe', resumeText: MARGIN_RESUME,
            structured: {
                name: 'Jane Doe',
                total_experience_years: years,
                work_experience: [{
                    company: 'Acme', role: 'Backend Engineer',
                    start_date: startDate, end_date: '2024-01',
                }],
            },
        },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Built billing.' }],
            CANDIDATE_SCORE: {
                results: [{
                    candidate_name: 'Jane Doe', baseline_pass: true, p0_score: 60,
                    overall_score: 60, classification: 'Baseline', confidence: 'high',
                    reasoning: 'x',
                    field_matches: [{
                        rule_id: p0RuleId, match: 'pass', criteria_checked: 'ownership',
                        value_from_resume: 'Built billing services',
                    }],
                }],
            },
        }),
    });
};

test('a wide computed miss lowers the score and is not queued; it is never called a rejection', async () => {
    // Six years against a ten-year floor: a shortfall ratio of 0.40, a clear-cut miss.
    const result = await scoreWithExperience({ years: 6, startDate: '2018-01' });

    assert.equal(result.baseline_pass, false, 'the miss is recorded');
    assert.notEqual(result.classification, 'Reject', 'and it is not a band of its own');
    assert.equal(result.needs_human_review, undefined,
        'four years short of a ten-year floor needs no human to confirm the arithmetic');
    // The note says what happened — only that requirement's marks were withheld and the
    // recruiter decides — not that the score was lowered as a whole, and never that a machine rejected anyone.
    // "10+ years of experience" is the one years rule's own name (knockouts.ensureOneYearsRule), not the model's wording.
    assert.ok(result.baseline_review_notes.includes(
        'Requirement not met: 10+ years of experience (6 years computed, 10 required: 4 years short). Only its marks were withheld; the recruiter decides.'
    ), JSON.stringify(result.baseline_review_notes));
    const reason = result.review_reasons.find((r) => r.code === 'requirement_not_met');
    assert.ok(reason, result.review_reasons.map((r) => r.code).join(','));
    assert.equal(reason.forces_review, false, 'a clear miss is not queued');
    assert.ok(!result.review_reasons.some((r) => r.code === 'machine_reject'));
    // The years floor is a hard requirement that ALSO holds marks (knockouts.ensureOneYearsRule), and a lone years rule holds at
    // most 10% of the score (knockouts.js LONE_YEARS_MAX_SHARE): weight 11.11 against the P0 pool's 100. 4.0 years short is the
    // last step that still earns marks (x0.25, yearsGap.js), so it keeps 2.78 of 11.11, and the ownership rule passed, so the
    // candidate earned the whole P0 pool: (100 + 2.78) / 111.11 = 93. It still reads Not met (more than 2 years short) and the
    // miss is still recorded and named; only the size of the cut follows the gap.
    assert.equal(result.score_metrics.realized_score, 93);
    assert.equal(result.p0_score, 93);
    // 93 clears this fixture's P0 threshold (75) and it sets no must-have credit floor, so the band is P0. That is intended
    // (docs/ATS_SCORING_STRATEGY.md): a candidate strong everywhere else can still read Strong
    // match with the miss named beside the score; the recruiter decides. On the v3 scale the
    // sort key is the headline itself, so 93.
    assert.equal(result.overall_score, 93, 'the new scale does not remap the headline (scoreModel SCORE_SCALE_VERSION)');
    assert.equal(result.score_metrics.per_rule.find((r) => r.years_gap).verdict, 'fail', 'Not met beyond 2 years short, with its graded credit stored beside it');
});

test('a near computed miss goes to a human', async () => {
    // Nine years against the same ten-year floor: a shortfall of 0.10. The
    // arithmetic is every bit as certain as the six-year case -- what differs is
    // that being one year short of a stated floor is a conversation a recruiter
    // may well want to have, and four years short is not.
    const result = await scoreWithExperience({ years: 9, startDate: '2015-01' });

    assert.equal(result.baseline_pass, false, 'the miss is still recorded');
    assert.equal(result.needs_human_review, true,
        'a one-year miss on a ten-year floor is exactly what a person should see');
    const reason = result.review_reasons.find((r) => r.code === 'requirement_not_met');
    assert.equal(reason.forces_review, true);
    assert.ok(result.baseline_review_notes.some((n) => n.startsWith(
        'Requirement not met: 10+ years of experience (9 years computed, 10 required: 1 year short). Only its marks were withheld; the recruiter decides.'
    ) && /narrow/.test(n)), JSON.stringify(result.baseline_review_notes));
});

// ── The ATS never rejects by itself (docs/ATS_SCORING_STRATEGY.md) ───────────

const NARROW_STRONG_RUBRIC = {
    ...MARGIN_RUBRIC,
    scoring_rubric: {
        ...MARGIN_RUBRIC.scoring_rubric,
        p0_weights: [
            { signal: 'Owned a service', weight: 80, jd_quote: 'owned a service end to end' },
            { signal: 'Mentored engineers', weight: 20, jd_quote: 'mentored engineers on distributed systems' },
        ],
    },
};

const scoreNarrowStrong = async ({ years, startDate }) => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        jobFacts: { minExperience: 10 },
        runCall: scriptedRunCall({ JD_ANALYSIS: MARGIN_JD, RUBRIC_BUILD: NARROW_STRONG_RUBRIC }),
    });
    const [owned, mentored] = compiled.config.rubric_dsl.rules.filter((r) => r.type === 'p0')
        .sort((a, b) => b.weight - a.weight);
    return scoreCandidate({
        rubricConfig: compiled.config,
        candidate: {
            fileName: 'jane.pdf', name: 'Jane Doe', resumeText: MARGIN_RESUME,
            structured: {
                name: 'Jane Doe', total_experience_years: years,
                work_experience: [{ company: 'Acme', role: 'Backend Engineer', start_date: startDate, end_date: '2024-01' }],
            },
        },
        escalation: { enabled: false },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Built billing.' }],
            CANDIDATE_SCORE: {
                results: [{
                    candidate_name: 'Jane Doe', baseline_pass: true, p0_score: 80,
                    overall_score: 80, classification: 'Baseline', confidence: 'high', reasoning: 'x',
                    field_matches: [
                        { rule_id: owned.rule_id, match: 'pass', criteria_checked: 'ownership', value_from_resume: 'Built billing services' },
                        { rule_id: mentored.rule_id, match: 'fail', criteria_checked: 'mentoring', value_from_resume: 'Built billing services' },
                    ],
                }],
            },
        }),
    });
};

// Every string a recruiter can be shown for this result, joined.
const shownText = (result) => [
    result.reasoning,
    ...(result.baseline_failures || []),
    ...(result.baseline_review_notes || []),
    ...(result.evidence_warnings || []),
    ...(result.review_reasons || []).flatMap((r) => [r.label, r.detail]),
    JSON.stringify(result.recruiter_summary || {}),
].join(' | ');

test('strong but narrowly short: realised 80 headlines at 80, not 23, and a person sees it', async () => {
    const result = await scoreNarrowStrong({ years: 9, startDate: '2015-01' });
    // The rubric found 80 of the 100 P0 points, and the years miss cuts only the years rule's own marks. The lone years rule
    // weighs 11.11 (LONE_YEARS_MAX_SHARE) and one year short is x0.9 (yearsGap.js), so it keeps 10 of 11.11:
    // (80 + 10) / 111.11 = 81. The miss is named and priced by its own rule, nothing else.
    assert.equal(result.score_metrics.realized_score, 81, 'fixture sanity: the P0 rules found 80 of their 100, and the years rule 10 of its 11.11 (one year short, x0.9)');
    assert.equal(result.p0_score, 81, 'the ordinary headline, not one scaled down to round(80 x 29 / 100) = 23');
        assert.notEqual(result.classification, 'Reject');
    assert.equal(result.needs_human_review, true, 'a narrow miss is uncertain, so it is queued');
});

test('a missed requirement ranks by what the rubric found, exactly like everyone else', async () => {
    const strong = await scoreNarrowStrong({ years: 6, startDate: '2018-01' });
    const thin = await scoreWithExperience({ years: 6, startDate: '2018-01' });
    const { headlineScore } = require('./headlineScore');
    // Realised 80 and realised 100: the order follows realised, whichever number is read, and headlineScore
    // reads the same number the list sorts by.
    assert.ok(thin.score_metrics.realized_score > strong.score_metrics.realized_score);
    assert.ok(thin.overall_score > strong.overall_score);
    for (const r of [strong, thin]) {
        const h = headlineScore({ p0Score: r.p0_score, classification: r.classification });
        assert.equal(h.p0Score, r.p0_score);
        assert.notEqual(h.bandLabel, 'Low match', 'the low band belongs to older stored rows');
    }
});

test('no string a recruiter can be shown for a missed requirement says reject', async () => {
    const results = [
        await scoreWithExperience({ years: 6, startDate: '2018-01' }), // clear computed miss
        await scoreWithExperience({ years: 9, startDate: '2015-01' }), // narrow computed miss
        await scoreWithModelConfidence('high'),                         // model-judged miss
    ];
    for (const result of results) {
        assert.equal(result.baseline_pass, false, 'fixture sanity: a missed requirement');
        const text = shownText(result);
        assert.doesNotMatch(text, /reject/i, text);
        // Nothing says the score as a whole was lowered; only the requirement's marks are.
        assert.doesNotMatch(text, /score (was )?lowered/i, text);
    }
});

const scoreWithModelConfidence = async (confidence) => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });
    const baselineId = compiled.config.rubric_dsl.rules.find((r) => r.type === 'baseline').rule_id;
    const p0Id = compiled.config.rubric_dsl.rules.find((r) => r.type === 'p0').rule_id;

    return scoreCandidate({
        rubricConfig: compiled.config,
        candidate: {
            fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME,
            structured: {
                name: 'Jane Doe',
                total_experience_years: 4,
                work_experience: [{
                    company: 'Acme', role: 'Staff Engineer',
                    start_date: '2020-01', end_date: '2024-01',
                }],
            },
        },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }],
            CANDIDATE_SCORE: {
                results: [{
                    candidate_name: 'Jane Doe', baseline_pass: false, p0_score: 20,
                    overall_score: 10, classification: 'Reject', confidence,
                    reasoning: 'Falls short of the backend bar.',
                    field_matches: [
                        {
                            rule_id: baselineId, match: 'fail', criteria_checked: '3 years backend',
                            value_from_resume: 'Owned the payments service end to end for four years',
                        },
                        {
                            rule_id: p0Id, match: 'fail', criteria_checked: 'ownership',
                            value_from_resume: 'Led the migration of the checkout platform',
                        },
                    ],
                }],
            },
        }),
    });
};

test("a model-driven reject needs the model's own high confidence", async () => {
    // There is no arithmetic behind this one: the only evidence is that a language
    // model read the resume and said so. hardFilterGate stamps every
    // substantiated miss 'low' after the fact, so the only honest reading of
    // "was the model sure?" is the claim it made BEFORE the gate touched it.
    const result = await scoreWithModelConfidence('medium');

    assert.equal(result.baseline_pass, false);
    assert.notEqual(result.classification, 'Reject');
    assert.equal(result.needs_human_review, true,
        'a model that was only moderately sure does not get to skip the human');
});

test('a model-driven reject at high confidence still goes to a human', async () => {
    // A verified quote and a confident model prove the words exist, not that the
    // judgment is right. Only a computed failure skips review.
    const result = await scoreWithModelConfidence('high');

    assert.equal(result.baseline_pass, false);
    assert.notEqual(result.classification, 'Reject');
    assert.equal(result.needs_human_review, true);
    assert.equal(result.model_claimed.confidence, 'high',
        'fixture sanity: the PRE-gate claim is what the ladder read');
    assert.equal(result.confidence, 'low',
        'fixture sanity: and the post-gate field is stamped low, which is why it cannot be used');
});

// ── The must-have credit floor ─────────────────────────────────────────────────

test('the must-have credit floor is the stated 60%', () => {
    assert.equal(MIN_MUST_HAVE_CREDIT_FOR_CLEAR_MISS, 0.60);
    assert.equal(MIN_SHORTFALL_RATIO_FOR_CLEAR_MISS, 0.30);
});

test('a candidate below the must-have floor is substantiated as unrelated', () => {
    // 0.577 and 0.615 are the two achievable credit values either side of the
    // floor in a set of 97 stored score rows, so they are what the boundary has to
    // separate.
    const decided = (credit) => ({ mustHaveCredit: credit, mustHaveWeight: 30, mustHaveEvaluatedWeight: 30 });

    assert.equal(mustHaveCreditSubstantiatesMiss(decided(0.577)), true);
    assert.equal(mustHaveCreditSubstantiatesMiss(decided(0.615)), false);
    assert.equal(mustHaveCreditSubstantiatesMiss(decided(0.6)), false, 'the floor itself clears it');
    assert.equal(mustHaveCreditSubstantiatesMiss(decided(0)), true);
});

test('an unmeasurable must-have credit never substantiates a rejection', () => {
    // `null < 0.60` is TRUE in JavaScript. A rubric with no graded must-have rules
    // has a null must-have credit, which is common in stored rows. A bare
    // comparison would skip review for every such candidate on a quantity that does
    // not exist, which is the exact inversion of what this floor is for.
    const shape = (credit) => ({ mustHaveCredit: credit, mustHaveWeight: 30, mustHaveEvaluatedWeight: 30 });

    assert.equal(mustHaveCreditSubstantiatesMiss(shape(null)), false);
    assert.equal(mustHaveCreditSubstantiatesMiss(shape(undefined)), false);
    assert.equal(mustHaveCreditSubstantiatesMiss(shape(NaN)), false);
    assert.equal(mustHaveCreditSubstantiatesMiss({}), false);
    assert.equal(mustHaveCreditSubstantiatesMiss(null), false);
    assert.equal(
        mustHaveCreditSubstantiatesMiss({ mustHaveCredit: 0.2, mustHaveWeight: 0, mustHaveEvaluatedWeight: 0 }),
        false,
        'no must-have pool at all is not a candidate scoring zero on one'
    );
});

test('an undecided must-have keeps the floor from firing', () => {
    // The credit fraction charges an undecided must-have as zero, deliberately: an
    // unanswered requirement is not a satisfied one. That is right for scoring and
    // wrong for skipping review, because it turns "we could not read
    // this" into "they do not have it". In one set of stored rows, 8 of the 43
    // below 0.60 were below it ONLY because of an undecided rule.
    const withUndecided = {
        mustHaveCredit: 0.5,            // 15 earned of 30 total
        mustHaveWeight: 30,
        mustHaveEvaluatedWeight: 22.5,  // one 7.5-weight must-have never answered
    };

    assert.equal(mustHaveCreditSubstantiatesMiss(withUndecided), false);
    assert.equal(
        mustHaveCreditSubstantiatesMiss({ ...withUndecided, mustHaveEvaluatedWeight: 30 }),
        true,
        'and the same credit DOES substantiate it once every must-have was answered'
    );
});

test('a thin resume is scored without paying for a resume-lens read', async () => {
    // Scoring a thin resume rather than refusing it is right -- "we could not read
    // your file" is a different message to a candidate than "you did not meet the
    // bar". But the lens is a second INTERPRETIVE read, and there is nothing to
    // interpret in a handful of lines, so a junk upload must not pay for one.
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });

    const seen = [];
    const trackingRunCall = async (args) => {
        seen.push(args.callType);
        return scriptedRunCall({
            RESUME_LENS: [{ file_name: 'thin.pdf', ownership_arc: 'x' }],
            CANDIDATE_SCORE: {
                results: [{
                    candidate_name: 'Ravi Kumar', baseline_pass: false, p0_score: 0,
                    overall_score: 0, classification: 'Reject', confidence: 'low',
                    reasoning: 'Nothing to assess.', field_matches: [],
                }],
            },
        })(args);
    };

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: {
            fileName: 'thin.pdf', name: 'Ravi Kumar',
            resumeText: 'Software engineer. Java and Python. Backend roles.',
            structured: {},
        },
        runCall: trackingRunCall,
    });

    assert.equal(seen.includes('RESUME_LENS'), false,
        'a thin document must not buy an interpretive second read');
    assert.ok(result.classification, 'it is still scored, not refused');
    assert.equal(result.needs_human_review, true);
    assert.equal(result.lens_degraded, true,
        'and the skip is RECORDED, so the confidence cap for a missing lens still applies');
});

test('a resume with enough to read still buys its lens', async () => {
    // The guard must not quietly become "skip the lens for everyone". RESUME is
    // ~70 words and is exactly the ordinary case.
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });

    const seen = [];
    const trackingRunCall = async (args) => {
        seen.push(args.callType);
        return scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }],
            CANDIDATE_SCORE: {
                results: [{
                    candidate_name: 'Jane Doe', baseline_pass: true, p0_score: 70,
                    overall_score: 70, classification: 'Baseline', confidence: 'high',
                    reasoning: 'x', field_matches: [],
                }],
            },
        })(args);
    };

    await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: trackingRunCall,
    });

    assert.equal(seen.includes('RESUME_LENS'), true);
});

// ── Weight 0 means the rule is not taken into consideration — anywhere ───────

test('a scored rule at weight 0 is not sent to the model, gets no verdict, and moves nothing', async () => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({
            JD_ANALYSIS: { ...JD_ANALYSIS, p0_signals: ['Owned a service end to end', 'Wrote a Rust blog'] },
            RUBRIC_BUILD: {
                ...RUBRIC,
                scoring_rubric: {
                    ...RUBRIC.scoring_rubric,
                    p0_weights: [
                        { signal: 'Owned a service end to end', weight: 90, jd_quote: 'owned a service end to end' },
                        { signal: 'Wrote a Rust blog', weight: 10, jd_quote: 'written a Rust blog' },
                    ],
                },
            },
        }),
    });
    const { ruleId } = ids(compiled);
    const [p0A, p0B] = compiled.config.rubric_dsl.rules.filter((r) => r.type === 'p0').map((r) => r.rule_id);
    // The recruiter zeroes the blog rule (what rubricOverlay writes after the edit).
    compiled.config.rubric_dsl.rules.find((r) => r.rule_id === p0B).weight = 0;

    let shownRules = null;
    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        escalation: { enabled: false },
        runCall: async ({ callType, prompt }) => {
            if (callType === 'RESUME_LENS') {
                return { data: [{ file_name: 'jane.pdf', ownership_arc: 'x' }], model: 'f', provider: 'f', latencyMs: 1 };
            }
            shownRules = prompt;
            return {
                data: scoreResponse({
                    baselineVerdict: 'pass', p0Verdict: 'pass', ruleId, p0RuleId: p0A,
                    extra: {
                        field_matches: [
                            { rule_id: ruleId, match: 'pass', criteria_checked: '3 years backend', value_from_resume: 'Owned the payments service end to end for four years' },
                            { rule_id: p0A, match: 'pass', criteria_checked: 'Owned a service end to end', value_from_resume: 'Owned the payments service end to end' },
                        ],
                    },
                }),
                model: 'f', provider: 'f', latencyMs: 1,
            };
        },
    });

    assert.ok(shownRules.includes(p0A), 'the live rule is in the prompt');
    assert.equal(shownRules.includes(p0B), false, 'the zeroed rule is not shown to the model at all');
    assert.equal(result.evidence_items.some((e) => e.rule_id === p0B), false, 'and it has no verdict');
    assert.equal(result.score_metrics.per_rule.some((r) => r.rule_id === p0B), false, 'and no line in the arithmetic');
    assert.equal(result.p0_score, 100, 'the one live rule passed; the zeroed one moved nothing');
    assert.equal(result.score_metrics.coverage, 1, 'and it costs no coverage');
});

// ── "Not considered" reaches the evidence gate and the red-flag price ────────
//
// Two rule lists depend on whether a rule counts: the set of rules a failed check
// may stand in WITHOUT a quote, and the price the rubric puts on each red flag. A
// rule the recruiter disabled or zeroed must not widen the evidence gate, and a
// disabled risk check must not cost the candidate points. ruleScope.js is the one
// definition of "counts", and it is ADDED to each local predicate — never
// substituted for it, since it answers true for every hard filter and every red
// flag by design.

// Two p0 signals so one of them can be taken out of play without emptying the
// scored pool (a rubric whose whole pool is zero is refused elsewhere).
const twoSignalRubric = () => compileScored({
    jdText: JD_TEXT,
    runCall: scriptedRunCall({
        JD_ANALYSIS: { ...JD_ANALYSIS, p0_signals: ['Owned a service end to end', 'Ran on-call for it'] },
        RUBRIC_BUILD: {
            ...RUBRIC,
            scoring_rubric: {
                ...RUBRIC.scoring_rubric,
                p0_weights: [
                    { signal: 'Owned a service end to end', weight: 50, jd_quote: 'owned a service end to end' },
                    { signal: 'Ran on-call for it', weight: 50, jd_quote: 'run on-call for it' },
                ],
            },
        },
    }),
});

// The model returns an unquoted `fail` for `failedRuleId` and a quoted pass for
// everything else. An unquoted fail is the probe: on a rule in the weighted set
// it stands as a fail, and anywhere else it is downgraded to needs_review.
const scoreWithUnquotedFail = async (compiled, { failedRuleId, passedRuleIds }) => scoreCandidate({
    rubricConfig: compiled.config,
    candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
    escalation: { enabled: false },
    runCall: async ({ callType }) => (callType === 'RESUME_LENS'
        ? { data: [{ file_name: 'jane.pdf', ownership_arc: 'x' }], model: 'f', provider: 'f', latencyMs: 1 }
        : {
            data: {
                results: [{
                    candidate_name: 'Jane Doe',
                    baseline_pass: false,
                    p0_score: 50,
                    overall_score: 50,
                    classification: 'Baseline',
                    confidence: 'high',
                    field_matches: [
                        ...passedRuleIds.map((rule_id) => ({
                            rule_id,
                            match: 'pass',
                            criteria_checked: 'x',
                            value_from_resume: 'Owned the payments service end to end for four years',
                        })),
                        { rule_id: failedRuleId, match: 'fail', criteria_checked: 'y', value_from_resume: '' },
                    ],
                }],
            },
            model: 'f', provider: 'f', latencyMs: 1,
        }),
});

test('an unquoted fail on a rule the recruiter zeroed does not stand — it goes to a human', async () => {
    const compiled = await twoSignalRubric();
    const { ruleId } = ids(compiled);
    const [p0A, p0B] = compiled.config.rubric_dsl.rules.filter((r) => r.type === 'p0').map((r) => r.rule_id);
    compiled.config.rubric_dsl.rules.find((r) => r.rule_id === p0B).weight = 0;

    const result = await scoreWithUnquotedFail(compiled, {
        failedRuleId: p0B,
        passedRuleIds: [ruleId, p0A],
    });

    const zeroed = result.evidence_items.find((e) => e.rule_id === p0B);
    assert.ok(zeroed, 'the model answered for it, so it is in the record');
    assert.equal(zeroed.verdict, 'needs_review', 'a zeroed rule is not in the weighted pool, so its unquoted fail is not allowed to stand');
    assert.equal(zeroed.review_reasons.includes('unquoted_fail'), false, 'and it is not excused as one');
});

test('a hard-filter fail with no quote at all never stands — ruleScope is added to the weighted predicate, not substituted for it', async () => {
    // ruleIsConsidered answers true for every hard filter. Used on its own here it
    // would put the hard filter in the set of rules a fail may stand in unquoted,
    // and a recorded miss would then rest on evidence nobody verified.
    const compiled = await twoSignalRubric();
    const { ruleId } = ids(compiled);
    const [p0A, p0B] = compiled.config.rubric_dsl.rules.filter((r) => r.type === 'p0').map((r) => r.rule_id);
    const hardFilter = compiled.config.rubric_dsl.rules.find((r) => r.rule_id === ruleId);
    assert.equal(hardFilter.hard_filter, true, 'fixture sanity: the baseline check is the hard filter');

    const result = await scoreWithUnquotedFail(compiled, {
        failedRuleId: ruleId,
        passedRuleIds: [p0A, p0B],
    });

    const gate = result.evidence_items.find((e) => e.rule_id === ruleId);
    assert.equal(gate.verdict, 'needs_review', 'a rejection must never rest on an unquoted fail');
    assert.equal(gate.review_reasons.includes('unquoted_fail'), false);
    assert.notEqual(result.classification, 'Reject');
    assert.equal(result.needs_human_review, true);
});

test('a red-flag rule the recruiter disabled prices nothing; active, it prices what the rubric says', async () => {
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({
            JD_ANALYSIS: { ...JD_ANALYSIS, red_flags: ['Coordination language, no ownership'] },
            RUBRIC_BUILD: {
                ...RUBRIC,
                scoring_rubric: {
                    ...RUBRIC.scoring_rubric,
                    red_flag_checks: [{ check: 'Coordination language, no ownership', score_penalty: 10 }],
                },
            },
        }),
    });
    const flagRule = compiled.config.rubric_dsl.rules.find((r) => r.type === 'red_flag');
    assert.ok(flagRule.score_penalty > 0, 'fixture sanity: the rule carries a price');

    const scoreWithFlag = async () => {
        const { ruleId, p0RuleId } = ids(compiled);
        return scoreCandidate({
            rubricConfig: compiled.config,
            candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
            escalation: { enabled: false },
            runCall: async ({ callType }) => (callType === 'RESUME_LENS'
                ? { data: [{ file_name: 'jane.pdf', ownership_arc: 'x' }], model: 'f', provider: 'f', latencyMs: 1 }
                : {
                    data: scoreResponse({
                        baselineVerdict: 'pass', p0Verdict: 'pass', ruleId, p0RuleId,
                        extra: {
                            red_flags_found: [{
                                rule_id: flagRule.rule_id,
                                note: 'Describes contribution rather than ownership.',
                                value_from_resume: 'Partnered with product and design teams to scope roadmap',
                            }],
                        },
                    }),
                    model: 'f', provider: 'f', latencyMs: 1,
                }),
        });
    };

    const active = await scoreWithFlag();
    assert.equal(active.red_flags[0].score_penalty, flagRule.score_penalty, 'an active risk check costs what the rubric priced');
    assert.equal(active.p0_score, 100 - flagRule.score_penalty, 'and that price reaches the score');

    flagRule.status = 'disabled';
    const disabled = await scoreWithFlag();
    assert.equal(disabled.red_flags.length, 1, 'the flag is still reported — it was traced to the resume');
    assert.equal(disabled.red_flags[0].score_penalty, 0, 'but a disabled check prices nothing');
    assert.equal(disabled.p0_score, 100, 'so it moves no points');
});

// The set itself, asked directly. The disabled case cannot be seen from the
// outside: validRuleIds already drops a disabled rule, so the evidence gate
// downgrades its fail for being unknown before it ever consults this set. Testing
// the set pins the behaviour at the source instead of relying on both layers
// happening to agree.
const { weightedRuleIdsOf } = require('./screeningPipeline');

// The shape rubricCompiler actually emits, so the predicate is tested against
// what production hands it.
const dslRule = (over) => ({
    rule_id: 'X1', type: 'p0', description: 'd', evaluator: 'llm', predicate: null,
    weight: 50, hard_filter: false, status: 'active', ...over,
});
const weightedIds = (...rules) => weightedRuleIdsOf({ rubric_dsl: { rules } });

test('a disabled p0 rule is not a rule whose fail may stand without a quote', () => {
    const ids = weightedIds(
        dslRule({ rule_id: 'P1' }),
        dslRule({ rule_id: 'P2', status: 'disabled' }),
    );
    assert.equal(ids.has('P2'), false, 'a rule the recruiter switched off widens nothing');
    assert.equal(ids.has('P1'), true);
});

test('a p0 rule at an explicit weight of 0 is out of that set as well', () => {
    const ids = weightedIds(
        dslRule({ rule_id: 'P1' }),
        dslRule({ rule_id: 'P2', weight: 0 }),
    );
    assert.equal(ids.has('P2'), false, 'an explicit 0 is the recruiter saying "not this one"');
    assert.equal(ids.has('P1'), true);
});

test('a hard filter is never in that set, however the predicate is composed', () => {
    // The mistake this catches: swapping the local predicate for ruleIsConsidered
    // instead of adding it. ruleIsConsidered answers true for a hard filter, and a
    // hard filter in this set means a recorded miss with no verified evidence.
    const ids = weightedIds(
        dslRule({ rule_id: 'R1', type: 'baseline', hard_filter: true, weight: null }),
        dslRule({ rule_id: 'RF1', type: 'red_flag', weight: null, score_penalty: 15 }),
        dslRule({ rule_id: 'P1' }),
    );
    assert.deepEqual([...ids], ['P1'], 'neither the hard filter nor the risk check belongs to the scored pool');
});

test('an unweighted baseline check stays in that set — the contract says it counts', () => {
    // Every v1 baseline check is unweighted (weight null). It is a pass/fail the
    // engine asks about and reports without points, and it counts.
    const ids = weightedIds(
        dslRule({ rule_id: 'B1', type: 'baseline', weight: null }),
        dslRule({ rule_id: 'B2', type: 'baseline', weight: 0 }),
    );
    assert.equal(ids.has('B1'), true, 'no weight at all is unweighted, not opted out');
    assert.equal(ids.has('B2'), false, 'an explicit 0 is opted out');
});

test('a model-judged reject with full coverage and high confidence still goes to a human', async () => {
    const compiled = await compileScored({ jdText: JD_TEXT, runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }) });
    const judged = compiled.config.rubric_dsl.rules.filter((r) => r.evaluator !== 'deterministic' && r.status !== 'disabled' && r.type !== 'red_flag');
    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }],
            CANDIDATE_SCORE: { results: [{ candidate_name: 'Jane Doe', baseline_pass: false, classification: 'Reject', confidence: 'high', reasoning: 'x',
                field_matches: judged.map((r) => ({ rule_id: r.rule_id, match: 'fail', criteria_checked: 'x', value_from_resume: 'Owned the payments service end to end for four years' })) }] },
        }),
    });
    assert.equal(result.baseline_pass, false);
    assert.notEqual(result.classification, 'Reject');
    assert.equal(result.needs_human_review, true);
});

test('a computed fail on a rule the Reject did not rest on does not let a model-judged reject skip review', async () => {
    // A candidate misses a model-judged hard filter ("Hands-on backend engineering as
    // core discipline") and ALSO fails a computed, non-hard-filter must-have (a
    // corroborated single-skill "Go" check). The arithmetic on the Go check says
    // nothing about the hard filter, so it must not make the miss count as computed.
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({
            JD_ANALYSIS: { ...JD_ANALYSIS, baseline_signals: ['Backend as core discipline', 'Go in production'] },
            RUBRIC_BUILD: { ...RUBRIC, scoring_rubric: { ...RUBRIC.scoring_rubric, baseline_checks: [
                { check: 'Hands-on backend engineering as core discipline', reject_if_missing: true, jd_quote: 'hands-on backend engineering is your core discipline' },
                { check: 'Typed backend language in production', reject_if_missing: false, jd_quote: 'a typed backend language in production', evaluator: 'deterministic',
                    predicate: { type: 'corroborated', skill: 'Go', in: 'work_experience' } },
            ] } },
        }),
    });
    const rules = compiled.config.rubric_dsl.rules;
    const hardFilter = rules.find((r) => r.type === 'baseline' && r.hard_filter);
    const computedMustHave = rules.find((r) => r.type === 'baseline' && r.evaluator === 'deterministic');
    const p0 = rules.find((r) => r.type === 'p0');
    assert.equal(hardFilter.evaluator, 'llm', 'fixture sanity: the only hard filter is model-judged');
    assert.equal(computedMustHave.hard_filter, false, 'fixture sanity: the computed rule is not a hard filter');

    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {
            name: 'Jane Doe', skills: ['Java'],
            work_experience: [{ company: 'Acme', role: 'Staff Engineer', start_date: '2019-01', end_date: '2024-01',
                description: 'Owned the payments service end to end.' }],
        } },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }],
            CANDIDATE_SCORE: { results: [{ candidate_name: 'Jane Doe', baseline_pass: false, classification: 'Reject', confidence: 'high', reasoning: 'x',
                field_matches: [
                    { rule_id: hardFilter.rule_id, match: 'fail', criteria_checked: 'x', value_from_resume: 'Comfortable working across the stack, from database schema design to frontend performance tuning' },
                    { rule_id: p0.rule_id, match: 'fail', criteria_checked: 'x', value_from_resume: 'Led the migration of the checkout platform' },
                ] }] },
        }),
    });
    assert.ok(
        result.evidence_items.some((e) => e.rule_id === computedMustHave.rule_id && e.verdict === 'fail' && e.verification_level === 'computed'),
        'fixture sanity: the engine computed a fail on the Go must-have'
    );
    assert.equal(result.baseline_pass, false);
    assert.notEqual(result.classification, 'Reject');
    assert.equal(result.needs_human_review, true,
        'the Reject rests on a model-judged hard filter, so a person confirms it');
});

test('coverage below the rubric minimum forces review', async () => {
    // The shared RUBRIC has one p0 rule carrying all of the weight (its hard-filter
    // baseline is unweighted), so deciding that one rule is 100% coverage. Two
    // equal signals put deciding only the first at 50%, under the 60% minimum.
    // The hard filter is answered too, so thin hard-filter proof is not what
    // sends this candidate to a person: coverage is the only forcing reason.
    const twoSignalRubric = { ...RUBRIC, scoring_rubric: { ...RUBRIC.scoring_rubric, p0_weights: [
        { signal: 'Owned a service end to end', weight: 50, jd_quote: 'owned a service end to end' },
        { signal: 'Mentored engineers on distributed systems', weight: 50, jd_quote: 'mentored engineers on distributed systems' },
    ] } };
    const compiled = await compileScored({ jdText: JD_TEXT, runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: twoSignalRubric }) });
    const baseline = compiled.config.rubric_dsl.rules.find((r) => r.type === 'baseline');
    const first = compiled.config.rubric_dsl.rules.find((r) => r.type === 'p0');
    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }],
            CANDIDATE_SCORE: { results: [{ candidate_name: 'Jane Doe', baseline_pass: true, classification: 'Baseline', confidence: 'medium', reasoning: 'x',
                field_matches: [
                    { rule_id: baseline.rule_id, match: 'pass', criteria_checked: 'x', value_from_resume: 'Owned the payments service end to end for four years' },
                    { rule_id: first.rule_id, match: 'pass', criteria_checked: 'x', value_from_resume: 'Owned the payments service end to end for four years' },
                ] }] },
        }),
    });
    assert.equal(result.score_metrics.coverage, 0.5, 'fixture sanity: half the weight is decided');
    assert.equal(result.needs_human_review, true);
    assert.ok(JSON.stringify(result).includes('coverage_below_minimum'));
    assert.deepEqual(
        result.review_reasons.filter((r) => r.forces_review).map((r) => r.code),
        ['coverage_below_minimum'],
        'coverage is the reason this candidate goes to a person, and the only one'
    );
    assert.ok(
        result.recruiter_summary.reviewNeeded.some((b) => /50% of the rubric's weight/.test(b)),
        'the recruiter is told why: "Needs review" with nothing listed to review is no use'
    );
});

test("a computed score near the RUBRIC's own threshold buys a second opinion, not only near 75", async () => {
    // pass + fail at 50/50 computes to 50: within the 12-point margin of a rubric
    // set to 60, and 25 points from the module default 75. Nothing else is
    // borderline (confidence high, no needs_review, 50 is outside the 63-87 band),
    // so only the rubric's own threshold can be what buys the second pass.
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({
            JD_ANALYSIS: { ...JD_ANALYSIS, p0_signals: ['Owned a service end to end', 'Ran on-call for it'] },
            RUBRIC_BUILD: { ...RUBRIC, scoring_rubric: { ...RUBRIC.scoring_rubric, p0_weights: [
                { signal: 'Owned a service end to end', weight: 50, jd_quote: 'owned a service end to end' },
                { signal: 'Ran on-call for it', weight: 50, jd_quote: 'run on-call for it' },
            ] } },
        }),
    });
    // Frozen (earlier scale): the 12-point margin. The v3 scale's narrower one has its own tests below.
    const rubricConfig = { ...asFrozenV2(compiled.config), scoring_config: { ...asFrozenV2(compiled.config).scoring_config, p0_threshold: 60 } };
    const { ruleId } = ids(compiled);
    const [p0A, p0B] = compiled.config.rubric_dsl.rules.filter((r) => r.type === 'p0').map((r) => r.rule_id);
    let scoreCalls = 0;
    const result = await scoreCandidate({
        rubricConfig,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: async ({ callType }) => {
            if (callType === 'RESUME_LENS') {
                return { data: [{ file_name: 'jane.pdf', ownership_arc: 'x' }], model: 'f', provider: 'f', latencyMs: 1 };
            }
            scoreCalls += 1;
            return {
                data: scoreResponse({
                    baselineVerdict: 'pass', p0Verdict: 'pass', ruleId, p0RuleId: p0A,
                    extra: {
                        confidence: 'high', overall_score: 88, p0_score: 88, classification: 'P0',
                        field_matches: [
                            { rule_id: ruleId, match: 'pass', criteria_checked: '3 years backend', value_from_resume: 'Owned the payments service end to end for four years' },
                            { rule_id: p0A, match: 'pass', criteria_checked: 'Owned a service end to end', value_from_resume: 'Owned the payments service end to end' },
                            { rule_id: p0B, match: 'fail', criteria_checked: 'Ran on-call for it', value_from_resume: 'Partnered with product and design teams to scope roadmap priorities' },
                        ],
                    },
                }),
                model: 'f', provider: 'f', latencyMs: 1,
            };
        },
    });
    assert.equal(result.p0_score, 50, 'fixture sanity: pass + fail at 50/50 computes to 50');
    assert.equal(scoreCalls, 3, 'a computed score near the rubric threshold must buy a second opinion (majority of three)');
    assert.equal(result.second_opinion.ran, true);
    assert.match(result.second_opinion.reason, /of the 60 threshold/);
});

test('on the v3 scale the second opinion margin is the narrower measured one (8), not 12', async () => {
    // pass + fail at 50/50 computes to 50. At threshold 56 that is 6 away (inside 8); at 60 it is 10 away (outside 8, inside
    // the 12 that an earlier-scale frozen rubric uses: the test above).
    const compiled = await compileScored({
        jdText: JD_TEXT,
        runCall: scriptedRunCall({
            JD_ANALYSIS: { ...JD_ANALYSIS, p0_signals: ['Owned a service end to end', 'Ran on-call for it'] },
            RUBRIC_BUILD: { ...RUBRIC, scoring_rubric: { ...RUBRIC.scoring_rubric, p0_weights: [
                { signal: 'Owned a service end to end', weight: 50, jd_quote: 'owned a service end to end' },
                { signal: 'Ran on-call for it', weight: 50, jd_quote: 'run on-call for it' },
            ] } },
        }),
    });
    assert.equal(compiled.config.scoring_config.scale_version, 3, 'fixture sanity: a fresh compile is on the new scale');
    const { ruleId } = ids(compiled);
    const [p0A, p0B] = compiled.config.rubric_dsl.rules.filter((r) => r.type === 'p0').map((r) => r.rule_id);
    const runAt = async (threshold) => {
        let scoreCalls = 0;
        const result = await scoreCandidate({
            rubricConfig: { ...compiled.config, scoring_config: { ...compiled.config.scoring_config, p0_threshold: threshold } },
            candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
            runCall: async ({ callType }) => {
                if (callType === 'RESUME_LENS') return { data: [{ file_name: 'jane.pdf', ownership_arc: 'x' }], model: 'f', provider: 'f', latencyMs: 1 };
                scoreCalls += 1;
                return {
                    data: scoreResponse({
                        baselineVerdict: 'pass', p0Verdict: 'pass', ruleId, p0RuleId: p0A,
                        extra: {
                            confidence: 'high',
                            field_matches: [
                                { rule_id: ruleId, match: 'pass', criteria_checked: '3 years backend', value_from_resume: 'Owned the payments service end to end for four years' },
                                { rule_id: p0A, match: 'pass', criteria_checked: 'Owned a service end to end', value_from_resume: 'Owned the payments service end to end' },
                                { rule_id: p0B, match: 'fail', criteria_checked: 'Ran on-call for it', value_from_resume: 'Partnered with product and design teams to scope roadmap priorities' },
                            ],
                        },
                    }),
                    model: 'f', provider: 'f', latencyMs: 1,
                };
            },
        });
        return { result, scoreCalls };
    };
    const inside = await runAt(56);
    assert.equal(inside.result.p0_score, 50);
    assert.equal(inside.scoreCalls, 3, '6 points from the bar: inside the margin');
    assert.match(inside.result.second_opinion.reason, /within 8 points of the 56 threshold/);
    const outside = await runAt(60);
    assert.equal(outside.result.p0_score, 50);
    assert.equal(outside.scoreCalls, 1, '10 points from the bar: outside the new margin, so no second opinion is bought');
    assert.equal(outside.result.second_opinion, null);
});

test('borderlineBandsFor takes the margin it is given (default: the old 12)', () => {
    const { thresholdMarginOf, SCALED_THRESHOLD_MARGIN, THRESHOLD_MARGIN: OLD } = require('./scoreModel');
    assert.equal(thresholdMarginOf({ scaled: true }), SCALED_THRESHOLD_MARGIN);
    assert.equal(thresholdMarginOf({ scaled: false }), OLD);
    assert.ok(SCALED_THRESHOLD_MARGIN < OLD);
    assert.deepEqual(borderlineBandsFor({}, 72, SCALED_THRESHOLD_MARGIN), { lowerBand: 72 - SCALED_THRESHOLD_MARGIN, upperBand: 72 + SCALED_THRESHOLD_MARGIN });
    assert.deepEqual(borderlineBandsFor({}, 72), { lowerBand: 72 - OLD, upperBand: 72 + OLD });
});

// ── Scoring thresholds by job level ──────────────────────────────────────────

test('compileRubricForJob sets the scoring thresholds from the job level, through consensus', async () => {
    const compileAt = (jobFacts) => compileRubricForJob({
        jdText: JD_TEXT,
        jobFacts,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });
    const entry = await compileAt({ minExperience: 0, maxExperience: 1 });
    assert.equal(entry.config.scoring_config.p0_threshold, 65);
    assert.equal(entry.config.scoring_config.min_coverage, 0.5);
    const mid = await compileAt({ minExperience: 3, maxExperience: 6 });
    assert.equal(mid.config.scoring_config.p0_threshold, 72);
    const senior = await compileAt({ minExperience: 8 });
    assert.equal(senior.config.scoring_config.p0_threshold, 75);
    assert.equal(senior.config.scoring_config.min_coverage, 0.6);
    // A job whose minimum was never filled in is unknown, not a zero-year job.
    const unknown = await compileAt({ minExperience: null, maxExperience: null });
    assert.equal(unknown.config.scoring_config.p0_threshold, 72);
});

test('a single surviving compile still carries the job level thresholds', async () => {
    const out = await compileRubricForJob({
        jdText: JD_TEXT,
        compiles: 1,
        jobFacts: { minExperience: 1 },
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: RUBRIC }),
    });
    assert.equal(out.config.scoring_config.p0_threshold, 65);
});

// ── Borderline majority of three ─────────────────────────────────────────────
//
// Two samples reconciled by taking the lower verdict is a downward ratchet: two
// noisy reads, keep the minimum, and every borderline candidate drifts down. An
// escalated candidate gets a THIRD pass, and each rule takes the verdict at
// least two of the three passes gave. Only a three-way split is left unresolved.

// Two p0 rules at 50/50: p0A varies by pass, p0B is a constant partial. On pass
// 1 (p0A pass) that computes to exactly 75, on the threshold — so the near-
// threshold check is what escalates, and nothing else about the result is unsure.
const nearThresholdRubric = () => compileScored({
    jdText: JD_TEXT,
    runCall: scriptedRunCall({
        JD_ANALYSIS: { ...JD_ANALYSIS, p0_signals: ['Owned a service end to end', 'Ran on-call for it'] },
        RUBRIC_BUILD: { ...RUBRIC, scoring_rubric: { ...RUBRIC.scoring_rubric, p0_weights: [
            { signal: 'Owned a service end to end', weight: 50, jd_quote: 'owned a service end to end' },
            { signal: 'Ran on-call for it', weight: 50, jd_quote: 'run on-call for it' },
        ] } },
    }),
});

// `omitModelBands` answers the way production does: the scoring prompt does not ask for a
// classification or a score, so the gated result carries neither and only
// computeScore ever sets a band. The default keeps the model-supplied ones other tests rely on.
const scoreThreePasses = async (p0AVerdicts, { escalation, failOnCall, omitModelBands = false, frozen = false } = {}) => {
    const compiled = await nearThresholdRubric();
    if (frozen) compiled.config = asFrozenV2(compiled.config);
    const { ruleId } = ids(compiled);
    const [p0A, p0B] = compiled.config.rubric_dsl.rules.filter((r) => r.type === 'p0').map((r) => r.rule_id);
    let scoreCalls = 0;
    const result = await scoreCandidate({
        rubricConfig: compiled.config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        ...(escalation ? { escalation } : {}),
        runCall: async ({ callType }) => {
            if (callType === 'RESUME_LENS') {
                return { data: [{ file_name: 'jane.pdf', ownership_arc: 'x' }], model: 'f', provider: 'f', latencyMs: 1 };
            }
            scoreCalls += 1;
            if (failOnCall === scoreCalls) throw new Error('provider down');
            const verdict = p0AVerdicts[scoreCalls - 1];
            const data = scoreResponse({
                baselineVerdict: 'pass', p0Verdict: 'pass', ruleId, p0RuleId: p0A,
                extra: {
                    confidence: 'high', overall_score: 88, p0_score: 88, classification: 'P0',
                    field_matches: [
                        { rule_id: ruleId, match: 'pass', criteria_checked: '3 years backend', value_from_resume: REAL_BASELINE_QUOTE },
                        {
                            rule_id: p0A, match: verdict, criteria_checked: 'Owned a service end to end',
                            value_from_resume: verdict === 'fail' ? REAL_WEAKNESS_QUOTE : REAL_BASELINE_QUOTE,
                        },
                        { rule_id: p0B, match: 'partial', criteria_checked: 'Ran on-call for it', value_from_resume: 'Mentored several engineers on distributed systems design and incident response' },
                    ],
                },
            });
            if (omitModelBands) for (const r of data.results) { delete r.classification; delete r.overall_score; delete r.p0_score; }
            return { data, model: 'f', provider: 'f', latencyMs: 1 };
        },
    });
    return { result, scoreCalls, p0A };
};

test('majority of three: pass, fail, pass on a near-threshold candidate yields pass', async () => {
    const { result, scoreCalls, p0A } = await scoreThreePasses(['pass', 'fail', 'pass']);

    assert.equal(scoreCalls, 3, 'an escalated candidate gets a third scoring pass');
    assert.equal(result.second_opinion.ran, true);
    assert.equal(result.second_opinion.samples, 3);
    assert.equal(result.evidence_items.find((e) => e.rule_id === p0A).verdict, 'pass',
        'two of three passes said pass; the dissent does not drag the rule down');
    assert.equal(result.field_matches.find((m) => m.rule_id === p0A).match, 'pass');
    assert.equal(result.second_opinion.rules_disagreed, 0, 'a majority settles the rule');
    assert.equal(result.second_opinion.agreed, true);
    assert.ok(result.second_opinion.outvoted.some((d) => d.includes(p0A)), 'the outvoted dissent is recorded for audit');
    assert.equal(result.p0_score, 75, 'pass + partial at 50/50, as on pass 1');
});

test('majority of three, earlier scale: pass, fail, partial is a three-way split and the rule goes to needs_review', async () => {
    const { result, scoreCalls, p0A } = await scoreThreePasses(['pass', 'fail', 'partial'], { frozen: true });

    assert.equal(scoreCalls, 3);
    const rule = result.evidence_items.find((e) => e.rule_id === p0A);
    assert.equal(rule.verdict, 'needs_review', 'no verdict appeared twice, so nothing settles the rule');
    assert.equal(rule.reason_code, 'passes_disagreed');
    assert.equal(result.second_opinion.rules_disagreed, 1);
    assert.equal(result.second_opinion.agreed, false);
    assert.ok(result.second_opinion.disagreements.some((d) => d.includes(p0A)));
    assert.equal('medianed' in result.second_opinion, false, 'a frozen rubric records nothing of the median rule');
    assert.equal(result.needs_human_review, true, 'an unresolved rule is a question for a person');
});

test('median of three, v3 scale: pass, fail, partial resolves to partial, and the split is a note, not a review', async () => {
    const { result, scoreCalls, p0A } = await scoreThreePasses(['pass', 'fail', 'partial'], { omitModelBands: true });

    assert.equal(scoreCalls, 3);
    const rule = result.evidence_items.find((e) => e.rule_id === p0A);
    assert.equal(rule.verdict, 'partial', 'the median of fail < partial < pass');
    assert.equal(rule.reason_code, 'passes_disagreed', 'the split stays on the rule as a recorded note');
    assert.equal(result.field_matches.find((m) => m.rule_id === p0A).match, 'partial');
    assert.equal(result.second_opinion.rules_disagreed, 0, 'nothing is left unresolved');
    assert.equal(result.second_opinion.rules_medianed, 1);
    assert.ok(result.second_opinion.medianed.some((d) => d.includes(p0A) && d.endsWith('-> partial')));
    // A median is a resolution, like an outvote: the client prints "the two passes agreed" for agreed, and "0 rule(s) disagreed"
    // would be a false sentence for a candidate whose only split was settled. The split stays on record in rules_medianed.
    assert.equal(result.second_opinion.agreed, true, 'nothing is left disagreed; the split is recorded in rules_medianed');
    assert.equal(result.p0_score, 50, 'partial + partial at 50/50: the rule is scored, not left out');
    assert.equal(result.review_reasons.some((r) => r.forces_review && r.code === 'pass_disagreement'), false,
        'a three-way split no longer forces a review by itself');
    assert.notEqual(result.needs_human_review, true, 'not a review by itself, end to end');
    assert.equal(result.review_reasons.some((r) => r.code === 'passes_disagreed' && r.rule_id === p0A), true,
        'but it is still on record against the rule');
});

test('median of three, v3 scale: only a true three-way split is medianed (pass, pass, fail is still a majority)', async () => {
    const { result, p0A } = await scoreThreePasses(['pass', 'pass', 'fail'], { omitModelBands: true });
    assert.equal(result.evidence_items.find((e) => e.rule_id === p0A).verdict, 'pass');
    assert.equal(result.second_opinion.rules_medianed, 0);
    assert.equal(result.second_opinion.rules_disagreed, 0);
});

test('majority of three: the first pass is outvoted like any other (pass, partial, partial)', async () => {
    // Under two passes the FIRST reading stands on a one-notch difference. Under a
    // vote no pass is privileged: two partials outvote pass 1's pass.
    const { result, p0A } = await scoreThreePasses(['pass', 'partial', 'partial']);
    assert.equal(result.evidence_items.find((e) => e.rule_id === p0A).verdict, 'partial');
    assert.equal(result.second_opinion.rules_disagreed, 0);
    assert.equal(result.p0_score, 50, 'partial + partial at 50/50');
});

test('majority of three: a failed third pass falls back to reconciling the two that ran', async () => {
    const { result, scoreCalls, p0A } = await scoreThreePasses(['pass', 'fail', 'pass'], { failOnCall: 3 });

    assert.equal(scoreCalls, 3);
    assert.equal(result.second_opinion.ran, true, 'one failed sample never costs the ones that succeeded');
    assert.equal(result.second_opinion.samples, 2);
    assert.equal(result.second_opinion.samples_failed, 1);
    // Two samples, pass vs fail: the two-pass contradiction rule applies.
    assert.equal(result.evidence_items.find((e) => e.rule_id === p0A).verdict, 'needs_review');
    assert.equal(result.second_opinion.rules_disagreed, 1);
});

test('SCREENING_BORDERLINE_SAMPLES=2 keeps the two-pass reconciliation', async () => {
    process.env.SCREENING_BORDERLINE_SAMPLES = '2';
    try {
        const { result, scoreCalls } = await scoreThreePasses(['pass', 'fail', 'pass']);
        assert.equal(scoreCalls, 2, 'two samples requested, two scoring passes made');
        assert.equal(result.second_opinion.samples, 2);
        assert.equal(result.second_opinion.rules_disagreed, 1, 'pass vs fail across two passes is a contradiction');
    } finally {
        delete process.env.SCREENING_BORDERLINE_SAMPLES;
    }
});

// ── The near-threshold second opinion must be storable ─────────────────────────
//
// Prisma refuses an undefined inside a JSON array. The gated result has no
// `classification` (computeScore sets it later), so the record must take each pass's
// band from its computed metrics, or a candidate whose first-pass score sits within
// the margin of the threshold fails to save.

/** Every path under `value` that holds undefined (or a non-JSON value), arrays and object keys alike. */
const undefinedPaths = (value, at = '$') => {
    if (value === undefined || typeof value === 'function' || typeof value === 'symbol') return [at];
    if (Array.isArray(value)) return value.flatMap((v, i) => undefinedPaths(v, `${at}[${i}]`));
    if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => undefinedPaths(v, `${at}.${k}`));
    return [];
};

test('a near-threshold three-pass second opinion records a band for every pass, never undefined', async () => {
    const { result, scoreCalls } = await scoreThreePasses(['pass', 'fail', 'pass'], { omitModelBands: true });
    assert.equal(scoreCalls, 3, 'the near-threshold branch ran all three passes');
    assert.equal(result.second_opinion.ran, true);
    assert.equal(result.second_opinion.samples, 3);
    assert.match(result.second_opinion.reason, /within \d+ points of the \d+ threshold/);

    const so = result.second_opinion;
    assert.equal(so.classifications.length, 3);
    for (const c of so.classifications) assert.equal(typeof c, 'string', 'each pass\'s band is read from its computed metrics');
    assert.equal(so.first_classification, so.classifications[0]);
    assert.equal(so.second_classification, so.classifications[1]);
    assert.ok(['P0', 'Baseline', 'Reject'].includes(so.first_classification));
    assert.deepEqual(undefinedPaths(so), [], 'nothing in the second-opinion record is undefined');
});

test('the passes\' bands come from each pass\'s own verdicts (a pass that failed the P0 rule lands lower)', async () => {
    // p0A pass + partial at 50/50 = 75, on the threshold; p0A fail + partial = 25.
    const { result } = await scoreThreePasses(['pass', 'fail', 'pass'], { omitModelBands: true });
    const [first, second, third] = result.second_opinion.classifications;
    assert.equal(first, third, 'identical verdicts compute to the same band');
    assert.notEqual(first, second, 'the dissenting pass computes to a different band');
});

test('nothing in the whole scored result is undefined inside an array, with and without a failed sample', async () => {
    for (const opts of [{}, { failOnCall: 3 }]) {
        const { result } = await scoreThreePasses(['pass', 'fail', 'pass'], { ...opts, omitModelBands: true });
        const bad = undefinedPaths({
            second_opinion: result.second_opinion,
            evidence_items: result.evidence_items,
            score_metrics: result.score_metrics,
            recruiter_summary: result.recruiter_summary,
        }).filter((path) => /\[\d+\]$/.test(path));
        assert.deepEqual(bad, [], `no undefined array element (${JSON.stringify(opts)})`);
        assert.equal(result.second_opinion.classifications.length, result.second_opinion.samples);
    }
});

test('the near-threshold result saves through the real runner and a db that refuses undefined-in-array like Prisma', async () => {
    const { createScreeningRunner } = require('./screeningRunner');
    const { createScreeningRepository } = require('../../db/repositories/screeningRepository');
    const { result } = await scoreThreePasses(['pass', 'fail', 'pass'], { omitModelBands: true });

    const refuseUndefinedInArray = (value, at) => {
        if (Array.isArray(value)) {
            value.forEach((v, i) => {
                if (v === undefined) {
                    throw Object.assign(new Error(`\nInvalid \`prisma.candidateScore.create()\` invocation:\n\nInvalid value for argument \`${at}[${i}]\``), { name: 'PrismaClientValidationError' });
                }
                refuseUndefinedInArray(v, `${at}[${i}]`);
            });
        } else if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
            for (const [k, v] of Object.entries(value)) refuseUndefinedInArray(v, `${at}.${k}`);
        }
    };
    const written = [];
    const db = {
        candidateScore: {
            create: async ({ data }) => { refuseUndefinedInArray(data, 'data'); written.push(data); return { id: 'score-1', ...data }; },
        },
    };
    const repo = createScreeningRepository(db);
    const runner = createScreeningRunner({
        screeningRepo: {
            ...repo,
            frozenRubric: async () => ({ id: 'rub-1', version: 1, rubricDsl: { rubric_dsl: { rules: [] } }, rules: [] }),
            log: async () => ({ id: 'log-1' }),
        },
        jobRepo: { findById: async () => ({ id: 'job-1', description: 'jd' }) },
        applicationRepo: {
            findById: async () => ({
                id: 'app-1', jobId: 'job-1',
                resumeText: 'Jane Doe · jane@example.com\nEXPERIENCE\nFrontend engineer, two years. Built dashboards in React.',
                parsedResumeJson: { name: 'Jane Doe', work_experience: [], skills: [] }, user: { name: 'Jane Doe' }, scores: [],
            }),
        },
        toEngineFacts: (x) => x,
        parseResume: (x) => ({ raw: x }),
        enrichTimeline: (x) => x,
        scanIntegrity: () => ({ findings: [], needsReview: false }),
        scoreCandidate: async () => result,
    });

    const score = await runner.scoreApplication({ applicationId: 'app-1', actorId: 'user-1' });
    assert.equal(score.id, 'score-1', 'the score was saved');
    assert.equal(written[0].secondOpinionJson.samples, 3);
    assert.deepEqual(undefinedPaths(written[0].secondOpinionJson), []);
});

// ── The rubric builder is shown the JD it has to quote ─────────────────────────
//
// If RUBRIC_BUILD were shown only the JD ANALYSIS, it would paraphrase its
// "verbatim" quotes from that, none would trace, and every rule would be disabled.

test('every rubric build is handed the raw job description to quote from', async () => {
    const prompts = [];
    await compileRubricForJob({
        jdText: JD_TEXT,
        compiles: 3,
        runCall: async ({ callType, prompt }) => {
            if (callType === 'RUBRIC_BUILD') prompts.push(prompt);
            return { data: callType === 'JD_ANALYSIS' ? JD_ANALYSIS : RUBRIC, model: 'f', provider: 'f', latencyMs: 1 };
        },
    });
    assert.equal(prompts.length, 3);
    for (const prompt of prompts) assert.ok(prompt.includes(JD_TEXT), 'the JD text is missing from a RUBRIC_BUILD prompt');
});

test('a compile whose quotes are not in the JD is kept as a draft with a blocking error', async () => {
    // Every quote in the fixture is a paraphrase: nothing in the rubric traces.
    const paraphrased = JSON.parse(JSON.stringify(RUBRIC));
    paraphrased.scoring_rubric.p0_weights[0].jd_quote = 'has personally owned a production service';
    paraphrased.scoring_rubric.baseline_checks[0].jd_quote = 'three or more years in backend roles';
    const out = await compileRubricForJob({
        jdText: JD_TEXT,
        compiles: 1,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: paraphrased }),
    });
    const scored = out.config.rubric_dsl.rules.filter((r) => r.type === 'p0' && r.status !== 'disabled');
    assert.equal(scored.length, 0);
    const blocking = out.warnings.filter((w) => /^BLOCKING: .*quotes could not be found in the job description/.test(w));
    assert.equal(blocking.length, 1, out.warnings.join(' | '));
    assert.match(blocking[0], /[Rr]ecompile/);
});

test('synthesis is handed the raw job description too', async () => {
    const previous = compileRubric({
        scoring_calibration: { top: 'owned a service', mid: 'contributed', weak: 'none' },
        scoring_rubric: {
            baseline_checks: [],
            p0_weights: [{ signal: 'Owned a service end to end. PARTIAL if: contributed.', weight: 100, resume_field: 'work_experience', jd_quote: 'owned a service end to end' }],
            red_flag_checks: [],
        },
    });
    const sink = {};
    await synthesizeRubricForJob({
        baseCriteria: previous,
        previousRubric: previous,
        jdText: JD_TEXT,
        jdAnalysis: JD_ANALYSIS,
        runCall: capturingRunCall({ RUBRIC_BUILD: { scoring_rubric: previous.scoring_rubric } }, sink),
    });
    assert.ok(sink.prompts.RUBRIC_BUILD.includes(JD_TEXT));
    assert.match(sink.prompts.RUBRIC_BUILD, /character-for-character/);
});

// ── SCREENING_SECOND_OPINION_MODE ────────────────────────────────────────────
// The borderline second opinion resends the same prompt at temperature 0. On
// 301 stored second opinions the rules changed for one candidate, and it was
// 46% of scoring calls. The setting keeps it only where a
// resample can move the band (near the P0 threshold, the default), runs it on any
// borderline trigger (`always`), or switches it off.
const { secondOpinionModeOf, SECOND_OPINION_MODES } = require('./screeningPipeline');

const countScoreCalls = async ({ p0Verdict, confidence = 'high', env = {}, scoringConfig = null }) => {
    const saved = {};
    for (const [k, v] of Object.entries(env)) { saved[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    try {
        const compiled = await compiledRubric();
        const { ruleId, p0RuleId } = ids(compiled);
        let scoreCalls = 0;
        const result = await scoreCandidate({
            rubricConfig: scoringConfig ? { ...compiled.config, scoring_config: scoringConfig } : compiled.config,
            candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
            runCall: async ({ callType }) => {
                if (callType === 'RESUME_LENS') {
                    return { data: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }], model: 'f', provider: 'f', latencyMs: 1 };
                }
                scoreCalls += 1;
                return {
                    data: scoreResponse({ baselineVerdict: 'pass', p0Verdict, ruleId, p0RuleId, extra: { confidence } }),
                    model: 'f', provider: 'f', latencyMs: 1,
                };
            },
        });
        return { scoreCalls, result };
    } finally {
        for (const k of Object.keys(env)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    }
};

test('SCREENING_SECOND_OPINION_MODE parses to always | near_threshold | off, and defaults to near_threshold', () => {
    assert.deepEqual([...SECOND_OPINION_MODES], ['always', 'near_threshold', 'off']);
    assert.equal(secondOpinionModeOf({}), 'near_threshold');
    assert.equal(secondOpinionModeOf({ SCREENING_SECOND_OPINION_MODE: 'near_threshold' }), 'near_threshold');
    assert.equal(secondOpinionModeOf({ SCREENING_SECOND_OPINION_MODE: 'always' }), 'always', 'the old behaviour stays selectable');
    assert.equal(secondOpinionModeOf({ SCREENING_SECOND_OPINION_MODE: ' OFF ' }), 'off');
    // An unknown value reads as the default, never as `always`.
    assert.equal(secondOpinionModeOf({ SCREENING_SECOND_OPINION_MODE: 'nearthreshold' }), 'near_threshold');
    assert.equal(secondOpinionModeOf({ SCREENING_SECOND_OPINION_MODE: '' }), 'near_threshold');
    // The older kill switch still works, and wins.
    assert.equal(secondOpinionModeOf({ SCREENING_SECOND_OPINION: 'false', SCREENING_SECOND_OPINION_MODE: 'always' }), 'off');
});

test('mode unset: a low-confidence first pass far from the threshold is scored once', async () => {
    const { scoreCalls, result } = await countScoreCalls({ p0Verdict: 'pass', confidence: 'low', env: { SCREENING_SECOND_OPINION_MODE: undefined } });
    assert.equal(scoreCalls, 1);
    assert.equal(result.second_opinion, null);
});

test('mode always: the same low-confidence candidate escalates (the old default, still selectable)', async () => {
    const { scoreCalls, result } = await countScoreCalls({ p0Verdict: 'pass', confidence: 'low', env: { SCREENING_SECOND_OPINION_MODE: 'always' } });
    assert.ok(scoreCalls > 1, `expected extra passes, saw ${scoreCalls}`);
    assert.equal(result.second_opinion.ran, true);
    assert.doesNotMatch(result.second_opinion.reason, /threshold/);
});

test('mode unset: a candidate whose computed P0 sits near the threshold still gets the second opinion', async () => {
    const { scoreCalls, result } = await countScoreCalls({ p0Verdict: 'partial', scoringConfig: { p0_threshold: 55 }, env: { SCREENING_SECOND_OPINION_MODE: undefined } });
    assert.ok(scoreCalls > 1, `expected extra passes, saw ${scoreCalls}`);
    assert.match(result.second_opinion.reason, /within \d+ points of the \d+ threshold/);
});

test('mode near_threshold: the same far-from-threshold candidate is scored once', async () => {
    const { scoreCalls, result } = await countScoreCalls({ p0Verdict: 'pass', confidence: 'low', env: { SCREENING_SECOND_OPINION_MODE: 'near_threshold' } });
    assert.equal(scoreCalls, 1);
    assert.equal(result.second_opinion, null);
});

// This fixture has one P0 rule worth 100, so its computed P0 is 0, 50 or 100 and
// never within 12 of the default 75. A rubric threshold of 55 puts a partial (50)
// inside the margin without touching how the verdicts are scored.
test('mode near_threshold: a candidate whose computed P0 sits near the threshold still gets the second opinion', async () => {
    const { scoreCalls, result } = await countScoreCalls({ p0Verdict: 'partial', scoringConfig: { p0_threshold: 55 }, env: { SCREENING_SECOND_OPINION_MODE: 'near_threshold' } });
    assert.ok(scoreCalls > 1, `expected extra passes, saw ${scoreCalls}`);
    assert.match(result.second_opinion.reason, /within \d+ points of the \d+ threshold/);
});

test('mode off: no second opinion, even near the threshold and on low confidence', async () => {
    const { scoreCalls, result } = await countScoreCalls({ p0Verdict: 'partial', confidence: 'low', scoringConfig: { p0_threshold: 55 }, env: { SCREENING_SECOND_OPINION_MODE: 'off' } });
    assert.equal(scoreCalls, 1);
    assert.equal(result.second_opinion, null);
});

// The default borderline band follows the rubric's own P0 threshold, not the
// module-wide P0_THRESHOLD +/- margin: entry and mid rubrics use 65 and 72, and an
// entry-level candidate at 71-80 would otherwise buy extra scoring passes although
// no resample can move their band. An explicit band (env or caller) wins.
const { borderlineBandsFor } = require('./screeningPipeline');
const { THRESHOLD_MARGIN: MARGIN } = require('./scoreModel');
test('the borderline band defaults to the rubric threshold, not the global one', () => {
    assert.deepEqual(borderlineBandsFor({ lowerBand: null, upperBand: null }, 65), { lowerBand: 65 - MARGIN, upperBand: 65 + MARGIN });
    assert.deepEqual(borderlineBandsFor({ lowerBand: null, upperBand: null }, 72), { lowerBand: 72 - MARGIN, upperBand: 72 + MARGIN });
    assert.deepEqual(borderlineBandsFor({}, 75), { lowerBand: 75 - MARGIN, upperBand: 75 + MARGIN });
});
test('an explicit borderline band still wins over the rubric default', () => {
    assert.deepEqual(borderlineBandsFor({ lowerBand: 0, upperBand: 100 }, 65), { lowerBand: 0, upperBand: 100 });
    assert.deepEqual(borderlineBandsFor({ lowerBand: 40, upperBand: null }, 65), { lowerBand: 40, upperBand: 65 + MARGIN });
});

// ── The v3 score scale in the pipeline (scoreModel.SCORE_SCALE_VERSION) ─────────────────────────────────────────────────────────

// A resynthesis is a compile, so its draft is on the v3 scale; but it carries the previous rubric's thresholds, and on an earlier
// scale the share is a flat 30 for every level: carrying it would make the v3 draft as harsh as the earlier scale.
test('synthesis from a rubric without the scale marker lands on the v3 scale at the job\'s level share', async () => {
    const base = entryLevelBase();
    const old = { ...base, scoring_config: { ...base.scoring_config, must_have_weight_share: 30 } };
    delete old.scoring_config.scale_version;
    const { config } = await synthesizeRubricForJob({
        baseCriteria: old,
        previousRubric: old,
        jobFacts: { minExperience: 3 },
        runCall: scriptedRunCall({ RUBRIC_BUILD: LEVEL_SYNTH_OUTPUT }),
    });
    assert.equal(config.scoring_config.scale_version, 3);
    assert.equal(config.scoring_config.must_have_weight_share, 55, 'the mid-level share, not the old flat 30');
    assert.equal(config.scoring_config.p0_threshold, 65, 'the other thresholds are still carried');
});

test('synthesis keeps a share someone chose: an old-scale rubric\'s own, or a new-scale rubric\'s', async () => {
    const base = entryLevelBase();
    const chosenOld = { ...base, scoring_config: { ...base.scoring_config, must_have_weight_share: 38 } };
    delete chosenOld.scoring_config.scale_version;
    const fromOld = await synthesizeRubricForJob({
        baseCriteria: chosenOld, previousRubric: chosenOld, jobFacts: { minExperience: 3 }, runCall: scriptedRunCall({ RUBRIC_BUILD: LEVEL_SYNTH_OUTPUT }),
    });
    assert.equal(fromOld.config.scoring_config.must_have_weight_share, 38);

    assert.equal(base.scoring_config.scale_version, 3);
    const chosenNew = { ...base, scoring_config: { ...base.scoring_config, must_have_weight_share: 40 } };
    const fromNew = await synthesizeRubricForJob({
        baseCriteria: chosenNew, previousRubric: chosenNew, jobFacts: { minExperience: 3 }, runCall: scriptedRunCall({ RUBRIC_BUILD: LEVEL_SYNTH_OUTPUT }),
    });
    assert.equal(fromNew.config.scoring_config.must_have_weight_share, 40);
});

const STATED_JD_TEXT = 'Backend Engineer. You have run on-call for a service. You have mentored engineers on distributed systems. '
    + 'You have owned a service end to end.';
const STATED_RUBRIC = {
    ...RUBRIC,
    scoring_rubric: {
        baseline_checks: [
            { rule_id: 'R1', check: 'Has run on-call for a service', reject_if_missing: false, weight: 50, jd_quote: 'run on-call for a service' },
            { rule_id: 'R2', check: 'Has mentored engineers', reject_if_missing: false, weight: 50, jd_quote: 'mentored engineers on distributed systems' },
        ],
        p0_weights: [{ rule_id: 'P1', signal: 'Owned a service end to end', weight: 100, jd_quote: 'owned a service end to end' }],
        red_flag_checks: [],
    },
};

test('a stated must-have miss costs its own marks, asks a person to look with the employer\'s phrase, and caps nothing', async () => {
    const compiled = await compileRubricForJob({
        jdText: STATED_JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: STATED_RUBRIC }),
    });
    const { config } = compiled;
    assert.equal(config.scoring_config.must_have_weight_share, 55, 'a compile that knows no minimum is a mid-level one');
    const r1 = config.rubric_dsl.rules.find((r) => r.rule_id === 'R1');
    r1.required_by_description = { phrase: 'skills: run on-call for a service.', matched: [] };
    const p1 = config.rubric_dsl.rules.find((r) => r.rule_id === 'P1');

    const match = (rule_id, match, value) => ({ rule_id, match, criteria_checked: rule_id, value_from_resume: value });
    const result = await scoreCandidate({
        rubricConfig: config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }],
            CANDIDATE_SCORE: { results: [{
                candidate_name: 'Jane Doe', baseline_pass: true, confidence: 'high', reasoning: 'x',
                field_matches: [
                    match('R1', 'fail', 'Owned the payments service end to end for four years'),
                    match('R2', 'pass', 'Mentored several engineers on distributed systems'),
                    match(p1.rule_id, 'pass', 'Owned the payments service end to end for four years'),
                ],
            }] },
        }),
    });

    const m = result.score_metrics;
    assert.equal(m.thresholds.scale_version, 3);
    assert.equal(m.failed_stated_must_haves.length, 1);
    // R1 cost its own marks and nothing else; the headline is the computed score, one number.
    const r1Row = m.per_rule.find((r) => r.rule_id === 'R1');
    assert.equal(r1Row.earned, 0);
    assert.equal(result.overall_score, result.p0_score);
    assert.equal(result.p0_score, Math.round(100 - Number(r1.weight)));
    // Not capped: P0 by score, and the reason names no cap.
    assert.equal(result.classification, 'P0');
    assert.notEqual(m.cap_reason, 'stated_must_have_missing');
    // A person is asked to look, and is told the employer's own words.
    const reason = result.review_reasons.find((r) => r.code === 'stated_must_have_missing');
    assert.ok(reason, result.review_reasons.map((r) => r.code).join(','));
    assert.equal(reason.forces_review, true);
    assert.match(reason.detail, /"run on-call for a service"/);
    assert.equal(result.needs_human_review, true);
    assert.ok(result.baseline_review_notes.some((n) => /run on-call for a service/.test(n) && /marks were withheld/.test(n)), JSON.stringify(result.baseline_review_notes));
});

test('a frozen rubric without the scale marker still caps the same miss and raises no stated-must-have review reason', async () => {
    const { config } = await compileRubricForJob({
        jdText: STATED_JD_TEXT,
        runCall: scriptedRunCall({ JD_ANALYSIS, RUBRIC_BUILD: STATED_RUBRIC }),
    });
    delete config.scoring_config.scale_version;
    config.rubric_dsl.rules.find((r) => r.rule_id === 'R1').required_by_description = { phrase: 'run on-call for a service.', matched: [] };
    const p1 = config.rubric_dsl.rules.find((r) => r.rule_id === 'P1');
    const match = (rule_id, m, value) => ({ rule_id, match: m, criteria_checked: rule_id, value_from_resume: value });
    const result = await scoreCandidate({
        rubricConfig: config,
        candidate: { fileName: 'jane.pdf', name: 'Jane Doe', resumeText: RESUME, structured: {} },
        runCall: scriptedRunCall({
            RESUME_LENS: [{ file_name: 'jane.pdf', ownership_arc: 'Owned payments.' }],
            CANDIDATE_SCORE: { results: [{
                candidate_name: 'Jane Doe', baseline_pass: true, confidence: 'high', reasoning: 'x',
                field_matches: [
                    match('R1', 'fail', 'Owned the payments service end to end for four years'),
                    match('R2', 'pass', 'Mentored several engineers on distributed systems'),
                    match(p1.rule_id, 'pass', 'Owned the payments service end to end for four years'),
                ],
            }] },
        }),
    });
    assert.equal(result.classification, 'Baseline');
    assert.equal(result.score_metrics.cap_reason, 'stated_must_have_missing');
    assert.equal('scale_version' in result.score_metrics.thresholds, false);
    assert.equal(result.review_reasons.some((r) => r.code === 'stated_must_have_missing'), false);
    assert.notEqual(result.overall_score, result.p0_score, 'the old scale still bands the headline');
});
