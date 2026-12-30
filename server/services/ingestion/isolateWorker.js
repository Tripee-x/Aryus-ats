'use strict';
// The other half of isolate.js: runs one exported function and posts its outcome.
const { parentPort, workerData } = require('worker_threads');

const { modulePath, exportName, args } = workerData;
// A Buffer arrives as a plain Uint8Array.
const revive = (v) => (v instanceof Uint8Array && !Buffer.isBuffer(v) ? Buffer.from(v.buffer, v.byteOffset, v.byteLength) : v);

(async () => {
    try {
        const value = await require(modulePath)[exportName](...args.map(revive));
        parentPort.postMessage({ value });
    } catch (err) {
        parentPort.postMessage({ error: { message: String((err && err.message) || err), code: err && err.code, status: err && err.status } });
    }
})();
