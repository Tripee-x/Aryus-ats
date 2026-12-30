import { afterEach, expect, it } from 'vitest';
import apiClient from './apiClient';

const original = apiClient.defaults.adapter;
afterEach(() => { apiClient.defaults.adapter = original; });

const failWith = (status, body) => {
    apiClient.defaults.adapter = (config) => Promise.reject(Object.assign(new Error('failed'), {
        config, response: { status, data: new Blob([body]) },
    }));
};

it('a failed file download carries the sentence the server sent', async () => {
    failWith(429, JSON.stringify({ error: 'Too many downloads. Try again in an hour.' }));
    await expect(apiClient.get('/file', { responseType: 'blob' })).rejects
        .toMatchObject({ response: { status: 429, data: { error: 'Too many downloads. Try again in an hour.' } } });
});

it('a failed download without a JSON body leaves the page its own message', async () => {
    failWith(502, '<html>Bad gateway</html>');
    const error = await apiClient.get('/file', { responseType: 'blob' }).catch((e) => e);
    expect(error.response.data.error).toBeUndefined();
});
