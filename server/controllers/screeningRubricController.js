/**
 * HTTP layer for the recruiter's rubric workflow.
 *
 * services/screening/screeningRunner.js carries the flow itself: compile a rubric from
 * the JD, ask the recruiter the questions the JD left open, let them reweight and
 * disable rules with the renormalisation shown before it applies, and hold everything
 * behind a human freeze. Nothing may be scored until a person freezes the rubric,
 * because one bad rubric otherwise poisons every candidate judged by it.
 *
 * Every rule, weight-integrity check, budget cap and log line lives in the runner;
 * nothing here re-decides any of it.
 */

'use strict';

const { getServices } = require('../services/screeningBridge');
const prisma = require('../utils/prismaClient');
const { getAllocatedCompanyIds } = require('../utils/staffCompanyHelper');
// Every job-, application- and score-addressed handler below runs the same
// company/allocation check before the runner sees the request (utils/jobAccess.js).
const { guardJob, jobIdOfApplication, jobIdOfScore } = require('../utils/jobAccess');
const { shouldWaitForScreening } = require('../utils/screeningAnswers');
const { longPoll } = require('../utils/longPoll');

const runner = () => getServices().screeningRunner;
const actorOf = (req) => req.user?.userId || req.user?.id || null;

// DomainError (services/job/jobErrors.js) already carries the status a recruiter
// should see and a message written for them — a 409 "someone already decided this"
// must not surface as a 500.
const fail = (res, err, label) => {
    console.error(`[${label}] Error:`, err);
    const status = Number.isFinite(err?.status) ? err.status : (err?.statusCode || 500);
    res.status(status).json({
        error: err?.message || 'Something went wrong.',
        code: err?.code || null,
        // Structured detail a screen can act on (e.g. PROXY_BLOCKED carries the
        // rule ids), only when the error supplied one.
        ...(err?.details && typeof err.details === 'object' ? { details: err.details } : {}),
    });
};

// GET /api/screening/jobs/:jobId/rubric
//
// Everything the review screen needs in one read: the rules with their weights,
// plus `coverage` — the JD's own gap questions, what the description was too thin
// to state, which resume sections the checklist never opens, and how many JD
// signals produced no rule at all.
const getRubric = async (req, res) => {
    try {
        if (!(await guardJob(req, res, req.params.jobId))) return;
        const rubric = await runner().getRubric(req.params.jobId);
        if (!rubric) return res.json({ rubric: null });
        res.json({ rubric });
    } catch (err) {
        fail(res, err, 'getRubric');
    }
};

// POST /api/screening/jobs/:jobId/rubric/compile
//
// `gapAnswers` are the recruiter's answers to the previous analysis's open
// questions, and `recruiterEdits` their free-form statement of what matters for
// this role. Both are fed into the build: without them the model resolves its
// own open questions by guessing, and a guess becomes a requirement every
// candidate is then judged against.
//
// A long JD needs several model reads, too slow for one HTTP request, so this only
// enqueues the work (services/jobs, the durable ScoringJob table) and answers 202
// immediately; the screen polls GET /compile-jobs/:id (below).
const compileRubric = async (req, res) => {
    try {
        if (!(await guardJob(req, res, req.params.jobId))) return;
        const { gapAnswers = [], recruiterEdits = '', force = false } = req.body || {};
        const { getScoringQueue } = require('../services/jobs');
        // `force` is the explicit Rebuild. Without it an unchanged request (same
        // JD, answers and priorities) returns the latest rubric with no model
        // call, and a compile already in flight for this job is returned rather
        // than a second one started.
        const job = await getScoringQueue().enqueueCompile({
            jobId: req.params.jobId,
            payload: {
                actorId: actorOf(req),
                gapAnswers: Array.isArray(gapAnswers) ? gapAnswers : [],
                recruiterEdits: String(recruiterEdits || ''),
                force: force === true,
            },
        });
        res.status(202).json({ compileJobId: job.id });
    } catch (err) {
        fail(res, err, 'compileRubric');
    }
};

// GET /api/screening/compile-jobs/:id
//
// The other half of the async compile above. `result` is only meaningful once
// `status === 'done'`; `error` is only populated once `status === 'failed'` —
// a queued/running job carries neither, so the poller (ScreeningRubricPage.jsx)
// keeps waiting on anything that is not done or failed.
const getCompileJob = async (req, res) => {
    try {
        const find = () => prisma.scoringJob.findUnique({ where: { id: req.params.id } });
        let job = await find();
        if (!job || job.kind !== 'compile') return res.status(404).json({ error: 'Not found.' });
        if (!(await guardJob(req, res, job.jobId))) return;
        await longPoll.wait({
            key: `compile:${job.id}`, viewer: actorOf(req), res,
            read: async () => {
                job = (await find()) || job;
                return { pending: ['queued', 'running'].includes(job.status), fingerprint: job.status };
            },
        });
        res.json({ status: job.status, result: job.result, error: job.status === 'failed' ? job.lastError : null });
    } catch (err) {
        fail(res, err, 'getCompileJob');
    }
};

// PATCH /api/screening/jobs/:jobId/rubric/rules
//
// Reweight, reword, disable, or promote a rule to a hard filter. Any edit that
// moves weight renormalises the scored pool back to 100 and, unless
// `confirmWeightChange` is set, REFUSES to apply and returns the before/after
// preview instead — the recruiter sees what their one change did to every other
// rule before it happens.
const updateRubricRules = async (req, res) => {
    try {
        if (!(await guardJob(req, res, req.params.jobId))) return;
        const { ruleUpdates = [], confirmWeightChange = false } = req.body || {};
        const result = await runner().updateRubric({
            jobId: req.params.jobId,
            actorId: actorOf(req),
            ruleUpdates: Array.isArray(ruleUpdates) ? ruleUpdates : [],
            confirmWeightChange: Boolean(confirmWeightChange),
        });
        const rubric = result.applied ? await runner().getRubric(req.params.jobId) : result.rubric;
        res.json({
            applied: result.applied,
            requiresConfirmation: result.requiresConfirmation,
            weightPreview: result.weightPreview || null,
            rubric,
        });
    } catch (err) {
        fail(res, err, 'updateRubricRules');
    }
};

// POST /api/screening/jobs/:jobId/rubric/freeze
//
// The human gate. Refuses an empty rubric, refuses one reconciled from fewer
// independent reads of the JD than were asked for until the person says they
// have seen that, refuses one over its hard-filter budget without a named
// override and a reason, refuses rules that could never be evaluated. On
// success every application already waiting on this job is
// scored — a recruiter finalising the rubric is exactly the moment those
// candidates become screenable, and making them wait for a separate click would
// leave the queue silently stalled.
const freezeRubric = async (req, res) => {
    try {
        if (!(await guardJob(req, res, req.params.jobId))) return;
        const {
            acknowledgedProxies = false, overrideHardFilterCap = false, overrideReason = '',
            acknowledgedDegradedConsensus = false, acknowledgedCoverageGaps = false,
        } = req.body || {};
        const jobId = req.params.jobId;
        const frozen = await runner().freezeRubric({
            jobId,
            actorId: actorOf(req),
            acknowledgedProxies: Boolean(acknowledgedProxies),
            overrideHardFilterCap: Boolean(overrideHardFilterCap),
            overrideReason: String(overrideReason || ''),
            acknowledgedDegradedConsensus: Boolean(acknowledgedDegradedConsensus),
            acknowledgedCoverageGaps: Boolean(acknowledgedCoverageGaps),
        });

        // An application still waiting for screening answers (an ai_call bulk row
        // before its call, a manual upload with answers missing) is not scoreable
        // yet, so freezing must not enqueue it: processATSScore would refuse it, and
        // the row would read as a failure. The same gate processATSScore and
        // batchScoreJob use.
        const [job, unscored] = await Promise.all([
            prisma.job.findUnique({ where: { id: jobId }, select: { screeningQuestions: true } }),
            prisma.application.findMany({
                where: { jobId, atsScore: null },
                select: { id: true, submissionSource: true, screeningMode: true, questionnaireAnswers: true },
            }),
        ]);
        const pending = unscored.filter((a) => !shouldWaitForScreening(a, job));

        // Durable, not fire-and-forget. Each waiting application becomes a leased
        // ScoringJob row, so the run survives a restart and the worker's own
        // concurrency cap paces it. The queue's onSettled hook
        // (services/jobs/index.js) keeps any matching BulkUploadItem in sync.
        let scoringStarted = 0;
        let refusal = null;
        if (pending.length > 0) {
            const { getScoringQueue } = require('../services/jobs');
            const applicationIds = pending.map((a) => a.id);
            const items = await prisma.bulkUploadItem.findMany({ where: { applicationId: { in: applicationIds } }, select: { id: true, applicationId: true } });
            const itemOf = Object.fromEntries(items.map((i) => [i.applicationId, i.id]));
            for (const id of applicationIds) {
                // Null only when the demo refuses to score.
                const queued = await getScoringQueue().enqueueScore({ applicationId: id, bulkItemId: itemOf[id] || null, onRefused: (err) => { refusal = err; } });
                if (queued !== null) scoringStarted += 1;
            }
        }

        res.json({
            rubric: await runner().getRubric(jobId),
            frozen: { version: frozen.version, frozenAt: frozen.frozenAt },
            scoringStarted,
            notScored: pending.length - scoringStarted,
            ...(refusal && { code: refusal.code, message: refusal.message }),
        });
    } catch (err) {
        fail(res, err, 'freezeRubric');
    }
};

// POST /api/screening/jobs/:jobId/rubric/params
//
// One recruiter instruction (include / exclude / update_baseline / update_p0 /
// free-form), appended to a log the synthesis step replays in full — so later
// preferences accumulate rather than overwriting earlier ones.
const addRecruiterParam = async (req, res) => {
    try {
        if (!(await guardJob(req, res, req.params.jobId))) return;
        await runner().addRecruiterParam({
            jobId: req.params.jobId,
            actorId: actorOf(req),
            param: req.body?.param,
        });
        res.json({ recorded: true });
    } catch (err) {
        fail(res, err, 'addRecruiterParam');
    }
};

// POST /api/screening/jobs/:jobId/rubric/synthesize
//
// Rebuild the rubric from the recruiter's accumulated instructions plus every
// human decision recorded on candidates so far. Produces a NEW DRAFT — the
// freeze gate is never bypassed — and anything the newest input does not touch
// comes back byte-identical.
const synthesizeRubric = async (req, res) => {
    try {
        if (!(await guardJob(req, res, req.params.jobId))) return;
        const result = await runner().synthesizeForJob({
            jobId: req.params.jobId,
            actorId: actorOf(req),
        });
        res.json({
            rubric: await runner().getRubric(req.params.jobId),
            warnings: result.warnings || [],
            synthesisNotes: result.synthesisNotes || null,
        });
    } catch (err) {
        fail(res, err, 'synthesizeRubric');
    }
};

// GET /api/screening/review-queue?jobId=
const getReviewQueue = async (req, res) => {
    try {
        if (req.query.jobId) {
            if (!(await guardJob(req, res, req.query.jobId))) return;
        } else if (await getAllocatedCompanyIds(req.user) !== null) {
            // A cross-job queue is an internal-staff view. Anyone scoped to a
            // set of companies asks per job.
            return res.status(400).json({ error: 'jobId is required.' });
        }
        res.json(await runner().reviewQueue({ jobId: req.query.jobId || undefined }));
    } catch (err) {
        fail(res, err, 'getReviewQueue');
    }
};

// POST /api/screening/scores/:scoreId/review
//
// Keyed by the SCORE, not the application: a candidate re-screened after a rubric
// change has several scores and only one of them is the one being decided.
const recordReview = async (req, res) => {
    try {
        if (!(await guardJob(req, res, await jobIdOfScore(req.params.scoreId)))) return;
        const { decision, note } = req.body || {};
        if (!['approve', 'reject', 'hold'].includes(String(decision))) {
            return res.status(400).json({ error: 'decision must be one of: approve, reject, hold.' });
        }
        const updated = await runner().recordReview({
            scoreId: req.params.scoreId,
            actorId: actorOf(req),
            decision,
            note: note || null,
        });
        res.json({ reviewed: true, scoreId: updated.id });
    } catch (err) {
        fail(res, err, 'recordReview');
    }
};

// GET /api/screening/jobs/:jobId/adverse-impact
//
// Four-fifths analysis over recruiter-supplied cohorts. Cohorts are never
// inferred; an application without one is excluded and counted.
const getAdverseImpact = async (req, res) => {
    try {
        if (!(await guardJob(req, res, req.params.jobId))) return;
        res.json(await runner().adverseImpactForJob({ jobId: req.params.jobId }));
    } catch (err) {
        fail(res, err, 'getAdverseImpact');
    }
};

// PATCH /api/screening/applications/:applicationId/cohort  { cohort }
const setCohort = async (req, res) => {
    try {
        if (!(await guardJob(req, res, await jobIdOfApplication(req.params.applicationId)))) return;
        const { cohort } = req.body || {};
        res.json(await runner().setApplicationCohort({
            applicationId: req.params.applicationId,
            actorId: actorOf(req),
            cohort,
        }));
    } catch (err) {
        fail(res, err, 'setCohort');
    }
};

// GET /api/screening/scores/:scoreId/audit — the arithmetic behind one score.
const getScoreAudit = async (req, res) => {
    try {
        if (!(await guardJob(req, res, await jobIdOfScore(req.params.scoreId)))) return;
        res.json(await runner().scoreAudit({ scoreId: req.params.scoreId }));
    } catch (err) {
        fail(res, err, 'getScoreAudit');
    }
};

module.exports = {
    getAdverseImpact,
    setCohort,
    getScoreAudit,
    getRubric,
    compileRubric,
    getCompileJob,
    updateRubricRules,
    freezeRubric,
    addRecruiterParam,
    synthesizeRubric,
    getReviewQueue,
    recordReview,
};
