#!/usr/bin/env node
/**
 * npm run demo:init
 *
 * Turns an empty, migrated database into the public demo: marker row, then seed.
 * Refuses unless DEMO_MODE=true and the database has no staff and no candidates.
 */
'use strict';
require('dotenv').config();
const { initDemo } = require('../services/demo/reset');

initDemo()
    .then((result) => {
        console.log(`Demo ready: ${result.rows} rows in ${result.ms} ms.`);
        if (!result.screeningResults) console.warn('A demo snapshot has no screening results, so its candidates show as not scored. Make them with: npm run demo:snapshot -- --job backend|node');
        process.exit(0);
    })
    .catch((err) => { console.error(err.code ? err.message : err); process.exit(1); });
