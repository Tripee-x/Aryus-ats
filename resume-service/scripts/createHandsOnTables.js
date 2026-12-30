require('../lib/env');
const prisma = require('../lib/database');
const { ensureHandsOnTables } = require('../handsOnStore');

ensureHandsOnTables(prisma).then(() => console.log('HANDS_ON_TABLES_OK')).catch(error => {
    console.error('HANDS_ON_TABLES_ERROR', error.meta?.code || error.code || 'UNKNOWN', error.meta?.message || '');
    process.exitCode = 1;
}).finally(() => prisma.$disconnect());
