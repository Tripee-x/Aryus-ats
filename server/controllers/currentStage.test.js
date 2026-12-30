'use strict';
/**
 * A candidate can be at a stage their job leaves out: an AI interview can be given on a job
 * without an AI stage. The candidate's page must still show where they are, and "advance"
 * must go on from there.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
};
const STAGES = ['shortlist', 'recruiter_screen', 'client_submission', 'closing'];
let application;
const none = async () => null;
stub('../utils/prismaClient', {
    application: { findUnique: async () => structuredClone(application), update: async ({ data }) => Object.assign(application, data) },
    interviewAssignment: { findUnique: none },
    candidateScore: { findFirst: none },
    activityLog: { create: async () => ({}) },
});
stub('../services/emailService', new Proxy({}, { get: () => async () => ({}) }));
stub('../services/ragService', { getOrCreateVectorStore: none });

const { getApplicationDetail, advanceToNextStage } = require('./applicationController');

const call = async (handler) => {
    const out = { status: 200 };
    const res = { status(code) { out.status = code; return this; }, json(body) { out.body = body; return this; } };
    await handler({ params: { id: 'app-1' }, user: { userId: 's1', role: 'super_admin' } }, res);
    return out;
};
const at = (pipelineStage, more = {}, config = { stages: STAGES, recommendationPool: 'client_pool' }) => {
    application = { id: 'app-1', pipelineStage, interviewAssignmentId: null, job: { id: 'job-1', title: 'Engineer', pipelineConfig: JSON.stringify(config) }, ...more };
};
const shown = async () => JSON.parse((await call(getApplicationDetail)).body.job.pipelineConfig);

test('an AI interview on a job without an AI stage is shown at its place in the pipeline', async () => {
    at('ai_round', { interviewAssignmentId: 'as-1' });
    assert.deepEqual(await shown(), { stages: ['shortlist', 'recruiter_screen', 'ai_round', 'ai_review', 'client_submission', 'closing'], recommendationPool: 'client_pool' });
    at('client_submission', { interviewAssignmentId: 'as-1' });
    assert.ok((await shown()).stages.includes('ai_review'), 'the interview stays visible afterwards');
});

test('a candidate without an AI interview sees the job\'s own stages', async () => {
    at('recruiter_screen');
    assert.deepEqual((await shown()).stages, STAGES);
});

test('a candidate at a stage the job leaves out sees it, and goes on to the next one the job has', async () => {
    at('tech_team_review', { interviewAssignmentId: 'as-1' });
    assert.ok((await shown()).stages.includes('tech_team_review'));
    const { status, body } = await call(advanceToNextStage);
    assert.deepEqual([status, body.pipelineStage], [200, 'client_submission']);
    at('closing');
    assert.equal((await call(advanceToNextStage)).status, 400);
});
