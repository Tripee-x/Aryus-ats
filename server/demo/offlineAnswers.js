/**
 * Answers the app's model calls from files, for scripts/buildDemoSnapshot.js --answers.
 *
 * Both AI clients (services/ai/gateway.js and services/groq.js) speak HTTP to a
 * configurable base URL. This registers one more provider whose URL is a small server
 * in this process, so ONLY the network hop is replaced: prompts, validation, evidence
 * checks, scoring and storage are the app's own code.
 *
 * Each exact prompt is written to <dir>/prompts/<key>.txt and the call waits until
 * <dir>/<key>.json holds the answer. A key is the hash of the messages, plus which time
 * the same prompt was asked: a second opinion sends the first prompt again and must get
 * its own answer, not a copy of the first.
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs/promises');
const http = require('http');
const path = require('path');
const { PROVIDER_DEFAULTS } = require('../services/ai/providers');

const PROVIDER = 'offline';
const POLL_MS = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const promptKey = (messages, nth = 1) => {
    const hash = crypto.createHash('sha256').update(JSON.stringify(messages)).digest('hex').slice(0, 16);
    return nth === 1 ? hash : `${hash}-${nth}`;
};

const readIfPresent = (file) => fs.readFile(file, 'utf8').catch((err) => {
    if (err.code === 'ENOENT') return null;
    throw err;
});

/** @returns {Promise<{ url: string, close: () => Promise<void> }>} */
async function startAnswerServer({ dir, pollMs = POLL_MS, log = console.log }) {
    const prompts = path.join(dir, 'prompts');
    await fs.mkdir(prompts, { recursive: true });
    const asked = new Map(); // hash -> how many times it has been asked in this run

    async function answer(req, res) {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const { model, messages } = JSON.parse(raw);
        const hash = promptKey(messages);
        // Counted on arrival: two second opinions are asked at the same time.
        const nth = (asked.get(hash) || 0) + 1;
        asked.set(hash, nth);
        const key = promptKey(messages, nth);
        const file = path.join(dir, `${key}.json`);

        let content = await readIfPresent(file);
        if (content === null) {
            await fs.writeFile(path.join(prompts, `${key}.txt`), messages.map((m) => `===== ${m.role.toUpperCase()} =====\n${m.content}\n`).join('\n'));
            log(`[answers] waiting for ${key}`);
            while (content === null && !res.destroyed) {
                await new Promise((resolve) => { setTimeout(resolve, pollMs); });
                content = await readIfPresent(file);
            }
        }
        if (res.destroyed) {
            // The client gave up and will ask again: that is the same question, not one more.
            asked.set(hash, asked.get(hash) - 1);
            return;
        }
        // No `usage`: nothing was metered, and an invented token count would become a cost.
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ model, choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] }));
    }

    const server = http.createServer((req, res) => answer(req, res).catch((err) => { res.writeHead(400).end(JSON.stringify({ error: { message: err.message } })); }));
    server.requestTimeout = 0;
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    return {
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
    };
}

/** Sends every call type to the answer server, recorded under the name of the model that wrote the answers. */
function useAnswerServer({ url, model, env = process.env }) {
    PROVIDER_DEFAULTS[PROVIDER] = { baseUrl: url, defaultModel: model };
    env.OFFLINE_API_KEY = 'not-used';
    for (const tier of ['PRO', 'WORKHORSE', 'LITE']) {
        env[`SCREENING_PROVIDER_${tier}`] = PROVIDER;
        env[`SCREENING_MODEL_${tier}`] = model;
    }
    env.AI_REQUEST_TIMEOUT_MS = String(DAY_MS);
    env.AI_CALL_BUDGET_MS = String(DAY_MS);
    return `${PROVIDER}:${model}`;
}

module.exports = { startAnswerServer, useAnswerServer, promptKey, PROVIDER };
