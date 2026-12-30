'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createLongPoll } = require('./longPoll');

/** Time only passes while a request sleeps. `onSleep(t)` can change the job meanwhile. */
function setup({ on = 'true', onSleep = () => {} } = {}) {
    let t = 0;
    const job = { pending: true, fingerprint: 'a', reads: 0 };
    const poll = createLongPoll({ env: { LONG_POLL_JOB_STATUS: on }, now: () => t, sleep: async (ms) => { t += ms; await onSleep(t, job); } });
    const res = new EventEmitter();
    const ask = async (extra = {}) => { const from = t; await poll.wait({ key: 'bulk:1', viewer: 'v', res, read: async () => { job.reads += 1; return { ...job }; }, ...extra }); return t - from; };
    return { job, res, ask, pass: (ms) => { t += ms; } };
}

test('off unless LONG_POLL_JOB_STATUS is "true": not even a read', async () => {
    for (const on of ['', 'false', '1']) {
        const s = setup({ on });
        assert.equal(await s.ask(), 0);
        assert.equal(await s.ask(), 0);
        assert.equal(s.job.reads, 0);
    }
});

test('the first answer is immediate; the same unchanged state is then held up to 8 s', async () => {
    const s = setup();
    assert.equal(await s.ask(), 0);
    assert.equal(await s.ask(), 8000);
    assert.equal(await s.ask({ holdMs: 4000 }), 4000);
});

test('progress or completion answers at once', async () => {
    const s = setup({ onSleep: (t, job) => { if (t === 3000) job.fingerprint = 'b'; if (t === 5000) job.pending = false; } });
    await s.ask();
    assert.equal(await s.ask(), 3000);
    assert.equal(await s.ask(), 2000);
    assert.equal(await s.ask(), 0, 'finished work is never held');
});

test('a change since the last answer, another viewer, or a page reopened later is not held', async () => {
    const s = setup();
    await s.ask();
    s.job.fingerprint = 'edited';
    assert.equal(await s.ask(), 0);
    assert.equal(await s.ask({ viewer: 'someone else' }), 0);
    s.pass(9000);
    assert.equal(await s.ask(), 0);
});

test('a closed connection stops the wait', async () => {
    const s = setup({ onSleep: (t) => { if (t === 2000) s.res.emit('close'); } });
    await s.ask();
    assert.equal(await s.ask(), 2000);
});

test('one request of a page waits and four in all; the rest pass straight through', async () => {
    let sleepers = []; let sleeping = 0;
    const wake = () => { sleepers.forEach((r) => r()); sleepers = []; };
    const poll = createLongPoll({ env: { LONG_POLL_JOB_STATUS: 'true' }, now: () => 0, sleep: () => { sleeping += 1; return new Promise((r) => { sleepers.push(r); }); } });
    let pending = true;
    const ask = (viewer) => poll.wait({ key: 'k', viewer, res: new EventEmitter(), read: async () => ({ pending, fingerprint: 'a' }) });
    const viewers = ['a', 'b', 'c', 'd', 'e', 'f'];
    for (const v of viewers) await ask(v);
    const held = viewers.slice(0, 4).map(ask);
    await new Promise((r) => { setImmediate(r); });
    assert.equal(sleeping, 4);
    const passing = Promise.all(['a', 'e', 'f'].map(ask));
    await new Promise((r) => { setImmediate(r); });
    assert.equal(sleeping, 4);
    await passing;
    pending = false; wake();
    await Promise.all(held);
    pending = true;
    const again = ask('e'); // the places are free again
    await new Promise((r) => { setImmediate(r); });
    assert.equal(sleeping, 5);
    pending = false; wake();
    await again;
});

test('a check that fails or is slow ends the wait and never the request', async () => {
    let t = 0; let read = async () => ({ pending: true, fingerprint: 'a' });
    const poll = createLongPoll({ env: { LONG_POLL_JOB_STATUS: 'true' }, now: () => t, sleep: async (ms) => { t += ms; } });
    const ask = async () => { const from = t; await poll.wait({ key: 'k', viewer: 'v', res: new EventEmitter(), read: () => read() }); return t - from; };
    await ask();
    let n = 0;
    read = async () => { n += 1; if (n === 3) t += 1500; return { pending: true, fingerprint: 'a' }; };
    assert.equal(await ask(), 3500, 'two waits of a second and the slow check');
    n = 0;
    read = async () => { n += 1; if (n === 2) throw new Error('max clients reached'); return { pending: true, fingerprint: 'a' }; };
    assert.equal(await ask(), 1000);
    read = async () => { throw new Error('max clients reached'); };
    assert.equal(await ask(), 0);
});
