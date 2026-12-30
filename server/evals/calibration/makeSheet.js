#!/usr/bin/env node
/**
 * A blind human-calibration sheet: one row per resume x rule, with empty columns
 * for three reviewers to fill in a verdict (pass, partial or fail).
 *
 *   node evals/calibration/makeSheet.js --job <jobId>  [--resumes 25] [--out sheet.csv]
 *   node evals/calibration/makeSheet.js --rules-file rules.json         (JSON array of {ruleId, description})
 *   node evals/calibration/makeSheet.js                                 (audit fixture rules, else a synthetic example)
 *
 * The replay tools only check the ATS against itself and against one reader's
 * truth table. To say how accurate a rule is, people who have not seen the
 * ATS's answer must grade the same resume x rule pairs, and agreement.js then
 * compares them. So the sheet carries ONLY the rule labels (the recruiter-facing
 * rule text). No score, no verdict, no evidence quote and no model output is in it,
 * and the resumes are named R01.. so the sheet holds no candidate name, email or
 * phone. The mapping from R01.. to a real resume stays with whoever runs the
 * calibration (write it in a private file, never in the repo).
 *
 * Rules come from, in order: --rules-file; --job (a SELECT of the job's latest
 * frozen rubric's active rules); evals/fixtures/audit-2026-09-29/rules.json if that
 * fixture exists; otherwise a synthetic example. Reads only; writes only --out.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { toCsv } = require('./csv');

const REVIEWERS = 3;
const DEFAULT_RESUMES = 25;
const HEADER = ['resume_id', 'rule_id', 'rule_label'];
const VERDICTS = Object.freeze(['pass', 'partial', 'fail']);
const FIXTURE_RULES = path.join(__dirname, '..', 'fixtures', 'audit-2026-09-29', 'rules.json');

// A made-up backend job: nothing here is from a real posting or a real person.
const SYNTHETIC_RULES = Object.freeze([
    { ruleId: 'SYN-EXP-1', description: '3+ years of professional backend development, from role dates' },
    { ruleId: 'SYN-SKILL-NODE', description: 'Has built and shipped services in Node.js in a role or a project' },
    { ruleId: 'SYN-SKILL-SQL', description: 'Uses a relational database such as PostgreSQL in production work' },
    { ruleId: 'SYN-SKILL-CLOUD', description: 'Has deployed to a cloud platform (AWS, GCP or Azure)' },
    { ruleId: 'SYN-EDU-1', description: 'Bachelor degree in Computer Science or a related field' },
    { ruleId: 'SYN-OWN-1', description: 'Shows ownership: led a feature or service end to end' },
]);

const normalizeRules = (raw) => (Array.isArray(raw) ? raw : (raw && raw.rules) || [])
    .map((r) => ({ ruleId: String(r.ruleId || r.id), description: String(r.description || r.label || r.text || r.ruleId || r.id) }))
    .filter((r) => r.ruleId && r.ruleId !== 'undefined');

async function rulesFromJob(jobId, db) {
    const version = await db.rubricVersion.findFirst({ where: { jobId, status: 'frozen' }, orderBy: { version: 'desc' }, select: { id: true } });
    if (!version) throw new Error(`job ${jobId} has no frozen rubric`);
    const rules = await db.rubricRule.findMany({
        where: { rubricVersionId: version.id, status: 'active' }, orderBy: { ruleId: 'asc' }, select: { ruleId: true, description: true },
    });
    return normalizeRules(rules);
}

/** @returns {{rules: Array, source: string}} */
async function resolveRules({ jobId, rulesFile, db, fixturePath = FIXTURE_RULES }) {
    if (rulesFile) return { rules: normalizeRules(JSON.parse(fs.readFileSync(rulesFile, 'utf8'))), source: `file ${rulesFile}` };
    if (jobId) return { rules: await rulesFromJob(jobId, db), source: `job ${jobId}` };
    if (fs.existsSync(fixturePath)) {
        const rules = normalizeRules(JSON.parse(fs.readFileSync(fixturePath, 'utf8')));
        if (rules.length) return { rules, source: 'audit fixture' };
    }
    return { rules: [...SYNTHETIC_RULES], source: 'synthetic example' };
}

const resumeIds = (n) => Array.from({ length: n }, (_, i) => `R${String(i + 1).padStart(2, '0')}`);

/** Header + one row per resume x rule, reviewer columns empty. Pure. */
function buildSheetRows({ rules, resumes = DEFAULT_RESUMES, reviewers = REVIEWERS }) {
    const cols = Array.from({ length: reviewers }, (_, i) => `reviewer_${i + 1}`);
    const rows = [[...HEADER, ...cols]];
    for (const id of resumeIds(resumes)) {
        for (const r of rules) rows.push([id, r.ruleId, r.description, ...cols.map(() => '')]);
    }
    return rows;
}

function parseArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i += 1) {
        if (!argv[i].startsWith('--')) continue;
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) out[argv[i].slice(2)] = true;
        else { out[argv[i].slice(2)] = next; i += 1; }
    }
    return out;
}

async function main(argv, io = { write: (s) => process.stdout.write(s), err: console.error }) {
    const args = parseArgs(argv);
    const resumes = args.resumes === undefined ? DEFAULT_RESUMES : Number(args.resumes);
    if (!Number.isInteger(resumes) || resumes < 1) { io.err(`--resumes must be a whole number (got ${args.resumes})`); return 2; }
    let db = null;
    if (args.job && !args['rules-file']) {
        require('dotenv').config({ quiet: true });
        ({ db } = require('../../services/screeningBridge').getServices());
    }
    const { rules, source } = await resolveRules({ jobId: args.job, rulesFile: args['rules-file'], db });
    if (!rules.length) { io.err('no rules found'); return 2; }
    const csv = toCsv(buildSheetRows({ rules, resumes }));
    const summary = `${resumes} resumes x ${rules.length} rules = ${resumes * rules.length} rows (rules from ${source}). Verdicts: ${VERDICTS.join(', ')}.`;
    if (args.out && args.out !== true) {
        fs.writeFileSync(args.out, csv);
        io.err(`wrote ${args.out}: ${summary}`);
    } else {
        io.write(csv);
        io.err(summary);
    }
    return 0;
}

module.exports = { buildSheetRows, resolveRules, normalizeRules, resumeIds, SYNTHETIC_RULES, VERDICTS, HEADER, REVIEWERS, DEFAULT_RESUMES, main };

if (require.main === module) {
    main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e.message); process.exit(1); });
}
