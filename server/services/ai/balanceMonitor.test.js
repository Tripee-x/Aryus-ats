'use strict';
// Pinned: this file checks conversion arithmetic written at 83 and 11.5, not the
// default rate, which utils/money.test.js owns.
process.env.USD_INR_RATE = '83';
process.env.CNY_INR_RATE = '11.5';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBalanceMonitor, parseDeepSeekBalance } = require('./balanceMonitor');
const money = require('../../utils/money');

// The balance, the alert line and every callback argument are rupees. A fetcher hands back
// { inr, original } (see parseDeepSeekBalance), so the provider's own currency is kept beside the rupee figure.
const bal = (inr, original = [{ currency: 'USD', amount: inr / 83 }]) => ({ inr, original });

test('alerts once when balance drops below threshold and resumes when it recovers', async () => {
    let inr = 800; const events = [];
    const m = createBalanceMonitor({ thresholdInr: 400, fetchBalance: async () => bal(inr), onLow: async (b) => events.push(['low', b]), onRecovered: async (b) => events.push(['ok', b]) });
    await m.check(); inr = 250; await m.check(); await m.check(); inr = 1600; await m.check();
    assert.deepEqual(events, [['low', 250], ['ok', 1600]]);
});

// GET /ai-usage/balance returns lastBalance(), so it carries the configured threshold (AI_BALANCE_ALERT_INR) and the
// low flag. The client's banner uses those instead of its own copy of the number, which could disagree with the alert.
test('lastBalance carries the configured threshold, the low flag and the original amount', async () => {
    let inr = 1000;
    const m = createBalanceMonitor({ thresholdInr: 800, fetchBalance: async () => bal(inr, [{ currency: 'CNY', amount: 86.96 }]), onLow: async () => {}, onRecovered: async () => {} });
    assert.equal(m.lastBalance(), null, 'nothing polled yet');
    await m.check();
    assert.equal(m.lastBalance().inr, 1000);
    assert.equal(m.lastBalance().thresholdInr, 800);
    assert.equal(m.lastBalance().low, false);
    assert.deepEqual(m.lastBalance().original, [{ currency: 'CNY', amount: 86.96 }]);
    assert.equal('usd' in m.lastBalance(), false);
    inr = 600;
    await m.check();
    assert.equal(m.lastBalance().low, true, 'Rs 600 is under the configured 800, though above the old default');
});

test('the threshold comes from AI_BALANCE_ALERT_INR when not passed in, and defaults to Rs 400', async () => {
    const prev = process.env.AI_BALANCE_ALERT_INR;
    const prevUsd = process.env.AI_BALANCE_ALERT_USD;
    delete process.env.AI_BALANCE_ALERT_USD;
    try {
        delete process.env.AI_BALANCE_ALERT_INR;
        const d = createBalanceMonitor({ fetchBalance: async () => bal(390), onLow: async () => {}, onRecovered: async () => {} });
        await d.check();
        assert.equal(d.lastBalance().thresholdInr, 400);
        assert.equal(d.lastBalance().low, true);
        process.env.AI_BALANCE_ALERT_INR = '700';
        const m = createBalanceMonitor({ fetchBalance: async () => bal(500), onLow: async () => {}, onRecovered: async () => {} });
        await m.check();
        assert.equal(m.lastBalance().thresholdInr, 700);
        assert.equal(m.lastBalance().low, true);
    } finally {
        if (prev === undefined) delete process.env.AI_BALANCE_ALERT_INR; else process.env.AI_BALANCE_ALERT_INR = prev;
        if (prevUsd !== undefined) process.env.AI_BALANCE_ALERT_USD = prevUsd;
    }
});

test('the old AI_BALANCE_ALERT_USD is still honoured, converted to rupees, with a one-time warning', async () => {
    const prev = process.env.AI_BALANCE_ALERT_INR;
    const prevUsd = process.env.AI_BALANCE_ALERT_USD;
    const realWarn = console.warn;
    const warnings = [];
    console.warn = (m) => warnings.push(m);
    money._resetDeprecationWarnings();
    delete process.env.AI_BALANCE_ALERT_INR;
    process.env.AI_BALANCE_ALERT_USD = '8';
    try {
        const m = createBalanceMonitor({ fetchBalance: async () => bal(600), onLow: async () => {}, onRecovered: async () => {} });
        createBalanceMonitor({ fetchBalance: async () => bal(600), onLow: async () => {}, onRecovered: async () => {} });
        await m.check();
        assert.equal(m.lastBalance().thresholdInr, 8 * money.usdInrRate());
        assert.equal(m.lastBalance().low, true);
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /AI_BALANCE_ALERT_USD is deprecated/);
    } finally {
        console.warn = realWarn;
        if (prev === undefined) delete process.env.AI_BALANCE_ALERT_INR; else process.env.AI_BALANCE_ALERT_INR = prev;
        if (prevUsd === undefined) delete process.env.AI_BALANCE_ALERT_USD; else process.env.AI_BALANCE_ALERT_USD = prevUsd;
    }
});

// onRecovered only fires on a low -> ok change seen inside one process, and `low` starts false, so a process that
// boots with a funded balance would never resume the jobs a previous process parked at paused_billing. onFunded runs
// on every check that reads a balance at or above the threshold, the first check after boot included.
test('a fresh monitor that reads a funded balance resumes jobs a previous process paused', async () => {
    const rows = [{ id: 'j1', status: 'paused_billing' }, { id: 'j2', status: 'paused_billing' }, { id: 'j3', status: 'done' }];
    let resumes = 0;
    const resumePaused = async () => {
        resumes += 1;
        for (const r of rows) if (r.status === 'paused_billing') r.status = 'queued';
    };
    const m = createBalanceMonitor({ thresholdInr: 400, fetchBalance: async () => bal(800), onLow: async () => {}, onRecovered: async () => {}, onFunded: resumePaused });
    await m.check();
    await m.check();
    assert.deepEqual(rows.map((r) => r.status), ['queued', 'queued', 'done']);
    assert.equal(resumes, 2, 'resume runs on every funded check; updateMany is idempotent');
});

test('onFunded does not run while the balance is below the threshold', async () => {
    let inr = 200; let funded = 0;
    const m = createBalanceMonitor({ thresholdInr: 400, fetchBalance: async () => bal(inr), onLow: async () => {}, onRecovered: async () => {}, onFunded: async () => { funded += 1; } });
    await m.check(); await m.check();
    assert.equal(funded, 0);
    inr = 400;
    await m.check();
    assert.equal(funded, 1, 'at the threshold counts as funded');
});

// DeepSeek documents GET /user/balance -> { is_available, balance_infos: [{ currency, total_balance }] }, in USD or CNY.
// Both currencies must be read: a CNY account taken as zero would raise a false low alert.
test('parseDeepSeekBalance converts a USD balance to rupees and keeps the original', () => {
    const r = parseDeepSeekBalance({ is_available: true, balance_infos: [{ currency: 'USD', total_balance: '12.50' }] }, {});
    assert.equal(r.inr, 12.5 * 96);
    assert.deepEqual(r.original, [{ currency: 'USD', amount: 12.5 }]);
});

test('parseDeepSeekBalance converts a CNY balance to rupees at CNY_INR_RATE', () => {
    const r = parseDeepSeekBalance({ balance_infos: [{ currency: 'CNY', total_balance: '100.00' }] }, { CNY_INR_RATE: '12' });
    assert.equal(r.inr, 1200);
    assert.deepEqual(r.original, [{ currency: 'CNY', amount: 100 }]);
});

test('parseDeepSeekBalance adds up an account that reports both currencies', () => {
    const r = parseDeepSeekBalance({ balance_infos: [{ currency: 'CNY', total_balance: '10' }, { currency: 'USD', total_balance: '1' }] }, { CNY_INR_RATE: '12' });
    assert.equal(r.inr, 120 + 96);
    assert.equal(r.original.length, 2);
});

test('parseDeepSeekBalance: an empty list is a zero balance, an unknown currency is an error, not a false zero', () => {
    assert.deepEqual(parseDeepSeekBalance({ balance_infos: [] }, {}), { inr: 0, original: [] });
    assert.throws(() => parseDeepSeekBalance({ balance_infos: [{ currency: 'EUR', total_balance: '5' }] }, {}), /no INR rate for EUR/);
});
