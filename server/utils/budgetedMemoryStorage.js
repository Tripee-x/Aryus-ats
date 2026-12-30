'use strict';

/**
 * multer memory storage with a byte budget for the whole request.
 *
 * The bulk route's per-file multer cap is the batch cap, so an
 * oversized resume reaches the per-file check and fails as one item instead
 * of aborting the batch. That removes the per-file cap as a memory bound, and
 * rejectOversizedBatch only sees a declared Content-Length: a chunked request
 * carries none. This storage counts every byte it keeps across all the files
 * of one request and stops at the budget, so the most one upload can hold in
 * memory stays the batch cap however it is sent.
 *
 * Over budget, the file errors with code LIMIT_BATCH_SIZE; multer aborts the
 * request with it (and drains the rest), and explainUploadLimits answers 413.
 */
const LIMIT_BATCH_SIZE = 'LIMIT_BATCH_SIZE';

function createBudgetedMemoryStorage(maxTotalBytes) {
    const used = new WeakMap(); // req -> bytes kept so far

    return {
        _handleFile(req, file, cb) {
            const chunks = [];
            let size = 0;
            let settled = false;
            const finish = (err, info) => {
                if (settled) return;
                settled = true;
                cb(err, info);
            };

            file.stream.on('data', (chunk) => {
                // Past the budget, keep reading (so the request can finish) but keep nothing.
                if (settled) return;
                const total = (used.get(req) || 0) + chunk.length;
                used.set(req, total);
                if (total > maxTotalBytes) {
                    chunks.length = 0;
                    const err = new Error(`Upload is over the ${maxTotalBytes} byte limit for one batch.`);
                    err.code = LIMIT_BATCH_SIZE;
                    finish(err);
                    return;
                }
                chunks.push(chunk);
                size += chunk.length;
            });
            file.stream.on('error', (err) => finish(err));
            file.stream.on('end', () => finish(null, { buffer: Buffer.concat(chunks, size), size }));
        },

        _removeFile(req, file, cb) {
            delete file.buffer;
            cb(null);
        },
    };
}

module.exports = { createBudgetedMemoryStorage, LIMIT_BATCH_SIZE };
