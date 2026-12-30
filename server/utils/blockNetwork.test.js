'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const tls = require('node:tls');
require('./blockNetwork');

const blocked = (err) => (err.cause || err).code === 'ENETBLOCKED';

test('a connection to another machine fails, one to this machine works', async () => {
    const saved = console.error; console.error = () => {};
    try {
        await assert.rejects(fetch('https://example.com'), blocked);
        await assert.rejects(new Promise((resolve, reject) => { tls.connect(465, 'example.com', resolve).on('error', reject); }), blocked);
    } finally { console.error = saved; }
    const server = http.createServer((req, res) => res.end('ok')).listen(0);
    await new Promise((r) => { server.once('listening', r); });
    try { assert.equal(await (await fetch(`http://localhost:${server.address().port}`)).text(), 'ok'); } finally { server.close(); }
});

test('npm test loads it, and an email in a test is built but not sent', async () => {
    assert.match(require('../package.json').scripts.test, /--require \.\/utils\/blockNetwork\.js/);
    for (const key of ['SMTP_USER', 'SMTP_PASS', 'BREVO_API_KEY']) delete process.env[key];
    process.env.NODE_ENV = 'test';
    const result = await require('../services/emailService').sendEmail('someone@example.com', 'Hello', '<p>Hi</p>');
    assert.ok(result);
});
