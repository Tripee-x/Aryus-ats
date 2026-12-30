#!/usr/bin/env node
/**
 * Compile a job description in memory and print what the compile prompts produced: the level, the P0 signals, every scored rule's weight and
 * JD quote, the pairs of rules that quote one line, the largest share and the compile's warnings. No database, no server.
 *
 *   node evals/compileProbe.js --jd <file.txt> [--min-exp N] [--title "..."] [--compiles N] [--json <path>] [--fake]
 *
 * WITHOUT --fake THIS CALLS THE LIVE MODEL (4 calls per compile at the default 3 lenses, paid). Only the integrator's live step does that, under a
 * spend cap and with approval (evals/README.md). --fake answers every call from a canned reply and is what the unit test runs.
 */
'use strict';

const fs = require('fs');
const { compileRubricForJob } = require('../services/screening/screeningPipeline');
const { levelOf } = require('../services/screening/rubricCompiler');
const { isScoredRule } = require('../services/screening/ruleScope');
const { sharedJdLinePairs, largestShare } = require('../services/screening/rubricPostprocess');

const FAKE_ANALYSIS = {
    role: 'Engineer', role_type: 'engineering',
    role_context: { seniority_level: 'mid', archetype: 'builder', people_management: false, org_stage: 'unknown', domain_constraints: '' },
    one_liner: 'Someone who has owned services in production.',
    baseline_signals: ['Has run a service in production.'], p0_signals: ['Has owned a service end to end.', 'Has led a design others built on.', 'Has mentored engineers.'],
    red_flags: [], jd_quality_score: 8, vague_requirements: [], conflicting_requirements: [], gap_questions: [],
};

/** A canned runCall for --fake: one baseline and one P0 rule per quote, the first sentences of the JD. */
const fakeRunCall = (jdText) => async (call) => {
    if (call.callType === 'JD_ANALYSIS') return { data: FAKE_ANALYSIS, usage: {} };
    const lines = String(jdText).split(/\n+/).map((l) => l.trim()).filter(Boolean).slice(0, 8);
    const item = (id, i, extra) => ({
        rule_id: id, label: `Rule ${id}`, claim: `Shows the work in line ${i + 1}`, partial: 'the same, narrower', fails: '',
        jd_quote: lines[i] || '', resume_field: 'work_experience', predicate: null, ...extra,
    });
    return {
        data: {
            scoring_calibration: { top: 'a', mid: 'b', weak: 'c' },
            scoring_rubric: {
                baseline_checks: lines.slice(0, 4).map((_, i) => item(`R${i + 1}`, i, { weight: 10, reject_if_missing: false })),
                p0_weights: lines.slice(0, 4).map((_, i) => item(`P${i + 1}`, i, { weight: i === 0 ? 40 : 10 })),
                red_flag_checks: [],
            },
            interview_probes: [],
        },
        usage: {},
    };
};

const probe = async ({ jdText, minExperience = null, title = '', compiles = 1, fake = false, runCall = null }) => {
    const jobFacts = { minExperience };
    const out = await compileRubricForJob({
        jdText, jobFacts, jobTitle: title, compiles,
        ...(fake ? { runCall: fakeRunCall(jdText) } : (runCall ? { runCall } : {})),
    });
    const rules = out.config.rubric_dsl.rules;
    const scored = rules.filter(isScoredRule);
    return {
        level: levelOf(jobFacts),
        compilerVersion: out.config.scoring_config.compiler_version,
        p0Signals: out.jdAnalysis.p0_signals,
        scoredRules: scored.map((r) => ({ rule_id: r.rule_id, type: r.type, weight: r.weight, jd_quote: r.jd_quote || '', jd_line_shared: r.jd_line_shared || null })),
        sharedLinePairs: sharedJdLinePairs(rules, jdText).map(({ a, b }) => [a.rule_id, b.rule_id]),
        largestShare: largestShare(rules),
        postprocess: out.consensus && out.consensus.rubricPostprocess,
        warnings: out.warnings,
    };
};

async function main() {
    const args = process.argv.slice(2);
    const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
    const file = flag('--jd');
    if (!file) throw new Error('usage: node evals/compileProbe.js --jd <file.txt> [--min-exp N] [--title "..."] [--compiles N] [--json <path>] [--fake]');
    const result = await probe({
        jdText: fs.readFileSync(file, 'utf8'),
        minExperience: flag('--min-exp') === null ? null : Number(flag('--min-exp')),
        title: flag('--title') || '',
        compiles: flag('--compiles') ? Number(flag('--compiles')) : 1,
        fake: args.includes('--fake'),
    });
    console.log(`level ${result.level} | compiler ${result.compilerVersion} | largest share ${result.largestShare && result.largestShare.weight} | shared-line pairs ${result.sharedLinePairs.length}`);
    console.log('P0 signals:'); for (const s of result.p0Signals) console.log(`  - ${s}`);
    console.log('scored rules:'); for (const r of result.scoredRules) console.log(`  ${r.rule_id} ${r.type} ${r.weight}${r.jd_line_shared ? ` (shares a line with ${r.jd_line_shared})` : ''}  "${r.jd_quote}"`);
    for (const w of result.warnings) console.log(`warning: ${w}`);
    if (flag('--json')) fs.writeFileSync(flag('--json'), JSON.stringify(result, null, 2));
}

if (require.main === module) main().catch((err) => { console.error(err.message); process.exit(1); });
module.exports = { probe, fakeRunCall };
