'use strict';
/**
 * Late screening answers never change a resume-based score.
 *
 * Screening answers that arrive after an application with a resume was scored must not
 * re-score it. The scoring engine never reads questionnaireAnswers, so such a re-score
 * could only buy a resample, and when the rubric had been re-frozen since, a paid one
 * that moved the score for a reason unrelated to the answers.
 *
 * Drives the real chain: voiceScreeningService.finishScreening -> the one
 * answers-arrived rule (services/screening/screeningAnswersArrived.js) -> the
 * scoring queue (a fake that runs the job at once) -> the real processATSScore,
 * with prisma, the voice summariser and the screening bridge replaced through
 * the require cache. Model calls are counted at runAdvancedScreening, the one
 * door every scoring model call goes through.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    const mod = new Module(filename);
    mod.filename = filename;
    mod.loaded = true;
    mod.exports = exports;
    require.cache[filename] = mod;
    return exports;
};

const { resumeHashOf } = require('./screening/scoreReuse');

const RESUME = 'Staff engineer. Owned the payments service end to end for four years.';
const QUESTIONS = JSON.stringify([{ question: 'Are you open to relocating?', required: true }]);

const scoreRow = (over = {}) => ({
    id: 'score-1',
    applicationId: 'app-1',
    overallScore: 71,
    classification: 'P0',
    needsHumanReview: false,
    p0Score: 80,
    rubricVersionId: 'rub-2',
    resumeHash: resumeHashOf(RESUME),
    createdAt: new Date(),
    summaryJson: { oneLine: 'Owns payments end to end.', whyStrong: [], whyCautious: [], redFlags: [], mustHaves: [], keyPoints: [] },
    resumeQualityJson: { ambiguities: [] },
    lensJson: null,
    ...over,
});

const state = {};
const reset = (row = {}) => {
    state.row = {
        id: 'app-1',
        jobId: 'job-1',
        status: 'ats_reviewed',
        pipelineStage: 'shortlist',
        submissionSource: 'staff_submission',
        screeningMode: 'deferred',
        questionnaireAnswers: '[]',
        parsedResume: null,
        atsScore: null,
        atsBreakdown: null,
        atsFailureReason: null,
        resumeText: RESUME,
        resumeFileName: 'resume.pdf',
        resumeUrl: '/api/files/resumes/stored.pdf',
        job: { id: 'job-1', title: 'Payments Engineer', screeningQuestions: QUESTIONS, requiredSkills: '[]', preferredSkills: '[]' },
        ...row,
    };
    state.scores = [];
    // A newer frozen rubric than any stored score was made against: without the
    // answers-arrived rule, processATSScore would call the model here.
    state.frozen = { id: 'rub-3' };
    state.logs = [];
    state.bulkItems = [];
    state.enqueued = [];
    state.screeningCalls = 0;
};

const prisma = {
    $transaction: async (ops) => Promise.all(ops),
    voiceScreeningSession: { update: async ({ data }) => data },
    application: {
        findUnique: async ({ where }) => (where.id === state.row.id ? state.row : null),
        update: async ({ where, data }) => {
            if (where.id === state.row.id) Object.assign(state.row, data);
            return state.row;
        },
    },
    activityLog: { create: async ({ data }) => { state.logs.push(data); return data; } },
    rubricRule: { findMany: async () => [] },
    rubricVersion: { findFirst: async () => state.frozen },
    candidateScore: {
        findFirst: async ({ where }) => state.scores.filter((s) => s.applicationId === where.applicationId).at(-1) || null,
        findUnique: async ({ where }) => state.scores.find((s) => s.id === where.id) || null,
    },
    bulkUploadItem: {
        findFirst: async ({ where }) => state.bulkItems.find((i) => i.applicationId === where.applicationId
            && (!where.status || i.status === where.status)) || null,
    },
};

stub('../utils/prismaClient', prisma);
stub('./voiceScreeningAIService', {
    evaluateAnswer: async () => ({}),
    processScreening: async () => ({ summary: 'Open to relocating.', score: 80, recommendation: 'proceed' }),
});
stub('./screeningBridge', {
    runAdvancedScreening: async (applicationId) => {
        state.screeningCalls += 1;
        const score = scoreRow({ id: `score-${state.scores.length + 1}`, applicationId, rubricVersionId: state.frozen.id, overallScore: 64 });
        state.scores.push(score);
        return { score, parsedResumeJson: { skills: [] } };
    },
    extractResumeText: async () => '',
    parseApplicantResume: async () => ({}),
    getServices: () => ({ db: prisma }),
});
// The worker would pick the job up within milliseconds; the fake runs it now,
// through the same processATSScore the real score handler calls.
stub('./jobs', {
    getScoringQueue: () => ({
        enqueueScore: async (args) => {
            state.enqueued.push(args);
            const { processATSScore } = require('../controllers/applicationController');
            return processATSScore(args.applicationId);
        },
    }),
});

const { finishScreening } = require('./voiceScreeningService');

const settle = async () => { for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r)); };

const answersArrive = async () => {
    await finishScreening({
        session: { id: 'vs-1', applicationId: 'app-1', application: { candidate: { name: 'Priya Sample' }, job: { title: 'Payments Engineer' } } },
        questions: [{ question: 'Are you open to relocating?' }],
        answers: [{ question: 'Are you open to relocating?', answer: 'Yes, to Pune.' }],
        transcript: [],
    });
    await settle();
};

test('late answers on a scored resume-based application keep the score and band and call no model', async () => {
    reset({ atsScore: 71, atsBreakdown: JSON.stringify({ engine: 'advanced', scoreId: 'score-1', p0Score: 80, band: 'P0' }) });
    state.scores.push(scoreRow());
    const breakdownBefore = state.row.atsBreakdown;

    await answersArrive();

    assert.equal(state.screeningCalls, 0, 'no model call for answers the score never reads');
    assert.equal(state.enqueued.length, 0, 'answers arriving are not a reason to queue a re-score');
    assert.equal(state.scores.length, 1, 'the CandidateScore row is the same one');
    assert.equal(state.row.atsScore, 71, 'the stored score stands');
    assert.equal(state.row.atsBreakdown, breakdownBefore, 'the stored band stands');
    assert.match(state.row.questionnaireAnswers, /Yes, to Pune\./, 'the answers are recorded for the recruiter');
    const kept = state.logs.find((l) => l.action === 'screening_answers_recorded');
    assert.ok(kept, 'the decision is on record');
    assert.deepEqual(JSON.parse(kept.details), { source: 'ai_voice_screening', rescored: false, reason: 'resume_score_kept', scoreId: 'score-1' });
});

test('a resume-based application scored by the old engine (no CandidateScore row) keeps its score too', async () => {
    reset({ atsScore: 58 });

    await answersArrive();

    assert.equal(state.screeningCalls, 0);
    assert.equal(state.enqueued.length, 0);
    assert.equal(state.row.atsScore, 58);
});

test('an entered-profile application (no resume file) is scored once its answers arrive', async () => {
    reset({ resumeFileName: null, resumeUrl: null, resumeText: 'Name: Rahul Example\nCurrent company: Example Ltd', screeningMode: 'ai_call' });

    await answersArrive();

    assert.equal(state.enqueued.length, 1);
    assert.equal(state.screeningCalls, 1, 'the answers are its evidence, so it is scored');
    assert.equal(state.row.atsScore, 80);
});

test('an ai_call bulk row waiting for its call is scored when the answers arrive, and the job carries its bulk item so the row settles', async () => {
    reset({ screeningMode: 'ai_call', status: 'applied', pipelineStage: 'applied' });
    state.bulkItems.push({ id: 'item-1', batchId: 'batch-1', applicationId: 'app-1', status: 'waiting_for_screening' });

    await answersArrive();

    assert.deepEqual(state.enqueued, [{ applicationId: 'app-1', bulkItemId: 'item-1' }],
        'queued with its bulk item, so onSettled moves the row from waiting_for_screening to scored');
    assert.equal(state.screeningCalls, 1, 'its first score: it was waiting for the answers, not reading them');
    assert.equal(state.row.atsScore, 80);
});
