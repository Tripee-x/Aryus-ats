// Minimal seed — creates only the super_admin account.
// Run: node prisma/seed.js
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
require('dotenv').config();
const { buildDatabaseUrl } = require('../utils/buildDatabaseUrl');

const prisma = new PrismaClient({
    datasources: { db: { url: buildDatabaseUrl() } },
});

async function main() {
    console.log('Clearing all tables...');

    // Delete in order to respect foreign key constraints
    await prisma.clientSubmission.deleteMany({});
    await prisma.clientFeedback.deleteMany({});
    await prisma.workOrder.deleteMany({});
    await prisma.vectorChunk.deleteMany({});
    await prisma.activityLog.deleteMany({});
    await prisma.note.deleteMany({});
    await prisma.interviewAssignment.deleteMany({});
    await prisma.interview.deleteMany({});
    await prisma.application.deleteMany({});
    await prisma.companyDocument.deleteMany({});
    await prisma.companySpoc.deleteMany({});
    await prisma.job.deleteMany({});
    await prisma.jobOption.deleteMany({});
    await prisma.mockInterview.deleteMany({});
    await prisma.notification.deleteMany({});
    await prisma.aILog.deleteMany({});
    await prisma.aIConfig.deleteMany({});
    await prisma.videoRoom.deleteMany({});
    await prisma.candidate.deleteMany({});
    await prisma.staff.deleteMany({});
    await prisma.vendor.deleteMany({});
    await prisma.company.deleteMany({});

    console.log('Database cleared.');

    console.log('Creating admin user...');
    const hashed = await bcrypt.hash('admin@123', 10);
    await prisma.staff.create({
        data: {
            email: 'admin@example.com',
            password: hashed,
            name: 'Admin',
            role: 'super_admin',
            vendorIds: '[]',
        },
    });

    console.log('\nSeed complete.');
    console.log('--------------------------------');
    console.log('  Email:    admin@example.com');
    console.log('  Password: admin@123');
    console.log('  Role:     super_admin');
    console.log('--------------------------------');
}

main()
    .catch(err => { console.error('Seed failed:', err.message); process.exit(1); })
    .finally(async () => { await prisma.$disconnect(); });
