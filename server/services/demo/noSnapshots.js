/**
 * The demo takes no camera pictures (services/demo/guard.js). One stored before that was so
 * stays in its row until the next reset, which clears it; until then no answer carries it.
 */
'use strict';

const FIELD = 'proctoringSnapshots';

/** For JSON.stringify and JSON.parse. Earlier interview attempts are kept as JSON text, so that is searched too. */
function withoutSnapshots(key, value) {
    if (key === FIELD) return [];
    if (typeof value !== 'string' || !value.includes(FIELD)) return value;
    try { return JSON.stringify(JSON.parse(value, withoutSnapshots)); } catch { return value; }
}

module.exports = { withoutSnapshots };
