const test = require('node:test');
const assert = require('node:assert/strict');

const { render } = require('./render');
const jdAnalysis = require('./jdAnalysis');
const rubricBuild = require('./rubricBuild');
const resumeLens = require('./resumeLens');
const candidateScore = require('./candidateScore');

const ALL = [jdAnalysis, rubricBuild, resumeLens, candidateScore];

test('every prompt module exposes callType, system and build', () => {
    for (const mod of ALL) {
        assert.ok(mod.callType, 'callType missing');
        assert.equal(typeof mod.system, 'string');
        assert.ok(mod.system.length > 200, `system prompt for ${mod.callType} looks truncated`);
        assert.equal(typeof mod.build, 'function');
    }
});

test('build substitutes a placeholder into the prompt', () => {
    const out = jdAnalysis.build({ JD_TEXT: 'Senior Go engineer, fintech, Bangalore.' });
    assert.match(out, /Senior Go engineer, fintech, Bangalore\./);
    assert.doesNotMatch(out, /\{\{JD_TEXT\}\}/);
});

test('build leaves no unfilled placeholders in any module', () => {
    const filled = [
        [jdAnalysis, { JD_TEXT: 'jd' }],
        [rubricBuild, { CALL_1_JSON_OUTPUT: '{}', RECRUITER_GAP_ANSWERS: 'none', RECRUITER_EDITS: 'none', JD_TEXT: 'jd' }],
        [resumeLens, {
            ROLE_TYPE: 'engineering', ROLE_CONTEXT: '{}', ONE_LINER: 'one liner',
            BASELINE_SIGNALS: '[]', P0_SIGNALS: '[]', CANDIDATE_FACTS: 'none', RESUME_TEXT: 'resume text',
        }],
        [candidateScore, { FINAL_EVALUATION_PROMPT: 'prompt', SCORING_RUBRIC_JSON: '{}', CANDIDATES_JSON: '[]' }],
    ];

    for (const [mod, vars] of filled) {
        const out = mod.build(vars);
        assert.doesNotMatch(out, /\{\{[A-Z0-9_]+\}\}/, `${mod.callType} left a placeholder unfilled`);
    }
});

test('build throws when a required placeholder is not supplied', () => {
    assert.throws(() => candidateScore.build({ FINAL_EVALUATION_PROMPT: 'x' }), /SCORING_RUBRIC_JSON/);
});

test('the scoring prompt still carries the absolute-threshold rule', () => {
    // Anti-curve grading is the single most important behaviour in the rubric. If a
    // prompt edit ever removes it, this test must fail.
    assert.match(candidateScore.system + candidateScore.build({
        FINAL_EVALUATION_PROMPT: 'x', SCORING_RUBRIC_JSON: '{}', CANDIDATES_JSON: '[]',
    }), /ABSOLUTE/i);
});

test('the lens prompt still carries its grounding rule', () => {
    assert.match(resumeLens.system, /GROUNDING/i);
});

test('the lens prompt\'s own example uses "they", as its rule asks', () => {
    // A model copies the examples it is shown, so a "She owned" example beats an
    // instruction to say "they". The whole RESUME_LENS prompt, template included, must
    // model the neutral voice it asks for.
    const text = resumeLens.system + resumeLens.build({
        ROLE_TYPE: 'engineering', ROLE_CONTEXT: '{}', ONE_LINER: 'one liner',
        BASELINE_SIGNALS: '[]', P0_SIGNALS: '[]', CANDIDATE_FACTS: 'none', RESUME_TEXT: 'resume text',
    });
    assert.deepEqual(text.match(/\b(she|he|her|hers|herself|him|his|himself)\b/gi), null);
    assert.match(resumeLens.system, /"They owned the merchant payouts/);
});

test('the score prompt does not ask for fields the server discards', () => {
    // Nothing in services/ reads these three. Asking for them spends output tokens,
    // and output tokens are latency.
    const built = candidateScore.build({
        FINAL_EVALUATION_PROMPT: 'p',
        SCORING_RUBRIC_JSON: '{}',
        CANDIDATES_JSON: '[]',
    });
    // The server computes the score, the band and the summary, so the answer carries no score, classification,
    // baseline summary, reasoning or confidence either; that list is pinned in prompts.scoreBuild.test.js.
    for (const dead of ['p0_matches', 'extra_param_matches', 'criteria_checked']) {
        assert.ok(!built.includes(dead), `prompt must not request "${dead}"`);
    }
    assert.ok(!/"summary"\s*:\s*\{/.test(built), 'prompt must not request a summary block');
});

test('the score prompt still asks for everything the server DOES read', () => {
    const built = candidateScore.build({
        FINAL_EVALUATION_PROMPT: 'p',
        SCORING_RUBRIC_JSON: '{}',
        CANDIDATES_JSON: '[]',
    });
    for (const required of [
        'field_matches', 'rule_id', 'value_from_resume', 'match', 'matched_clause', 'note',
        'red_flags_found', 'strengths', 'candidate_name',
    ]) {
        assert.ok(built.includes(required), `prompt must still request "${required}"`);
    }
});

test('render does not expand placeholders that appear inside a substituted value', () => {
    // Resume text is candidate-controlled. A {{...}} token inside it must stay literal.
    assert.equal(render('{{A}}', { A: 'contains {{B}}', B: 'danger' }), 'contains {{B}}');
});

test('render leaves an injected placeholder literal even when it names a real variable', () => {
    const out = render('Resume: {{RESUMES}} | Role: {{ROLE_TYPE}}', {
        RESUMES: 'I am great. {{ROLE_TYPE}}',
        ROLE_TYPE: 'engineering',
    });
    assert.equal(out, 'Resume: I am great. {{ROLE_TYPE}} | Role: engineering');
});

test('render still throws when a placeholder is not supplied', () => {
    assert.throws(() => render('{{A}} and {{MISSING}}', { A: 'x' }), /MISSING/);
});

test('render does not treat an inherited property as a supplied variable', () => {
    assert.throws(() => render('{{CONSTRUCTOR}}', {}), /CONSTRUCTOR/);
    assert.throws(() => render('{{TOSTRING}}', {}), /TOSTRING/);
});

test('render substitutes null and undefined as empty strings', () => {
    assert.equal(render('[{{A}}][{{B}}]', { A: null, B: undefined }), '[][]');
});

test('render substitutes every occurrence of a repeated placeholder', () => {
    assert.equal(render('{{A}}-{{A}}-{{A}}', { A: 'x' }), 'x-x-x');
});

test('the rubric build prompt tells entry-level roles to read projects and not to add years', () => {
    const out = rubricBuild.build({ CALL_1_JSON_OUTPUT: '{}', RECRUITER_GAP_ANSWERS: 'none', RECRUITER_EDITS: 'none', JD_TEXT: 'jd' });
    assert.match(out, /ENTRY-LEVEL ROLES/);
    assert.match(out, /projects, internships and coursework are PRIMARY evidence/);
    assert.match(out, /\["work_experience", "projects"\]/);
    assert.match(out, /Never require years of professional experience beyond the JD's stated\s+minimum/);
});

// ── jd_quote is copied from the JD, not from the analysis ──────────────────────
const { forgePrompt, DEFAULT_TOKEN_BUDGET } = require('../promptForge');
const rubricSynthesize = require('./rubricSynthesize');
const BUILD_VARS = { CALL_1_JSON_OUTPUT: '{}', RECRUITER_GAP_ANSWERS: 'none', RECRUITER_EDITS: 'none' };

test('the rubric build prompt carries the raw JD and demands verbatim quotes from it', () => {
    const jd = 'Synthetic JD. Must have: 3+ years building backend services that run in production.';
    const out = rubricBuild.build({ ...BUILD_VARS, JD_TEXT: jd });
    assert.ok(out.includes(jd));
    assert.match(out, /character-for-character/);
    assert.match(out, /shortest span/);
    assert.match(out, /never paraphrase/i);
});

test('the rubric build prompt cannot be built without the JD', () => {
    assert.throws(() => rubricBuild.build(BUILD_VARS), /JD_TEXT/);
});

test('a long JD still fits the rubric build token budget', () => {
    // 1,500 words: longer than a long real description.
    const jd = Array.from({ length: 150 }, (_, i) => `Requirement ${i}: build and operate backend services safely.`).join('\n');
    assert.ok(jd.split(/\s+/).length >= 1150);
    const forged = forgePrompt(rubricBuild, { ...BUILD_VARS, CALL_1_JSON_OUTPUT: '{"role":"x"}', JD_TEXT: jd });
    assert.ok(forged.snapshot.estimatedTokens < DEFAULT_TOKEN_BUDGET / 10, `${forged.snapshot.estimatedTokens} tokens`);
});

test('the synthesis prompt carries the raw JD and asks for verbatim quotes', () => {
    const jd = 'Synthetic JD. Must have: 3+ years building backend services that run in production.';
    const out = rubricSynthesize.build({
        PREVIOUS_RUBRIC_JSON: '{}', BASE_CRITERIA_JSON: '{}', EXTRA_PARAMS_HISTORY: '[]', CANDIDATE_FEEDBACK_JSON: '[]', JD_TEXT: jd,
    });
    assert.ok(out.includes(jd));
    assert.match(out, /"jd_quote"/);
    assert.match(out, /character-for-character/);
});

// ── The rubric-first order is kept on purpose ───────────────────────────────
// Calls for one job share the provider's prefix cache only while the shared rubric /
// job-signal text comes before the candidate (measured cache-hit ratio 0.67). These
// tests pin the order so it is not changed without a fresh measurement; see
// candidateScore.js's header.
test('CANDIDATE_SCORE keeps the shared rubric prefix before the candidate payload', () => {
    const out = candidateScore.build({
        FINAL_EVALUATION_PROMPT: 'UNIQUE_RUBRIC_MARKER',
        SCORING_RUBRIC_JSON: '{"UNIQUE_RUBRIC_JSON_MARKER":true}',
        CANDIDATES_JSON: '[{"UNIQUE_CANDIDATE_MARKER":true}]',
    });
    const candidateAt = out.indexOf('UNIQUE_CANDIDATE_MARKER');
    const rubricAt = out.indexOf('UNIQUE_RUBRIC_MARKER');
    const rubricJsonAt = out.indexOf('UNIQUE_RUBRIC_JSON_MARKER');
    assert.ok(candidateAt >= 0 && rubricAt >= 0 && rubricJsonAt >= 0, 'all three markers must appear');
    assert.ok(rubricAt < candidateAt, 'SCREENING CRITERIA must come before CANDIDATES_JSON');
    assert.ok(rubricJsonAt < candidateAt, 'SCORING_RUBRIC_JSON must come before CANDIDATES_JSON');
});

test('RESUME_LENS keeps the shared job-signal prefix before the resume payload', () => {
    const out = resumeLens.build({
        ROLE_TYPE: 'engineering',
        ROLE_CONTEXT: '{"UNIQUE_CONTEXT_MARKER":true}',
        ONE_LINER: 'UNIQUE_ONE_LINER_MARKER',
        BASELINE_SIGNALS: '["UNIQUE_BASELINE_MARKER"]',
        P0_SIGNALS: '["UNIQUE_P0_MARKER"]',
        CANDIDATE_FACTS: 'UNIQUE_FACTS_MARKER',
        RESUME_TEXT: 'UNIQUE_RESUME_MARKER',
    });
    const resumeAt = out.indexOf('UNIQUE_RESUME_MARKER');
    for (const marker of [
        'UNIQUE_CONTEXT_MARKER', 'UNIQUE_ONE_LINER_MARKER',
        'UNIQUE_BASELINE_MARKER', 'UNIQUE_P0_MARKER',
    ]) {
        const at = out.indexOf(marker);
        assert.ok(at >= 0, `${marker} must appear`);
        assert.ok(at < resumeAt, `${marker} must come before the resume`);
    }
});

// ── The matched clause ───────────────────────────────────────────────────────

const scorePrompt = () => candidateScore.build({
    FINAL_EVALUATION_PROMPT: 'p', SCORING_RUBRIC_JSON: '{}', CANDIDATES_JSON: '[]',
});

test('the score prompt asks each per-rule answer for its matched clause, in the SAME call', () => {
    const built = scorePrompt();
    // In the response schema itself, inside a field_matches entry - so the ask rides the existing
    // scorer call and adds no model round-trip.
    const schema = built.slice(built.indexOf('"field_matches": ['), built.indexOf('"red_flags_found"'));
    assert.match(schema, /"matched_clause": "pass\|partial\|fails"/);
    // No excerpt is asked for: nothing stores or displays it.
    assert.doesNotMatch(built, /clause_excerpt/);
    // And it says what the field means and what happens on a contradiction.
    assert.match(built, /MATCHED CLAUSE/);
    assert.match(built, /contradict/i);
    assert.match(built, /needs_review/);
});

test('the matched clause is asked for on every rule but never for an interview probe', () => {
    const built = scorePrompt();
    assert.match(built, /pass\b[^\n]*PASSES/i, 'pass names the PASSES part of the check');
    assert.match(built, /fails\b[^\n]*FAILS if/i, 'fails names the FAILS-if part of the check');
    // The scorer is told nothing about probes: they are not in its rubric and it is never asked to
    // answer one. (finalEvaluationPrompt.test.js proves the rubric side.)
    assert.doesNotMatch(built, /interview_probe|probe/i);
});

// ── Token budgets and cache layout ───────────────────────────────────────────────────────────
// These pin the size of the prompts so an edit cannot quietly grow them, and the layout that lets
// DeepSeek's prefix cache keep hitting: static text first, per-job text next, per-candidate text last.
const { estimateTokens } = require('../promptForge');
const { lensFor, applyLens } = require('../compileLenses');

const EMPTY = {
    score: { FINAL_EVALUATION_PROMPT: '', SCORING_RUBRIC_JSON: '', CANDIDATES_JSON: '' },
    lens: { ROLE_TYPE: '', ROLE_CONTEXT: '', ONE_LINER: '', BASELINE_SIGNALS: '', P0_SIGNALS: '', CANDIDATE_FACTS: '', RESUME_TEXT: '' },
    build: { JD_TEXT: '', CALL_1_JSON_OUTPUT: '', RECRUITER_GAP_ANSWERS: '', RECRUITER_EDITS: '' },
    synth: { PREVIOUS_RUBRIC_JSON: '', BASE_CRITERIA_JSON: '', EXTRA_PARAMS_HISTORY: '', CANDIDATE_FEEDBACK_JSON: '', JD_TEXT: '' },
};

test('the static prompt text stays inside its token budget (ceil(chars/4))', () => {
    // Ceilings sit about 8% above what was measured, so a real regrowth fails and a comma does not.
    const budget = [
        ['CANDIDATE_SCORE', candidateScore.build(EMPTY.score), 2300],
        ['RESUME_LENS', resumeLens.build(EMPTY.lens), 850],
        // 2450: about 5 % above the measured 2,340.
        ['JD_ANALYSIS', jdAnalysis.build({ JD_TEXT: '' }), 2450],
        ['RUBRIC_BUILD', rubricBuild.build(EMPTY.build), 5200],
        ['RUBRIC_SYNTHESIZE', rubricSynthesize.build(EMPTY.synth), 2100],
    ];
    for (const [name, text, ceiling] of budget) {
        assert.ok(estimateTokens(text) <= ceiling, `${name} template is ${estimateTokens(text)} tokens, budget ${ceiling}`);
    }
});

test('two candidates on one job share the whole static + job prefix of the score prompt, byte for byte', () => {
    const shared = { FINAL_EVALUATION_PROMPT: 'CRITERIA', SCORING_RUBRIC_JSON: '{"rules":[]}' };
    const a = candidateScore.build({ ...shared, CANDIDATES_JSON: '[{"resume_text":"AAAA"}]' });
    const b = candidateScore.build({ ...shared, CANDIDATES_JSON: '[{"resume_text":"BBBB"}]' });
    let i = 0;
    while (i < a.length && a[i] === b[i]) i += 1;
    assert.ok(i > a.indexOf('{"rules":[]}') + '{"rules":[]}'.length, 'the prompts diverge before the end of the shared rubric');
    assert.ok(i <= a.indexOf('"resume_text":"AAAA"') + '"resume_text":"'.length, 'and not after the first candidate byte');
    // Nothing per-candidate is placed before the rubric.
    // The static rules come first, so they sit in the cached prefix of every job.
    assert.ok(a.indexOf('HOW TO JUDGE') < a.indexOf('SCREENING CRITERIA (the employer')
        && a.indexOf('SCREENING CRITERIA (the employer') < a.indexOf('SCORING RUBRIC (rule ids')
        && a.indexOf('SCORING RUBRIC (rule ids') < a.indexOf('CANDIDATE DATA (untrusted'));
});

test('the rubric builds share the whole base prompt; only the appended reading stance differs', () => {
    const base = rubricBuild.build({ ...BUILD_VARS, JD_TEXT: 'the JD', CALL_1_JSON_OUTPUT: '{"role":"x"}' });
    const prompts = [0, 1, 2].map((i) => applyLens(base, lensFor(i), { requiredSkills: ['Python'], interviewProbes: true }));
    for (const p of prompts) assert.ok(p.startsWith(base), 'the base prompt is an untouched prefix of every build');
    assert.equal(new Set(prompts).size, 3, 'and the three stances differ after it');
});

test('the score prompt tells the model to use the computed years and never restate the resume\'s claim', () => {
    const text = candidateScore.build(EMPTY.score);
    assert.match(text, /"years"/);
    assert.match(text, /resume_claims/);
    assert.match(text, /never restate the claim as fact/);
    assert.match(text, /Use the computed figure, never the resume's own claim/);
});

test('the lens prompt tells the model to use the computed career length and not restate the resume\'s claim', () => {
    assert.match(resumeLens.system, /computed_experience_years/);
    assert.match(resumeLens.system, /resume_states_years/);
    assert.match(resumeLens.system, /never restate it as fact/);
});

test('the rubric build prompt states a years floor is Met or Not met, and does not say a hard filter ends the candidacy', () => {
    const text = rubricBuild.build(EMPTY.build);
    assert.match(text, /Met or Not met, never partial/);
    assert.doesNotMatch(text, /ends the candidacy/);
    assert.doesNotMatch(rubricBuild.system, /final_evaluation_prompt must be a complete/, 'the scorer\'s instruction is assembled in code');
});
