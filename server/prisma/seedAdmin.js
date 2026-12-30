const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
require('dotenv').config();
const { buildDatabaseUrl } = require('../utils/buildDatabaseUrl');

const prisma = new PrismaClient({
    datasources: { db: { url: buildDatabaseUrl({ direct: true }) } },
});

async function main() {
    const email = process.env.BOOTSTRAP_ADMIN_EMAIL;
    const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;

    if (!email && !password) {
        console.log('Admin seed skipped. Set BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD to create one.');
        return;
    }

    if (!email || !password) {
        throw new Error('BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD must be set together.');
    }

    if (password.length < 8) {
        throw new Error('BOOTSTRAP_ADMIN_PASSWORD must be at least 8 characters long.');
    }
    
    const existingAdmin = await prisma.staff.findUnique({
        where: { email }
    });

    if (!existingAdmin) {
        const hashedPassword = await bcrypt.hash(password, 10);
        await prisma.staff.create({
            data: {
                email,
                password: hashedPassword,
                name: 'Default Admin',
                role: 'super_admin'
            }
        });
        console.log(`Bootstrap admin created: ${email}`);
    } else {
        console.log(`Admin ${email} already exists.`);
    }
}

main()
    .catch((e) => {
        console.error(e);
        process.exit(1);
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
