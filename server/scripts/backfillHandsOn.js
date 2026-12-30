// For each resume already stored in Cloudinary: extract projects (hands-on work, dates, tools linked
// to external_jobs.skills) and certifications, embed the resume text and each project, and store
// them in the resume_service hands-on tables. Resumable: candidates at the current version are skipped.
const fs = require('fs/promises');
const path = require('path');
const dotenv = require('dotenv');
const { PrismaClient } = require('@prisma/client');
const cloudinary = require('cloudinary').v2;
const { downloadAsset } = require('../services/secureResumeStorage');

const USAGE = 'Usage: node scripts/backfillHandsOn.js [--dry-run] [--force] [--limit=N] [--concurrency=1-4] [--id=<candidate-id>] [--since=<ISO date>]';

async function main() {
    const args = process.argv.slice(2);
    const option = name => args.find(arg => arg.startsWith(`--${name}=`))?.split('=')[1];
    if (args.some(arg => !['--dry-run', '--force'].includes(arg) && !/^--(limit=[1-9][0-9]*|concurrency=[1-4]|id=[a-zA-Z0-9_-]+|since=\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?)$/.test(arg))) throw new Error(USAGE);
    const dryRun = args.includes('--dry-run');
    const limit = Number(option('limit') || Infinity);
    const concurrency = Number(option('concurrency') || 1);

    const serviceDir = path.resolve(__dirname, '../../resume-service');
    const envFile = process.env.RESUME_ENV_FILE ? path.resolve(process.env.RESUME_ENV_FILE) : path.join(serviceDir, '.env');
    const serverEnv = dotenv.parse(await fs.readFile(path.resolve(__dirname, '../.env')));
    const resumeEnv = dotenv.parse(await fs.readFile(envFile));
    // Provider clients read process.env when first required, so settle it before requiring them.
    Object.assign(process.env, { ...serverEnv, ...resumeEnv, ...process.env });
    const env = process.env;
    if (!env.DATABASE_URL || !env.CLOUDINARY_CLOUD_NAME || !env.CLOUDINARY_API_KEY || !env.CLOUDINARY_API_SECRET) throw new Error('MISSING_CONFIGURATION');
    const { extractResume } = require('../../resume-service/files');
    if (!env.GROQ_API_KEY && !env.DEEPSEEK_API_KEY && !env.OPENAI_API_KEY) throw new Error('MISSING_PROVIDER_KEY: set GROQ_API_KEY or DEEPSEEK_API_KEY');
    const { groq, deepseek, openai, getEmbeddings } = require('../../resume-service/lib/providers');
    const { createHandsOnExtractor, HANDS_ON_VERSION } = require('../../resume-service/handsOn');
    const { createSkillMatcher } = require('../../resume-service/skillMatcher');
    const { embedResume } = require('../../resume-service/resumeEmbedding');
    const { ensureHandsOnTables, saveHandsOn } = require('../../resume-service/handsOnStore');
    const extractHandsOn = createHandsOnExtractor({ groq, deepseek, openai });
    const gapMs = Number(env.RESUME_REQUEST_GAP_MS || 1000);

    cloudinary.config({ cloud_name: env.CLOUDINARY_CLOUD_NAME, api_key: env.CLOUDINARY_API_KEY, api_secret: env.CLOUDINARY_API_SECRET, secure: true });
    const db = new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } } });
    let stopping = false;
    const stop = () => { stopping = true; };
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
    const counts = { eligible: 0, extracted: 0, projects: 0, skillsLinked: 0, skillsUnlinked: 0, certifications: 0, chunks: 0, failed: 0 };
    try {
        await ensureHandsOnTables(db);
        const matcher = createSkillMatcher(await db.$queryRawUnsafe('SELECT skill_id, skill_name FROM external_jobs.skills'));
        const params = [];
        const conditions = [`p.metadata NOT LIKE 'enc:%'`, `p.metadata::jsonb->'resumeAsset'->>'type' = 'authenticated'`];
        // A resume that was replaced since its extraction counts as not done.
        if (!args.includes('--force')) {
            params.push(HANDS_ON_VERSION);
            conditions.push(`(h.candidate_id IS NULL OR h.extraction_version < $${params.length}
                OR h.source_sha256 IS DISTINCT FROM p.metadata::jsonb->'resumeAsset'->>'sha256')`);
        }
        if (option('id')) { params.push(option('id')); conditions.push(`p.id = $${params.length}`); }
        // Only candidates parsed on or after this time, e.g. one import batch.
        if (option('since')) { params.push(new Date(option('since'))); conditions.push(`p."createdAt" >= $${params.length}`); }
        const candidates = await db.$queryRawUnsafe(`SELECT p.id, p.metadata::jsonb->'resumeAsset' AS asset
            FROM resume_service."ParsedResumeCandidate" p
            LEFT JOIN resume_service.candidate_hands_on h ON h.candidate_id = p.id
            WHERE ${conditions.join(' AND ')} ORDER BY p."createdAt", p.id`, ...params);
        const queue = candidates.slice(0, limit);
        counts.eligible = queue.length;
        console.log(JSON.stringify({ event: 'hands_on_backfill_start', dryRun, pending: candidates.length, thisRun: queue.length, version: HANDS_ON_VERSION }));
        if (dryRun) return;

        let index = 0;
        // Provider outages (no credits, sustained rate limits) fail every resume the same way;
        // stop instead of downloading and failing the rest. Rerunning resumes where this stopped.
        let providerFailuresInARow = 0;
        await Promise.all(Array.from({ length: concurrency }, async () => {
            while (!stopping && index < queue.length) {
                const { id, asset } = queue[index++];
                try {
                    if (asset.cloudName !== env.CLOUDINARY_CLOUD_NAME) throw new Error('CLOUD_ACCOUNT_MISMATCH');
                    const buffer = await downloadAsset(cloudinary, asset);
                    const text = await extractResume(buffer, `resume.${asset.extension}`);
                    const handsOn = await extractHandsOn(text);
                    const embedding = await embedResume({ text, projects: handsOn.projects, getEmbeddings });
                    // Saved only if the resume it was read from is still the stored one.
                    const saved = await saveHandsOn(db, { candidateId: id, sourceSha256: asset.sha256, handsOn, embedding, matchSkill: matcher.match });
                    if (!saved) throw new Error('CANDIDATE_CHANGED_DURING_EXTRACTION');
                    const tools = handsOn.projects.flatMap(project => project.tools);
                    const linked = tools.filter(tool => matcher.match(tool)).length;
                    providerFailuresInARow = 0;
                    counts.extracted++;
                    counts.projects += handsOn.projects.length;
                    counts.skillsLinked += linked;
                    counts.skillsUnlinked += tools.length - linked;
                    counts.certifications += handsOn.certifications.length;
                    counts.chunks += embedding.chunks.length;
                    console.log(JSON.stringify({ event: 'hands_on_extracted', candidateId: id, model: handsOn.model,
                        projects: handsOn.projects.length, skillsLinked: linked, skillsUnlinked: tools.length - linked,
                        certifications: handsOn.certifications.length, chunks: embedding.chunks.length, dropped: handsOn.dropped,
                        progress: `${counts.extracted + counts.failed}/${queue.length}` }));
                } catch (error) {
                    counts.failed++;
                    // Codes only: provider messages can echo resume text, and download errors can carry signed URLs.
                    const code = error.code && /^[A-Z_0-9]+$/.test(error.code) ? error.code
                        : /^[A-Z_0-9]+$/.test(error.message) ? error.message : 'EXTRACTION_OR_DATABASE_ERROR';
                    console.error(JSON.stringify({ event: 'hands_on_failed', candidateId: id, code, status: error.status || null }));
                    const providerDown = /_REQUEST_FAILED$/.test(code) || [401, 402, 403, 429].includes(error.status);
                    providerFailuresInARow = providerDown ? providerFailuresInARow + 1 : 0;
                    if (providerFailuresInARow >= 5 && !stopping) {
                        stopping = true;
                        console.error(JSON.stringify({ event: 'hands_on_backfill_aborted', reason: 'PROVIDER_UNAVAILABLE', status: error.status || null,
                            hint: 'Check provider credits/rate limits, then rerun; finished candidates are skipped.' }));
                    }
                }
                if (gapMs) await new Promise(resolve => setTimeout(resolve, gapMs));
            }
        }));
    } finally {
        console.log(JSON.stringify({ event: 'hands_on_backfill_done', stopped: stopping, ...counts }));
        if (counts.failed) process.exitCode = 2;
        await db.$disconnect();
    }
}
main().catch(error => {
    console.error(/^(Usage|MISSING_)/.test(error.message) ? error.message : 'Hands-on backfill could not start. Check database, Cloudinary and provider configuration.');
    process.exitCode = 1;
});
