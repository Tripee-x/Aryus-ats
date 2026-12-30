const { randomUUID } = require('crypto');
const { createHash } = require('crypto');
const getResumeHash = buffer => createHash('sha256').update(buffer).digest('hex');
const { listFiles, readStableFile, extractResume } = require('./files');
const { IngestionError } = require('./extraction');
const { syncCandidateMapping } = require('./mapping');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const LEASE_MS = 300000;

function createWorker({ prisma, classifier, extract, config, parse = extractResume, report = event => console.log(JSON.stringify(event)) }) {
    let stopping = false;
    const stop = () => { stopping = true; };

    async function processFile(file, buffer) {
        const resumeHash = getResumeHash(buffer);
        const job = await prisma.resumeIngestionJob.upsert({ where: { resumeHash },
            create: { resumeHash, fileName: file.fileName }, update: {} });
        if (['SUCCEEDED', 'DUPLICATE', 'FAILED'].includes(job.status)) {
            // Refresh mappings for previously ingested files too, without another AI call.
            if (config.syncNaukri && job.candidateId && job.status !== 'FAILED') {
                const candidate = await prisma.parsedResumeCandidate.findUnique({ where: { id: job.candidateId } });
                if (candidate) await prisma.$transaction(tx => syncCandidateMapping(tx, candidate), { timeout: 15000 });
            }
            return { jobId: job.id, status: job.status, skipped: true };
        }
        const token = randomUUID();
        const now = new Date();
        const claimed = await prisma.resumeIngestionJob.updateMany({ where: { id: job.id,
            attempts: { lt: config.maxAttempts }, nextAttemptAt: { lte: now },
            OR: [{ status: 'PENDING' }, { status: 'PROCESSING', leaseUntil: { lt: now } }],
        }, data: { status: 'PROCESSING', leaseToken: token, leaseUntil: new Date(Date.now() + LEASE_MS), attempts: { increment: 1 }, errorCode: null } });
        if (!claimed.count) return { jobId: job.id, status: 'BUSY_OR_BACKOFF', skipped: true };
        const claimedJob = await prisma.resumeIngestionJob.findUnique({ where: { id: job.id } });
        const ownsJob = { id: job.id, status: 'PROCESSING', leaseToken: token };
        let leaseLost = false;
        const heartbeat = setInterval(() => {
            prisma.resumeIngestionJob.updateMany({ where: ownsJob, data: { leaseUntil: new Date(Date.now() + LEASE_MS) } })
                .then(result => { if (!result.count) leaseLost = true; }).catch(() => { leaseLost = true; });
        }, 30000);
        try {
            const text = await parse(buffer, file.fileName);
            const data = await extract(text);
            const existing = data.email ? await prisma.parsedResumeCandidate.findUnique({ where: { email: data.email } }) : null;
            const classification = existing ? null : await classifier.classify(data);
            if (leaseLost) throw new IngestionError('LEASE_LOST', true);
            const result = await prisma.$transaction(async tx => {
                // This row lock prevents a stale worker from committing after another worker takes over.
                const guard = await tx.resumeIngestionJob.updateMany({ where: { ...ownsJob, leaseUntil: { gt: new Date() } },
                    data: { leaseUntil: new Date(Date.now() + LEASE_MS) } });
                if (!guard.count) throw new IngestionError('LEASE_LOST', true);
                let candidate = existing;
                let duplicate = Boolean(candidate);
                if (!candidate) {
                    const record = {
                        email: data.email, candidateName: data.candidateName, phoneNumber: data.phoneNumber,
                        workSummary: data.workSummary, roleId: classification.role.id, roleSource: classification.role.source,
                        roleConfidence: classification.confidence, resumeHash, fileName: file.fileName,
                        location: data.location || null,
                        employer: data.currentEmployer || null,
                        metadata: JSON.stringify({ originalJobTitle: data.currentOrPrimaryJobTitle,
                            location: data.location || null, currentEmployer: data.currentEmployer || null,
                            normalizedRole: data.normalizedRole, primarySkills: data.primarySkills, technologies: data.technologies,
                            domainKeywords: data.domainKeywords, yearsOfExperience: data.yearsOfExperience,
                            topMatches: classification.topMatches, decision: classification.decision,
                            extractionModel: data.extractionModel, embeddingModel: classification.role.embeddingModel,
                            thresholds: { similarity: config.similarityThreshold, score: config.scoreThreshold, dedup: config.dedupThreshold } }),
                    };
                    // Atomic upsert handles distinct resumes sharing an email across concurrent workers.
                    candidate = await tx.parsedResumeCandidate.upsert({
                        where: data.email ? { email: data.email } : { resumeHash }, create: record, update: {},
                    });
                    duplicate = candidate.resumeHash !== resumeHash;
                }
                const status = duplicate ? 'DUPLICATE' : 'SUCCEEDED';
                // Commit the candidate and its mapping together; failures use the job retry policy.
                if (config.syncNaukri) await syncCandidateMapping(tx, candidate);
                await tx.resumeIngestionJob.update({ where: { id: job.id }, data: {
                    status, candidateId: candidate.id, leaseToken: null, leaseUntil: null, errorCode: null,
                } });
                return { jobId: job.id, status, candidateId: candidate.id };
            }, { timeout: 15000 });
            report(result);
            return result;
        } catch (error) {
            const retryable = error instanceof IngestionError ? error.retryable : true;
            const attempts = claimedJob.attempts;
            const status = retryable && attempts < config.maxAttempts ? 'PENDING' : 'FAILED';
            const errorCode = error instanceof IngestionError ? error.code : 'DATABASE_OR_INTERNAL_ERROR';
            const changed = await prisma.resumeIngestionJob.updateMany({ where: ownsJob, data: {
                status, errorCode, leaseToken: null, leaseUntil: null,
                nextAttemptAt: new Date(Date.now() + Math.min(3600000, 30000 * 2 ** (attempts - 1))),
            } });
            const result = { jobId: job.id, status: changed.count ? status : 'LEASE_LOST', errorCode };
            report(result);
            return result;
        } finally { clearInterval(heartbeat); }
    }

    async function scan() {
        // Exhausted jobs abandoned by crashed workers must not remain PROCESSING forever.
        await prisma.resumeIngestionJob.updateMany({ where: { status: 'PROCESSING',
            leaseUntil: { lt: new Date() }, attempts: { gte: config.maxAttempts } },
        data: { status: 'FAILED', errorCode: 'WORKER_INTERRUPTED', leaseToken: null, leaseUntil: null } });
        const files = await listFiles(config.inputDir, config.recursive);
        await sleep(config.stableMs);
        let index = 0;
        const counts = {};
        await Promise.all(Array.from({ length: config.concurrency }, async () => {
            while (!stopping && index < files.length) {
                const file = files[index++];
                try {
                    const buffer = await readStableFile(file, config.maxBytes, config.inputDir);
                    if (!buffer) { counts.UNSTABLE = (counts.UNSTABLE || 0) + 1; continue; }
                    const result = await processFile(file, buffer);
                    counts[result.status] = (counts[result.status] || 0) + 1;
                    if (!result.skipped) await sleep(config.requestGapMs);
                } catch (error) {
                    // A DB outage or unreadable source is visible and does not block other files.
                    const code = error instanceof IngestionError ? error.code : ['ENOENT', 'EACCES', 'EPERM'].includes(error.code) ? error.code : 'DATABASE_OR_FILESYSTEM_ERROR';
                    // Prisma/Node error codes (P1001, ECONNRESET...) say what failed without echoing data.
                    const cause = /^(P\d{4}|E[A-Z]+)$/.test(String(error.code || '')) ? error.code : error.name;
                    report({ fileName: file.fileName, status: 'SCAN_ERROR', errorCode: code, cause });
                    counts.SCAN_ERROR = (counts.SCAN_ERROR || 0) + 1;
                }
            }
        }));
        return counts;
    }
    return { scan, stop, processFile };
}
module.exports = { createWorker };
