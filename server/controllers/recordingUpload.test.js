'use strict';
// An interview answer or a microphone check, from the upload to what the candidate is told.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const express = require('express');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    require.cache[filename] = Object.assign(new Module(filename), { filename, loaded: true, exports });
};
let heard; let file; let saved;
const interview = { id: 'i1', candidateId: 'cand-1', jobRole: 'QA', videoQuestionCount: 1, videoRounds: '[{"round":1,"question":"Why?"}]' };
stub('../utils/prismaClient', {
    interview: { findUnique: async () => interview, update: async ({ data }) => { saved = JSON.parse(data.videoRounds); } },
    interviewAssignment: { findFirst: async () => null },
    mockInterview: { findFirst: async () => null },
});
stub('../config/cloudinary', { uploader: { upload: async () => { throw new Error('not configured'); } } });
const groq = require('../services/groq');
stub('../services/groq', { ...groq, transcribeRaw: async (path) => { file = path; return heard; } });
const { submitVideoRound, checkMic } = require('./interviewController');
const { memoryUpload, recordingUpload } = require('../utils/uploads');

let base; let server;
test.before(async () => {
    const app = express();
    app.use((req, res, next) => { req.user = { userId: 'cand-1' }; next(); });
    app.post('/submit', recordingUpload().single('recording'), submitVideoRound);
    app.post('/mic', memoryUpload().single('recording'), checkMic);
    server = app.listen(0);
    await new Promise((r) => { server.once('listening', r); });
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());
const send = async (path, type) => {
    const form = new FormData();
    form.append('interviewId', 'i1');
    form.append('roundNumber', '1');
    form.append('recording', new Blob([Buffer.alloc(200 * 1024)], { type }), 'answer');
    const res = await fetch(base + path, { method: 'POST', body: form });
    assert.equal(res.status, 200);
    return res.json();
};

test('a failed transcription is not reported as a silent microphone', async () => {
    heard = null;
    assert.equal((await send('/submit', 'video/webm')).audioStatus, 'not_transcribed');
    assert.deepEqual([saved[0].transcriptionFailed, saved[0].submitted], [true, true]);
    heard = '';
    assert.equal((await send('/submit', 'video/webm')).audioStatus, 'no_audio');
    assert.equal(saved[0].transcriptionFailed, false);
    heard = 'I like testing things';
    assert.equal((await send('/submit', 'video/webm')).audioStatus, 'ok');
});

test('a recording keeps the format it was made in, on both routes', async () => {
    heard = 'hello there everyone';
    for (const [type, extension] of [['video/mp4', 'mp4'], ['audio/mp4', 'mp4'], ['video/webm;codecs=vp9,opus', 'webm'], ['audio/ogg', 'ogg'], ['text/../../x', 'webm']]) {
        for (const path of ['/submit', '/mic']) {
            await send(path, type);
            assert.ok(file.endsWith(`.${extension}`), `${path} ${type}: ${file}`);
        }
    }
});

test('the report does not judge an answer that could not be transcribed', async () => {
    // Reaching the model would fail here and give the general technical-error text instead.
    const result = await groq.analyzeSingleVideoAnswer('QA', { question: 'Why?', transcript: '', transcriptionFailed: true }, 0);
    assert.equal(result.score, null);
    assert.match(result.feedback, /could not be transcribed, so it was not assessed/);
});
