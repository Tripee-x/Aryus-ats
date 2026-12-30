/**
 * What one visitor, and all of them together, can add to the public demo between two
 * daily resets. The general rate limit is sized for clicking through screens; these
 * are the requests that fill the database, the file storage or the AI allowance.
 *
 * Counts per address live in memory, so they are per running instance and start
 * again with it. The two shared ceilings (candidates, stored files) are read from
 * the database and the storage themselves.
 */
'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const { ipKeyGenerator } = require('express-rate-limit');
const { isDemoMode, DemoError, sendDemoError } = require('./config');

const HOUR = 60 * 60 * 1000;
const MB = 1024 * 1024;
const MAX_KEYS = 20000;
const MAX_CANDIDATES = 5000;
const CAPACITY_TTL_MS = 60 * 1000;
const STORAGE_PREFIXES = ['resumes', 'documents'];

const positive = (value, fallback) => { const n = Number(value); return Number.isFinite(n) && n > 0 ? n : fallback; };
const addressOf = (req) => (req.ip ? ipKeyGenerator(req.ip) : 'unknown');

/** take(key, amount) is false once the key has used its limit for the window. */
function createCounter({ limit, windowMs, now = Date.now }) {
    const seen = new Map();
    return {
        take(key, amount = 1) {
            const at = now();
            let entry = seen.get(key);
            if (!entry || entry.until <= at) {
                if (seen.size >= MAX_KEYS) for (const [k, e] of seen) if (e.until <= at || seen.size >= MAX_KEYS) seen.delete(k);
                entry = { used: 0, until: at + windowMs };
                seen.set(key, entry);
            }
            if (entry.used + amount > limit) return false;
            entry.used += amount;
            return true;
        },
        giveBack(key) {
            const entry = seen.get(key);
            if (entry && entry.used > 0) entry.used -= 1;
        },
    };
}

const isUpload = (req) => /^multipart\//i.test(req.headers['content-type'] || '');
// Routes that create a candidate.
const ADDS_PEOPLE = /^\/(?:auth\/register|auth\/google|volume-hiring\/commit-import|ats\/manual-upload|ats\/bulk-upload\/[^/]+\/commit)\/*$/i;
const FULL = 'The demo has reached its limit for new data. It starts fresh every night, so please try again tomorrow.';

function createVisitorLimits({ env = process.env, getPrisma, getStorage, now = Date.now } = {}) {
    const counted = [
        { counter: createCounter({ limit: 30, windowMs: HOUR / 4, now }), applies: (req, path) => /^\/auth\/register\/*$/i.test(path), message: 'Too many new accounts from your network. Please try again in 15 minutes.' },
        { counter: createCounter({ limit: 10, windowMs: HOUR, now }), applies: (req, path) => /^\/volume-hiring\/commit-import\/*$/i.test(path), message: 'Too many imports from your network. Please try again in an hour.' },
        { counter: createCounter({ limit: 120, windowMs: HOUR, now }), applies: isUpload, message: 'Too many uploads from your network. Please try again in an hour.' },
    ];
    const bytes = createCounter({ limit: 200 * MB, windowMs: HOUR, now });

    let people = { count: 0, readAt: -Infinity };
    async function peopleAreFull() {
        if (now() - people.readAt >= CAPACITY_TTL_MS) people = { count: await getPrisma().candidate.count(), readAt: now() };
        return people.count >= MAX_CANDIDATES;
    }

    // Read once a minute; between two readings the declared sizes are added on top.
    let stored = { bytes: 0, readAt: -Infinity };
    async function storageIsFull(incoming) {
        if (now() - stored.readAt >= CAPACITY_TTL_MS) {
            const lists = await Promise.all(STORAGE_PREFIXES.map((prefix) => getStorage().list(prefix)));
            stored = { bytes: lists.flat().reduce((sum, file) => sum + (file.bytes || 0), 0), readAt: now() };
        }
        if (stored.bytes + incoming > positive(env.DEMO_STORAGE_MAX_MB, 500) * MB) return true;
        stored.bytes += incoming;
        return false;
    }

    return async function visitorLimits(req, res, next) {
        if (!isDemoMode(env) || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
        try {
            const address = addressOf(req);
            // A body sent without a length counts as 5 MB.
            const size = positive(req.headers['content-length'], req.headers['transfer-encoding'] ? 5 * MB : 0);
            const exceeded = counted.find((rule) => rule.applies(req, req.path) && !rule.counter.take(address));
            if (exceeded) return res.status(429).json({ error: exceeded.message });
            if (!bytes.take(address, size)) return res.status(429).json({ error: 'Too much data from your network. Please try again in an hour.' });
            if ((ADDS_PEOPLE.test(req.path) && await peopleAreFull()) || (isUpload(req) && await storageIsFull(size))) {
                return sendDemoError(res, new DemoError('DEMO_READONLY', FULL));
            }
            return next();
        } catch (err) {
            // Not knowing how full the demo is must not close it; the counts above still hold.
            console.error('[demo] could not read how full the demo is:', err.message);
            return next();
        }
    };
}

/**
 * One visitor's share of the day's AI allowance, so that the next one finds some left.
 * A request that uses AI counts as one, and so does every resume it queues for scoring:
 * a single bulk upload can hold a hundred. `run` remembers whose request it is for the
 * queue (services/jobs/index.js), which has no request to look at, and for the gate
 * (aiGate.js), which reports when a call is really made: a request that failed before
 * that gives its share back, and one on a route that only sometimes needs AI (reading a
 * resume) counts from its first call.
 */
function createAiShare({ env = process.env, now = Date.now } = {}) {
    const counter = createCounter({ limit: positive(env.DEMO_AI_CALLS_PER_VISITOR, 60), windowMs: 24 * HOUR, now });
    const current = new AsyncLocalStorage();
    const takeFor = (address) => {
        if (!counter.take(address)) throw new DemoError('DEMO_AI_BUDGET_REACHED', 'You have used your share of the demo\'s AI allowance for today. Please try again tomorrow.');
    };
    return {
        take: (req) => takeFor(addressOf(req)),
        giveBack: (req) => counter.giveBack(addressOf(req)),
        run: (req, next, { counted = false } = {}) => current.run({ address: addressOf(req), counted, reachedModel: false }, next),
        // Whether the running request made a model call, and the gate's note that it did.
        visit: () => current.getStore(),
        noteModelCall: () => { const visit = current.getStore(); if (visit) visit.reachedModel = true; },
        // For a request no rule has counted yet. Throws when no share is left; the function
        // returned takes the count back, for a call that is refused after all.
        claimForModelCall: () => {
            const visit = current.getStore();
            if (!visit || visit.counted) return () => {};
            takeFor(visit.address);
            visit.counted = true;
            return () => { counter.giveBack(visit.address); visit.counted = false; };
        },
        // Work no visitor asked for (a finished call, the reset) has no share to take from.
        takeForCurrent: () => { const visit = current.getStore(); if (visit) { takeFor(visit.address); visit.counted = true; } },
    };
}

const aiShare = createAiShare();

module.exports = { addressOf, createVisitorLimits, createAiShare, aiShare, createCounter, MAX_CANDIDATES };
