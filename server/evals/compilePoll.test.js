'use strict';
// Review minor: evals/sweep.js polled a compile job with no deadline, so a job
// that never settled (a stuck worker, a paused balance) hung the whole sweep.
// The poll now gives up after a wall-clock limit and reports why.
const test = require('node:test');
const assert = require('node:assert/strict');
const { pollCompileJob, COMPILE_DEADLINE_MS } = require('./compilePoll');

// A fake clock: sleep advances it instead of waiting.
function clock() {
    let t = 0;
    return { now: () => t, sleep: async (ms) => { t += ms; } };
}

test('the deadline is 10 minutes', () => {
    assert.equal(COMPILE_DEADLINE_MS, 10 * 60 * 1000);
});

test('returns the settled job as soon as it leaves queued/running', async () => {
    const c = clock();
    const seq = [{ status: 'queued' }, { status: 'running' }, { status: 'done', result: { version: 2 } }];
    const job = await pollCompileJob({ poll: async () => seq.shift(), ...c });
    assert.deepEqual(job, { status: 'done', result: { version: 2 } });
    assert.equal(c.now(), 6000, 'three polls, 2s apart');
});

test('gives up at the deadline with a clear message instead of hanging', async () => {
    const c = clock();
    let polls = 0;
    const job = await pollCompileJob({ poll: async () => { polls += 1; return { status: 'running' }; }, ...c });
    assert.equal(job.status, 'timeout');
    assert.match(job.error, /did not settle within 10 minutes/);
    assert.match(job.error, /last status: running/);
    assert.ok(c.now() >= COMPILE_DEADLINE_MS && c.now() <= COMPILE_DEADLINE_MS + 2000, `stopped at ${c.now()}ms`);
    assert.equal(polls, COMPILE_DEADLINE_MS / 2000);
});

test('a custom deadline is honoured', async () => {
    const c = clock();
    const job = await pollCompileJob({ poll: async () => ({ status: 'queued' }), deadlineMs: 5000, ...c });
    assert.equal(job.status, 'timeout');
    assert.ok(c.now() <= 6000);
});
