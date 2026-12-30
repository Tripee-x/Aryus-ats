/**
 * Holds a status request open while the work it asks about is still running.
 *
 * On a host that suspends the process between requests, the scoring worker
 * (services/jobs/scoringQueue.js) only advances while some request is in flight.
 * With LONG_POLL_JOB_STATUS=true the endpoints the pages already poll wait here for
 * progress, so an open page keeps its own job moving.
 *
 * The pages must not notice. A request is held only when the same viewer was just
 * given exactly this state, so a first load, a reload after an action and any
 * change all answer at once. BulkUploadPage polls every 2 s without waiting for
 * the last answer, so one request waits per page and the rest pass straight through.
 *
 * Waiting must not cost other requests their database connection. A waiting request
 * holds none between two checks, few wait at a time in the whole process (one is
 * enough to keep it awake), and none waits on while a check fails or is slow, which is
 * how a busy or lost database looks from here.
 */
'use strict';

const MAX_HOLD_MS = 8 * 1000;
const CHECK_EVERY_MS = 1000;
const MAX_HELD = 1;
const MAX_HELD_IN_ALL = 4;
const SLOW_CHECK_MS = 1000;
// Longer than the slowest page's poll interval (5 s); after this the viewer has
// left the page and come back, and gets an answer at once.
const SERVED_TTL_MS = 8 * 1000;

function createLongPoll({
    env = process.env, maxHoldMs = MAX_HOLD_MS, now = Date.now,
    sleep = (ms) => new Promise((r) => { setTimeout(r, ms); }),
} = {}) {
    const served = new Map(); // viewer + key -> { fingerprint, at }
    const held = new Map(); // viewer + key -> requests waiting
    let heldInAll = 0;

    function remember(id, fingerprint) {
        const at = now();
        served.set(id, { fingerprint, at });
        if (served.size > 500) for (const [k, v] of served) if (at - v.at > SERVED_TTL_MS) served.delete(k);
    }

    /**
     * @param {object}   call
     * @param {string}   call.key     what is polled, e.g. `bulk:<id>`
     * @param {string}   call.viewer  whose page it is
     * @param {object}   call.res     its 'close' ends the wait
     * @param {Function} call.read    async () => ({ pending, fingerprint })
     * @param {number}  [call.holdMs] a shorter limit for a page people reload by hand
     */
    async function wait({ key, viewer, res, read, holdMs = maxHoldMs }) {
        if (env.LONG_POLL_JOB_STATUS !== 'true') return;
        const id = `${viewer}|${key}`;
        let state;
        // The route's own query is next and reports a database that is down.
        try { state = await read(); } catch { return; }
        const last = served.get(id);
        const unchanged = last && now() - last.at <= SERVED_TTL_MS && last.fingerprint === state.fingerprint;
        const waiting = held.get(id) || 0;
        if (state.pending && unchanged && waiting < MAX_HELD && heldInAll < MAX_HELD_IN_ALL) {
            held.set(id, waiting + 1);
            heldInAll += 1;
            let closed = false;
            res.on?.('close', () => { closed = true; });
            try {
                const deadline = now() + Math.min(holdMs, maxHoldMs);
                while (!closed && now() < deadline) {
                    await sleep(CHECK_EVERY_MS);
                    if (closed) break;
                    const askedAt = now();
                    try { state = await read(); } catch { break; }
                    if (now() - askedAt > SLOW_CHECK_MS) break;
                    if (!state.pending || state.fingerprint !== last.fingerprint) break;
                }
            } finally {
                heldInAll -= 1;
                const left = held.get(id) - 1;
                if (left > 0) held.set(id, left); else held.delete(id);
            }
        }
        remember(id, state.fingerprint);
    }

    return { wait };
}

module.exports = { createLongPoll, longPoll: createLongPoll() };
