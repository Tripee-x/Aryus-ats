#!/usr/bin/env node
/**
 * Golden run against a job in the local database.
 *
 *   node evals/run.js --job <jobId> [--label before] [--concurrency 3]
 *                     [--compare evals/out/<dir>/report.json]
 *                     [--only <applicationIdPrefix>,<prefix2>] [--from-db] [--yes]
 *
 * --from-db reports the latest STORED score per application instead of
 * re-scoring (no model calls) — the free baseline to --compare against.
 *
 * A live run prints its cost estimate (evals/costEstimate.js) before scoring, and
 * refuses more than 10 applications unless --yes is passed.
 *
 * Re-scores every application of the job through the exact production path
 * (screeningBridge.runAdvancedScreening → screeningRunner.scoreApplication), so
 * what it measures is what a recruiter gets: band, score, per-rule verdicts,
 * quote verification, the recruiter summary — and wall time per candidate.
 *
 * Writes evals/out/<timestamp>-<label>/report.json and prints a table. With
 * --compare it diffs bands and scores against an earlier report, and with
 * evals/golden/<jobId>.expected.json present ({ "<appIdPrefix>": { "band": "P0" } })
 * it exits 1 on any band mismatch — that is the CI contract.
 *
 * evals/golden holds one such file, for the demo's Senior Backend Engineer job. It checks the
 * fictional demo data without a model call:
 *   DEMO_MODE=true npm run demo:init
 *   node evals/run.js --job de300000-0000-4000-8000-000000000101 --from-db
 *
 * Never commit a golden file made from real applicants: application ids and score
 * bands are personal data too.
 */

'use strict';

require('dotenv').config({ quiet: true });
const fs = require('node:fs');
const path = require('node:path');

const args = parseArgs(process.argv.slice(2));
if (!args.job) {
    console.error('usage: node evals/run.js --job <jobId> [--label name] [--concurrency 3] [--compare report.json] [--only prefix,prefix] [--from-db] [--yes]');
    process.exit(2);
}

const { getServices, runAdvancedScreening } = require('../services/screeningBridge');
const { FLOORS, policyFor, CALL_TYPES } = require('../services/screening/modelPolicy');
const { estimateSpend, formatEstimate, confirmationRefusal } = require('./costEstimate');

const verdictSummary = (items) => {
    const counts = {};
    for (const e of items) counts[e.verdict] = (counts[e.verdict] || 0) + 1;
    return counts;
};

const rowFromScore = (app, score, durationMs) => {
        const items = Array.isArray(score.evidence) ? score.evidence : (score.evidenceItems || []);
        const summary = score.summaryJson || {};
        return {
            app: app.id.slice(0, 8),
            applicationId: app.id,
            name: app.candidate?.name || null,
            band: score.classification,
            score: score.overallScore,
            p0: score.p0Score,
            vqr: score.verifiedQuoteRate,
            coverage: score.evidenceCoverage,
            cap: score.capReason,
            confidence: score.confidence,
            needsReview: Boolean(score.needsHumanReview),
            verdicts: verdictSummary(items),
            unquotedPartials: items.filter((e) => (e.review_reasons || e.reviewReasons || []).includes('unquoted_partial')).length,
            nearQuotes: items.filter((e) => (e.verification_level || e.verificationLevel) === 'near').length,
            durationMs,
            model: score.modelInfo?.model || null,
            oneLine: summary.oneLine || null,
            verdictLabel: summary.verdictLabel || null,
            whyStrong: (summary.whyStrong || []).slice(0, 2),
            whyCautious: (summary.whyCautious || []).slice(0, 2),
            keyPoints: summary.keyPoints || [],
        };
};

async function scoreOne(app, db) {
    const t0 = Date.now();
    try {
        if (args['from-db']) {
            // The latest stored score, as the recruiter currently sees it. Zero
            // model calls — this is the free "before" for a --compare run.
            const score = await db.candidateScore.findFirst({
                where: { applicationId: app.id }, orderBy: { createdAt: 'desc' }, include: { evidence: true },
            });
            if (!score) return { app: app.id.slice(0, 8), applicationId: app.id, name: app.candidate?.name || null, error: 'no stored score', durationMs: 0 };
            return rowFromScore(app, score, 0);
        }
        const { score } = await runAdvancedScreening(app.id, 'eval');
        return rowFromScore(app, score, Date.now() - t0);
    } catch (err) {
        return { app: app.id.slice(0, 8), applicationId: app.id, name: app.candidate?.name || null, error: err.message, durationMs: Date.now() - t0 };
    }
}

async function main() {
    const { db } = getServices();
    const job = await db.job.findUnique({ where: { id: args.job }, select: { id: true, title: true } });
    if (!job) throw new Error(`job ${args.job} not found`);

    let apps = await db.application.findMany({
        where: { jobId: job.id },
        select: { id: true, candidate: { select: { name: true } } },
        orderBy: { createdAt: 'asc' },
    });
    if (args.only) {
        const prefixes = String(args.only).split(',').map((s) => s.trim()).filter(Boolean);
        apps = apps.filter((a) => prefixes.some((p) => a.id.startsWith(p)));
    }
    console.log(`${job.title} — ${apps.length} applications, concurrency ${args.concurrency}`);
    if (args['from-db']) {
        console.log('cost estimate: --from-db reads stored scores, 0 model calls');
    } else {
        // Every live application is a paid scoring run on the shared DeepSeek key, so
        // the run says what it will cost and a large one needs an explicit --yes.
        console.log(formatEstimate(estimateSpend({ apps: apps.length, policyFor })));
        const refusal = confirmationRefusal({ apps: apps.length, args });
        if (refusal) {
            console.error(refusal);
            await db.$disconnect();
            process.exit(2);
        }
    }

    const results = [];
    const queue = [...apps];
    const startedAt = Date.now();
    await Promise.all(Array.from({ length: Number(args.concurrency) }, async () => {
        while (queue.length) {
            const app = queue.shift();
            const r = await scoreOne(app, db);
            results.push(r);
            console.log(`  ${r.app}  ${(r.band || 'ERROR').padEnd(8)} ${String(r.score ?? '-').padStart(3)}  ${(r.durationMs / 1000).toFixed(1)}s  ${r.error || ''}`);
        }
    }));
    results.sort((a, b) => (b.score ?? -1) - (a.score ?? -1));

    const durations = results.filter((r) => !r.error).map((r) => r.durationMs).sort((a, b) => a - b);
    const median = durations.length ? durations[Math.floor(durations.length / 2)] : null;
    const report = {
        jobId: job.id,
        jobTitle: job.title,
        label: args.label || null,
        ranAt: new Date(startedAt).toISOString(),
        wallMs: Date.now() - startedAt,
        medianCandidateMs: median,
        bands: verdictSummary(results.map((r) => ({ verdict: r.band || 'ERROR' }))),
        needsReview: results.filter((r) => r.needsReview).length,
        errors: results.filter((r) => r.error).length,
        perCandidate: results,
    };

    const stamp = new Date(startedAt).toISOString().replace(/[:.]/g, '-');
    const outDir = path.join(__dirname, 'out', `${stamp}${args.label ? `-${args.label}` : ''}`);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));

    console.log(`\nbands ${JSON.stringify(report.bands)}  needsReview ${report.needsReview}  median ${(median / 1000).toFixed(1)}s/candidate  wall ${(report.wallMs / 1000).toFixed(0)}s`);
    console.log(`report: ${path.relative(process.cwd(), path.join(outDir, 'report.json'))}`);

    let exitCode = 0;
    if (args.compare) {
        const before = JSON.parse(fs.readFileSync(args.compare, 'utf8'));
        const byApp = new Map(before.perCandidate.map((r) => [r.applicationId, r]));
        console.log('\ndiff vs', args.compare);
        for (const r of results) {
            const b = byApp.get(r.applicationId);
            if (!b) continue;
            const bandChange = b.band !== r.band ? `${b.band} → ${r.band}` : r.band;
            const delta = (r.score ?? 0) - (b.score ?? 0);
            console.log(`  ${r.app}  ${bandChange.padEnd(20)} ${String(b.score).padStart(3)} → ${String(r.score).padStart(3)} (${delta >= 0 ? '+' : ''}${delta})  ${(b.durationMs / 1000).toFixed(0)}s → ${(r.durationMs / 1000).toFixed(0)}s`);
        }
    }

    // Quality floors (modelPolicy.FLOORS). A breach is the signal to move the
    // affected call to a stronger model — the env line is printed, not guessed.
    if (!args['from-db']) {
        const scored = results.filter((r) => !r.error);
        const vqrs = scored.map((r) => r.vqr).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
        const medianVqr = vqrs.length ? vqrs[Math.floor(vqrs.length / 2)] : null;
        const needsReviewShare = results.length ? report.needsReview / results.length : 0;
        const errorShare = results.length ? report.errors / results.length : 0;
        const breaches = [];
        if (medianVqr !== null && medianVqr < FLOORS.minVerifiedQuoteRate) breaches.push(`median verified-quote rate ${medianVqr} < ${FLOORS.minVerifiedQuoteRate}`);
        if (needsReviewShare > FLOORS.maxNeedsReviewShare) breaches.push(`needs-review share ${needsReviewShare.toFixed(2)} > ${FLOORS.maxNeedsReviewShare}`);
        if (errorShare > FLOORS.maxErrorShare) breaches.push(`error share ${errorShare.toFixed(2)} > ${FLOORS.maxErrorShare}`);
        report.floors = { medianVqr, needsReviewShare, errorShare, breaches };
        fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
        if (breaches.length) {
            const score = policyFor(CALL_TYPES.CANDIDATE_SCORE);
            console.log('\nQUALITY FLOOR BREACHED:\n  ' + breaches.join('\n  '));
            console.log(`  CANDIDATE_SCORE currently ${score.provider}/${score.model} reasoning=${score.reasoningEffort}.`);
            console.log('  To move it to the stronger model:  SCREENING_MODEL_CANDIDATE_SCORE=deepseek-v4-pro SCREENING_REASONING_EFFORT_CANDIDATE_SCORE=low');
            exitCode = 1;
        } else {
            console.log(`floors: median quote rate ${medianVqr}, needs-review ${needsReviewShare.toFixed(2)}, errors ${errorShare.toFixed(2)} — all clear`);
        }
    }

    const expectedPath = path.join(__dirname, 'golden', `${job.id}.expected.json`);
    if (fs.existsSync(expectedPath)) {
        const expected = JSON.parse(fs.readFileSync(expectedPath, 'utf8'));
        const mismatches = [];
        for (const [prefix, want] of Object.entries(expected)) {
            if (prefix.startsWith('_')) continue; // "_comment" and friends
            const r = results.find((x) => x.applicationId.startsWith(prefix));
            if (!r) { mismatches.push(`${prefix}: not scored`); continue; }
            if (want.band && want.band !== r.band) mismatches.push(`${prefix}: expected ${want.band}, got ${r.band} (${r.score})`);
            if (Number.isFinite(want.minScore) && r.score < want.minScore) mismatches.push(`${prefix}: expected score ≥ ${want.minScore}, got ${r.score}`);
        }
        if (mismatches.length) {
            console.log('\nGOLDEN MISMATCHES:\n  ' + mismatches.join('\n  '));
            exitCode = 1;
        } else {
            console.log(`\ngolden: all ${Object.keys(expected).filter((k) => !k.startsWith('_')).length} expectations met`);
        }
    }

    await db.$disconnect();
    process.exit(exitCode);
}

function parseArgs(argv) {
    const out = { concurrency: 3 };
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

main().catch((err) => { console.error(err); process.exit(1); });
