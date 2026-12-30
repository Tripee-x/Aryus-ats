import { MAX_UPLOAD_BYTES } from '../../utils/uploadLimits';

// One upload action for up to 1,000 files, sent as several
// requests: the first creates the batch, every later one names it via
// `batchId` and appends to it (server/services/ats/bulkUpload.js's
// createParseBatch). A request is closed at CHUNK_SIZE files or at
// CHUNK_BYTES, whichever comes first. The bytes are the tighter limit: the API
// itself takes 100 files and 150 MB (uploadBulk in server/routes/atsRoutes.js),
// but the host in front of it refuses any body over 4.5 MB.
export const MAX_FILES = 1000;
export const CHUNK_SIZE = 50;
// The batch, job and mode fields travel in the same request as the files.
export const CHUNK_BYTES = MAX_UPLOAD_BYTES - 1024;

// Splits files into requests, in order. Every chunk holds at least one file, so
// a file over the limit gets a request of its own instead of being dropped or
// looped on (the page refuses those at selection, see BulkUploadPage).
export function planChunks(files, { chunkSize = CHUNK_SIZE, chunkBytes = CHUNK_BYTES } = {}) {
    const chunks = [];
    let bytes = 0;
    for (const file of files) {
        const last = chunks[chunks.length - 1];
        if (last && last.length < chunkSize && bytes + file.size <= chunkBytes) {
            last.push(file);
            bytes += file.size;
        } else {
            chunks.push([file]);
            bytes = file.size;
        }
    }
    return chunks;
}

// Sends `files` in planChunks requests through `post(body)` (which resolves to
// the parse endpoint's `data`). With `batchId` every chunk appends to that
// batch; without one, the first chunk creates the batch and the rest append.
//
// Never throws. A failure part-way returns the batch the earlier chunks landed
// in, their items, and the files that were NOT sent: the caller keeps that batch and can send `remaining` to it,
// instead of re-uploading everything into a second batch and orphaning the
// first one.
export async function uploadInChunks({ files, batchId = null, jobId, screeningMode, post, onProgress = () => {}, chunkSize = CHUNK_SIZE, chunkBytes = CHUNK_BYTES }) {
    let runningBatchId = batchId;
    const items = [];
    let start = 0;
    for (const chunk of planChunks(files, { chunkSize, chunkBytes })) {
        const body = new FormData();
        if (runningBatchId) {
            body.append('batchId', runningBatchId);
        } else {
            body.append('jobId', jobId);
            body.append('screeningMode', screeningMode);
        }
        chunk.forEach((file) => body.append('resumes', file));
        try {
            const data = await post(body);
            if (!runningBatchId) runningBatchId = data.batchId;
            items.push(...data.items);
            onProgress({ batchId: runningBatchId, filesSent: start + chunk.length, items: [...items] });
            start += chunk.length;
        } catch (error) {
            return { batchId: runningBatchId, items, remaining: files.slice(start), error };
        }
    }
    return { batchId: runningBatchId, items, remaining: [], error: null };
}
