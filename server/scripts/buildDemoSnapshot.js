#!/usr/bin/env node
/**
 * npm run demo:snapshot -- --job backend|node
 *
 * Makes the snapshot of one demo job (demo/snapshots.js): runs the REAL pipeline once
 * over its fictional resumes (extract, read, compile and freeze the rubric, score,
 * interview reports) and saves what it wrote. The daily reset loads those files, so a
 * reset costs no model calls.
 *
 * Needs an EMPTY, migrated scratch database and DEEPSEEK_API_KEY. Costs a few cents
 * and stops at MAX_USD. It leaves the database empty again.
 *
 * --answers <dir> --answered-by <model> makes no model call: each prompt is written to
 * <dir>/prompts and the run waits for <dir>/<key>.json, written by that model reading
 * the prompt (demo/offlineAnswers.js). Answers already there are replayed. Needs no key.
 * The model named is the one stored with every score.
 *
 * --without-models saves only what needs no model (text and facts read from the files).
 * The demo then shows its candidates as not scored yet.
 */
'use strict';
require('dotenv').config({ quiet: true });

const fs = require('fs/promises');
const path = require('path');
const { parseArgs } = require('util');
const prisma = require('../utils/prismaClient');
const { getServices, extractResumeWithStyles, parseApplicantResume } = require('../services/screeningBridge');
const { parseContact } = require('../services/ingestion/resumeContact');
const { hiddenTextFindingsAt } = require('../services/ingestion/integrityGate');
const { getResumeHash } = require('../utils/resumeDeduplication');
const { recruiterMessage } = require('../utils/recruiterMessage');
const { mapWithConcurrency } = require('../utils/concurrency');
const { processATSScore } = require('../controllers/applicationController');
const { generateReport } = require('../services/groq');
const { APPLICANTS: ALL_APPLICANTS, JOBS } = require('../demo/content');
const { DEMO_JOB_IDS, isDemoMode } = require('../services/demo/config');
const { buildDemoRows, applicationId, staffId } = require('../services/demo/data');
const { insert, demoHashes, WIPED } = require('../services/demo/seed');
const { startAnswerServer, useAnswerServer } = require('../demo/offlineAnswers');

const OUT = { backend: 'snapshot.json', node: 'snapshot-node.json' };
const MAX_USD = 1;
const CONCURRENCY = 6;
const LIVE_MODEL = 'deepseek:deepseek-flash';

async function spend() {
    const [a, b] = await Promise.all([
        prisma.aiUsageLog.aggregate({ _sum: { estimatedCostUsd: true }, _count: true }),
        prisma.aILog.aggregate({ _sum: { estimatedCostUsd: true }, _count: true }),
    ]);
    const usd = (a._sum.estimatedCostUsd || 0) + (b._sum.estimatedCostUsd || 0);
    console.log(`[snapshot] ${a._count + b._count} model calls, ${usd.toFixed(4)} USD so far`);
    if (usd > MAX_USD) throw new Error(`Stopped: spend passed ${MAX_USD} USD.`);
    return usd;
}

/** Every task must succeed: a snapshot with a hole in it is not saved. */
async function all(items, limit, fn) {
    const settled = await mapWithConcurrency(items, limit, fn);
    const failed = settled.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
    return settled.map((r) => r.value);
}

async function readResume(applicant) {
    const buffer = await fs.readFile(applicant.path);
    const resumeHash = getResumeHash(buffer);
    let extracted;
    try {
        extracted = await extractResumeWithStyles(buffer, applicant.fileName);
    } catch (err) {
        if (err.code !== 'NOT_A_RESUME') throw err;
        console.log(`[snapshot] ${applicant.fileName}: refused, ${err.message}`);
        return { resumeHash, application: { atsFailureReason: recruiterMessage(err) } };
    }
    return {
        resumeHash,
        resumeText: extracted.text,
        contact: parseContact(extracted.text),
        profile: await parseApplicantResume(extracted.text),
        ingestionIntegrityJson: { hiddenTextFindings: hiddenTextFindingsAt(extracted) },
    };
}

/** Freezes as a recruiter would. Only what the engine asks to be acknowledged is, and it is logged against the name. */
async function freeze(jobId, actorId) {
    const accepted = {};
    const flags = { CONSENSUS_DEGRADED: 'acknowledgedDegradedConsensus', JD_COVERAGE_GAPS: 'acknowledgedCoverageGaps' };
    for (;;) {
        try {
            return await getServices().screeningRunner.freezeRubric({ jobId, actorId, acknowledgedProxies: true, ...accepted });
        } catch (err) {
            const flag = flags[err.code];
            if (!flag || accepted[flag]) throw err;
            console.log(`[snapshot] accepting: ${err.message}`);
            accepted[flag] = true;
        }
    }
}

const pick = (row, keys) => Object.fromEntries(keys.map((k) => [k, row[k]]));
const omit = (row, keys) => Object.fromEntries(Object.entries(row).filter(([k, v]) => !keys.includes(k) && v !== null));

/** Adds each scored applicant's rows to `applicants`; returns the rubric they were scored with. */
async function exportResults(applicants, job = 'backend') {
    const { db } = getServices();
    const jobId = DEMO_JOB_IDS[job];
    for (const key of Object.keys(applicants)) {
        const applicationRow = await prisma.application.findUnique({ where: { id: applicationId(key, job) } });
        const score = await db.candidateScore.findFirst({ where: { applicationId: applicationRow.id }, orderBy: { createdAt: 'desc' }, include: { evidence: true } });
        if (!score) continue;
        const decisions = await db.screeningDecisionLog.findMany({ where: { applicationId: applicationRow.id }, orderBy: { createdAt: 'asc' } });
        applicants[key].application = pick(applicationRow, ['atsScore', 'atsBreakdown', 'matchedSkills', 'missingSkills', 'aiSummary', 'parsedResume']);
        // Encrypted by the screening client only, so only that client can read it back.
        const parsed = await db.application.findUnique({ where: { id: applicationId(key, job) }, select: { parsedResumeJson: true } });
        if (parsed.parsedResumeJson) applicants[key].application.parsedResumeJson = parsed.parsedResumeJson;
        applicants[key].score = {
            ...omit(score, ['applicationId', 'rubricVersionId', 'screeningRunId', 'createdAt', 'updatedAt', 'evidence']),
            evidence: score.evidence.map((e) => omit(e, ['candidateScoreId', 'createdAt'])),
            decisions: decisions.map((d) => omit(d, ['id', 'applicationId', 'jobId', 'createdAt'])),
        };
    }
    const rubric = await db.rubricVersion.findFirst({ where: { jobId, status: 'frozen' }, include: { rules: true } });
    const rubricDecisions = await db.screeningDecisionLog.findMany({ where: { jobId, applicationId: null }, orderBy: { createdAt: 'asc' } });
    return {
        rubric: { ...omit(rubric, ['jobId', 'frozenById', 'frozenAt', 'createdAt', 'updatedAt', 'rules']), rules: rubric.rules.map((r) => omit(r, ['rubricVersionId', 'createdAt', 'updatedAt'])) },
        rubricDecisions: rubricDecisions.map((d) => omit(d, ['id', 'jobId', 'actorId', 'createdAt'])),
    };
}

async function main() {
    const { values: args } = parseArgs({ options: { job: { type: 'string', default: 'backend' }, 'without-models': { type: 'boolean' }, answers: { type: 'string' }, 'answered-by': { type: 'string' } } });
    const job = JOBS.find((j) => j.key === args.job && OUT[j.key]);
    if (!job) throw new Error(`--job must be one of: ${Object.keys(OUT).join(', ')}`);
    const people = ALL_APPLICANTS.filter((a) => a.job === job.key);
    if (Boolean(args.answers) !== Boolean(args['answered-by'])) throw new Error('--answers and --answered-by go together.');
    if (isDemoMode()) throw new Error('Refused: unset DEMO_MODE, which turns the model calls off.');
    const [staff, candidates] = await Promise.all([prisma.staff.count(), prisma.candidate.count()]);
    if (staff || candidates) throw new Error('Refused: this database is not empty.');
    const offline = args.answers ? await startAnswerServer({ dir: path.resolve(args.answers) }) : null;
    const model = offline ? useAnswerServer({ url: offline.url, model: args['answered-by'] }) : LIVE_MODEL;
    // Offline, every prompt should be waiting at once, so they can be answered in parallel.
    const limit = offline ? people.length : CONCURRENCY;
    try {
        const applicants = Object.fromEntries(await all(people, limit, async (a) => [a.key, await readResume(a)]));
        const snapshot = { generatedAt: new Date().toISOString(), costUsd: 0, applicants, rubric: null, rubricDecisions: [] };
        if (!args['without-models']) {
            // Offline nothing is metered, so the cost is unknown rather than zero.
            Object.assign(snapshot, { model, answeredOffline: Boolean(offline), costUsd: null });
            await screen(snapshot, { job, people, model, limit });
            if (!offline) snapshot.costUsd = Number((await spend()).toFixed(4));
        }
        await save(snapshot, job.key);
    } finally {
        await clear();
        if (offline) await offline.close();
    }
}

/** Compile, freeze, score, report: the part that spends money. */
async function screen(snapshot, { job, people, model, limit }) {
    const { applicants } = snapshot;
    const jobId = DEMO_JOB_IDS[job.key];
    const actorId = staffId('manager');
    await prisma.aIConfig.create({ data: { key: 'primary_model', value: model } });
    await spend();

    const base = buildDemoRows({ now: new Date(), snapshots: { [job.key]: snapshot }, hashes: await demoHashes(), base: true });
    await prisma.$transaction((tx) => insert(tx, base, process.env.ENCRYPTION_KEY), { timeout: 60 * 1000 });

    await getServices().screeningRunner.compileForJob({ jobId, actorId });
    await freeze(jobId, actorId);
    await spend();

    const readable = people.filter((a) => applicants[a.key].resumeText);
    await all(readable, limit, async (a) => {
        const result = await processATSScore(applicationId(a.key, a.job));
        if (result?.status !== 'scored') throw new Error(`${a.key} was not scored: ${JSON.stringify(result)}`);
        console.log(`[snapshot] ${a.key}: ${result.overallScore} ${result.classification}`);
        await spend();
    });

    await all(people.filter((a) => a.interview), limit, async (a) => {
        const report = await generateReport(job.title, a.interview, [], { includeChatScore: true, hrQuestions: job.interviewQuestions.map((q) => q.question) });
        if (report.generation_failed) throw new Error(`No interview report for ${a.key}.`);
        applicants[a.key].interviewReport = report;
    });

    Object.assign(snapshot, await exportResults(applicants, job.key));
}

async function save(snapshot, job) {
    const file = path.join(__dirname, '..', 'demo', OUT[job]);
    await fs.writeFile(file, `${JSON.stringify(snapshot, null, 1)}\n`);
    console.log(`[snapshot] saved ${file}`);
}

// demo:init only accepts an empty database.
async function clear() {
    for (const delegate of [...WIPED, 'aiUsageLog', 'aILog']) await prisma[delegate].deleteMany({});
}

if (require.main === module) {
    main().then(() => process.exit(0)).catch((err) => { console.error('[snapshot]', err); process.exit(1); });
}

module.exports = { exportResults };
