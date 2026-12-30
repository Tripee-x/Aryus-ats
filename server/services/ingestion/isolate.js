'use strict';
/**
 * Reads an uploaded document in a worker thread, so a hostile file costs one
 * worker and not the server.
 *
 * A few KB of zip or PDF can unpack to gigabytes or to tens of thousands of pages,
 * and the parsers are synchronous: on the main thread that stops every request, or
 * ends the process. Here the parse has a time limit, a heap limit and, because
 * typed arrays live outside the heap limit, a watch on the memory of the process.
 */
const { Worker } = require('worker_threads');
const path = require('path');

const TIMEOUT_MS = 30 * 1000;
const HEAP_MB = 384;
// Growth of the whole process while one document is read.
const MAX_GROWTH_BYTES = 600 * 1024 * 1024;
const WATCH_MS = 100;
const CONCURRENCY = 2;
const MAX_WAIT_MS = 120 * 1000;

const documentError = (message, code, status) => Object.assign(new Error(message), { code, status });
const TOO_COMPLEX = 'This file is too large or too complex to read. Please upload a simpler version of it.';

/** At most `max` at a time; whoever waits longer than maxWaitMs is told to try again. */
function createLimiter(max, { maxWaitMs = MAX_WAIT_MS } = {}) {
    let active = 0;
    const waiting = [];
    const next = () => {
        if (active >= max || !waiting.length) return;
        active += 1;
        waiting.shift()();
    };
    return async (fn) => {
        await new Promise((resolve, reject) => {
            const start = () => { clearTimeout(timer); resolve(); };
            const timer = setTimeout(() => {
                waiting.splice(waiting.indexOf(start), 1);
                reject(documentError('Too many files are being read at the moment. Please try again in a minute.', 'BUSY', 503));
            }, maxWaitMs);
            waiting.push(start);
            next();
        });
        try { return await fn(); } finally { active -= 1; next(); }
    };
}

function runInWorker(modulePath, exportName, args, { timeoutMs = TIMEOUT_MS, heapMb = HEAP_MB, maxGrowthBytes = MAX_GROWTH_BYTES } = {}) {
    return new Promise((resolve, reject) => {
        const before = process.memoryUsage.rss();
        const worker = new Worker(path.join(__dirname, 'isolateWorker.js'), {
            workerData: { modulePath, exportName, args },
            resourceLimits: { maxOldGenerationSizeMb: heapMb },
        });
        let settled = false;
        const finish = (settle, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer); clearInterval(watch);
            worker.terminate().catch(() => {});
            settle(value);
        };
        const tooComplex = () => finish(reject, documentError(TOO_COMPLEX, 'DOCUMENT_TOO_COMPLEX', 422));
        const timer = setTimeout(tooComplex, timeoutMs);
        const watch = setInterval(() => { if (process.memoryUsage.rss() - before > maxGrowthBytes) tooComplex(); }, WATCH_MS);
        worker.on('message', ({ value, error }) => (error
            ? finish(reject, documentError(error.message, error.code, error.status))
            : finish(resolve, value)));
        worker.on('error', (err) => (err && err.code === 'ERR_WORKER_OUT_OF_MEMORY' ? tooComplex() : finish(reject, err)));
        worker.on('exit', tooComplex);
    });
}

const limit = createLimiter(CONCURRENCY);
const runIsolated = (modulePath, exportName, args, options) => limit(() => runInWorker(modulePath, exportName, args, options));

module.exports = { runIsolated, createLimiter, documentError, TOO_COMPLEX };
