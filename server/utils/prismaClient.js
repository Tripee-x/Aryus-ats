const { PrismaClient } = require('@prisma/client');
const { applyEncryptionToArgs, decryptDeep } = require('./prismaEncryption');
const { buildDatabaseUrl, withPoolLimits } = require('./buildDatabaseUrl');
const { isDropped, isBusyRead, withRetry } = require('./databaseRetry');

// ── Build the singleton extended client ───────────────────────────────────────
const WRITE_OPS    = new Set(['create', 'update', 'upsert', 'createMany', 'updateMany']);

const prisma = new PrismaClient({
    datasources: { db: { url: withPoolLimits(buildDatabaseUrl()) } },
}).$extends({
    query: {
        $allModels: {
            async $allOperations({ model, operation, args, query }) {
                const processedArgs = WRITE_OPS.has(operation)
                    ? applyEncryptionToArgs(model, operation, args)
                    : args;

                const result = await withRetry(() => query(processedArgs), {
                    retryable: (err) => isDropped(err) || isBusyRead(err, operation), label: `${model}.${operation}`,
                });
                if (result !== null && result !== undefined) decryptDeep(result);
                return result;
            },
        },
    },
});

module.exports = prisma;
