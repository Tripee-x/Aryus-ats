import { describe, it, expect } from 'vitest';
import { CHUNK_BYTES, planChunks, uploadInChunks } from './bulkChunkUpload';

const fakeFiles = (n) => Array.from({ length: n }, (_, i) => new File(['%PDF-1.4'], `resume-${i}.pdf`, { type: 'application/pdf' }));

const MB = 1024 * 1024;
const sizedFile = (name, size) => Object.defineProperty(new File(['%PDF'], name), 'size', { value: size });

// A stand-in for POST /ats/bulk-upload/parse: records what each request
// carried and answers like the server (the first chunk creates the batch).
function fakeServer({ failOnRequest = null } = {}) {
    const requests = [];
    const post = async (body) => {
        const sent = { batchId: body.get('batchId'), jobId: body.get('jobId'), screeningMode: body.get('screeningMode'), files: body.getAll('resumes').map((f) => f.name) };
        requests.push(sent);
        if (requests.length === failOnRequest) throw Object.assign(new Error('Network Error'), { response: { data: { error: 'The server did not answer.' } } });
        return { batchId: sent.batchId || 'batch-1', items: sent.files.map((name) => ({ id: `item-${name}`, fileName: name, status: 'parsed' })) };
    };
    return { post, requests };
}

describe('uploadInChunks', () => {
    it('creates the batch with the first chunk and appends every later chunk to it', async () => {
        const server = fakeServer();
        const result = await uploadInChunks({ files: fakeFiles(120), jobId: 'job-1', screeningMode: 'deferred', post: server.post, chunkSize: 50 });
        expect(server.requests.map((r) => r.files.length)).toEqual([50, 50, 20]);
        expect(server.requests[0]).toMatchObject({ batchId: null, jobId: 'job-1', screeningMode: 'deferred' });
        expect(server.requests.slice(1).every((r) => r.batchId === 'batch-1' && r.jobId === null)).toBe(true);
        expect(result).toMatchObject({ batchId: 'batch-1', remaining: [], error: null });
        expect(result.items).toHaveLength(120);
    });

    // Without a batch id after a mid-run failure, "Extract" would re-send every
    // file into a new batch and orphan the first one. The result names the batch and the files still to send.
    it('on a mid-run failure returns the batch, what landed, and only the files not yet sent', async () => {
        const server = fakeServer({ failOnRequest: 2 });
        const files = fakeFiles(120);
        const result = await uploadInChunks({ files, jobId: 'job-1', screeningMode: 'deferred', post: server.post, chunkSize: 50 });
        expect(result.batchId).toBe('batch-1');
        expect(result.items).toHaveLength(50);
        expect(result.remaining).toEqual(files.slice(50));
        expect(result.error.response.data.error).toBe('The server did not answer.');
    });

    it('sending the remaining files to the same batch never creates a second batch', async () => {
        const first = fakeServer({ failOnRequest: 2 });
        const files = fakeFiles(120);
        const partial = await uploadInChunks({ files, jobId: 'job-1', screeningMode: 'deferred', post: first.post, chunkSize: 50 });

        const second = fakeServer();
        const rest = await uploadInChunks({ files: partial.remaining, batchId: partial.batchId, post: second.post, chunkSize: 50 });
        expect(second.requests.every((r) => r.batchId === 'batch-1' && r.jobId === null)).toBe(true);
        expect(second.requests.flatMap((r) => r.files)).toEqual(files.slice(50).map((f) => f.name));
        expect(partial.items.length + rest.items.length).toBe(120);
        expect(rest.remaining).toEqual([]);
    });

    it('a failure on the first chunk reports no batch, so nothing was created', async () => {
        const server = fakeServer({ failOnRequest: 1 });
        const files = fakeFiles(10);
        const result = await uploadInChunks({ files, jobId: 'job-1', screeningMode: 'deferred', post: server.post });
        expect(result.batchId).toBeNull();
        expect(result.remaining).toEqual(files);
    });

    // The host refuses a body over 4.5 MB whatever the file count.
    it('closes a request before its files pass the byte limit, keeping every file once and in order', async () => {
        const server = fakeServer();
        const files = [1.5, 1.5, 1.5, 3.9, 0.05, 0.1].map((mb, i) => sizedFile(`r${i}.pdf`, mb * MB));
        const result = await uploadInChunks({ files, jobId: 'job-1', screeningMode: 'deferred', post: server.post });
        expect(server.requests.map((r) => r.files)).toEqual([['r0.pdf', 'r1.pdf'], ['r2.pdf'], ['r3.pdf', 'r4.pdf'], ['r5.pdf']]);
        expect(result.items).toHaveLength(6);
        expect(result.remaining).toEqual([]);
    });

    it('a failure in a byte-split upload returns exactly the files not sent', async () => {
        const server = fakeServer({ failOnRequest: 2 });
        const files = [3, 3, 1].map((mb, i) => sizedFile(`r${i}.pdf`, mb * MB));
        const result = await uploadInChunks({ files, jobId: 'job-1', screeningMode: 'deferred', post: server.post });
        expect(result.items).toHaveLength(1);
        expect(result.remaining).toEqual(files.slice(1));
    });

    it('a file over the limit gets its own request, never an empty or endless one', () => {
        const files = [1, CHUNK_BYTES + 1, 1].map((size, i) => sizedFile(`r${i}.pdf`, size));
        expect(planChunks(files).map((c) => c.length)).toEqual([1, 1, 1]);
        expect(planChunks([])).toEqual([]);
    });
});
