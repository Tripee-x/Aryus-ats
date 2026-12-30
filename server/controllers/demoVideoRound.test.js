'use strict';
/**
 * The demo takes no video or sound of a visitor, so no interview made there may hold a video
 * round: the candidate would be stuck at it. Video questions are left out, with a notice; an
 * interview of video questions only is refused. Outside the demo nothing changes.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    const mod = new Module(filename);
    Object.assign(mod, { filename, loaded: true, exports });
    require.cache[filename] = mod;
};
const saved = {};
const row = (name) => async ({ data }) => { saved[name] = data; return { id: name, ...data }; };
let application;
let oldAssignment;
const db = {
    job: { create: row('job'), update: row('job'), findUnique: async () => ({ id: 'j1', pipelineConfig: '{"stages":["ai_round"]}', interviewSettings: '{"chatQuestions":4,"videoQuestions":5}' }) },
    application: { findUnique: async () => application, update: async () => ({}) },
    interviewAssignment: { create: row('assignment'), findUnique: async () => oldAssignment, update: async () => ({}) },
    interview: { create: row('interview'), update: row('interview'), findUnique: async () => ({ id: 'i1', aiReport: '{}' }) },
    candidate: { findUnique: async () => ({ id: 'c1', name: 'Asha Rao', resumeText: 'Node.js work.' }) },
    activityLog: { create: async () => ({}) },
};
stub('../utils/prismaClient', db);
stub('../services/ragService', { getOrCreateVectorStore: async () => [] });
stub('../services/emailService', new Proxy({}, { get: (_, key) => (key === 'isEmailTestingMode' ? () => false : async () => ({})) }));

const jobs = require('./jobController');
const applications = require('./applicationController');
const interviews = require('./interviewController');
const { createAssignment } = require('./recruiterController');

const inDemo = async (env, fn) => {
    const values = { DEMO_MODE: 'true', DEMO_AI_DAILY_BUDGET_USD: '1', DEEPSEEK_API_KEY: 'k', GROQ_API_KEY: '', ...env };
    const before = Object.keys(values).map((key) => [key, process.env[key]]);
    Object.assign(process.env, values);
    try { return await fn(); } finally { for (const [key, value] of before) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
};
const call = async (handler, req) => {
    const out = { status: 200 };
    const res = { status(s) { out.status = s; return this; }, json(b) { out.body = b; return this; } };
    await handler({ params: { id: 'a1' }, user: { userId: 's1', role: 'super_admin' }, userId: 'c1', body: {}, ...req }, res);
    return out;
};
const videoIn = (name) => JSON.parse(saved[name].interviewSettings || saved[name].settings).videoQuestions;
const stages = { pipelineConfig: { stages: ['applied', 'ai_round'] } };
const create = (interviewSettings) => call(jobs.createJob, { body: { title: 'QA', description: 'Test releases.', ...stages, interviewSettings } });
const inADay = () => new Date(Date.now() + 864e5).toISOString();
const assign = (body, job = {}) => {
    application = { id: 'a1', atsScore: 80, pipelineStage: 'shortlist', candidateId: 'c1', candidate: { email: 'a@example.com' }, job: { title: 'QA', interviewSettings: '{"chatQuestions":4,"videoQuestions":5}', ...job } };
    return call(applications.assignInterview, { body: { completeBy: inADay(), ...body } });
};

test('a job made in the demo has no video questions, and the answer says so', () => inDemo({}, async () => {
    for (const settings of [{ chatQuestions: 4, videoQuestions: 5 }, { chatQuestions: 4 }]) {
        const { status, body } = await create(settings);
        assert.equal(status, 201);
        assert.equal(videoIn('job'), 0);
        assert.equal(/video/i.test(body.notice || ''), Boolean(settings.videoQuestions), 'a notice only when video was asked for');
    }
    const { status, body } = await call(jobs.updateJob, { body: { interviewSettings: { chatQuestions: 4, videoQuestions: 3 } } });
    assert.deepEqual([status, videoIn('job')], [200, 0]);
    assert.match(body.notice, /video/i);
}));

test('a demo job with nothing but video questions is refused with the reason', () => inDemo({}, async () => {
    const { status, body } = await create({ mcqQuestions: 0, chatQuestions: 0, videoQuestions: 5 });
    assert.equal(status, 400);
    assert.match(body.error, /camera.*(chat|multiple-choice)/s);
}));

test('assigning and reassigning an interview in the demo leaves the video round out', () => inDemo({}, async () => {
    const given = await assign({ questionCount: 3, videoQuestionCount: 5, settings: { videoQuestions: 5 } });
    assert.equal(given.status, 200, JSON.stringify(given.body));
    assert.deepEqual([saved.assignment.questionCount, saved.assignment.videoQuestionCount, videoIn('assignment')], [3, 0, 0]);
    assert.match(given.body.notice, /video/i);
    const only = await assign({ questionCount: 0, videoQuestionCount: 5 });
    assert.equal(only.status, 400);
    assert.match(only.body.error, /camera/);

    oldAssignment = { id: 'as1', interviewId: 'i1', questionCount: 3, videoQuestionCount: 5, settings: '{}', status: 'COMPLETED' };
    application.interviewAssignmentId = 'as1';
    const again = await call(applications.reassignInterview, { body: { completeBy: inADay(), reason: 'Connection lost' } });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.deepEqual([saved.assignment.videoQuestionCount, saved.interview.videoQuestionCount], [0, 0]);
}));

test('interviews started without an application follow the same rule', () => inDemo({}, async () => {
    await call(createAssignment, { body: { candidateEmail: 'a@example.com', jobRole: 'QA' } });
    assert.equal(saved.assignment.videoQuestionCount, 0);
    await call(interviews.startInterview, { body: { jobRole: 'QA', questionCount: '3', videoQuestionCount: '5' } });
    assert.deepEqual([saved.interview.questionCount, saved.interview.videoQuestionCount], [3, 0]);
}));

test('a speech key does not bring the video round into the demo', () => inDemo({ GROQ_API_KEY: 'g' }, async () => {
    await create({ chatQuestions: 4, videoQuestions: 5 });
    assert.equal(videoIn('job'), 0);
}));

test('outside the demo, video questions stay', async () => {
    for (const env of [{ DEMO_MODE: '' }]) {
        await inDemo(env, async () => {
            assert.equal((await create({ chatQuestions: 4, videoQuestions: 5 })).body.notice, undefined);
            assert.equal(videoIn('job'), 5);
            await assign({ questionCount: 3, videoQuestionCount: 2 });
            assert.equal(saved.assignment.videoQuestionCount, 2);
        });
    }
});
