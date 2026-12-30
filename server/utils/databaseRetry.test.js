'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isDropped, isBusyRead, withRetry } = require('./databaseRetry');

const FULL = new Error('Error querying the database: FATAL: (EMAXCONNSESSION) max clients reached in session mode - max clients are limited to pool_size: 15');
const dropped = Object.assign(new Error('Connection reset by peer'), { code: 'P1001' });

async function attempts(failures, retryable) {
    const waits = []; let runs = 0;
    const outcome = await withRetry(async () => { runs += 1; if (runs <= failures.length) throw failures[runs - 1]; return 'rows'; }, { retryable, sleep: async (ms) => { waits.push(ms); } }).catch((err) => err);
    return { outcome, runs, waits };
}

test('a read refused because every connection is taken is tried again, shortly', async () => {
    const read = (err) => isBusyRead(err, 'findMany');
    const once = await attempts([FULL], read);
    assert.deepEqual([once.outcome, once.runs], ['rows', 2]);
    const always = await attempts([FULL, FULL, FULL, FULL], read);
    assert.deepEqual([always.outcome, always.runs], [FULL, 3]);
    assert.ok(always.waits.reduce((a, b) => a + b) <= 700, `${always.waits}`);
});

test('a write is not repeated for that, nor a query that is simply wrong', async () => {
    for (const operation of ['create', 'update', 'updateMany', 'upsert', 'deleteMany']) assert.equal(isBusyRead(FULL, operation), false);
    assert.equal(isBusyRead(new Error('Unknown argument'), 'findMany'), false);
    assert.equal((await attempts([new Error('Unknown argument')], (err) => isDropped(err) || isBusyRead(err, 'findMany'))).runs, 1);
    assert.equal(isDropped(dropped), true);
    assert.equal(isDropped(Object.assign(new Error('Timed out fetching a new connection from the connection pool'), { code: 'P2024' })), false, 'that query already waited');
});
