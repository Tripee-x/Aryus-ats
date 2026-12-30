#!/usr/bin/env node
/**
 * Retention sweep: purge the resume content of candidates whose every
 * application went quiet more than RETENTION_DAYS ago (default 365). Accounts
 * survive; content and files go. Each purge is logged in ErasureLog.
 *
 *   npm run retention:sweep            # purge
 *   npm run retention:sweep -- --dry   # list who would be purged, change nothing
 *
 * Cron (see DEPLOYMENT.md):  0 3 * * *  cd server && npm run retention:sweep
 */
'use strict';
require('dotenv').config({ quiet: true });
const { getServices } = require('../services/screeningBridge');
const { RETENTION_DAYS } = require('../services/compliance/retention');

const dry = process.argv.includes('--dry');

(async () => {
  const { db, retention } = getServices();
  if (dry) {
    const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000);
    const stale = await db.application.groupBy({
      by: ['candidateId'], _max: { updatedAt: true }, having: { updatedAt: { _max: { lt: cutoff } } },
    });
    const done = new Set((await db.erasureLog.findMany({ select: { candidateId: true } })).map((r) => r.candidateId));
    const due = stale.filter((r) => !done.has(r.candidateId));
    console.log(`RETENTION_DAYS=${RETENTION_DAYS} cutoff=${cutoff.toISOString()} due=${due.length} (dry run, nothing changed)`);
    for (const r of due) console.log(`  ${r.candidateId}  last activity ${r._max.updatedAt.toISOString()}`);
  } else {
    const out = await retention.purgeExpired();
    console.log(`RETENTION_DAYS=${RETENTION_DAYS} cutoff=${out.cutoff.toISOString()} purged=${out.purged}`);
    for (const id of out.candidateIds) console.log(`  ${id}`);
  }
  await db.$disconnect();
})().catch((err) => { console.error(err); process.exit(1); });
