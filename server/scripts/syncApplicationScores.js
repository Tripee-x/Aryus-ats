/**
 * Bring every application's stored score copy up to its newest CandidateScore.
 *
 *   node scripts/syncApplicationScores.js [--job <jobId>] [--dry-run]
 *
 * The application row carries a denormalised copy of its latest score
 * (atsScore, atsBreakdown, aiSummary, skills). The eval runner re-scores
 * through the production path and persists CandidateScore rows without touching
 * that copy, so lists and cards can show an older score. The candidate page rebuilds a
 * stale copy on open (applicationController.syncApplicationWithLatestScore); this does
 * the same for every application at once, so the applicants list is right before anyone
 * opens a card.
 */

'use strict';

require('dotenv').config({ quiet: true });
const prisma = require('../utils/prismaClient');
const { syncApplicationWithLatestScore, isBreakdownCurrent } = require('../controllers/applicationController');

const args = process.argv.slice(2);
const jobId = args.includes('--job') ? args[args.indexOf('--job') + 1] : null;
const dryRun = args.includes('--dry-run');

(async () => {
    const apps = await prisma.application.findMany({
        where: { ...(jobId ? { jobId } : {}), scores: { some: {} } },
        include: { job: { select: { requiredSkills: true, preferredSkills: true } } },
    });
    let synced = 0, current = 0, failed = 0;
    for (const app of apps) {
        let stored = null;
        try { stored = JSON.parse(app.atsBreakdown || 'null'); } catch { stored = null; }
        const latest = await prisma.candidateScore.findFirst({ where: { applicationId: app.id }, orderBy: { createdAt: 'desc' }, select: { id: true, overallScore: true, p0Score: true } });
        if (isBreakdownCurrent(stored, latest.id)) { current++; continue; }
        console.log(`${dryRun ? 'would sync' : 'sync'} ${app.id}  stored ${app.atsScore} → latest ${latest.p0Score ?? latest.overallScore}`);
        if (dryRun) { synced++; continue; }
        try { await syncApplicationWithLatestScore(app); synced++; }
        catch (err) { failed++; console.error(`  failed: ${err.message}`); }
    }
    console.log(`\n${apps.length} applications with scores: ${current} already current, ${synced} ${dryRun ? 'stale' : 'synced'}, ${failed} failed`);
    await prisma.$disconnect();
    process.exit(failed ? 1 : 0);
})();
