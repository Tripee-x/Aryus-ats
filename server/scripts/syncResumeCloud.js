const fs = require('fs/promises');
const path = require('path');
const dotenv = require('dotenv');
const { PrismaClient } = require('@prisma/client');
const cloudinary = require('cloudinary').v2;
const { listFiles, readStableFile } = require('../../resume-service/files');
const { hashBuffer, uploadResume } = require('../services/secureResumeStorage');

async function main() {
    const args = process.argv.slice(2);
    if (args.some(arg => !['--dry-run', '--watch', '--pdf-only'].includes(arg) && !/^--limit=[1-9][0-9]*$/.test(arg))) throw new Error('Usage: node scripts/syncResumeCloud.js [--dry-run] [--watch] [--pdf-only] [--limit=N]');
    const uploadLimit = Number(args.find(arg => arg.startsWith('--limit='))?.split('=')[1] || Infinity);
    const serviceDir = path.resolve(__dirname, '../../resume-service');
    const envFile = process.env.RESUME_ENV_FILE ? path.resolve(process.env.RESUME_ENV_FILE) : path.join(serviceDir, '.env');
    const resumeEnv = dotenv.parse(await fs.readFile(envFile));
    const serverEnv = dotenv.parse(await fs.readFile(path.resolve(__dirname, '../.env')));
    const env = { ...serverEnv, ...resumeEnv, ...process.env };
    if (!env.RESUME_INPUT_DIR || !env.DATABASE_URL) throw new Error('MISSING_RESUME_CONFIGURATION');
    const root = await fs.realpath(path.resolve(serviceDir, env.RESUME_INPUT_DIR));
    const maxBytes = Number(env.RESUME_MAX_BYTES || 10485760);
    const pollMs = Number(env.RESUME_CLOUD_POLL_MS || 60000);
    if (!Number.isInteger(maxBytes) || maxBytes < 1024 || maxBytes > 52428800 || !Number.isInteger(pollMs) || pollMs < 10000) throw new Error('INVALID_STORAGE_LIMITS');
    cloudinary.config({ cloud_name: env.CLOUDINARY_CLOUD_NAME, api_key: env.CLOUDINARY_API_KEY, api_secret: env.CLOUDINARY_API_SECRET, secure: true });
    if (!args.includes('--dry-run') && (!env.CLOUDINARY_CLOUD_NAME || !env.CLOUDINARY_API_KEY || !env.CLOUDINARY_API_SECRET)) throw new Error('MISSING_CLOUDINARY_CONFIGURATION');
    const db = new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } } });
    let stopping = false, wake;
    const stop = () => { stopping = true; wake?.(); };
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
    try {
        do {
            const counts = { uploaded: 0, alreadyStored: 0, eligible: 0, unmatched: 0, deferred: 0, failed: 0 };
            const candidates = await db.$queryRawUnsafe('SELECT id, "resumeHash", metadata FROM resume_service."ParsedResumeCandidate"');
            const byHash = new Map(candidates.map(c => [c.resumeHash, c]));
            const byId = new Map(candidates.map(c => [c.id, c]));
            const duplicateJobs = await db.$queryRawUnsafe(`SELECT "resumeHash", "candidateId" FROM resume_service."ResumeIngestionJob" WHERE status = 'DUPLICATE' AND "candidateId" IS NOT NULL`);
            const duplicates = new Map(duplicateJobs.map(job => [job.resumeHash, byId.get(job.candidateId)]));
            const files = await listFiles(root, env.RESUME_RECURSIVE === 'true');
            for (const file of files) {
                if (stopping || counts.uploaded >= uploadLimit) break;
                if (!/\.(pdf|docx?)$/i.test(file.fileName)) continue;
                if (args.includes('--pdf-only') && !/\.pdf$/i.test(file.fileName)) continue;
                try {
                    if (Date.now() - file.stat.mtimeMs < 3000) { counts.deferred++; continue; }
                    const buffer = await readStableFile(file, maxBytes, root);
                    if (!buffer) { counts.deferred++; continue; }
                    const fileHash = hashBuffer(buffer);
                    const candidate = byHash.get(fileHash) || duplicates.get(fileHash);
                    if (!candidate) { counts.unmatched++; continue; }
                    const alternate = fileHash !== candidate.resumeHash;
                    const meta = JSON.parse(candidate.metadata || '{}');
                    const stored = alternate ? meta.resumeAttachments?.[fileHash] : meta.resumeAsset;
                    if (stored?.sha256 === fileHash && stored?.type === 'authenticated'
                        && stored?.cloudName === env.CLOUDINARY_CLOUD_NAME) { counts.alreadyStored++; continue; }
                    counts.eligible++;
                    if (args.includes('--dry-run')) continue;
                    // Alternate hashes are accepted only through an existing DUPLICATE ingestion link.
                    const asset = await uploadResume({ cloudinary, candidate: { ...candidate, resumeHash: fileHash }, buffer, fileName: file.fileName,
                        folder: env.RESUME_CLOUDINARY_FOLDER || 'recruitment/client-pool/resumes' });
                    const saved = alternate ? await db.$executeRawUnsafe(`UPDATE resume_service."ParsedResumeCandidate"
                        SET metadata = (metadata::jsonb || jsonb_build_object('resumeAttachments',
                            COALESCE(metadata::jsonb->'resumeAttachments', '{}'::jsonb) || jsonb_build_object($1::text, $2::jsonb)))::text
                        WHERE id = $3 AND EXISTS (SELECT 1 FROM resume_service."ResumeIngestionJob" j
                            WHERE j."candidateId" = $3 AND j."resumeHash" = $1 AND j.status = 'DUPLICATE')`, fileHash, JSON.stringify(asset), candidate.id)
                        : await db.$executeRawUnsafe(`UPDATE resume_service."ParsedResumeCandidate"
                        SET metadata = jsonb_set(COALESCE(metadata::jsonb, '{}'::jsonb), '{resumeAsset}', $1::jsonb)::text
                        WHERE id = $2 AND "resumeHash" = $3`, JSON.stringify(asset), candidate.id, candidate.resumeHash);
                    if (saved !== 1) throw new Error('CANDIDATE_CHANGED_DURING_UPLOAD');
                    candidate.metadata = JSON.stringify(alternate ? { ...meta, resumeAttachments: { ...meta.resumeAttachments, [fileHash]: asset } } : { ...meta, resumeAsset: asset });
                    counts.uploaded++;
                    console.log(JSON.stringify({ event: 'resume_stored', candidateId: candidate.id }));
                } catch (error) {
                    counts.failed++;
                    // Never log provider errors containing signed URLs, credentials or resume text.
                    console.error(JSON.stringify({ event: 'resume_storage_failed', code: /^[A-Z_0-9]+$/.test(error.message) ? error.message : 'UPLOAD_OR_DATABASE_ERROR' }));
                }
            }
            console.log(JSON.stringify({ event: 'resume_storage_scan', dryRun: args.includes('--dry-run'), ...counts }));
            if (!args.includes('--watch')) { if (counts.failed || counts.deferred) process.exitCode = 2; break; }
            if (!stopping) await new Promise(resolve => { const timer = setTimeout(resolve, pollMs); wake = () => { clearTimeout(timer); resolve(); }; });
        } while (!stopping);
    } finally { await db.$disconnect(); }
}
main().catch(() => { console.error('Resume storage could not start. Check folder, database and Cloudinary configuration.'); process.exitCode = 1; });
