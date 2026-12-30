const path = require('path');
const fs = require('fs/promises');
require('./lib/env');
const { configFromEnv } = require('./config');
const { createWorker } = require('./worker');
const { createResumeExtractor } = require('./fallback');
const { createClassifier } = require('./classifier');

function csvCell(value) {
    let text = String(value ?? '-');
    if (/^[\s]*[=+@-]/.test(text) && text !== '-') text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
}

async function exportCandidates(prisma, output) {
    // Exclusive creation prevents overwriting another export or a source resume.
    const handle = await fs.open(output, 'wx', 0o600);
    try {
        await handle.writeFile('Role,Work Summary,Phone Number,Email\r\n');
        let cursor;
        while (true) {
            const rows = await prisma.parsedResumeCandidate.findMany({ take: 250, orderBy: { id: 'asc' },
                ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), include: { role: true } });
            if (!rows.length) break;
            for (const row of rows) await handle.writeFile([row.role.name, row.workSummary, row.phoneNumber, row.email].map(csvCell).join(',') + '\r\n');
            cursor = rows.at(-1).id;
        }
    } finally { await handle.close(); }
}

async function main() {
    const command = process.argv[2];
    if (!['watch', 'scan', 'export', 'status', 'retry-failed'].includes(command)) {
        throw new Error('Usage: node cli.js watch|scan|status|retry-failed|export <new-output.csv>');
    }
    const prisma = require('./lib/database');
    try {
        if (command === 'export') {
            if (!process.argv[3]) throw new Error('Provide a new CSV output path');
            await exportCandidates(prisma, path.resolve(process.argv[3]));
            return;
        }
        if (command === 'status') {
            console.log(JSON.stringify(await prisma.resumeIngestionJob.groupBy({ by: ['status', 'errorCode'], _count: { _all: true } }), null, 2));
            return;
        }
        if (command === 'retry-failed') {
            console.log(await prisma.resumeIngestionJob.updateMany({ where: { status: 'FAILED' },
                data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), errorCode: null } }));
            return;
        }
        const config = configFromEnv();
        config.inputDir = await resolveInbox(config.inputDir);
        if (!['GROQ_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY'].some(key => process.env[key])) {
            throw new Error('GROQ_API_KEY, DEEPSEEK_API_KEY or OPENAI_API_KEY must be set in the service environment');
        }
        if (process.env.ENCRYPTION_KEY && !/^[a-f\d]{64}$/i.test(process.env.ENCRYPTION_KEY)) {
            throw new Error('ENCRYPTION_KEY must contain 64 hexadecimal characters');
        }
        const { groq, deepseek, openai, getEmbeddings } = require('./lib/providers');
        const classifier = createClassifier(prisma, getEmbeddings, config);
        const worker = createWorker({ prisma, classifier, config, extract: createResumeExtractor({ groq, deepseek, openai }) });
        let stopped = false;
        let wake;
        const stop = () => { stopped = true; worker.stop(); wake?.(); };
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
        await classifier.seed();
        do {
            if (stopped) break;
            const counts = await worker.scan();
            console.log(JSON.stringify({ event: 'scan_complete', counts }));
            if (command === 'scan') {
                if (counts.FAILED || counts.PENDING || counts.SCAN_ERROR || counts.UNSTABLE || counts.BUSY_OR_BACKOFF) process.exitCode = 2;
                break;
            }
            if (!stopped) await new Promise(resolve => {
                const timer = setTimeout(resolve, config.pollMs);
                wake = () => { clearTimeout(timer); resolve(); };
            });
        } while (!stopped);
    } finally { await prisma.$disconnect(); }
}
async function resolveInbox(inputDir) {
    try {
        const resolved = await fs.realpath(inputDir);
        if (!(await fs.stat(resolved)).isDirectory()) {
            throw Object.assign(new Error(`RESUME_INPUT_DIR is not a directory: ${inputDir}`), { code: 'INVALID_INPUT_DIRECTORY' });
        }
        return resolved;
    } catch (error) {
        if (['ENOENT', 'ENOTDIR'].includes(error.code)) {
            throw Object.assign(new Error(`RESUME_INPUT_DIR folder does not exist: ${inputDir}. Correct the path in resume-service/.env.`), { code: 'INPUT_DIRECTORY_NOT_FOUND' });
        }
        if (['EACCES', 'EPERM'].includes(error.code)) {
            throw Object.assign(new Error(`RESUME_INPUT_DIR folder is not accessible: ${inputDir}. Check folder permissions.`), { code: 'INPUT_DIRECTORY_NOT_ACCESSIBLE' });
        }
        throw error;
    }
}
if (require.main === module) main().catch(error => {
    // SDK and ORM messages can contain resume data, credentials or query parameters.
    console.error(JSON.stringify({ event: 'worker_stopped', errorCode: error.code || 'STARTUP_OR_DATABASE_ERROR',
        message: /^(RESUME_|Invalid RESUME_|Usage:|Provide a new|GROQ_API_KEY|OPENAI_API_KEY|ENCRYPTION_KEY)/.test(error.message) ? error.message : 'Check configuration, database schema and service connectivity.' }));
    process.exitCode = 1;
});
module.exports = { csvCell, exportCandidates, resolveInbox };
