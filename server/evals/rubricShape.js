#!/usr/bin/env node
/**
 * Zero-cost count over every stored scaled (non-v1) rubric of a database: how many JD lines are paid twice and how heavy the heaviest
 * rule is, before and after the compile post-step (services/screening/rubricPostprocess.js). Read-only (replayStored.select), no
 * model, counts only: no job text, candidate or rule text is printed.
 *
 *   node evals/rubricShape.js --db <url> [--env <file>] [--json <path>]
 */
'use strict';

const fs = require('fs');
const { select, loadEncryptionKey, makeDecryptor } = require('./replayStored');
const { applyRubricPostprocess, sharedJdLinePairs, largestShare } = require('../services/screening/rubricPostprocess');
const { isScoredRule } = require('../services/screening/ruleScope');

const clone = (v) => JSON.parse(JSON.stringify(v));

/** { scored, pairs, largest, over20 } for one rubric config + description. */
const shapeOf = (config, jdText) => {
    const rules = (config.rubric_dsl && config.rubric_dsl.rules) || [];
    const largest = largestShare(rules);
    return {
        scored: rules.filter(isScoredRule).length,
        pairs: sharedJdLinePairs(rules, jdText).filter(({ a, b }) => a.type === 'p0' || b.type === 'p0').length,
        largest: largest ? largest.weight : 0,
        labelled: rules.filter((r) => r.jd_line_shared).length,
        over20: rules.filter((r) => isScoredRule(r) && Number(r.weight) > 20).length,
    };
};

function main() {
    const args = process.argv.slice(2);
    const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
    const db = flag('--db');
    if (!db) throw new Error('usage: node evals/rubricShape.js --db <url> [--env <file>] [--json <path>]');
    const decrypt = makeDecryptor(loadEncryptionKey(flag('--env')));
    const rows = select(db, `select r.id, r.status, r."rubricDsl", j.description from "RubricVersion" r join "Job" j on j.id = r."jobId"`);
    const out = [];
    for (const row of rows) {
        const dsl = decrypt(row.rubricDsl);
        const config = typeof dsl === 'string' ? JSON.parse(dsl) : dsl;
        if (!config || !config.scoring_config || !config.rubric_dsl) continue; // v1: no scoring_config
        const jdText = String(decrypt(row.description) || '');
        const before = shapeOf(config, jdText);
        const after = clone(config);
        applyRubricPostprocess(after, { jdText });
        out.push({ status: row.status, scaled: Number(config.scoring_config.scale_version) >= 3, before, after: shapeOf(after, jdText) });
    }
    const hasP0 = out.filter((r) => r.before.scored > 0);
    const sum = (f) => hasP0.reduce((a, r) => a + f(r), 0);
    const report = {
        rubrics: hasP0.length,
        withSharedPairBefore: hasP0.filter((r) => r.before.pairs > 0).length,
        withSharedPairAfter: hasP0.filter((r) => r.after.pairs > 0).length,
        sharedPairsBefore: sum((r) => r.before.pairs),
        sharedPairsAfter: sum((r) => r.after.pairs), // the overlap itself stays: the step lowers the payer's weight, it does not remove a rule
        payersLoweredAndLabelled: sum((r) => r.after.labelled),
        largestShareMeanBefore: Math.round((sum((r) => r.before.largest) / (hasP0.length || 1)) * 10) / 10,
        largestShareMeanAfter: Math.round((sum((r) => r.after.largest) / (hasP0.length || 1)) * 10) / 10,
        largestShareMaxBefore: Math.max(0, ...hasP0.map((r) => r.before.largest)),
        largestShareMaxAfter: Math.max(0, ...hasP0.map((r) => r.after.largest)),
        rubricsOver20Before: hasP0.filter((r) => r.before.over20 > 0).length,
        rubricsOver20After: hasP0.filter((r) => r.after.over20 > 0).length,
        // A rubric of five scored rules or fewer cannot hold 100 under the cap, and the post-step leaves it alone.
        rubricsTooSmallForCap: hasP0.filter((r) => r.before.scored <= 5).length,
    };
    console.log(JSON.stringify(report));
    if (flag('--json')) fs.writeFileSync(flag('--json'), JSON.stringify({ report, rubrics: out }, null, 2));
}

if (require.main === module) main();
module.exports = { shapeOf };
