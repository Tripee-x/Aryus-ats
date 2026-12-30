/**
 * Which database failures are worth a second try, for both Prisma clients.
 */
'use strict';

// A connection that dropped: an idle one closed by the server or a pooler.
const DROPPED_CODES = new Set(['P1001', 'P1002', 'P2010', 'P2024']);
const DROPPED = ['connection reset', 'connection closed', 'io error', 'econnreset', 'econnrefused', 'etimedout', 'forcibly closed', 'os error 10054', 'broken pipe'];

// No connection to be had at this moment, because others hold them all. Prisma gives it no code.
const BUSY = /EMAXCONN|max clients reached|too many (?:clients|connections)|remaining connection slots/i;
const READS = new Set(['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy']);

const MAX_ATTEMPTS = 3;
const BASE_DELAY_MS = 150; // doubles: 150, 300

function isDropped(err) {
    const message = String(err?.message || '').toLowerCase();
    return DROPPED_CODES.has(err?.code) && DROPPED.some((part) => message.includes(part));
}
const isBusy = (err) => BUSY.test(String(err?.message || ''));
const isBusyRead = (err, operation) => READS.has(operation) && isBusy(err);

/** Runs one query, again after a short wait while `retryable(err)` says so. */
async function withRetry(run, { retryable, label = 'query', sleep = (ms) => new Promise((r) => { setTimeout(r, ms); }) }) {
    for (let attempt = 1; ; attempt += 1) {
        try {
            return await run();
        } catch (err) {
            if (attempt >= MAX_ATTEMPTS || !retryable(err)) throw err;
            // Spread out, so requests refused together do not come back together.
            const delay = Math.round(BASE_DELAY_MS * 2 ** (attempt - 1) * (1 + Math.random() / 2));
            console.warn(`[Prisma] ${isBusy(err) ? 'No free connection' : 'Connection lost'} on ${label} (attempt ${attempt}/${MAX_ATTEMPTS}), trying again in ${delay} ms.`);
            await sleep(delay);
        }
    }
}

module.exports = { isDropped, isBusyRead, withRetry };
