'use strict';
// Every amount a person sees or configures is in rupees, and one module owns the conversion.
const test = require('node:test');
const assert = require('node:assert/strict');
const money = require('./money');

test('the default USD to INR rate is 96, and USD_INR_RATE overrides it', () => {
    assert.equal(money.DEFAULT_USD_INR_RATE, 96);
    assert.equal(money.usdInrRate({}), 96);
    assert.equal(money.usdInrRate({ USD_INR_RATE: '90.5' }), 90.5);
});

test('a bad USD_INR_RATE falls back to the default instead of poisoning every cost', () => {
    for (const bad of ['', 'abc', '0', '-3', 'Infinity']) assert.equal(money.usdInrRate({ USD_INR_RATE: bad }), 96, bad);
});

test('CNY_INR_RATE has a documented default and an env override', () => {
    assert.equal(money.cnyInrRate({}), money.DEFAULT_CNY_INR_RATE);
    assert.ok(money.DEFAULT_CNY_INR_RATE > 5 && money.DEFAULT_CNY_INR_RATE < 20, 'a sane rupee value of one yuan');
    assert.equal(money.cnyInrRate({ CNY_INR_RATE: '12' }), 12);
});

test('toInr converts USD, CNY and INR, and refuses a currency it has no rate for', () => {
    assert.equal(money.toInr(2, 'USD', { env: {} }), 2 * money.DEFAULT_USD_INR_RATE);
    assert.equal(money.toInr(2, 'usd', { env: {} }), 2 * money.DEFAULT_USD_INR_RATE, 'currency code is case-insensitive');
    assert.equal(money.toInr(10, 'CNY', { env: { CNY_INR_RATE: '12' } }), 120);
    assert.equal(money.toInr(41.5, 'INR', { env: {} }), 41.5);
    assert.equal(money.toInr(1, undefined, { env: {} }), money.DEFAULT_USD_INR_RATE, 'USD is the default currency: provider prices are published in USD');
    assert.throws(() => money.toInr(1, 'EUR', { env: {} }), /no INR rate for EUR/);
});

test('toInr keeps paise precision on a tiny per-call cost and never returns NaN', () => {
    assert.equal(money.toInr(0.0000123, 'USD', { env: {} }), Number((0.0000123 * money.DEFAULT_USD_INR_RATE).toFixed(6)));
    assert.equal(money.toInr(undefined, 'USD', { env: {} }), 0);
    assert.equal(money.toInr('x', 'USD', { env: {} }), 0);
});

test('toInr takes an explicit rate (the one stored on an old row) ahead of the env rate', () => {
    assert.equal(money.toInr(1, 'USD', { rate: 80, env: { USD_INR_RATE: '99' } }), 80);
});

test('formatInr uses the rupee sign, en-IN grouping and two decimals', () => {
    assert.equal(money.formatInr(0), '₹0.00');
    assert.equal(money.formatInr(0.14), '₹0.14');
    assert.equal(money.formatInr(1.7295), '₹1.73');
    assert.equal(money.formatInr(250), '₹250.00');
    assert.equal(money.formatInr(1234567.891), '₹12,34,567.89', 'lakh/crore grouping');
    assert.equal(money.formatInr(-5), '-₹5.00');
});

test('formatInr keeps precision below one paisa so a tiny call is not shown as free', () => {
    assert.equal(money.formatInr(0.0034), '₹0.0034');
    assert.equal(money.formatInr(0.00002), '<₹0.0001');
    assert.equal(money.formatInr(null), '₹0.00');
    assert.equal(money.formatInr(NaN), '₹0.00');
});

test('inrSetting reads the *_INR variable first', () => {
    const warnings = [];
    const v = money.inrSetting({ env: { AI_BALANCE_ALERT_INR: '300', AI_BALANCE_ALERT_USD: '5' }, inrKey: 'AI_BALANCE_ALERT_INR', usdKey: 'AI_BALANCE_ALERT_USD', defaultInr: 400, warn: (m) => warnings.push(m) });
    assert.equal(v, 300);
    assert.deepEqual(warnings, [], 'nothing deprecated was used, so no warning');
});

test('inrSetting still reads the old *_USD variable, converts it, and warns exactly once', () => {
    money._resetDeprecationWarnings();
    const warnings = [];
    const args = { env: { OLD_USD: '5' }, inrKey: 'NEW_INR', usdKey: 'OLD_USD', defaultInr: 400, warn: (m) => warnings.push(m) };
    assert.equal(money.inrSetting(args), 480);
    assert.equal(money.inrSetting(args), 480);
    assert.equal(warnings.length, 1, 'one-time warning per variable');
    assert.match(warnings[0], /OLD_USD is deprecated/);
    assert.match(warnings[0], /NEW_INR=480/);
});

test('inrSetting falls back to the default when neither is set or the value is unusable', () => {
    const base = { inrKey: 'X_INR', usdKey: 'X_USD', defaultInr: 250, warn: () => {} };
    assert.equal(money.inrSetting({ ...base, env: {} }), 250);
    assert.equal(money.inrSetting({ ...base, env: { X_INR: 'abc' } }), 250);
    assert.equal(money.inrSetting({ ...base, env: { X_USD: '-1' } }), 250);
});

test('inrOption reads --max-inr, converts the old --max-usd with one warning, and is NaN when neither is given', () => {
    money._resetDeprecationWarnings();
    const warnings = [];
    const opts = { inrFlag: 'max-inr', usdFlag: 'max-usd', warn: (m) => warnings.push(m), env: {} };
    assert.equal(money.inrOption({ 'max-inr': '40' }, opts), 40);
    assert.equal(money.inrOption({ 'max-usd': '1.5' }, opts), 144);
    assert.equal(money.inrOption({ 'max-usd': '1.5' }, opts), 144);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /--max-usd is deprecated.*--max-inr 144/);
    assert.ok(Number.isNaN(money.inrOption({}, opts)));
    assert.equal(money.inrOption({ 'max-inr': '40', 'max-usd': '9' }, opts), 40, 'the rupee flag wins');
});

test('rowInr keeps a stored rupee figure and converts a USD-only row at the row rate', () => {
    const cols = { inr: 'estimatedCostInr', usd: 'estimatedCostUsd' };
    assert.equal(money.rowInr({ estimatedCostInr: 3 }, cols), 3);
    assert.equal(money.rowInr({ estimatedCostUsd: 1, usdInrRate: 80 }, cols, {}), 80);
    assert.equal(money.rowInr({ estimatedCostUsd: 1 }, cols, {}), money.DEFAULT_USD_INR_RATE);
    assert.equal(money.rowInr({}, cols), 0);
    assert.equal(money.rowInr(null, cols), 0);
});

const CLIENT_MONEY = require('node:path').join(__dirname, '../../client/src/utils/money.js');
test('the client formatter and the server formatter agree on every sample', { skip: !require('node:fs').existsSync(CLIENT_MONEY) && 'client/ not present' }, () => {
    const client = require(CLIENT_MONEY);
    for (const v of [0, 0.14, 0.0034, 0.00002, 1.7295, 250, 1234567.891, -5, 99999.995, null, NaN, undefined]) {
        assert.equal(client.formatInr(v), money.formatInr(v), String(v));
    }
});
