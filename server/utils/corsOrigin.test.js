const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { isAllowedOrigin } = require('./corsOrigin');

const PROD = { NODE_ENV: 'production', CLIENT_URL: 'https://ats.example.test' };
const DEV = { NODE_ENV: 'development' };

test('no origin, the fixed local origins and CLIENT_URL are allowed everywhere', () => {
    for (const env of [PROD, DEV]) {
        assert.equal(isAllowedOrigin(undefined, env), true);
        assert.equal(isAllowedOrigin('http://localhost:5173', env), true);
        assert.equal(isAllowedOrigin('http://localhost:5000', env), true);
    }
    assert.equal(isAllowedOrigin('https://ats.example.test', PROD), true);
});

test('private-LAN origins are trusted only outside production', () => {
    for (const o of ['http://192.168.1.5:5173', 'http://10.0.0.7', 'http://172.16.4.2:5000', 'http://localhost:4173']) {
        assert.equal(isAllowedOrigin(o, DEV), true, o);
        assert.equal(isAllowedOrigin(o, PROD), false, o);
    }
});

test('ngrok origins need ALLOW_NGROK=true and are never trusted in production', () => {
    const o = 'https://demo-tunnel.ngrok-free.app';
    assert.equal(isAllowedOrigin(o, DEV), false);
    assert.equal(isAllowedOrigin(o, { ...DEV, ALLOW_NGROK: 'true' }), true);
    assert.equal(isAllowedOrigin(o, { ...PROD, ALLOW_NGROK: 'true' }), false);
});

test('any other origin is refused', () => {
    assert.equal(isAllowedOrigin('https://evil.example', DEV), false);
    assert.equal(isAllowedOrigin('https://evil.example', PROD), false);
});

test('HTTP and Socket.IO CORS in index.js share this one check', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
    const socketBlock = src.slice(src.indexOf('new SocketIO('), src.indexOf('attachSignaling(io'));
    assert.match(socketBlock, /origin:\s*corsOrigin\b/, 'Socket.IO CORS must use corsOrigin');
    assert.match(src, /cors\(\{\s*origin:\s*corsOrigin\b/, 'HTTP CORS must use corsOrigin');
    // No second copy of the origin patterns (the ngrok / private-LAN regexes).
    assert.doesNotMatch(src, /\\\.ngrok|192\\\.168/, 'origin patterns live only in utils/corsOrigin');
});

test('the hosts Vercel names for this deployment are allowed, https only, nobody else\'s', () => {
    const env = { NODE_ENV: 'production', VERCEL_URL: 'ats-abc123.vercel.app', VERCEL_BRANCH_URL: 'ats-git-main.vercel.app', VERCEL_PROJECT_PRODUCTION_URL: 'ats.vercel.app' };
    for (const host of [env.VERCEL_URL, env.VERCEL_BRANCH_URL, env.VERCEL_PROJECT_PRODUCTION_URL]) {
        assert.equal(isAllowedOrigin(`https://${host}`, env), true, host);
        assert.equal(isAllowedOrigin(`http://${host}`, env), false, host);
        assert.equal(isAllowedOrigin(`https://${host}`, PROD), false, host);
    }
    assert.equal(isAllowedOrigin('https://evil.vercel.app', env), false);
    assert.equal(isAllowedOrigin('https://undefined', PROD), false);
});
