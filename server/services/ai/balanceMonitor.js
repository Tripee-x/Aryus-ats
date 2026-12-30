'use strict';
// DeepSeek documents GET /user/balance -> { is_available, balance_infos: [{ currency, total_balance }] }.
// Without a warning, a balance that hits zero mid-run fails every scoring with a 402.
// Every amount here is rupees. DeepSeek reports USD or CNY, so the fetcher converts (utils/money.js,
// the only rate in the codebase) and keeps the provider's own figure beside it in `original`.
// onLow / onRecovered fire once per change of state seen by this process.
// onFunded fires on EVERY check that reads a balance at or above the threshold,
// the first check after boot included: `low` starts false, so a process that
// boots with a funded balance never sees a low -> ok change, and jobs a previous
// process parked at paused_billing would never be resumed.
const { toInr, inrSetting } = require('../../utils/money');
const { aiGate } = require('../demo/aiGate');

// ₹400 is about $5.
const DEFAULT_ALERT_INR = 400;
const alertThresholdInr = () => inrSetting({ inrKey: 'AI_BALANCE_ALERT_INR', usdKey: 'AI_BALANCE_ALERT_USD', defaultInr: DEFAULT_ALERT_INR });

function createBalanceMonitor({ fetchBalance, onLow, onRecovered, onFunded, thresholdInr = alertThresholdInr() }) {
    let low = false; let last = null;
    async function check() {
        const { inr, original = [] } = await fetchBalance();
        // thresholdInr and low ride along so GET /ai-usage/balance can tell the
        // client where the line is, instead of the client keeping its own copy.
        last = { inr, original, at: new Date(), thresholdInr, low: inr < thresholdInr };
        if (inr < thresholdInr && !low) { low = true; await onLow(inr, original); }
        else if (inr >= thresholdInr && low) { low = false; if (onRecovered) await onRecovered(inr, original); }
        if (inr >= thresholdInr && onFunded) await onFunded(inr, original);
        return { inr, original, low };
    }
    return { check, lastBalance: () => last, isLow: () => low };
}

// The body of GET /user/balance as rupees plus the original entries. An empty list is a zero balance; a currency
// with no rate throws rather than reading as zero, which would raise a false low-balance alert.
function parseDeepSeekBalance(body, env = process.env) {
    const original = (body?.balance_infos || []).map((b) => ({ currency: String(b.currency).toUpperCase(), amount: Number(b.total_balance) || 0 }));
    const inr = original.reduce((sum, b) => sum + toInr(b.amount, b.currency, { env }), 0);
    return { inr: Number(inr.toFixed(6)), original };
}

async function fetchDeepSeekBalance() {
    aiGate.assertEnabled('deepseek');
    const res = await fetch(`${process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com'}/user/balance`.replace('/v1/user', '/user'), {
        headers: { Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}` }, signal: AbortSignal.timeout(15000),
    });
    return parseDeepSeekBalance(await res.json());
}
module.exports = { createBalanceMonitor, fetchDeepSeekBalance, parseDeepSeekBalance, DEFAULT_ALERT_INR };
