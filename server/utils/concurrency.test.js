const test = require('node:test');
const assert = require('node:assert/strict');
const { mapWithConcurrency } = require('./concurrency');

test('never runs more than `limit` tasks at once', async () => {
    let running = 0;
    let peak = 0;
    const items = Array.from({ length: 20 }, (_, i) => i);

    await mapWithConcurrency(items, 4, async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((r) => setImmediate(r));
        running -= 1;
    });

    assert.ok(peak <= 4, `peak concurrency was ${peak}, expected <= 4`);
    assert.ok(peak > 1, 'tasks must actually overlap, otherwise this is sequential');
});

test('results come back in input order, not completion order', async () => {
    const results = await mapWithConcurrency([30, 10, 20], 3, async (ms) => {
        await new Promise((r) => setTimeout(r, ms));
        return ms;
    });
    assert.deepEqual(results.map((r) => r.value), [30, 10, 20]);
});

test('one failure does not cancel the rest — a bad resume must not kill the batch', async () => {
    const results = await mapWithConcurrency([1, 2, 3], 2, async (n) => {
        if (n === 2) throw new Error('boom');
        return n * 10;
    });

    assert.equal(results[0].status, 'fulfilled');
    assert.equal(results[0].value, 10);
    assert.equal(results[1].status, 'rejected');
    assert.equal(results[1].reason.message, 'boom');
    assert.equal(results[2].status, 'fulfilled');
    assert.equal(results[2].value, 30);
});

test('an empty list resolves to an empty array without calling fn', async () => {
    let calls = 0;
    const results = await mapWithConcurrency([], 4, async () => { calls += 1; });
    assert.deepEqual(results, []);
    assert.equal(calls, 0);
});

test('a limit below 1 is treated as 1 rather than hanging forever', async () => {
    const results = await mapWithConcurrency([1, 2], 0, async (n) => n);
    assert.deepEqual(results.map((r) => r.value), [1, 2]);
});
