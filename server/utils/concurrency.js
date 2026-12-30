/**
 * Run `fn` over `items` with at most `limit` in flight.
 *
 * For batches of live model calls, measured at 15-18s each. An unbounded
 * `Promise.all` over 50 items would open 50 concurrent provider calls, enough to
 * trip the provider's rate limit and the circuit breaker and make the whole batch
 * slower than doing it sequentially.
 *
 * Never rejects. A thrown task becomes {status:'rejected'} in its own slot, so
 * one unparseable resume cannot abort the other 49.
 */
'use strict';

async function mapWithConcurrency(items, limit, fn) {
    const list = Array.from(items);
    const results = new Array(list.length);
    const ceiling = Math.max(1, Number(limit) || 1);
    let cursor = 0;

    const worker = async () => {
        while (cursor < list.length) {
            const index = cursor;
            cursor += 1;
            try {
                results[index] = { status: 'fulfilled', value: await fn(list[index], index) };
            } catch (reason) {
                results[index] = { status: 'rejected', reason };
            }
        }
    };

    await Promise.all(
        Array.from({ length: Math.min(ceiling, list.length) }, () => worker())
    );

    return results;
}

module.exports = { mapWithConcurrency };
