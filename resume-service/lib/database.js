const { PrismaClient } = require('@prisma/client');
const { decrypt } = require('./encryption');
const fields = ['phoneNumber', 'workSummary', 'metadata'];

function decryptResult(result) {
    if (Array.isArray(result)) return result.map(decryptResult);
    if (!result || typeof result !== 'object') return result;
    for (const field of fields) {
        if (typeof result[field] === 'string') result[field] = decrypt(result[field]);
    }
    return result;
}

module.exports = new PrismaClient().$extends({
    query: {
        parsedResumeCandidate: {
            async $allOperations({ args, query }) {
                // Save data in plain text without encryption; decrypt on read for legacy values
                return decryptResult(await query(args));
            },
        },
    },
});
