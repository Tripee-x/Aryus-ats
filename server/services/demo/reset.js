/**
 * demo:init and the daily reset.
 *
 * The reset deletes everything, so three things must all hold before it touches a
 * row: DEMO_MODE=true, the caller proved it is the cron (routes/demoRoutes.js), and
 * this DATABASE carries the marker row only demo:init writes. demo:init in turn
 * refuses any database that already holds something. A production database has no
 * marker and cannot get one, so a wrong DATABASE_URL is refused, not emptied.
 *
 * The file storage has its own address, so it has its own marker: a small object that
 * demo:init writes into an EMPTY storage. Without it the reset still replaces the
 * rows, but deletes no file except the ones it uploaded itself.
 */
'use strict';

const { DEMO_MARKER, isDemoMode } = require('./config');
const { WIPED, PARTLY_WIPED, modelName, wipe, writeDemo, demoHashes, uploadResumes } = require('./seed');

const LOCK_KEY = 748202;
const TX = { maxWait: 20 * 1000, timeout: 120 * 1000 };
const MAX_ATTEMPTS = 3;
const STORAGE_PREFIXES = ['resumes', 'documents'];
const STORAGE_MARKER_PREFIX = 'demo-marker';
// What `npm run db:deploy`, or a server already running on the new database, writes by itself.
const REFERENCE_DATA = ['role', 'rolePermission', 'city', 'companyMaster', 'aIConfig', 'legalSetting'];
// A file this much older than the reset cannot belong to an upload still being saved.
const FILE_MARGIN_MS = 2 * 60 * 1000;

const refuse = (code, status, message) => Object.assign(new Error(message), { code, status });
const isLockConflict = (err) => ['P2034', 'P2003'].includes(err && err.code) || /40P01|40001|deadlock detected/i.test((err && err.message) || '');
const defaults = () => ({
    prisma: require('../../utils/prismaClient'),
    storage: require('../screeningBridge').getServices().storage,
    snapshots: require('../../demo/snapshots'),
    env: process.env,
    now: () => new Date(),
});

const allScored = (snapshots) => Object.values(snapshots).every((s) => s.rubric);

const findMarker = (db) => db.jobOption.findUnique({ where: { type_normalizedLabel: { type: DEMO_MARKER.type, normalizedLabel: DEMO_MARKER.normalizedLabel } } });

function assertDemoMode(env) {
    if (!isDemoMode(env)) throw refuse('NOT_DEMO_MODE', 403, 'Refused: DEMO_MODE is not "true".');
}

async function assertEmpty(db) {
    const found = [];
    // One at a time: the pool of this process may be a single connection.
    for (const table of WIPED.filter((t) => !REFERENCE_DATA.includes(t))) {
        const count = await db[table].count();
        if (count) found.push(`${count} in ${modelName(table)}`);
    }
    if (found.length) throw refuse('DATABASE_NOT_EMPTY', 409, `Refused: this database already holds data (${found.join(', ')}). demo:init only accepts an empty one.`);
}

const isMarkedStorage = async (storage) => (await storage.list(STORAGE_MARKER_PREFIX)).length > 0;

/** Marks an empty storage; returns the new marker's key, or null when it already is a demo storage. */
async function markStorage(storage) {
    if (await isMarkedStorage(storage)) return null;
    for (const prefix of STORAGE_PREFIXES) {
        const { length } = await storage.list(prefix);
        if (length) throw refuse('STORAGE_NOT_EMPTY', 409, `Refused: the file storage already holds ${length} files under ${prefix}/, and the daily reset would delete them. demo:init only accepts an empty one.`);
    }
    return (await storage.put(Buffer.from('The daily demo reset deletes the files of this storage.'), { fileName: 'demo.txt', prefix: STORAGE_MARKER_PREFIX })).key;
}

async function assertMarked(db) {
    if (!await findMarker(db)) throw refuse('NOT_A_DEMO_DATABASE', 403, 'Refused: this database was not created by demo:init, so it will not be reset.');
}

/** Uploads the new files, swaps every row in one transaction, and cleans up if that fails. */
async function replaceDemo(deps, check, { mark = false } = {}) {
    const { prisma, storage, snapshots, env, now } = deps;
    const startedAt = now();
    const [hashes, files] = await Promise.all([demoHashes(), uploadResumes(storage).catch(async (err) => {
        await storage.removeMany(err.uploadedKeys || []).catch(() => {});
        throw err;
    })]);

    const swap = () => prisma.$transaction(async (tx) => {
        const [{ locked }] = await tx.$queryRaw`SELECT pg_try_advisory_xact_lock(${LOCK_KEY}::bigint) AS locked`;
        if (!locked) throw refuse('RESET_IN_PROGRESS', 409, 'Another reset is already running.');
        await check(tx);
        if (mark) await tx.jobOption.create({ data: { ...DEMO_MARKER } });
        // Writers wait for the few seconds this takes; readers do not. Without it a row
        // saved between two deletes would make the next one fail.
        await tx.$executeRawUnsafe(`LOCK TABLE ${[...WIPED, ...PARTLY_WIPED].map((d) => `"${modelName(d)}"`).join(', ')} IN SHARE ROW EXCLUSIVE MODE`);
        await wipe(tx, startedAt);
        return writeDemo(tx, { now: startedAt, snapshots, hashes, resumeUrls: files.urls, encryptionKey: env.ENCRYPTION_KEY });
    }, TX);

    try {
        for (let attempt = 1; ; attempt += 1) {
            try {
                return { rows: await swap(), startedAt, keys: files.keys };
            } catch (err) {
                if (attempt >= MAX_ATTEMPTS || !isLockConflict(err)) throw err;
                console.warn(`[demo] reset attempt ${attempt} hit a lock conflict, trying again:`, err.code || err.message);
            }
        }
    } catch (err) {
        await storage.removeMany(files.keys).catch((e) => console.error('[demo] could not remove the unused files of a failed reset:', e.message));
        throw err;
    }
}

/** Best effort: the demo is already good when this runs, and tomorrow's reset tries again. */
async function removeOldFiles(storage, { startedAt, keys }) {
    if (!await isMarkedStorage(storage).catch(() => false)) {
        console.warn('[demo] this file storage was not marked by demo:init, so no old file was deleted.');
        return 0;
    }
    const keep = new Set(keys);
    const before = startedAt.getTime() - FILE_MARGIN_MS;
    let removed = 0;
    for (const prefix of STORAGE_PREFIXES) {
        try {
            const old = (await storage.list(prefix)).filter((f) => !keep.has(f.key) && f.createdAt.getTime() < before).map((f) => f.key);
            if (old.length) removed += await storage.removeMany(old);
        } catch (err) {
            removed += err.removed || 0;
            console.error(`[demo] could not clear old files under ${prefix}/:`, err.message);
        }
    }
    return removed;
}

async function resetDemo(overrides = {}) {
    const deps = { ...defaults(), ...overrides };
    const t0 = Date.now();
    assertDemoMode(deps.env);
    // Checked before the uploads too, so a refusal has no side effect at all.
    await assertMarked(deps.prisma);
    const done = await replaceDemo(deps, assertMarked);
    const filesRemoved = await removeOldFiles(deps.storage, done);
    const result = { ok: true, rows: done.rows, screeningResults: allScored(deps.snapshots), filesRemoved, ms: Date.now() - t0 };
    console.log('[demo] reset finished:', JSON.stringify(result));
    return result;
}

async function initDemo(overrides = {}) {
    const deps = { ...defaults(), ...overrides };
    const t0 = Date.now();
    assertDemoMode(deps.env);
    await assertEmpty(deps.prisma);
    const markerKey = await markStorage(deps.storage);
    const done = await replaceDemo(deps, assertEmpty, { mark: true }).catch(async (err) => {
        if (markerKey) await deps.storage.removeMany([markerKey]).catch(() => {});
        throw err;
    });
    return { ok: true, rows: done.rows, screeningResults: allScored(deps.snapshots), ms: Date.now() - t0 };
}

module.exports = { resetDemo, initDemo, findMarker, removeOldFiles, STORAGE_PREFIXES };
