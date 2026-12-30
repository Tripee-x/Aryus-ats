#!/usr/bin/env node
/**
 * Recompute estimatedCostUsd (and the rupee figures and cache saving) of existing
 * AiUsageLog rows from config/modelPrices.json, at the peak or off-peak rate for the
 * moment each row was written.
 *
 *   node scripts/repriceAiUsage.js [--dry-run]           (default: prints, writes nothing)
 *   node scripts/repriceAiUsage.js --apply [--confirm-host <host>]
 *
 * Why: rows not costed from the dated price table carry stale rates, so the usage page
 * under-reports what those calls cost. Each row
 * keeps its token split (fresh input, cached input, output), which is all a price
 * needs. A row whose model has no token price (Whisper bills per hour of audio, an
 * unknown model has no rate) is left as it is: zeroing it would be a new wrong
 * number, not a correction. Rupees use the rate stored on the row. Totals are printed in rupees;
 * estimatedCostUsd is only the audit column being corrected.
 *
 * It prints the target database (host and name, never credentials) and totals
 * before and after. --apply against a host that is not this machine also needs
 * --confirm-host naming it.
 */
'use strict';

const { costFor, priceFor } = require('../services/ai/pricing');
const { toInr, rowInr, formatInr, usdInrRate } = require('../utils/money');

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const SAME = 1e-12;
const PAGE = 1000;

function repriceRow(row) {
    const at = new Date(row.createdAt);
    const price = priceFor(row.provider, row.model, at);
    if (price.unpriced) return null;
    const cost = costFor(row.provider, row.model, {
        prompt_tokens: row.promptTokens || 0,
        prompt_cache_hit_tokens: row.cachedTokens || 0,
        completion_tokens: row.completionTokens || 0,
    }, at);
    const rate = row.usdInrRate > 0 ? row.usdInrRate : usdInrRate();
    return {
        estimatedCostUsd: cost.usd,
        estimatedCostInr: toInr(cost.usd, 'USD', { rate }),
        usdInrRate: rate,
        cacheSavingsUsd: cost.cacheSavingsUsd,
        cacheSavingsInr: toInr(cost.cacheSavingsUsd, 'USD', { rate }),
        unpriced: false,
    };
}

const moved = (row, next) => Math.abs((row.estimatedCostUsd || 0) - next.estimatedCostUsd) > SAME
    || Math.abs((row.cacheSavingsUsd || 0) - next.cacheSavingsUsd) > SAME
    || Math.abs((row.estimatedCostInr || 0) - next.estimatedCostInr) > 1e-6
    || row.cacheSavingsInr === null || row.cacheSavingsInr === undefined
    || Math.abs(row.cacheSavingsInr - next.cacheSavingsInr) > 1e-6
    || row.usdInrRate !== next.usdInrRate
    || row.unpriced !== next.unpriced;

function repriceRows(rows, acc = { rows: 0, skipped: 0, beforeInr: 0, afterInr: 0, updates: [], byModel: {} }) {
    for (const row of rows) {
        acc.rows += 1;
        const before = rowInr(row, { inr: 'estimatedCostInr', usd: 'estimatedCostUsd' });
        acc.beforeInr += before;
        const next = repriceRow(row);
        const key = `${row.provider}:${row.model}`;
        const m = acc.byModel[key] || (acc.byModel[key] = { rows: 0, beforeInr: 0, afterInr: 0 });
        m.rows += 1;
        m.beforeInr += before;
        if (!next) {
            acc.skipped += 1;
            acc.afterInr += before;
            m.afterInr += before;
            continue;
        }
        acc.afterInr += next.estimatedCostInr;
        m.afterInr += next.estimatedCostInr;
        if (moved(row, next)) acc.updates.push({ id: row.id, data: next });
    }
    return acc;
}

function parseArgs(argv) {
    const out = { apply: false };
    let dry = false;
    for (let i = 0; i < argv.length; i += 1) {
        const a = argv[i];
        if (a === '--apply') out.apply = true;
        else if (a === '--dry-run') dry = true;
        else if (a === '--confirm-host') { out.confirmHost = argv[i + 1]; i += 1; }
        else throw new Error(`unknown argument ${a}`);
    }
    if (out.apply && dry) throw new Error('pass one of --dry-run or --apply, not both');
    return out;
}

function applyRefusal({ host, args }) {
    if (!args.apply || LOCAL_HOSTS.has(host) || args.confirmHost === host) return null;
    return `refusing --apply on ${host}, which is not this machine; re-run with --confirm-host ${host} if that is really intended`;
}

function targetOf(url) {
    try {
        const u = new URL(url);
        return { host: u.hostname, database: u.pathname.replace(/^\//, '') };
    } catch {
        return { host: 'unknown', database: 'unknown' };
    }
}

module.exports = { repriceRow, repriceRows, parseArgs, applyRefusal, targetOf };

if (require.main === module) {
    require('dotenv').config({ quiet: true });
    const args = parseArgs(process.argv.slice(2));
    const target = targetOf(process.env.DATABASE_URL || '');
    const refusal = applyRefusal({ host: target.host, args });
    if (refusal) { console.error(refusal); process.exit(2); }
    const { PrismaClient } = require('@prisma/client');
    const prisma = new PrismaClient();
    (async () => {
        console.log(`${args.apply ? 'APPLY' : 'dry run'} on ${target.host}/${target.database}`);
        const acc = { rows: 0, skipped: 0, beforeInr: 0, afterInr: 0, updates: [], byModel: {} };
        let cursor;
        for (;;) {
            const page = await prisma.aiUsageLog.findMany({
                take: PAGE, ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}), orderBy: { id: 'asc' },
                select: {
                    id: true, createdAt: true, provider: true, model: true, promptTokens: true, cachedTokens: true,
                    completionTokens: true, estimatedCostUsd: true, estimatedCostInr: true, usdInrRate: true,
                    cacheSavingsUsd: true, cacheSavingsInr: true, unpriced: true,
                },
            });
            if (!page.length) break;
            repriceRows(page, acc);
            cursor = page[page.length - 1].id;
        }
        for (const [model, m] of Object.entries(acc.byModel)) {
            console.log(`  ${model.padEnd(34)} ${String(m.rows).padStart(6)} rows  ${formatInr(m.beforeInr)} -> ${formatInr(m.afterInr)}`);
        }
        console.log(`total: ${acc.rows} rows, ${acc.skipped} left as they are (no token price), ${acc.updates.length} would change`);
        console.log(`estimated cost before ${formatInr(acc.beforeInr)}  after ${formatInr(acc.afterInr)}`);
        if (args.apply) {
            for (let i = 0; i < acc.updates.length; i += 500) {
                await prisma.$transaction(acc.updates.slice(i, i + 500)
                    .map((u) => prisma.aiUsageLog.update({ where: { id: u.id }, data: u.data })));
            }
            console.log(`updated ${acc.updates.length} rows`);
        } else {
            console.log('dry run: nothing written (pass --apply to write)');
        }
        await prisma.$disconnect();
    })().catch((err) => { console.error(err); process.exit(1); });
}
