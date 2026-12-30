'use strict';
// The offline mode of buildDemoSnapshot.js, and what the saved snapshot claims about itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { startAnswerServer, useAnswerServer, promptKey } = require('../demo/offlineAnswers');
const { createAiGateway } = require('../services/ai/gateway');
const { createScreeningModelGateway } = require('../services/screening/modelGateway');
const { PROVIDER_DEFAULTS } = require('../services/ai/providers');
const snapshots = require('../demo/snapshots');
const { APPLICANTS } = require('../demo/content');

const ENV = ['OFFLINE_API_KEY', 'AI_REQUEST_TIMEOUT_MS', 'AI_CALL_BUDGET_MS', ...['PRO', 'WORKHORSE', 'LITE'].flatMap((t) => [`SCREENING_PROVIDER_${t}`, `SCREENING_MODEL_${t}`])];

test('offline: the exact prompt is written, the call waits for its file, and two identical calls need two answers', async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'answers-'));
    const before = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
    const server = await startAnswerServer({ dir, pollMs: 5, log: () => {} });
    t.after(async () => {
        await server.close();
        delete PROVIDER_DEFAULTS.offline;
        for (const k of ENV) if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k];
        await fs.rm(dir, { recursive: true });
    });
    useAnswerServer({ url: server.url, model: 'some-assistant' });

    const rows = [];
    const { callModel } = createScreeningModelGateway(createAiGateway({ usageLogger: (row) => rows.push(row) }));
    const ask = () => callModel({ callType: 'CANDIDATE_SCORE', system: 'sys', prompt: 'score this' });
    const calls = [ask(), ask()];

    const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'score this' }];
    const [first, second] = [promptKey(messages), promptKey(messages, 2)];
    const written = async (key) => {
        for (let i = 0; i < 400; i += 1) {
            try { return await fs.readFile(path.join(dir, 'prompts', `${key}.txt`), 'utf8'); } catch { await new Promise((r) => { setTimeout(r, 5); }); }
        }
        throw new Error(`No prompt was written for ${key}.`);
    };
    assert.match(await written(first), /sys[\s\S]*score this/);
    await written(second);

    await fs.writeFile(path.join(dir, `${first}.json`), '{"n":1}');
    await fs.writeFile(path.join(dir, `${second}.json`), '{"n":2}');
    const results = await Promise.all(calls);
    assert.deepEqual(results.map((r) => r.data.n).sort(), [1, 2]);
    for (const r of results) assert.deepEqual([r.provider, r.model, r.usage], ['offline', 'some-assistant', undefined]);
    assert.ok(rows.every((row) => !row.usage), 'no token count is made up');
});

test('snapshots: every readable resume is scored, by the model the snapshot names, at no invented cost', () => {
    assert.deepEqual([...new Set(APPLICANTS.map((a) => a.job))].sort(), Object.keys(snapshots).sort());
    for (const snapshot of Object.values(snapshots)) {
        assert.ok(snapshot.rubric);
        if (snapshot.answeredOffline) assert.equal(snapshot.costUsd, null);
        else assert.ok(snapshot.costUsd > 0);
    }
    for (const { key, job, interview } of APPLICANTS) {
        const snapshot = snapshots[job];
        const model = snapshot.model.slice(snapshot.model.indexOf(':') + 1);
        const a = snapshot.applicants[key];
        if (!a.resumeText) {
            assert.equal(a.score, undefined);
            assert.ok(a.application.atsFailureReason);
            continue;
        }
        assert.equal(a.score.modelInfo.model, model, key);
        assert.ok(Number.isInteger(a.score.overallScore), key);
        assert.ok(a.score.evidence.every((e) => e.quoteVerified !== false), `${key} has an unverified quote`);
        assert.equal(Boolean(a.interviewReport), Boolean(interview), key);
    }
});

test('resumes: contact details are placeholders that reach nobody', () => {
    for (const { key, job } of APPLICANTS) {
        const text = snapshots[job].applicants[key].resumeText || '';
        for (const [address] of text.matchAll(/\S+@\S+/g)) assert.match(address, /@example\.(com|net|org)$/, key);
        for (const [link] of text.matchAll(/(?:linkedin\.com\/in|github\.com)\/[\w-]+/g)) assert.match(link, /\/example$/, key);
        for (const [phone] of text.matchAll(/\+91[\d ]+/g)) assert.match(phone, /^\+91 (?:90000|00000) /, key);
    }
});
