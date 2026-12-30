'use strict';
/**
 * The one place money is converted, formatted or read from configuration. Every amount a person
 * sees or configures is in rupees.
 *
 * Providers publish their prices in USD (config/modelPrices.json, USD per 1M tokens) and DeepSeek reports an
 * account balance in USD or CNY. Those are conversion inputs. Nothing else in the codebase may multiply by a
 * rate: services/ai/pricing.js, the usage logger, the balance monitor and the eval tools all call toInr(), and
 * utils/moneyGuard.test.js fails the build if a second multiplication site or a "$" display string appears.
 *
 * The rates are configured, not market data: 96 INR per USD and 13.3 INR per CNY (about 7.2 CNY per USD). Set
 * USD_INR_RATE / CNY_INR_RATE to change them. The rate used is stored
 * beside each cost row (usdInrRate), so changing it never restates what old calls cost.
 */

const DEFAULT_USD_INR_RATE = 96;
const DEFAULT_CNY_INR_RATE = 13.3;

const positive = (raw) => {
    const n = Number(raw);
    return raw !== undefined && raw !== null && raw !== '' && Number.isFinite(n) && n > 0 ? n : null;
};

const usdInrRate = (env = process.env) => positive(env.USD_INR_RATE) ?? DEFAULT_USD_INR_RATE;
const cnyInrRate = (env = process.env) => positive(env.CNY_INR_RATE) ?? DEFAULT_CNY_INR_RATE;

function rateFor(currency, env = process.env) {
    const code = String(currency || 'USD').toUpperCase();
    if (code === 'INR') return 1;
    if (code === 'USD') return usdInrRate(env);
    if (code === 'CNY') return cnyInrRate(env);
    throw new Error(`no INR rate for ${code}: add it to utils/money.js before pricing anything in it`);
}

/**
 * An amount in `currency` (default USD, the currency providers publish in) as rupees, to six decimals so a
 * fraction of a paisa survives (a cached lens call costs about a thirtieth of a rupee). `rate` overrides the env
 * rate: an old row's stored usdInrRate, so a backfill reproduces the rate that applied then.
 */
function toInr(amount, currency = 'USD', { env = process.env, rate } = {}) {
    const n = Number(amount);
    if (!Number.isFinite(n)) return 0;
    const r = positive(rate) ?? rateFor(currency, env);
    return Number((n * r).toFixed(6));
}

/** "₹1,23,456.78", en-IN grouping. Below one paisa the precision is kept so a tiny call is not shown as free. */
function formatInr(inr) {
    const n = Number(inr);
    if (!Number.isFinite(n) || n === 0) return '₹0.00';
    const sign = n < 0 ? '-' : '';
    const abs = Math.abs(n);
    if (abs < 0.0001) return `${sign}<₹0.0001`;
    const digits = abs < 0.01 ? { minimumFractionDigits: 2, maximumFractionDigits: 4 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 };
    return `${sign}₹${abs.toLocaleString('en-IN', digits)}`;
}

/**
 * The rupee figure of one stored cost row, read from `inrKey`. An older row may carry only the USD audit
 * column, converted at the rate stored on the row (`usdInrRate`) so history is not restated, else the current rate.
 */
function rowInr(row, { inr, usd }, env = process.env) {
    const stored = Number(row?.[inr]);
    if (Number.isFinite(stored) && stored > 0) return stored;
    const dollars = Number(row?.[usd]);
    if (!Number.isFinite(dollars) || dollars <= 0) return 0;
    return toInr(dollars, 'USD', { rate: row?.usdInrRate, env });
}

const warned = new Set();
const _resetDeprecationWarnings = () => warned.clear();

/**
 * A configured money amount, in rupees. Reads `inrKey`; if only the old `usdKey` is set it is still honoured,
 * converted, with a one-time deprecation warning naming the rupee value to put in `inrKey`.
 */
function inrSetting({ env = process.env, inrKey, usdKey, defaultInr, warn = console.warn }) {
    const inr = positive(env[inrKey]);
    if (inr !== null) return inr;
    const usd = usdKey ? positive(env[usdKey]) : null;
    if (usd !== null) {
        const converted = toInr(usd, 'USD', { env });
        if (!warned.has(usdKey)) {
            warned.add(usdKey);
            warn(`[money] ${usdKey} is deprecated: all money is in rupees now. Read as ${converted} INR; set ${inrKey}=${converted} instead.`);
        }
        return converted;
    }
    return defaultInr;
}

/**
 * A money amount given as a command-line flag, in rupees. `--max-inr 40` is read as is; the old `--max-usd 0.5` is
 * still honoured, converted, with a one-time deprecation warning. NaN when neither flag is given.
 */
function inrOption(args, { inrFlag, usdFlag, warn = console.warn, env = process.env }) {
    const inr = Number(args[inrFlag]);
    if (args[inrFlag] !== undefined && Number.isFinite(inr)) return inr;
    const usd = Number(args[usdFlag]);
    if (args[usdFlag] !== undefined && Number.isFinite(usd)) {
        const converted = toInr(usd, 'USD', { env });
        if (!warned.has(`--${usdFlag}`)) {
            warned.add(`--${usdFlag}`);
            warn(`[money] --${usdFlag} is deprecated: all money is in rupees now. Read as ${converted} INR; use --${inrFlag} ${converted}.`);
        }
        return converted;
    }
    return NaN;
}

module.exports = {
    DEFAULT_USD_INR_RATE, DEFAULT_CNY_INR_RATE, usdInrRate, cnyInrRate, rateFor, toInr, formatInr, inrSetting, inrOption, rowInr,
    _resetDeprecationWarnings,
};
