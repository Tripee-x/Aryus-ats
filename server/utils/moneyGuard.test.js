'use strict';
// Every amount a person sees or configures is in rupees, and utils/money.js is the one place a
// rate is applied. This is a source-level guard: it fails the build when a "$" price, a USD label, a dollar icon,
// a *_USD setting or a second rate multiplication appears in what a person reads. Comments are
// ignored; an allowlist entry needs a reason and is the only way past a rule.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const SERVER = path.join(ROOT, 'server');
const CLIENT_SRC = path.join(ROOT, 'client', 'src');

const SKIP_DIR = new Set(['node_modules', 'dist', 'uploads', 'fixtures', '__fixtures__', 'out', 'migrations', 'prisma', 'sql', 'golden']);
function walk(dir, exts, out = []) {
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (SKIP_DIR.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full, exts, out);
        else if (exts.some((e) => entry.name.endsWith(e)) && !/\.test\.(js|jsx)$/.test(entry.name)) out.push(full);
    }
    return out;
}

// Strip comments so a sentence mentioning "$3" is not a finding. String contents survive, so a URL like
// "https://x" is protected from the // rule by requiring the comment marker to follow whitespace or a code char.
function stripComments(src) {
    return src
        .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
        .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')
        .replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
}

const serverFiles = () => [
    ...walk(path.join(SERVER, 'services'), ['.js']), ...walk(path.join(SERVER, 'controllers'), ['.js']),
    ...walk(path.join(SERVER, 'utils'), ['.js']), ...walk(path.join(SERVER, 'evals'), ['.js']),
    ...walk(path.join(SERVER, 'scripts'), ['.js']), ...walk(path.join(SERVER, 'routes'), ['.js']),
    ...walk(path.join(SERVER, 'db'), ['.js']), ...walk(path.join(SERVER, 'middleware'), ['.js']), path.join(SERVER, 'index.js'),
];
const clientFiles = () => walk(CLIENT_SRC, ['.js', '.jsx', '.css']);
const rel = (f) => path.relative(ROOT, f).split(path.sep).join('/');

function scan(files, regex, allow = {}) {
    const hits = [];
    for (const file of files) {
        const name = rel(file);
        if (allow[name] === true) continue;
        const lines = stripComments(fs.readFileSync(file, 'utf8')).split('\n');
        lines.forEach((line, i) => {
            if (!regex.test(line)) return;
            if (typeof allow[name] === 'function' && allow[name](line)) return;
            hits.push(`${name}:${i + 1}: ${line.trim().slice(0, 140)}`);
        });
    }
    return hits;
}
const expectNone = (hits, why) => assert.deepEqual(hits, [], `${why}\n${hits.join('\n')}`);

// The rules, as data, so a self-test can prove each one catches what it is for and leaves SQL alone.
const DOLLAR_LITERAL = /\b(is|at|under|below|above|of|to|cost|costs|price|only|pay|pays|per|has|have|minimum|max|maximum|balance)\s+\$\d|\$\d+\.\d+|\$\d+\s+(credit|balance|minimum|floor|cap|budget)|\$0\b/i;
const RULE_RATE = /INR_PER_USD|USD_INR_RATE|CNY_INR_RATE|usdInrRate\s*\*|\*\s*usdInrRate|\*\s*rate\b|\*\s*(83|84|96)\b|\b(83|84|96)\s*\*/;
const RULE_CLIENT = new RegExp(`\\$\\$\\{|${DOLLAR_LITERAL.source}|\\bUSD\\b|dollar|DollarSign|\\bfmtINR\\b`, 'i');
const RULE_SERVER_DOLLAR = new RegExp(`\\$\\$\\{[^}]*(usd|cost|price|balance|amount|inr|spend|saved|savings|worst|estimate|toFixed)|${DOLLAR_LITERAL.source}`, 'i');
const RULE_SERVER_USD = /(?<!')\bUSD\b(?!')|\b[A-Z][A-Z_]*_USD\b|\bdollars?\b|--max-usd|\bmaxUsd\b/;

test('each rule catches what it is for, and leaves SQL placeholders and regex replacements alone', () => {
    const caught = (re, line) => assert.ok(re.test(line), `should flag: ${line}`);
    const ignored = (re, line) => assert.ok(!re.test(line), `should not flag: ${line}`);
    caught(RULE_RATE, 'const inr = usd * 83;');
    caught(RULE_RATE, 'const x = cost * usdInrRate;');
    caught(RULE_RATE, 'const INR_PER_USD = 83;');
    caught(RULE_CLIENT, 'return `$${usd.toFixed(4)}`;');
    caught(RULE_CLIENT, '<DollarSign size={16} />');
    caught(RULE_CLIENT, '<span>Est. Cost (USD)</span>');
    caught(RULE_CLIENT, 'const fmtINR = (usd) => usd * 1;');
    ignored(RULE_CLIENT, "key.replace(/([A-Z])/g, ' $1')");
    caught(RULE_SERVER_DOLLAR, 'console.log(`spent $${cost.toFixed(4)}`)');
    caught(RULE_SERVER_DOLLAR, "'key has $0 credit balance'");
    caught(RULE_SERVER_DOLLAR, "'refusing: the balance is below the $3 minimum'");
    ignored(RULE_SERVER_DOLLAR, 'WHERE id = $1 AND name = $2');
    ignored(RULE_SERVER_DOLLAR, "s.replace(/x/, '$1 ranked low')");
    caught(RULE_SERVER_USD, 'const LIVE_MIN_BALANCE_USD = 3;');
    caught(RULE_SERVER_USD, "io.err('Est. Cost (USD)')");
    caught(RULE_SERVER_USD, 'usage: --max-usd <x>');
    ignored(RULE_SERVER_USD, "toInr(x, 'USD', { rate })");
    ignored(RULE_SERVER_USD, 'const estimatedCostUsd = cost.usd;');
});

// ── 1. one rate, one module ──────────────────────────────────────────────────
test('only utils/money.js reads a rate or multiplies by one', () => {
    const files = [...serverFiles(), ...clientFiles()].filter((f) => rel(f) !== 'server/utils/money.js');
    expectNone(scan(files, RULE_RATE), 'a second conversion site: call toInr() from utils/money.js');
});

// ── 2. no "$" money in what a person reads ───────────────────────────────────
// A dollar AMOUNT in text: "$${x}" built from a template, "$3", "$0.30", "under $5", "$0 balance". SQL placeholders
// ($1, $2) and regex replacements ('$1') are not prices, so a bare "$<digit>" is only a finding beside money wording.
test('the client formats no money with a dollar sign, USD label or dollar icon', () => {
    const allow = {
        // A work order's bill-rate currency is a business field the operator chooses per customer, not a system cost.
        'client/src/pages/admin/WorkOrderFormPage.jsx': (l) => /CURRENCIES/.test(l),
    };
    expectNone(scan(clientFiles(), RULE_CLIENT, allow), 'client money must go through utils/money.js formatInr and be rupees');
});

test('the server prints no "$" price or dollar amount', () => {
    expectNone(scan(serverFiles(), RULE_SERVER_DOLLAR), 'a person-facing amount must be formatInr(...) rupees');
});

// ── 3. no USD label or *_USD setting in person-facing code ───────────────────
test('the server shows and configures no USD amount, except the audit columns and provider price tables', () => {
    const allow = {
        // The conversion module and the provider price inputs (USD is the published unit).
        'server/utils/money.js': true, 'server/services/ai/pricing.js': true,
        // Legacy names read for backward compatibility, and the provider's own currency code echoed beside rupees.
        'server/services/ai/balanceMonitor.js': (l) => /AI_BALANCE_ALERT_USD/.test(l),
        'server/evals/consistency.js': (l) => /max-usd/.test(l),
        // The demo's operator-set daily cap, compared with the estimatedCostUsd audit column; no visitor sees it.
        'server/services/demo/aiGate.js': (l) => /_USD\b/.test(l),
        // A one-off command run by hand: its spending stop, printed to that terminal.
        'server/scripts/buildDemoSnapshot.js': (l) => /MAX_USD|\busd\b/.test(l),
        // A JD's salary field, not a cost: "LPA if Indian, USD/year if international".
        'server/services/jdParserService.js': (l) => /salaryMin/.test(l),
    };
    // A currency CODE handed to toInr ('USD') is a conversion input, not a shown amount; a USD label, a *_USD setting,
    // "dollars" or the old --max-usd flag are what this rule catches.
    expectNone(scan(serverFiles(), RULE_SERVER_USD, allow), 'money the server shows or reads from config is INR');
});

// ── 4. documents ─────────────────────────────────────────────────────────────
test('the docs and the env example quote no dollar amount as a configured value', () => {
    const files = [path.join(ROOT, 'docs', 'ATS_SCORING_STRATEGY.md'), path.join(SERVER, '.env.example'), path.join(SERVER, 'evals', 'README.md')];
    const hits = [];
    for (const f of files) {
        fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
            if (/\$\d/.test(line) && !/deprecated|old |was |still read|legacy/i.test(line)) hits.push(`${rel(f)}:${i + 1}: ${line.trim().slice(0, 120)}`);
        });
    }
    expectNone(hits, 'documented amounts are rupees');
});
