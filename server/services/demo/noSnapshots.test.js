'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { jsonReplacer } = require('../../middleware/httpEdge');

const PICTURE = 'data:image/jpeg;base64,PICTURE';
const snapshots = [{ round: 'chat', imageData: PICTURE }];
const application = {
    id: 'app-1',
    interviewAssignment: { interview: { id: 'i1', proctoringSnapshots: snapshots } },
    previousAiInterviews: [{ interview: { id: 'i0', aiReport: '{"score":70}', proctoringSnapshots: snapshots } }],
    interviewResults: JSON.stringify({ aiInterviewHistory: [{ archivedInterview: { id: 'i0', proctoringSnapshots: snapshots } }] }),
    notes: 'The word proctoringSnapshots in a note is only text.',
};

const answerWith = async (env) => {
    const app = express();
    app.set('json replacer', jsonReplacer(env));
    app.get('/', (req, res) => res.json(application));
    const server = app.listen(0);
    await new Promise((r) => { server.once('listening', r); });
    try { return await (await fetch(`http://127.0.0.1:${server.address().port}/`)).json(); } finally { server.close(); }
};

test('in the demo no answer carries a stored interview picture, also not from an earlier attempt', async () => {
    const body = await answerWith({ DEMO_MODE: 'true' });
    assert.doesNotMatch(JSON.stringify(body), /PICTURE/);
    assert.deepEqual(body.interviewAssignment.interview, { id: 'i1', proctoringSnapshots: [] });
    assert.deepEqual(JSON.parse(body.interviewResults), { aiInterviewHistory: [{ archivedInterview: { id: 'i0', proctoringSnapshots: [] } }] });
    assert.equal(body.previousAiInterviews[0].interview.aiReport, '{"score":70}');
    assert.equal(body.notes, application.notes);
});

test('outside the demo the answer is unchanged', async () => {
    assert.deepEqual(await answerWith({}), application);
});
