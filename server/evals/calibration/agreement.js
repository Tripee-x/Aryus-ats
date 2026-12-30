#!/usr/bin/env node
/**
 * Agreement between the ATS and human reviewers, and between the reviewers, per rule.
 *
 *   node evals/calibration/agreement.js --sheet filled.csv --ats ats.json [--json out.json]
 *
 * --sheet  the CSV from makeSheet.js with reviewer columns filled in (pass/partial/fail)
 * --ats    the ATS's stored verdicts, {"R01": {"<ruleId>": "PASS", ...}, ...} or
 *          [{resume_id, rule_id, verdict}, ...]. Export it from the scores already in
 *          the database (no model call) and key it by the same R01.. ids.
 *
 * Three numbers per rule and per pair of raters, over the items both rated:
 *   exact       share of items with the identical verdict
 *   withinOne   share within one step on the ladder fail < partial < pass (so pass vs
 *               partial counts, pass vs fail does not)
 *   kappa       Cohen's kappa, (po - pe) / (1 - pe): agreement beyond what the two
 *               raters' own verdict frequencies would give by chance. Unweighted, so
 *               partial vs pass counts as a full disagreement, same as pass vs fail.
 *               null when pe = 1 (both raters used one and the same single verdict on
 *               every item): kappa is undefined there, and exact/withinOne still say
 *               they agree.
 * Blank or unrecognised cells are skipped, never counted as a verdict.
 */

'use strict';

const fs = require('node:fs');
const { parseCsv } = require('./csv');

const LADDER = Object.freeze(['fail', 'partial', 'pass']);
const ATS_RATER = 'ats';

const SYNONYMS = {
    pass: 'pass', passes: 'pass', met: 'pass', yes: 'pass',
    partial: 'partial', partially: 'partial', 'partly met': 'partial', 'partially met': 'partial',
    fail: 'fail', fails: 'fail', 'not met': 'fail', no: 'fail',
};

/** The three-step verdict, or null for anything else (blank, unknown, not assessed). */
function normalizeVerdict(v) {
    if (v === null || v === undefined) return null;
    return SYNONYMS[String(v).trim().toLowerCase()] || null;
}

const stepOf = (v) => LADDER.indexOf(v);

/**
 * @param {Array<[string, string]>} pairs  [verdictA, verdictB] on the ladder, one per item
 */
function agreementStats(pairs) {
    const n = pairs.length;
    if (!n) return { n: 0, exact: null, withinOne: null, kappa: null };
    let same = 0; let near = 0;
    const a = {}; const b = {};
    for (const [x, y] of pairs) {
        if (x === y) same += 1;
        if (Math.abs(stepOf(x) - stepOf(y)) <= 1) near += 1;
        a[x] = (a[x] || 0) + 1;
        b[y] = (b[y] || 0) + 1;
    }
    const po = same / n;
    const pe = LADDER.reduce((s, c) => s + ((a[c] || 0) / n) * ((b[c] || 0) / n), 0);
    // Floating error can leave pe a hair under 1 when it is exactly 1.
    const kappa = Math.abs(1 - pe) < 1e-12 ? null : (po - pe) / (1 - pe);
    return { n, exact: po, withinOne: near / n, kappa };
}

/** Reads a filled sheet: { reviewers: [names], items: [{resume, rule, ratings: {name: verdict|null}}] }. */
function parseSheet(csvText) {
    const rows = parseCsv(csvText);
    if (!rows.length) return { reviewers: [], items: [] };
    const header = rows[0].map((h) => h.trim());
    const ri = header.indexOf('resume_id');
    const ui = header.indexOf('rule_id');
    if (ri < 0 || ui < 0) throw new Error('the sheet needs resume_id and rule_id columns');
    const reviewerCols = header.map((h, i) => [h, i]).filter(([h]) => /^reviewer_/.test(h));
    const items = rows.slice(1).map((r) => ({
        resume: r[ri], rule: r[ui],
        ratings: Object.fromEntries(reviewerCols.map(([name, i]) => [name, normalizeVerdict(r[i])])),
    }));
    return { reviewers: reviewerCols.map(([h]) => h), items };
}

/** ATS verdicts as a lookup `${resume}\u0000${rule}` -> verdict. */
function atsLookup(raw) {
    const map = new Map();
    const put = (resume, rule, v) => { const n = normalizeVerdict(v); if (n) map.set(`${resume}\u0000${rule}`, n); };
    if (Array.isArray(raw)) for (const r of raw) put(r.resume_id ?? r.resume, r.rule_id ?? r.ruleId ?? r.rule, r.verdict);
    else for (const [resume, rules] of Object.entries(raw || {})) for (const [rule, v] of Object.entries(rules)) put(resume, rule, v);
    return map;
}

/**
 * @returns {{raters: string[], rules: Object, overall: Object}} each a map of
 *   "a vs b" -> {n, exact, withinOne, kappa}
 */
function computeAgreement({ sheet, ats }) {
    const lookup = ats instanceof Map ? ats : atsLookup(ats);
    const raters = [ATS_RATER, ...sheet.reviewers];
    const pairNames = [];
    for (let i = 0; i < raters.length; i += 1) for (let j = i + 1; j < raters.length; j += 1) pairNames.push([raters[i], raters[j]]);

    const verdictOf = (item, rater) => (rater === ATS_RATER ? lookup.get(`${item.resume}\u0000${item.rule}`) || null : item.ratings[rater]);
    const statsFor = (items) => Object.fromEntries(pairNames.map(([a, b]) => {
        const pairs = items
            .map((it) => [verdictOf(it, a), verdictOf(it, b)])
            .filter(([x, y]) => x && y);
        return [`${a} vs ${b}`, agreementStats(pairs)];
    }));

    const byRule = {};
    for (const it of sheet.items) (byRule[it.rule] = byRule[it.rule] || []).push(it);
    return {
        raters,
        rules: Object.fromEntries(Object.entries(byRule).map(([rule, items]) => [rule, statsFor(items)])),
        // Pooled over every rule: a headline, not a substitute for the per-rule table.
        overall: statsFor(sheet.items),
    };
}

const fmt = (x) => (x === null || x === undefined ? '  -  ' : x.toFixed(2).padStart(5));

function formatAgreement(result) {
    const lines = [];
    const block = (title, stats) => {
        lines.push(title);
        for (const [pair, s] of Object.entries(stats)) {
            lines.push(`  ${pair.padEnd(22)} n=${String(s.n).padStart(3)}  exact ${fmt(s.exact)}  within-one ${fmt(s.withinOne)}  kappa ${fmt(s.kappa)}`);
        }
    };
    block('ALL RULES (pooled)', result.overall);
    for (const [rule, stats] of Object.entries(result.rules)) { lines.push(''); block(`rule ${rule}`, stats); }
    return lines.join('\n');
}

function main(argv, io = { log: console.log, err: console.error }) {
    const args = {};
    for (let i = 0; i < argv.length; i += 1) if (argv[i].startsWith('--')) { args[argv[i].slice(2)] = argv[i + 1]; i += 1; }
    if (!args.sheet || !args.ats) { io.err('usage: node evals/calibration/agreement.js --sheet filled.csv --ats ats.json [--json out.json]'); return 2; }
    const result = computeAgreement({
        sheet: parseSheet(fs.readFileSync(args.sheet, 'utf8')),
        ats: JSON.parse(fs.readFileSync(args.ats, 'utf8')),
    });
    io.log(formatAgreement(result));
    if (args.json) fs.writeFileSync(args.json, JSON.stringify(result, null, 2));
    return 0;
}

module.exports = { normalizeVerdict, agreementStats, parseSheet, atsLookup, computeAgreement, formatAgreement, main, LADDER };

if (require.main === module) process.exit(main(process.argv.slice(2)));
