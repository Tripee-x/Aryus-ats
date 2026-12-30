import { describe, it, expect } from 'vitest';
import axios from 'axios';
import { MAX_UPLOAD_BYTES, fileTooLargeMessage, formatFileSize, installReadableErrors } from './uploadLimits';

const file = (size, name = 'cv.pdf') => new File([new Uint8Array(size)], name);

function client(status, data) {
    const calls = [];
    const instance = installReadableErrors(axios.create({
        adapter: async (config) => {
            calls.push(config);
            if (status < 400) return { status, data, headers: {}, config };
            throw Object.assign(new Error('failed'), { config, response: { status, data } });
        },
    }));
    return { instance, calls };
}

describe('upload limits', () => {
    it('accepts a file at the limit and names one just over it', () => {
        expect(fileTooLargeMessage(file(MAX_UPLOAD_BYTES))).toBeNull();
        expect(fileTooLargeMessage(null)).toBeNull();
        expect(fileTooLargeMessage(file(MAX_UPLOAD_BYTES + 1))).toMatch(/"cv\.pdf" is 4\.1 MB\. The limit is 4 MB/);
        expect(formatFileSize(10)).toBe('1 KB');
    });

    it('does not send a form over the limit', async () => {
        const { instance, calls } = client(200, {});
        const body = new FormData();
        body.append('a', file(MAX_UPLOAD_BYTES));
        body.append('answers', 'the text fields of the form');
        body.append('b', file(MAX_UPLOAD_BYTES / 2));
        await expect(instance.post('/x', body)).rejects.toMatchObject({ response: { status: 413, data: { error: expect.stringContaining('4 MB') } } });
        expect(calls).toHaveLength(0);
        body.delete('b');
        await expect(instance.post('/x', body)).resolves.toMatchObject({ status: 200 });
    });

    it.each([
        [413, 'Request Entity Too Large', /too much data/],
        [502, '<html>Bad gateway</html>', /not responding/],
        [500, '', /error 500/],
    ])('turns a plain-text %s into a sentence', async (status, body, expected) => {
        const { instance } = client(status, body);
        const error = await instance.get('/x').catch((e) => e);
        expect(error.response.data.error).toMatch(expected);
        expect(error.response.data.message).toMatch(expected);
    });

    it("keeps the API's own message", async () => {
        const { instance } = client(400, { error: 'Pick a job first' });
        await expect(instance.get('/x')).rejects.toMatchObject({ response: { data: { error: 'Pick a job first' } } });
    });
});
