require('../lib/env');
const prisma = require('../lib/database');

async function main() {
    await prisma.$executeRawUnsafe(`
        ALTER TABLE resume_service."ParsedResumeCandidate"
        ADD COLUMN IF NOT EXISTS location VARCHAR(255),
        ADD COLUMN IF NOT EXISTS employer VARCHAR(255)
    `);
    console.log('SAFE_COLUMNS_OK');
}

main().catch(error => {
    console.error('SAFE_COLUMNS_ERROR', error.code || 'UNKNOWN');
    process.exitCode = 1;
}).finally(() => prisma.$disconnect());
