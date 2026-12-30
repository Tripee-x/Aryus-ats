'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createShutdown } = require('./shutdown');

function setup(over = {}) {
    const steps = [];
    const deps = {
        queue: () => ({ shutdown: async () => { steps.push('release'); return 1; } }),
        io: { close: (cb) => { steps.push('close'); cb(); } }, httpServer: {},
        disconnect: async () => { steps.push('disconnect'); }, exit: (code) => { steps.push(`exit ${code}`); }, drainMs: 20, ...over,
    };
    const log = [console.log, console.error];
    return { steps, run: async (signal) => { console.log = console.error = () => {}; try { await createShutdown(deps)(signal); } finally { [console.log, console.error] = log; } }, deps };
}

test('leases are released first, then connections close, then it exits', async () => {
    const s = setup();
    await s.run('SIGTERM');
    assert.deepEqual(s.steps, ['release', 'close', 'disconnect', 'exit 0']);
});

test('a second signal does not start it again', async () => {
    const s = setup();
    const shutdown = createShutdown(s.deps);
    const log = console.log; console.log = () => {};
    try { await Promise.all([shutdown('SIGTERM'), shutdown('SIGINT')]); } finally { console.log = log; }
    assert.equal(s.steps.filter((x) => x === 'exit 0').length, 1);
});

test('an unreachable database or a request that never ends does not stop it', async () => {
    const s = setup({ queue: () => ({ shutdown: async () => { throw new Error('db down'); } }), io: { close: () => {} }, disconnect: async () => { throw new Error('db down'); } });
    // The time limit in shutdown() does not keep the process alive; in the app the open server does.
    const open = setInterval(() => {}, 1000);
    try { await s.run('SIGTERM'); } finally { clearInterval(open); }
    assert.deepEqual(s.steps, ['exit 0']);
});
