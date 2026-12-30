#!/usr/bin/env node
/**
 * Prompt token report, ZERO model calls.
 *
 *   node evals/promptTokens.js            # a table
 *   node evals/promptTokens.js --json     # the same as JSON
 *
 * What it measures: every prompt the screening engine sends, built exactly as the pipeline builds it, and sized
 * with the repo's own estimator (promptForge.estimateTokens = ceil(chars / 4), the same measure payloadCompactor
 * and the prompt token budget use), so a number here means the same thing as a budget anywhere else. It is a
 * relative measure: DeepSeek's real tokenizer counts JSON and code differently, so use it to compare two versions
 * of a prompt on the same inputs, never as a bill.
 *
 * How the per-candidate prompts are built: the replay harness (evals/replayAudit.js) rescoring the five fixture
 * candidates through the real runner with the model replaced by the recorded stub; this file only wraps
 * `build()` to record the string. The compile prompts are built from the fixture job and its stored analysis.
 * Provider keys are blanked for the run; nothing here can reach a provider.
 *
 * "cachePrefix" is the longest prefix the five score prompts share (what DeepSeek's prefix cache can serve across
 * candidates); "calls" is what the replay made per candidate, so a change to the second-opinion triggers shows.
 */

'use strict';

for (const key of ['DEEPSEEK_API_KEY', 'GROQ_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'ANTHROPIC_API_KEY']) process.env[key] = '';

const { estimateTokens } = require('../services/screening/promptForge');
const { adaptSystemPrompt } = require('../services/screening/promptAdapters');
const candidateScore = require('../services/screening/prompts/candidateScore');
const resumeLens = require('../services/screening/prompts/resumeLens');
const jdAnalysis = require('../services/screening/prompts/jdAnalysis');
const resumeStructure = require('../services/screening/prompts/resumeStructure');
const rubricBuild = require('../services/screening/prompts/rubricBuild');
const rubricSynthesize = require('../services/screening/prompts/rubricSynthesize');
const { buildFinalEvaluationPrompt } = require('../services/screening/finalEvaluationPrompt');
const { lensFor, applyLens } = require('../services/screening/compileLenses');
const { requiredSkillsLine } = require('../services/screening/jdCoverage');
const { analysisForBuild } = require('../services/screening/prompts/compileShared');
const { loadAuditFixtures, rescore } = require('./replayAudit');

const SLUGS = ['rohan', 'vikram', 'sneha', 'ananya', 'karan'];
const tok = (text) => estimateTokens(text);
// DeepSeek gets the output-discipline block appended to every system prompt (promptAdapters.js).
const system = (mod) => adaptSystemPrompt(mod.system, 'deepseek');
const commonPrefix = (strings) => strings.reduce((prefix, s) => {
    let i = 0;
    while (i < Math.min(prefix.length, s.length) && prefix[i] === s[i]) i += 1;
    return prefix.slice(0, i);
});
const mean = (numbers) => Math.round(numbers.reduce((a, b) => a + b, 0) / numbers.length);

async function measure() {
    const fixtures = loadAuditFixtures();

    // The real per-candidate prompts, and the calls a replay makes per candidate.
    const seen = { RESUME_LENS: {}, CANDIDATE_SCORE: {} };
    let current = null;
    const wrap = (mod, type) => {
        const original = mod.build;
        mod.build = (vars) => {
            const text = original(vars);
            (seen[type][current] = seen[type][current] || []).push(text);
            return text;
        };
        return () => { mod.build = original; };
    };
    const restore = [wrap(resumeLens, 'RESUME_LENS'), wrap(candidateScore, 'CANDIDATE_SCORE')];
    const calls = {};
    try {
        for (const slug of SLUGS) {
            current = slug;
            const result = await rescore(slug, { fixtures });
            calls[slug] = { lens: result.modelCalls.filter((c) => c === 'RESUME_LENS').length, score: result.modelCalls.filter((c) => c === 'CANDIDATE_SCORE').length };
        }
    } finally {
        restore.forEach((fn) => fn());
    }

    const perCandidate = (type, mod) => {
        const first = SLUGS.map((s) => seen[type][s][0]);
        const shared = commonPrefix(first);
        return {
            system: tok(system(mod)),
            meanTotal: mean(first.map((p) => tok(p) + tok(system(mod)))),
            cachePrefix: tok(shared) + tok(system(mod)),
        };
    };

    const job = fixtures.job;
    const analysis = fixtures.rubric.jdAnalysisJson;
    // The compile prompt exactly as screeningPipeline.compileRubricForJob builds it: the
    // seven-key analysis projection, the REQUIRED SKILLS line, and the lens as the only per-build tail.
    const buildVars = {
        JD_TEXT: job.description, CALL_1_JSON_OUTPUT: JSON.stringify(analysisForBuild(analysis)),
        REQUIRED_SKILLS: requiredSkillsLine(job.requiredSkills) || 'None.',
        RECRUITER_GAP_ANSWERS: 'None provided.', RECRUITER_EDITS: 'None provided.',
    };
    const base = rubricBuild.build(buildVars);
    const builds = [0, 1, 2].map((i) => applyLens(base, lensFor(i)));
    const empty = (mod, vars) => tok(mod.build(vars));

    return {
        method: 'ceil(chars/4), DeepSeek system prompt included',
        callsPerCandidate: calls,
        totalCallsForFive: Object.values(calls).reduce((a, c) => a + c.lens + c.score, 0),
        CANDIDATE_SCORE: {
            ...perCandidate('CANDIDATE_SCORE', candidateScore),
            staticTemplate: empty(candidateScore, { FINAL_EVALUATION_PROMPT: '', SCORING_RUBRIC_JSON: '', CANDIDATES_JSON: '' }),
        },
        RESUME_LENS: {
            ...perCandidate('RESUME_LENS', resumeLens),
            staticTemplate: empty(resumeLens, { ROLE_TYPE: '', ROLE_CONTEXT: '', ONE_LINER: '', BASELINE_SIGNALS: '', P0_SIGNALS: '', CANDIDATE_FACTS: '', RESUME_TEXT: '' }),
        },
        // The JD analysis: `crossJobPrefix` is what two DIFFERENT jobs share (system + every static line up to the JD), i.e.
        // what DeepSeek's prefix cache can serve across compiles; it is the whole static prompt once the JD sits last.
        JD_ANALYSIS: {
            system: tok(system(jdAnalysis)),
            total: tok(system(jdAnalysis)) + tok(jdAnalysis.build({ JOB_LEVEL: 'mid', JOB_TITLE: job.title || 'not stated', JD_TEXT: job.description })),
            staticTemplate: empty(jdAnalysis, { JOB_LEVEL: '', JOB_TITLE: '', JD_TEXT: '' }),
            crossJobPrefix: tok(system(jdAnalysis)) + tok(commonPrefix([jdAnalysis.build({ JOB_LEVEL: 'mid', JOB_TITLE: 'A', JD_TEXT: `A ${job.description}` }), jdAnalysis.build({ JOB_LEVEL: 'senior', JOB_TITLE: 'B', JD_TEXT: `B another job entirely` })])),
        },
        // The resume-structure fallback (a rare call: only when the parser found no work history). Mean over the five fixture
        // resume texts (the real fallback sees the masked text; the size is the same order); `crossResumePrefix` is the static part two resumes share.
        STRUCTURED_PARSE: {
            system: tok(system(resumeStructure)),
            staticTemplate: empty(resumeStructure, { RESUME_TEXT: '' }),
            total: mean(SLUGS.map((slug) => tok(system(resumeStructure)) + tok(resumeStructure.build({ RESUME_TEXT: fixtures.candidates[slug].application.resumeText || '' })))),
            crossResumePrefix: tok(system(resumeStructure)) + tok(commonPrefix([resumeStructure.build({ RESUME_TEXT: 'A one' }), resumeStructure.build({ RESUME_TEXT: 'B two' })])),
        },
        RUBRIC_BUILD: {
            system: tok(system(rubricBuild)),
            threeBuilds: builds.reduce((a, b) => a + tok(b) + tok(system(rubricBuild)), 0),
            sharedPrefix: tok(commonPrefix(builds)),
            staticTemplate: empty(rubricBuild, { JD_TEXT: '', CALL_1_JSON_OUTPUT: '', REQUIRED_SKILLS: '', RECRUITER_GAP_ANSWERS: '', RECRUITER_EDITS: '' }),
            // The part identical for every JOB (what DeepSeek's prefix cache can serve across jobs, incl. the first build of a job).
            staticHead: tok(rubricBuild.staticHead()) + tok(system(rubricBuild)),
            oneBuild: Math.round(builds.reduce((a, b) => a + tok(b), 0) / builds.length) + tok(system(rubricBuild)),
            analysisTokens: { full: tok(JSON.stringify(analysis)), projected: tok(JSON.stringify(analysisForBuild(analysis))) },
        },
        RUBRIC_SYNTHESIZE: {
            system: tok(system(rubricSynthesize)),
            staticTemplate: empty(rubricSynthesize, { PREVIOUS_RUBRIC_JSON: '', BASE_CRITERIA_JSON: '', EXTRA_PARAMS_HISTORY: '', CANDIDATE_FEEDBACK_JSON: '', JD_TEXT: '' }),
        },
        FINAL_EVALUATION_PROMPT: {
            tokens: tok(buildFinalEvaluationPrompt({ rubric: fixtures.rubric.rubricDsl, jdAnalysis: analysis, calibration: fixtures.rubric.rubricDsl.scoring_calibration })),
        },
    };
}

if (require.main === module) {
    measure().then((report) => {
        if (process.argv.includes('--json')) {
            console.log(JSON.stringify(report, null, 2));
            return;
        }
        const rows = [
            ['CANDIDATE_SCORE  mean tokens per call', report.CANDIDATE_SCORE.meanTotal],
            ['  static template (no job, no candidate)', report.CANDIDATE_SCORE.staticTemplate],
            ['  shared cache prefix across the 5 candidates', report.CANDIDATE_SCORE.cachePrefix],
            ['RESUME_LENS      mean tokens per call', report.RESUME_LENS.meanTotal],
            ['  static template', report.RESUME_LENS.staticTemplate],
            ['  shared cache prefix across the 5 candidates', report.RESUME_LENS.cachePrefix],
            ['JD_ANALYSIS      one call', report.JD_ANALYSIS.total],
            ['  static template (no JD)', report.JD_ANALYSIS.staticTemplate],
            ['  cross-job cacheable prefix', report.JD_ANALYSIS.crossJobPrefix],
            ['STRUCTURED_PARSE one call (fallback, rare)', report.STRUCTURED_PARSE.total],
            ['  static template', report.STRUCTURED_PARSE.staticTemplate],
            ['  cross-resume cacheable prefix', report.STRUCTURED_PARSE.crossResumePrefix],
            ['RUBRIC_BUILD     three builds', report.RUBRIC_BUILD.threeBuilds],
            ['  one build (mean of the three)', report.RUBRIC_BUILD.oneBuild],
            ['  static template', report.RUBRIC_BUILD.staticTemplate],
            ['  static head, cached across jobs', report.RUBRIC_BUILD.staticHead],
            ['  shared prefix of the three', report.RUBRIC_BUILD.sharedPrefix],
            ['  JD analysis sent (full -> projected)', `${report.RUBRIC_BUILD.analysisTokens.full} -> ${report.RUBRIC_BUILD.analysisTokens.projected}`],
            ['RUBRIC_SYNTHESIZE static template', report.RUBRIC_SYNTHESIZE.staticTemplate],
            ['FINAL_EVALUATION_PROMPT (fixture job, all rules)', report.FINAL_EVALUATION_PROMPT.tokens],
        ];
        console.log(`Prompt tokens, ${report.method} (a relative measure, not a bill)`);
        for (const [label, n] of rows) console.log(`${label.padEnd(52)} ${String(n).padStart(7)}`);
        console.log('Model calls per audit candidate (replay, recorded stub):');
        for (const [slug, c] of Object.entries(report.callsPerCandidate)) console.log(`  ${slug.padEnd(8)} ${c.lens} lens + ${c.score} score = ${c.lens + c.score}`);
        console.log(`  total for the five: ${report.totalCallsForFive}`);
    }).catch((err) => {
        console.error(err);
        process.exit(1);
    });
}

module.exports = { measure };
