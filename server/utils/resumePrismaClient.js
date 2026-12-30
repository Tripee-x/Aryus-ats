const { PrismaClient } = require('@prisma/client');
const { buildDatabaseUrl, withPoolLimits } = require('./buildDatabaseUrl');

// Resume-service data may live in a separate database from the main ATS; without its
// own URL it falls back to DATABASE_URL, as in local development.
// Only the talent-pool screens use this client, so where connections are rationed it
// keeps to one.
const databaseUrl = withPoolLimits(process.env.RESUME_DATABASE_URL || buildDatabaseUrl(), {
    limit: process.env.RESUME_PRISMA_CONNECTION_LIMIT || (process.env.PRISMA_CONNECTION_LIMIT ? 1 : undefined),
});

const resumePrisma = new PrismaClient({
    datasources: { db: { url: databaseUrl } },
});

module.exports = resumePrisma;
