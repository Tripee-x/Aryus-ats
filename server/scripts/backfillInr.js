#!/usr/bin/env node
/**
 * Backfill the rupee columns of old usage rows.
 *
 *   node scripts/backfillInr.js [--dry-run]           (default: prints, writes nothing)
 *   node scripts/backfillInr.js --apply [--confirm-host <host>]
 *
 * AiUsageLog: cacheSavingsInr (nullable) = cacheSavingsUsd x the row's stored usdInrRate; a row whose
 * estimatedCostInr is 0 while its USD cost is not gets it the same way (and a missing rate is filled with the current
 * one). AILog (the interview features): estimatedCostInr = estimatedCostUsd x the current rate, because that table does
 * not store a rate. Idempotent: a row already converted plans nothing, so a second run changes nothing. Only the rupee
 * columns are ever written; the USD audit columns are read, never changed.
 *
 * It uses raw SQL on purpose: the dry run must work before `prisma migrate deploy` has added cacheSavingsInr and
 * before the Prisma client was regenerated, and it says so when the column is absent. --apply refuses until it exists.
 * SELECT only unless --apply; --apply against a host that is not this machine also needs --confirm-host naming it.
 */
'use strict';

const { toInr, formatInr, usdInrRate } = require('../utils/money');
const { applyRefusal, targetOf } = require('./repriceAiUsage');

const PAGE = 1000;
const positive = (n) => Number.isFinite(Number(n)) && Number(n) > 0;

/** What to write to one AiUsageLog row, or null when it is already converted. */
function planAiUsageLog(row, env = process.env, { hasCacheSavingsInr = true } = {}) {
    const plan = {};
    const rate = positive(row.usdInrRate) ? Number(row.usdInrRate) : usdInrRate(env);
    if (!positive(row.estimatedCostInr) && positive(row.estimatedCostUsd)) {
        plan.estimatedCostInr = toInr(row.estimatedCostUsd, 'USD', { rate });
        if (!positive(row.usdInrRate)) plan.usdInrRate = rate;
    }
    if (hasCacheSavingsInr && (row.cacheSavingsInr === null || row.cacheSavingsInr === undefined)) {
        plan.cacheSavingsInr = positive(row.cacheSavingsUsd) ? toInr(row.cacheSavingsUsd, 'USD', { rate }) : 0;
    }
    return Object.keys(plan).length ? plan : null;
}

function planAiLog(row, env = process.env) {
    if (positive(row.estimatedCostInr) || !positive(row.estimatedCostUsd)) return null;
    return { estimatedCostInr: toInr(row.estimatedCostUsd, 'USD', { env }) };
}

function summarise(updates) {
    return updates.reduce((acc, u) => {
        acc.rows += 1;
        acc.addedCostInr += u.data.estimatedCostInr || 0;
        acc.addedSavingsInr += u.data.cacheSavingsInr || 0;
        return acc;
    }, { rows: 0, addedCostInr: 0, addedSavingsInr: 0 });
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

// Column names come from this fixed list, never from data.
const AI_USAGE_COLUMNS = ['estimatedCostInr', 'usdInrRate', 'cacheSavingsInr'];
const AI_LOG_COLUMNS = ['estimatedCostInr'];
function columnDefinitions() {
    const set = (table, allowed) => (cols) => {
        const bad = cols.filter((c) => !allowed.includes(c));
        if (bad.length) throw new Error(`refusing to write ${bad.join(', ')}: only rupee columns are backfilled`);
        return `UPDATE "${table}" SET ${cols.map((c, i) => `"${c}" = $${i + 1}`).join(', ')} WHERE id = $${cols.length + 1}`;
    };
    return { updateAiUsageLog: set('AiUsageLog', AI_USAGE_COLUMNS), updateAiLog: set('AILog', AI_LOG_COLUMNS) };
}

module.exports = { planAiUsageLog, planAiLog, summarise, parseArgs, columnDefinitions };

if (require.main === module) {
    require('dotenv').config({ quiet: true });
    const args = parseArgs(process.argv.slice(2));
    const target = targetOf(process.env.DATABASE_URL || '');
    const refusal = applyRefusal({ host: target.host, args });
    if (refusal) { console.error(refusal); process.exit(2); }
    const { PrismaClient } = require('@prisma/client');
    const prisma = new PrismaClient();
    const sql = columnDefinitions();

    const scan = async (select, plan, extra) => {
        const updates = [];
        let cursor = '';
        for (;;) {
            const page = await prisma.$queryRawUnsafe(`${select} WHERE id > $1 ORDER BY id LIMIT ${PAGE}`, cursor);
            if (!page.length) break;
            for (const row of page) {
                const data = plan(row, extra);
                if (data) updates.push({ id: row.id, data });
            }
            cursor = page[page.length - 1].id;
        }
        return updates;
    };
    const write = async (updateSql, updates) => {
        for (let i = 0; i < updates.length; i += 500) {
            await prisma.$transaction(updates.slice(i, i + 500).map((u) => {
                const cols = Object.keys(u.data);
                return prisma.$executeRawUnsafe(updateSql(cols), ...cols.map((c) => u.data[c]), u.id);
            }));
        }
    };

    (async () => {
        console.log(`${args.apply ? 'APPLY' : 'dry run'} on ${target.host}/${target.database}`);
        const has = await prisma.$queryRawUnsafe(
            "SELECT 1 FROM information_schema.columns WHERE table_name = 'AiUsageLog' AND column_name = 'cacheSavingsInr'",
        );
        const hasCacheSavingsInr = has.length > 0;
        if (!hasCacheSavingsInr) console.log('AiUsageLog.cacheSavingsInr does not exist yet: run `npm run db:deploy` first; every row will need it.');
        const usageSelect = `SELECT id, "estimatedCostUsd", "estimatedCostInr", "usdInrRate", "cacheSavingsUsd"${hasCacheSavingsInr ? ', "cacheSavingsInr"' : ''} FROM "AiUsageLog"`;
        const usage = await scan(usageSelect, planAiUsageLog, { hasCacheSavingsInr });
        const legacy = await scan('SELECT id, "estimatedCostUsd", "estimatedCostInr" FROM "AILog"', planAiLog);
        const total = await prisma.$queryRawUnsafe('SELECT COUNT(*)::int AS n FROM "AiUsageLog"');
        const u = summarise(usage);
        const l = summarise(legacy);
        console.log(`AiUsageLog: ${total[0].n} rows, ${u.rows} would change; adds ${formatInr(u.addedCostInr)} of cost and ${formatInr(u.addedSavingsInr)} of cache saving`);
        console.log(`AILog: ${l.rows} rows would change; adds ${formatInr(l.addedCostInr)} of cost`);
        if (args.apply) {
            if (!hasCacheSavingsInr) { console.error('refusing --apply: the cacheSavingsInr column does not exist yet'); process.exit(2); }
            await write(sql.updateAiUsageLog, usage);
            await write(sql.updateAiLog, legacy);
            console.log(`updated ${usage.length} AiUsageLog rows and ${legacy.length} AILog rows`);
        } else {
            console.log('dry run: nothing written (pass --apply to write)');
        }
        await prisma.$disconnect();
    })().catch((err) => { console.error(err); process.exit(1); });
}
