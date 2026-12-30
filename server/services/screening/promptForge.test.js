const test = require('node:test');
const assert = require('node:assert/strict');

const { forgePrompt, assertPromptContract, PromptContractError, estimateTokens } = require('./promptForge');
const { CALL_TYPES } = require('./modelPolicy');
const { compileRubric } = require('./rubricCompiler');

const rubricFor = (overrides = {}) => compileRubric({
    scoring_calibration: { top: 'owned it end to end', mid: 'contributed', weak: 'no ownership evidence' },
    scoring_rubric: {
        baseline_checks: [
            { rule_id: 'R1', check: 'work_experience shows a shipped production service', resume_field: 'work_experience', reject_if_missing: true },
            { rule_id: 'R2', check: 'work_experience shows three years of backend work', resume_field: 'work_experience', reject_if_missing: false },
        ],
        p0_weights: [
            { rule_id: 'P1', signal: 'work_experience shows end-to-end ownership', weight: 100, resume_field: 'work_experience' },
        ],
        ...overrides,
    },
});

const fakePrompt = (callType, template) => ({
    callType,
    system: `You are a screening engine. ${'Behave deterministically. '.repeat(12)}`,
    build: (vars) => template.replace(/\{\{([A-Z0-9_]+)\}\}/g, (m, n) => (n in vars ? String(vars[n] ?? '') : m)),
});

// ── The universal invariants ─────────────────────────────────────────────────

test('a prompt with an unfilled placeholder is refused, not sent', () => {
    const p = fakePrompt(CALL_TYPES.JD_ANALYSIS, 'Analyse this description:\n{{JD_TEXT}}\nAlso: {{NEVER_SUPPLIED}}');

    assert.throws(
        () => forgePrompt(p, { JD_TEXT: 'Senior engineer, five years, Postgres.' }),
        (err) => {
            assert.ok(err instanceof PromptContractError);
            assert.match(err.message, /NEVER_SUPPLIED/);
            return true;
        }
    );
});

test('an empty prompt body is refused', () => {
    const p = fakePrompt(CALL_TYPES.JD_ANALYSIS, '{{JD_TEXT}}');
    assert.throws(() => forgePrompt(p, { JD_TEXT: '   ' }), PromptContractError);
});

test('a system prompt that lost its instructions is refused', () => {
    const p = { callType: CALL_TYPES.JD_ANALYSIS, system: 'Do it.', build: () => 'A real body of work here.' };
    assert.throws(() => forgePrompt(p, {}), /system prompt/i);
});

test('a prompt over its token budget is refused before the provider bills for it', () => {
    const p = fakePrompt(CALL_TYPES.JD_ANALYSIS, '{{JD_TEXT}}');
    assert.throws(
        () => forgePrompt(p, { JD_TEXT: 'x'.repeat(4_000_000) }, { tokenBudget: 32_000 }),
        /token budget|too large/i
    );
});

// ── CANDIDATE_SCORE: the scorer must never run without its instruction ───────

test('a scoring prompt with a blank screening-criteria block is refused', () => {
    // The rubric reaches the scorer but the instruction does not.
    const rubric = rubricFor();
    const p = fakePrompt(CALL_TYPES.CANDIDATE_SCORE,
        'SCREENING CRITERIA:\n{{FINAL_EVALUATION_PROMPT}}\n\nRUBRIC:\n{{SCORING_RUBRIC_JSON}}\n\nCANDIDATES:\n{{CANDIDATES_JSON}}');

    assert.throws(
        () => forgePrompt(p, {
            FINAL_EVALUATION_PROMPT: '',
            SCORING_RUBRIC_JSON: JSON.stringify(rubric.rubric_dsl),
            CANDIDATES_JSON: '[{"id":1}]',
        }, { rubric }),
        (err) => {
            assert.match(err.message, /scorer instruction|SCREENING CRITERIA/i);
            return true;
        }
    );
});

test('a scoring prompt missing one of the rubric\'s active rules is refused', () => {
    // Rubric drift: the candidate is being scored against a rubric that has a rule
    // the instruction and the payload were both built without — the instruction was
    // assembled from an earlier, thinner version. The rule is active, is not decided
    // in code, and appears NOWHERE the model can see it, so the candidate is judged
    // on a requirement nobody asked about and it silently counts as unevaluated.
    const scoredAgainst = rubricFor();
    const stale = compileRubric({
        scoring_calibration: { top: 'owned it end to end', mid: 'contributed', weak: 'no ownership evidence' },
        scoring_rubric: {
            baseline_checks: [
                { rule_id: 'R1', check: 'work_experience shows a shipped production service', resume_field: 'work_experience', reject_if_missing: true },
            ],
            p0_weights: [
                { rule_id: 'P1', signal: 'work_experience shows end-to-end ownership', weight: 100, resume_field: 'work_experience' },
            ],
        },
    });

    const p = fakePrompt(CALL_TYPES.CANDIDATE_SCORE, 'SCREENING CRITERIA:\n{{FINAL_EVALUATION_PROMPT}}\n\nRUBRIC:\n{{SCORING_RUBRIC_JSON}}');

    assert.throws(
        () => forgePrompt(p, {
            FINAL_EVALUATION_PROMPT: stale.final_evaluation_prompt,
            SCORING_RUBRIC_JSON: JSON.stringify(stale.rubric_dsl),
        }, { rubric: scoredAgainst }),
        (err) => {
            assert.match(err.message, /R2/);
            return true;
        }
    );
});

test('a complete scoring prompt passes and returns a snapshot', () => {
    const rubric = rubricFor();
    const p = fakePrompt(CALL_TYPES.CANDIDATE_SCORE, 'SCREENING CRITERIA:\n{{FINAL_EVALUATION_PROMPT}}\n\nRUBRIC:\n{{SCORING_RUBRIC_JSON}}');

    const forged = forgePrompt(p, {
        FINAL_EVALUATION_PROMPT: rubric.final_evaluation_prompt,
        SCORING_RUBRIC_JSON: JSON.stringify(rubric.rubric_dsl),
    }, { rubric });

    assert.equal(forged.callType, CALL_TYPES.CANDIDATE_SCORE);
    assert.ok(forged.prompt.includes('ABSOLUTE EVALUATION RULE'));
    assert.ok(forged.system.length > 200);
    assert.match(forged.snapshot.hash, /^[0-9a-f]{16}$/);
    assert.equal(forged.snapshot.callType, CALL_TYPES.CANDIDATE_SCORE);
    assert.ok(forged.snapshot.estimatedTokens > 0);
    // The exact string that went to the provider, so a result can be explained later.
    assert.equal(forged.snapshot.prompt, forged.prompt);
});

test('a deterministic rule stripped from the model payload is not treated as missing', () => {
    // deterministicRules.js REMOVES code-decided rules from what the model sees —
    // that removal is a feature, and the contract must not fight it.
    const rubric = rubricFor();
    const p = fakePrompt(CALL_TYPES.CANDIDATE_SCORE, 'SCREENING CRITERIA:\n{{FINAL_EVALUATION_PROMPT}}\n\nRUBRIC:\n{{SCORING_RUBRIC_JSON}}');

    const modelFacing = {
        ...rubric.rubric_dsl,
        rules: rubric.rubric_dsl.rules.filter((r) => r.rule_id !== 'R2'),
    };

    assert.doesNotThrow(() => forgePrompt(p, {
        FINAL_EVALUATION_PROMPT: rubric.final_evaluation_prompt,
        SCORING_RUBRIC_JSON: JSON.stringify(modelFacing),
    }, { rubric, decidedInCode: ['R2'] }));
});

test('a disabled rule is not required to appear', () => {
    const rubric = rubricFor();
    rubric.rubric_dsl.rules.find((r) => r.rule_id === 'R2').status = 'disabled';
    const p = fakePrompt(CALL_TYPES.CANDIDATE_SCORE, 'SCREENING CRITERIA:\n{{FINAL_EVALUATION_PROMPT}}\n\nRUBRIC:\n{{SCORING_RUBRIC_JSON}}');

    const modelFacing = {
        ...rubric.rubric_dsl,
        rules: rubric.rubric_dsl.rules.filter((r) => r.rule_id !== 'R2'),
    };

    assert.doesNotThrow(() => forgePrompt(p, {
        FINAL_EVALUATION_PROMPT: rubric.final_evaluation_prompt,
        SCORING_RUBRIC_JSON: JSON.stringify(modelFacing),
    }, { rubric }));
});

// ── RUBRIC_BUILD ─────────────────────────────────────────────────────────────

test('a rubric build fed an empty JD analysis is refused', () => {
    const p = fakePrompt(CALL_TYPES.RUBRIC_BUILD, 'ANALYSIS:\n{{CALL_1_JSON_OUTPUT}}\nEDITS: {{RECRUITER_EDITS}}');
    assert.throws(
        () => forgePrompt(p, { CALL_1_JSON_OUTPUT: '', RECRUITER_EDITS: 'None provided.' }),
        /JD analysis|CALL_1_JSON_OUTPUT/i
    );
});

test('a rubric build fed unparseable JD analysis is refused', () => {
    const p = fakePrompt(CALL_TYPES.RUBRIC_BUILD, 'ANALYSIS:\n{{CALL_1_JSON_OUTPUT}}\nEDITS: {{RECRUITER_EDITS}}');
    assert.throws(
        () => forgePrompt(p, { CALL_1_JSON_OUTPUT: '{not json', RECRUITER_EDITS: 'None.' }),
        /parse|JSON/i
    );
});

// ── Reporting ────────────────────────────────────────────────────────────────

test('every breach is reported at once, not one per run', () => {
    const rubric = rubricFor();
    const p = fakePrompt(CALL_TYPES.CANDIDATE_SCORE, 'SCREENING CRITERIA:\n{{FINAL_EVALUATION_PROMPT}}\nRUBRIC:\n{{SCORING_RUBRIC_JSON}}');

    try {
        forgePrompt(p, {
            FINAL_EVALUATION_PROMPT: '',
            SCORING_RUBRIC_JSON: JSON.stringify({ ...rubric.rubric_dsl, rules: [] }),
        }, { rubric });
        assert.fail('should have thrown');
    } catch (err) {
        assert.ok(err instanceof PromptContractError);
        assert.ok(err.breaches.length >= 2, `expected several breaches, got ${JSON.stringify(err.breaches)}`);
        // A person reading this has to be able to fix it without reading the code.
        assert.match(err.message, /PROMPT_CONTRACT_BREACH/);
        assert.match(err.message, /Nothing was sent/i);
    }
});

test('estimateTokens is the same measure the payload compactor already uses', () => {
    assert.equal(estimateTokens('x'.repeat(400)), 100);
    assert.equal(estimateTokens(''), 0);
    assert.equal(estimateTokens(null), 0);
});

test('assertPromptContract can be called on an already-built prompt', () => {
    const rubric = rubricFor();
    assert.throws(
        () => assertPromptContract({
            callType: CALL_TYPES.CANDIDATE_SCORE,
            system: 'You are a screening engine. '.repeat(12),
            prompt: 'SCREENING CRITERIA:\n\n\nRUBRIC:\n{}',
            context: { rubric },
        }),
        PromptContractError
    );
});

// ── Breach vs warning ────────────────────────────────────────────────────────

test('a legacy instruction missing a section warns, it does not refuse the call', () => {
    // Rubrics frozen before the instruction was assembled in code carry whatever the
    // model wrote. Refusing to score an existing job over a missing phrase would take
    // working jobs down — a worse failure than the weaker instruction it guards.
    const rubric = rubricFor();
    const p = fakePrompt(CALL_TYPES.CANDIDATE_SCORE, 'SCREENING CRITERIA:\n{{FINAL_EVALUATION_PROMPT}}\n\nRUBRIC:\n{{SCORING_RUBRIC_JSON}}');

    const legacy = 'Screen against the rubric below. R1, R2 and P1 all apply. SCORING CALIBRATION: use your judgement.';

    const forged = forgePrompt(p, {
        FINAL_EVALUATION_PROMPT: legacy,
        SCORING_RUBRIC_JSON: JSON.stringify(rubric.rubric_dsl),
    }, { rubric });

    assert.equal(forged.warnings.length, 1);
    assert.match(forged.warnings[0], /ABSOLUTE EVALUATION RULE/);
    // Recorded, not discarded — degradation is invisible afterwards otherwise.
    assert.deepEqual(forged.snapshot.warnings, forged.warnings);
});

test('a complete instruction produces no warnings at all', () => {
    const rubric = rubricFor();
    const p = fakePrompt(CALL_TYPES.CANDIDATE_SCORE, 'SCREENING CRITERIA:\n{{FINAL_EVALUATION_PROMPT}}\n\nRUBRIC:\n{{SCORING_RUBRIC_JSON}}');

    const forged = forgePrompt(p, {
        FINAL_EVALUATION_PROMPT: rubric.final_evaluation_prompt,
        SCORING_RUBRIC_JSON: JSON.stringify(rubric.rubric_dsl),
    }, { rubric });

    assert.deepEqual(forged.warnings, []);
});

// ── A stored rubric with no instruction ──────────────────────────────────────

test('a rubric whose stored instruction is blank is briefed from its DSL, not scored against nothing', async () => {
    // An older frozen rubric can have finalEvaluationPrompt null in the database.
    // The brief is built from the DSL at scoring time, so the stored column cannot
    // starve the model: the call goes out with the rubric's own requirements in the
    // criteria block, never with every candidate judged against nothing.
    const { scoreCandidate } = require('./screeningPipeline');

    const rubricConfig = rubricFor();
    rubricConfig.final_evaluation_prompt = null; // what the column holds

    let seen = null;
    await scoreCandidate({
        rubricConfig,
        candidate: { id: 1, name: 'Jane Doe', resumeText: 'Backend engineer 2018-2024. Owned the payments service.' },
        escalation: { enabled: false },
        runCall: async ({ callType, prompt }) => {
            if (callType === 'RESUME_LENS') return { data: [{ file_name: 'resume.pdf' }], model: 'f', provider: 'f', latencyMs: 1 };
            seen = prompt;
            return { data: { results: [{ candidate_name: 'Jane Doe', field_matches: [], baseline_pass: true, p0_score: 0, overall_score: 0, classification: 'Baseline', reasoning: 'x', confidence: 'low' }] }, model: 'f', provider: 'f', latencyMs: 1 };
        },
    }).catch((err) => { throw new Error(`scoring must proceed on a blank stored brief: ${err.message}`); });

    assert.ok(seen, 'the model was called');
    for (const rule of rubricConfig.rubric_dsl.rules) {
        assert.ok(seen.includes(rule.rule_id), `the brief built from the DSL names ${rule.rule_id}`);
    }
});

test('a scored rule at weight 0 is not required to appear — the recruiter took it out of play', () => {
    const rubric = rubricFor();
    const r2 = rubric.rubric_dsl.rules.find((r) => r.rule_id === 'R2');
    r2.weight = 0; r2.hard_filter = false;
    const p = fakePrompt(CALL_TYPES.CANDIDATE_SCORE, 'SCREENING CRITERIA:\n{{FINAL_EVALUATION_PROMPT}}\n\nRUBRIC:\n{{SCORING_RUBRIC_JSON}}');
    const modelFacing = { ...rubric.rubric_dsl, rules: rubric.rubric_dsl.rules.filter((r) => r.rule_id !== 'R2') };
    assert.doesNotThrow(() => forgePrompt(p, {
        FINAL_EVALUATION_PROMPT: rubric.final_evaluation_prompt,
        SCORING_RUBRIC_JSON: JSON.stringify(modelFacing),
    }, { rubric }));
});
