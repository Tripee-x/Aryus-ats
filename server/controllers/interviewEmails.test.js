'use strict';
// The emails sent when an assigned interview is completed or skipped: one to the
// candidate and one to the recruiter, once each, and never at the interview's expense.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    require.cache[filename] = Object.assign(new Module(filename), { filename, loaded: true, exports });
};

let sent = [];
let sendMail;
stub('nodemailer', {
    createTransport: () => ({ sendMail: (mail) => sendMail(mail) }),
    createTestAccount: async () => { throw new Error('no mail provider'); },
    getTestMessageUrl: () => null,
});

let assignment; let interview; let log; let applicationWrites;
const pause = () => new Promise((resolve) => { setImmediate(resolve); });
const blocks = (where) => {
    const { not, notIn } = where.status || {};
    return assignment.status === not || (notIn || []).includes(assignment.status);
};
const db = {
    interview: {
        findUnique: async () => ({ ...interview, assignment: { ...assignment } }),
        update: async ({ data }) => { Object.assign(interview, data); return interview; },
    },
    interviewAssignment: {
        findFirst: async () => ({ ...assignment }),
        update: async ({ data }) => Object.assign(assignment, data),
        updateMany: async ({ where, data }) => {
            if (blocks(where)) return { count: 0 };
            Object.assign(assignment, data);
            return { count: 1 };
        },
    },
    mockInterview: { findFirst: async () => null },
    application: {
        findUnique: async () => ({
            id: 'app-1',
            candidate: { name: 'Test Candidate', email: 'candidate@example.com' },
            job: { title: 'Test Engineer', createdBy: { name: 'Test Recruiter', email: 'recruiter@example.com' } },
        }),
        update: async ({ data }) => { applicationWrites.push(data); },
    },
    activityLog: { create: async ({ data }) => { log.push(data.action); } },
    $transaction: async (work) => { await pause(); return typeof work === 'function' ? work(db) : Promise.all(work); },
};
stub('../utils/prismaClient', db);
stub('../services/ragService', { getOrCreateVectorStore: async () => null });
stub('../config/cloudinary', { uploader: { upload: async () => { throw new Error('not configured'); } } });
stub('../services/groq', { generateReport: async () => null, transcribeRaw: async () => 'I like testing things' });

const { abandonVideoInterview, submitMcqResults, submitVideoRound, skipInterview } = require('./interviewController');

const MAIL_ENV = ['DEMO_MODE', 'BREVO_API_KEY', 'SMTP_USER', 'SMTP_PASS', 'EMAIL_TESTING_MODE'];
const savedEnv = Object.fromEntries(MAIL_ENV.map((key) => [key, process.env[key]]));
const restoreEnv = () => MAIL_ENV.forEach((key) => {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
});

test.beforeEach(() => {
    MAIL_ENV.forEach((key) => { delete process.env[key]; });
    sent = []; log = []; applicationWrites = [];
    sendMail = async (mail) => { sent.push(mail); return { messageId: 'm' }; };
    interview = {
        id: 'int-1', candidateId: 'cand-1', jobRole: 'Test Engineer', questionCount: 0, videoQuestionCount: 1,
        chatTranscript: '[]', videoRounds: '[]', mcqResults: '[]',
    };
    assignment = {
        id: 'as-1', interviewId: 'int-1', applicationId: 'app-1', status: 'PENDING', mcqQuestions: '[]',
        settings: JSON.stringify({ workflow: 'ai_round' }),
    };
});
test.after(restoreEnv);

const call = async (handler, req) => {
    const out = { status: 200 };
    const res = { status(code) { out.status = code; return this; }, json(body) { out.body = body; return this; } };
    const { log: info, error } = console;
    console.log = () => {}; console.error = () => {};
    try {
        await handler({ params: {}, body: {}, user: { userId: 'cand-1' }, ...req }, res);
        for (let i = 0; i < 10; i += 1) await pause();
    } finally { Object.assign(console, { log: info, error }); }
    return out;
};
const abandon = () => call(abandonVideoInterview, { body: { interviewId: 'int-1' } });
const submitVideo = () => call(submitVideoRound, { body: { interviewId: 'int-1', roundNumber: '1', questionText: 'Why?' }, file: { size: 5000, path: '/nonexistent/answer.webm' } });
const skip = () => call(skipInterview, { params: { id: 'int-1' }, body: { reason: 'No reply' } });
const submitMcq = () => {
    assignment.mcqQuestions = JSON.stringify([{ question: 'Q1', options: ['a', 'b'], correctOption: 1 }]);
    interview.videoQuestionCount = 0;
    return call(submitMcqResults, { body: { interviewId: 'int-1', results: [{ selectedOption: 1 }] } });
};
const recipients = () => sent.map((mail) => mail.to).sort();
const BOTH = ['candidate@example.com', 'recruiter@example.com'];

for (const [name, finish] of [['the last video answer', submitVideo], ['leaving the video round', abandon], ['the MCQ answers', submitMcq]]) {
    test(`completing an interview with ${name} emails the candidate and the recruiter`, async () => {
        const out = await finish();
        assert.equal(out.status, 200, JSON.stringify(out.body));
        assert.equal(assignment.status, 'COMPLETED');
        assert.deepEqual(recipients(), BOTH);
        assert.ok(sent.every((mail) => /submitted|complete/i.test(mail.subject)));
    });
}

test('skipping an interview emails both, with the reason for the recruiter', async () => {
    assert.equal((await skip()).status, 200);
    assert.deepEqual(recipients(), BOTH);
    assert.match(sent.find((mail) => mail.to === 'recruiter@example.com').html, /No reply/);
});

test('repeated and simultaneous requests complete the interview, and email about it, once', async () => {
    await Promise.all([submitVideo(), abandon(), abandon()]);
    await submitVideo();
    await abandon();
    assert.deepEqual(recipients(), BOTH);
    assert.deepEqual(log, ['interview_completed']);
    assert.equal(applicationWrites.length, 1);
});

test('two skips at the same time send one set of emails', async () => {
    const results = await Promise.all([skip(), skip()]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    assert.deepEqual(recipients(), BOTH);
    assert.deepEqual(log, ['interview_skipped']);
});

test('the demo completes and skips interviews without sending anything', async () => {
    process.env.DEMO_MODE = 'true';
    assert.equal((await abandon()).status, 200);
    assignment.status = 'PENDING';
    assert.equal((await skip()).status, 200);
    assert.equal(assignment.status, 'SKIPPED');
    assert.deepEqual(sent, []);
});

test('a failing send does not affect the interview or the other email', async () => {
    sendMail = async (mail) => {
        if (mail.to === 'candidate@example.com') throw new Error('mailbox unavailable');
        sent.push(mail);
        return { messageId: 'm' };
    };
    assert.equal((await submitVideo()).status, 200);
    assert.equal(assignment.status, 'COMPLETED');
    assert.deepEqual(recipients(), ['recruiter@example.com']);
});

test('no mail provider at all does not affect the interview', async () => {
    sendMail = async () => { throw new Error('no mail provider'); };
    assert.equal((await abandon()).status, 200);
    assignment.status = 'PENDING';
    assert.equal((await skip()).status, 200);
    assert.equal(assignment.status, 'SKIPPED');
});
