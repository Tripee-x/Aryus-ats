'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { withPoolLimits } = require('./buildDatabaseUrl');

const URL = 'postgresql://u:p@host:5432/db';

test('the pool is capped only when asked, and a limit already in the URL wins', () => {
    assert.equal(withPoolLimits(URL, { limit: undefined, timeout: undefined }), URL);
    assert.equal(withPoolLimits(URL, { limit: '3', timeout: '20' }), `${URL}?connection_limit=3&pool_timeout=20`);
    assert.equal(withPoolLimits(`${URL}?sslmode=require`, { limit: 3, timeout: '' }), `${URL}?sslmode=require&connection_limit=3`);
    assert.equal(withPoolLimits(`${URL}?connection_limit=1`, { limit: '3', timeout: undefined }), `${URL}?connection_limit=1`);
    for (const limit of ['0', '-1', 'many']) assert.equal(withPoolLimits(URL, { limit, timeout: undefined }), URL);
    assert.equal(withPoolLimits(undefined, { limit: '3' }), undefined);
});

test('a transaction pooler is always used without prepared statements', () => {
    const pooled = 'postgresql://u:p@pooler.example.com:6543/db';
    const none = { limit: undefined, timeout: undefined };
    assert.equal(withPoolLimits(pooled, { limit: '3', timeout: undefined }), `${pooled}?pgbouncer=true&connection_limit=3`);
    assert.equal(withPoolLimits(`${pooled}?pgbouncer=true`, none), `${pooled}?pgbouncer=true`);
    assert.equal(withPoolLimits(pooled.replace('6543', '6432'), none), `${pooled.replace('6543', '6432')}?pgbouncer=true`);
});
