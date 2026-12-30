'use strict';
// In the demo one reservation has to stand for one request to the provider.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createModelRouter } = require('./groq');

async function requestsFor(demoMode) {
    let requests = 0;
    const server = http.createServer((req, res) => { requests += 1; res.writeHead(500, { 'retry-after-ms': '1' }); res.end('{}'); }).listen(0);
    await new Promise((r) => server.once('listening', r));
    const saved = process.env.DEMO_MODE;
    process.env.DEMO_MODE = demoMode;
    let reservation;
    try {
        const router = createModelRouter({
            readActiveValue: async () => null,
            resolveProvider: () => ({ apiKey: 'k', baseUrl: `http://127.0.0.1:${server.address().port}` }),
            aiGate: { assertEnabled: () => {}, run: (call, fn) => { reservation = call; return fn(); } },
        });
        await assert.rejects(router.chatCompletion({ messages: [], temperature: 0 }));
    } finally {
        if (saved === undefined) delete process.env.DEMO_MODE; else process.env.DEMO_MODE = saved;
        server.close();
    }
    return { requests, reservation };
}

test('the SDK retries on its own outside the demo only', async () => {
    assert.equal((await requestsFor('false')).requests, 3);
    const { requests, reservation } = await requestsFor('true');
    assert.equal(requests, 1);
    assert.equal(reservation.keepOnError(new Error('Connection error.')), true);
    assert.equal(reservation.keepOnError(Object.assign(new Error('no'), { status: 500 })), false);
});
