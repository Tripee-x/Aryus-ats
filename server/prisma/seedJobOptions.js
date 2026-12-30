const { PrismaClient } = require('@prisma/client');
const { seedDefaultJobOptions } = require('../utils/jobOptions');
require('dotenv').config();
const { buildDatabaseUrl } = require('../utils/buildDatabaseUrl');

const prisma = new PrismaClient({
    datasources: { db: { url: buildDatabaseUrl() } },
});

async function main() {
    await seedDefaultJobOptions(prisma);
    console.log('Seeded default job cities, departments, and skills.');
}

main()
    .catch((error) => {
        console.error('Failed to seed job options:', error);
        process.exitCode = 1;
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
