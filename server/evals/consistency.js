#!/usr/bin/env node
/**
 * Run-to-run consistency of the ATS score: N forced re-scores of each application,
 * then how much the score, the band and every rule verdict moved between runs.
 *
 *   node evals/consistency.js --job <jobId> [--n 5] [--limit 8]        # DRY RUN (default)
 *   node evals/consistency.js --apps <id>,<id> [--n 5]                  # DRY RUN, no DB read at all
 *   node evals/consistency.js --job <jobId> --live --max-inr 125        # spends money; see guards
 *
 * The strategy (docs/ATS_SCORING_STRATEGY.md section 7) wants the
 * consistency of a fix proven with 5x runs, but only with approval, off-peak, a
 * balance of at least Rs 250 and a spend cap. This tool makes that the ONLY way to run
 * it. The default is a dry run that prints the plan and the cost estimate and exits
 * 0 without a model call, a balance call or any other network call (and it does not
 * load .env, so a dry run never even has a key in its environment).
 *
 * Why forced: an unchanged resume against an unchanged rubric replays the stored
 * score (services/screening/scoreReuse.js), so an unforced "re-score" measures
 * nothing. The live path calls processATSScore(applicationId, { force: true }),
 * the same call the recruiter's "force re-score" makes, and keeps that endpoint's
 * limit of one forced re-score per application per FORCED_RESCORE_WINDOW_MS (10
 * minutes): it does not bypass the limit, it WAITS IT OUT, and records each run in
 * the activity log the way the endpoint does so the two agree. A 5-run measurement
 * therefore takes at least 4 x 10 minutes of wall time; applications run in
 * parallel with each other, never two runs of one application.
 *
 * Every amount is rupees. The old --max-usd flag is still read (converted, with a deprecation warning).
 *
 * Live guards (all must hold, every refusal is printed, exit code 2):
 *   --live AND --max-inr <x>; the estimate must fit under --max-inr;
 *   the DeepSeek balance (services/ai/balanceMonitor.fetchDeepSeekBalance, in rupees) must be
 *   at least Rs 250; not between 09:00 and 23:00 IST unless --allow-peak.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { formatInr, inrOption } = require('../utils/money');

// Rupees: about $2.60 at the default rate of 96.
const LIVE_MIN_BALANCE_INR = 250;
const DEFAULT_RUNS = 5;
const MAX_RUNS = 10;
// Local time (IST, UTC+5:30) during which the shared key is in daytime use.
const PEAK_START_IST_HOUR = 9;
const PEAK_END_IST_HOUR = 23;
const IST_OFFSET_MS = 330 * 60 * 1000;
// A margin on top of the endpoint's window so a run never lands on its edge.
const WINDOW_MARGIN_MS = 5 * 1000;
const FORCED_ACTION = 'ats_rescore_forced';

function parseArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i += 1) {
        const a = argv[i];
        if (!a.startsWith('--')) continue;
        const key = a.slice(2);
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) out[key] = true;
        else { out[key] = next; i += 1; }
    }
    return out;
}

const istHour = (at) => new Date(at.getTime() + IST_OFFSET_MS).getUTCHours();
const isPeakIst = (at) => { const h = istHour(at); return h >= PEAK_START_IST_HOUR && h < PEAK_END_IST_HOUR; };

// ─── plan ────────────────────────────────────────────────────────────────────

/**
 * What a run would do and cost. Pure: no I/O. `windowMs` is the forced re-score window.
 */
function planConsistency({ applicationIds, n, at = new Date(), policyFor, env = process.env, windowMs }) {
    const { estimateSpend } = require('./costEstimate');
    const apps = applicationIds.length;
    // Every one of the N runs is a full scoring run (a forced re-score), so the
    // estimate is for apps x N applications scored.
    const estimate = estimateSpend({ apps: apps * n, at, policyFor, env });
    return {
        applicationIds, apps, n, scoringRuns: apps * n, estimate,
        // Runs of one application are at least a window apart.
        minWallMs: apps ? (n - 1) * windowMs : 0,
    };
}

function formatPlan(plan, { live }) {
    const { formatEstimate } = require('./costEstimate');
    const mins = Math.round(plan.minWallMs / 60000);
    return [
        `consistency plan (${live ? 'LIVE' : 'DRY RUN, nothing is called'}):`,
        `  ${plan.apps} application(s) x ${plan.n} forced re-scores = ${plan.scoringRuns} scoring runs`,
        `  at least ${mins} minutes wall time (runs of one application wait out the forced re-score window)`,
        `  ${formatEstimate(plan.estimate)}`,
    ].join('\n');
}

// ─── guards ──────────────────────────────────────────────────────────────────

/**
 * Every reason a live run must not start, in the order they are cheap to check. The
 * balance is read last, and only when nothing else has refused, so a refused run
 * makes no network call at all.
 */
async function liveRefusals({ args, plan, at, fetchBalance }) {
    const refusals = [];
    const maxInr = inrOption(args, { inrFlag: 'max-inr', usdFlag: 'max-usd' });
    if (!(maxInr > 0)) refusals.push('--live needs --max-inr <x> with x > 0: a spend cap is required');
    if (!Number.isInteger(plan.n) || plan.n < 2 || plan.n > MAX_RUNS) refusals.push(`--n must be a whole number from 2 to ${MAX_RUNS} (got ${plan.n})`);
    if (!plan.apps) refusals.push('no applications to re-score');
    if (isPeakIst(at) && !args['allow-peak']) {
        refusals.push(`refusing between ${String(PEAK_START_IST_HOUR).padStart(2, '0')}:00 and ${PEAK_END_IST_HOUR}:00 IST (it is ${String(istHour(at)).padStart(2, '0')}:xx IST); run off-peak or pass --allow-peak`);
    }
    if (plan.estimate.unpriced) refusals.push('the estimate is unknown: a model in this run is unpriced in config/modelPrices.json');
    else if (maxInr > 0) {
        // The dearer of "now" and "at the DeepSeek peak rate": the run may straddle a rate change.
        const worst = Math.max(plan.estimate.inr, plan.estimate.peakInr);
        if (worst > maxInr) refusals.push(`estimated spend up to ${formatInr(worst)} is above --max-inr ${formatInr(maxInr)}`);
    }
    if (refusals.length) return refusals;
    let balance;
    try { balance = await fetchBalance(); } catch (err) {
        return [`could not read the DeepSeek balance (${err.message}); refusing to spend without it`];
    }
    if (!Number.isFinite(balance) || balance < LIVE_MIN_BALANCE_INR) {
        return [`DeepSeek balance ${Number.isFinite(balance) ? formatInr(balance) : balance} is below the ${formatInr(LIVE_MIN_BALANCE_INR)} minimum for a live consistency run`];
    }
    return [];
}

// ─── metrics ─────────────────────────────────────────────────────────────────

const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
// Sample standard deviation (n - 1); 0 for a single run.
const stdev = (a) => {
    if (a.length < 2) return 0;
    const m = mean(a);
    return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
};
const round = (x, d = 3) => (x === null || x === undefined ? x : Number(x.toFixed(d)));

/**
 * @param {Array<{score:number, band:string, verdicts:Object<string,string>}>} runs runs of ONE application, in order
 */
function metricsForApplication(runs) {
    const scores = runs.map((r) => r.score).filter(Number.isFinite);
    const bands = runs.map((r) => r.band);
    let bandFlips = 0;
    for (let i = 1; i < bands.length; i += 1) if (bands[i] !== bands[i - 1]) bandFlips += 1;

    const byRule = {};
    for (const r of runs) for (const [rule, v] of Object.entries(r.verdicts || {})) (byRule[rule] = byRule[rule] || []).push(v);
    const rules = {};
    for (const [rule, vs] of Object.entries(byRule)) {
        if (vs.length < 2) continue;
        const counts = {};
        for (const v of vs) counts[v] = (counts[v] || 0) + 1;
        // Agreement = share of runs that gave the most common verdict.
        rules[rule] = { agreement: Math.max(...Object.values(counts)) / vs.length, counts };
    }
    const agreements = Object.values(rules).map((r) => r.agreement);
    return {
        runs: runs.length,
        scoreMin: scores.length ? Math.min(...scores) : null,
        scoreMax: scores.length ? Math.max(...scores) : null,
        scoreMean: round(mean(scores), 2),
        scoreStdev: round(stdev(scores), 2),
        scoreRange: scores.length ? Math.max(...scores) - Math.min(...scores) : null,
        bands: [...new Set(bands)],
        bandFlips,
        bandFlipped: new Set(bands).size > 1,
        ruleAgreementMean: agreements.length ? round(mean(agreements)) : null,
        rules,
    };
}

/**
 * @param {Object<string, Array>} runsByApp applicationId -> that application's runs
 */
function computeMetrics(runsByApp) {
    const perApplication = {};
    for (const [id, runs] of Object.entries(runsByApp)) perApplication[id] = metricsForApplication(runs);
    const apps = Object.values(perApplication);

    const ruleAgreements = apps.flatMap((a) => Object.values(a.rules).map((r) => r.agreement));
    // Per rule, across applications: the rules that flip are the ones to look at first.
    const perRuleAcc = {};
    for (const a of apps) for (const [rule, r] of Object.entries(a.rules)) (perRuleAcc[rule] = perRuleAcc[rule] || []).push(r.agreement);
    const perRule = Object.fromEntries(Object.entries(perRuleAcc)
        .map(([rule, xs]) => [rule, { applications: xs.length, agreementMean: round(mean(xs)) }])
        .sort((a, b) => a[1].agreementMean - b[1].agreementMean));

    const stdevs = apps.map((a) => a.scoreStdev);
    const summary = {
        applications: apps.length,
        // Root of the mean variance: the usual way to pool spreads of unequal groups.
        pooledScoreStdev: round(Math.sqrt(mean(stdevs.map((s) => s * s))), 2),
        maxScoreRange: apps.length ? Math.max(...apps.map((a) => a.scoreRange ?? 0)) : null,
        ruleVerdictAgreementMean: ruleAgreements.length ? round(mean(ruleAgreements)) : null,
        fullyStableRuleShare: ruleAgreements.length ? round(ruleAgreements.filter((x) => x === 1).length / ruleAgreements.length) : null,
        applicationsWithBandFlip: apps.filter((a) => a.bandFlipped).length,
        bandFlipRate: apps.length ? round(apps.filter((a) => a.bandFlipped).length / apps.length, 2) : null,
        totalBandFlips: apps.reduce((s, a) => s + a.bandFlips, 0),
    };
    return { summary, perRule, perApplication };
}

function formatMetrics(m) {
    const s = m.summary;
    const lines = [
        `consistency over ${s.applications} application(s)`,
        `  score: pooled stdev ${s.pooledScoreStdev}, largest min-to-max range ${s.maxScoreRange}`,
        `  rule verdicts: mean agreement ${s.ruleVerdictAgreementMean}, fully stable ${s.fullyStableRuleShare}`,
        `  bands: ${s.applicationsWithBandFlip} application(s) flipped band (rate ${s.bandFlipRate}), ${s.totalBandFlips} flips in total`,
        '  per application:',
    ];
    for (const [id, a] of Object.entries(m.perApplication)) {
        lines.push(`    ${id.slice(0, 8)}  score ${a.scoreMin}-${a.scoreMax} (stdev ${a.scoreStdev})  bands ${a.bands.join('/')}  rule agreement ${a.ruleAgreementMean}`);
    }
    const shaky = Object.entries(m.perRule).filter(([, r]) => r.agreementMean < 1).slice(0, 10);
    if (shaky.length) {
        lines.push('  least stable rules (mean agreement across applications):');
        for (const [rule, r] of shaky) lines.push(`    ${rule}  ${r.agreementMean}  (${r.applications} application(s))`);
    }
    return lines.join('\n');
}

// ─── live run ────────────────────────────────────────────────────────────────

async function waitOutWindow({ db, applicationId, windowMs, now, sleep }) {
    const last = await db.activityLog.findFirst({
        where: { applicationId, action: FORCED_ACTION },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
    });
    if (!last) return 0;
    const wait = new Date(last.createdAt).getTime() + windowMs + WINDOW_MARGIN_MS - now().getTime();
    if (wait > 0) await sleep(wait);
    return Math.max(0, wait);
}

async function runOneApplication({ applicationId, n, deps, log }) {
    const { db, processATSScore, sleep, now, windowMs } = deps;
    const short = applicationId.slice(0, 8);
    const runs = [];
    for (let i = 1; i <= n; i += 1) {
        const waited = await waitOutWindow({ db, applicationId, windowMs, now, sleep });
        if (waited) log(`  ${short}  run ${i}/${n}: waited ${Math.ceil(waited / 1000)}s for the forced re-score window`);
        let outcome;
        try {
            outcome = await processATSScore(applicationId, { force: true });
        } catch (err) {
            log(`  ${short}  run ${i}/${n}: error ${err.message}`);
            return { runs, error: err.message };
        }
        if (!outcome || outcome.status !== 'scored' || outcome.reused || !outcome.scoreId) {
            const why = outcome && outcome.reused ? 'the stored score was replayed, not re-scored' : `status ${outcome && outcome.status}`;
            log(`  ${short}  run ${i}/${n}: not a fresh score (${why}); stopping this application`);
            return { runs, error: why };
        }
        // Recorded like the endpoint does, so the two limits agree on when the last forced run was.
        await db.activityLog.create({
            data: { applicationId, action: FORCED_ACTION, details: JSON.stringify({ scoreId: outcome.scoreId, actorId: 'consistency-eval' }) },
        });
        const score = await db.candidateScore.findUnique({ where: { id: outcome.scoreId }, include: { evidence: true } });
        const verdicts = {};
        for (const e of (score && score.evidence) || []) if (e.ruleId) verdicts[e.ruleId] = e.verdict;
        const run = { scoreId: outcome.scoreId, score: score ? score.overallScore : outcome.overallScore, band: score ? score.classification : outcome.classification, verdicts };
        runs.push(run);
        log(`  ${short}  run ${i}/${n}: ${run.band} ${run.score}`);
    }
    return { runs };
}

async function runLive({ plan, deps, log }) {
    const runsByApp = {};
    const errors = {};
    const queue = [...plan.applicationIds];
    const workers = Math.max(1, Math.min(Number(deps.concurrency) || 2, queue.length));
    await Promise.all(Array.from({ length: workers }, async () => {
        while (queue.length) {
            const applicationId = queue.shift();
            const { runs, error } = await runOneApplication({ applicationId, n: plan.n, deps, log });
            if (runs.length) runsByApp[applicationId] = runs;
            if (error) errors[applicationId] = error;
        }
    }));
    return { runsByApp, errors };
}

// ─── main ────────────────────────────────────────────────────────────────────

function defaultDeps() {
    // Everything that touches a database, a key or the network is a lazy getter, so
    // a dry run with --apps loads none of it.
    return {
        now: () => new Date(),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        loadEnv: () => require('dotenv').config({ quiet: true }),
        get windowMs() { return require('../services/screening/scoreReuse').FORCED_RESCORE_WINDOW_MS; },
        get policyFor() { return require('../services/screening/modelPolicy').policyFor; },
        // Rupees, whatever currency DeepSeek reports the balance in.
        fetchBalance: async () => (await require('../services/ai/balanceMonitor').fetchDeepSeekBalance()).inr,
        listApplications: async (jobId) => {
            const { db } = require('../services/screeningBridge').getServices();
            const apps = await db.application.findMany({ where: { jobId }, select: { id: true }, orderBy: { createdAt: 'asc' } });
            return apps.map((a) => a.id);
        },
        get db() { return require('../services/screeningBridge').getServices().db; },
        get processATSScore() { return require('../controllers/applicationController').processATSScore; },
        writeReport: (report) => {
            const outDir = path.join(__dirname, 'out', `consistency-${new Date().toISOString().replace(/[:.]/g, '-')}`);
            fs.mkdirSync(outDir, { recursive: true });
            fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
            return path.join(outDir, 'report.json');
        },
    };
}

/** @returns {Promise<number>} the process exit code */
async function main(argv, depsOverride = {}, io = { log: console.log, err: console.error }) {
    const args = parseArgs(argv);
    // A live run reads the keys from .env; a dry run never does.
    if (args.live && !depsOverride.loadEnv) defaultDeps().loadEnv();
    // defineProperties, not assign: the defaults are lazy getters, and assign would call them.
    const deps = Object.defineProperties(defaultDeps(), Object.getOwnPropertyDescriptors(depsOverride));
    if (!args.job && !args.apps) {
        io.err('usage: node evals/consistency.js (--job <jobId> | --apps <id,id>) [--n 5] [--limit K] [--live --max-inr <x> [--allow-peak]]');
        return 2;
    }
    const n = args.n === undefined ? DEFAULT_RUNS : Number(args.n);
    if (!Number.isFinite(n)) { io.err(`--n must be a number (got ${args.n})`); return 2; }

    let ids;
    if (args.apps) ids = String(args.apps).split(',').map((s) => s.trim()).filter(Boolean);
    else ids = await deps.listApplications(args.job);
    if (args.limit) ids = ids.slice(0, Number(args.limit));

    const at = deps.now();
    const plan = planConsistency({ applicationIds: ids, n, at, policyFor: deps.policyFor, windowMs: deps.windowMs });
    io.log(formatPlan(plan, { live: Boolean(args.live) }));

    if (!args.live) {
        io.log('dry run: no model call, balance check or network call was made. Add --live --max-inr <x> to spend it.');
        return 0;
    }
    const refusals = await liveRefusals({ args, plan, at, fetchBalance: deps.fetchBalance });
    if (refusals.length) {
        for (const r of refusals) io.err(`refused: ${r}`);
        return 2;
    }
    const { runsByApp, errors } = await runLive({ plan, deps, log: io.log });
    const metrics = computeMetrics(runsByApp);
    io.log(formatMetrics(metrics));
    const report = { jobId: args.job || null, n, plan: { apps: plan.apps, scoringRuns: plan.scoringRuns }, errors, ...metrics, runsByApp };
    io.log(`report: ${deps.writeReport(report)}`);
    return Object.keys(errors).length ? 1 : 0;
}

module.exports = {
    main, parseArgs, planConsistency, formatPlan, liveRefusals, computeMetrics, metricsForApplication, formatMetrics,
    runLive, istHour, isPeakIst, LIVE_MIN_BALANCE_INR, DEFAULT_RUNS, MAX_RUNS,
};

if (require.main === module) {
    main(process.argv.slice(2)).then((code) => process.exit(code), (err) => { console.error(err); process.exit(1); });
}
