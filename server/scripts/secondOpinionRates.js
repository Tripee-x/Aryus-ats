#!/usr/bin/env node
/**
 * How often each SCREENING_SECOND_OPINION_MODE would escalate, read from the
 * scores already stored. Read-only, no model calls, counts only.
 *
 *   node scripts/secondOpinionRates.js
 *
 * Every stored second opinion records why it ran (secondOpinionJson.reason).
 * screeningPipeline.js writes the near-threshold reason ("computed P0 score N
 * sits within M points of the T threshold") whenever the computed P0 is near the
 * threshold, whatever else also triggered, so:
 *   always          = every stored escalation
 *   near_threshold  = the escalations with that reason (the default mode)
 *   off             = none
 * A score with no second opinion was not borderline on any trigger, so no mode
 * would have escalated it.
 */
'use strict';

const NEAR_THRESHOLD_REASON = /^computed P0 score /;

const rateOf = (escalated, scored) => ({ escalated, rate: scored ? escalated / scored : 0 });

function secondOpinionRates(rows) {
  const list = Array.isArray(rows) ? rows : [];
  let always = 0;
  let near = 0;
  let ran = 0;
  let ranWithRuleChanges = 0;
  for (const row of list) {
    const so = row && row.secondOpinionJson;
    if (!so || typeof so !== 'object' || !so.reason) continue;
    always += 1;
    if (NEAR_THRESHOLD_REASON.test(String(so.reason))) near += 1;
    if (so.ran === true) {
      ran += 1;
      if ((so.rules_disagreed || 0) + (so.rules_softened || 0) + (so.rules_outvoted || 0) + (so.rules_medianed || 0) > 0) ranWithRuleChanges += 1;
    }
  }
  return {
    scored: list.length,
    modes: { always: rateOf(always, list.length), near_threshold: rateOf(near, list.length), off: rateOf(0, list.length) },
    ran,
    ranWithRuleChanges,
  };
}

module.exports = { secondOpinionRates };

if (require.main === module) {
  require('dotenv').config({ quiet: true });
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient();
  (async () => {
    // secondOpinionJson carries rule ids, verdicts and counts, never candidate text.
    const rows = await prisma.candidateScore.findMany({ select: { secondOpinionJson: true } });
    const out = secondOpinionRates(rows);
    const pct = (r) => `${(r * 100).toFixed(1)}%`;
    console.log(`scored candidates: ${out.scored}`);
    for (const [mode, { escalated, rate }] of Object.entries(out.modes)) {
      console.log(`  ${mode.padEnd(15)} escalated ${String(escalated).padStart(5)}  (${pct(rate)})`);
    }
    console.log(`second opinions that ran: ${out.ran}; of those, reconciliation changed a rule on ${out.ranWithRuleChanges}`);
    await prisma.$disconnect();
  })().catch((err) => { console.error(err); process.exit(1); });
}
