/**
 * Job access, tested at the routes rather than at the rule.
 *
 * utils/jobAccess.test.js pins the decision (who may act on which job). It cannot
 * see the enforcement, which is one `guardJob(...)` line per handler: roleGuard on
 * screeningRoutes.js says a company_hr may shape a rubric, and says nothing about
 * which company's.
 *
 * So this drives every exported handler of the screening controller, plus the
 * per-candidate rescore, as a company_hr at another company's job by id, and
 * asserts the request is refused before the runner is reached. The completeness
 * check at the bottom is the half that catches a new unguarded endpoint: a handler
 * that is not in the table below fails the test rather than shipping unscoped.
 *
 * Neither controller takes its dependencies by injection, so the two modules that
 * touch a database are replaced in the require cache before the controllers load.
 * utils/jobAccess and utils/staffCompanyHelper are the real ones, because the point is
 * that the routes consult them.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const JOBS = {
    // status/screeningQuestions are here only for manualUpload's own full-row
    // lookup (the guard's internal lookup uses its own narrow `select`, so it
    // never sees these) — manualUpload 400s on a non-published job before the
    // guard result would even matter.
    'job-a': { id: 'job-a', companyId: 'company-a', groupId: 'group-1', status: 'published', screeningQuestions: null },
    'job-b': { id: 'job-b', companyId: 'company-b', groupId: 'group-9', status: 'published', screeningQuestions: null },
};
const APPLICATIONS = { 'app-a': { jobId: 'job-a' } };
// Unscored applications sitting on job-a, which belongs to company A.
const PENDING = {
    'job-a': [{
        id: 'app-pending-a',
        jobId: 'job-a',
        submissionSource: 'portal',
        questionnaireAnswers: null,
        job: { id: 'job-a', screeningQuestions: null },
    }],
};
const SCORES = { 'score-a': { application: { jobId: 'job-a' } } };

const fakePrisma = {
    job: { findUnique: async ({ where }) => JOBS[where.id] || null },
    application: {
        // jobAccess reads `.jobId`; atsController re-reads the scored row from the
        // same call. One object answers both.
        findUnique: async ({ where }) => (APPLICATIONS[where.id]
            ? { ...APPLICATIONS[where.id], atsScore: 88, atsBreakdown: null, matchedSkills: null, missingSkills: null, aiSummary: null, status: 'screening' }
            : null),
        // The batch rescore asks for a job's unscored applications. It has to come
        // back non-empty, or the handler answers "nothing to score" and a missing
        // company guard looks the same as a working one.
        findMany: async ({ where } = {}) => (where && where.atsScore === null
            ? (PENDING[where.jobId] || [])
            : []),
        // manualUpload's own "does this candidate already have an application on
        // this job" check — always empty here, so a refused request's absence of
        // a create is the guard, not a pre-existing row it bailed out on anyway.
        findFirst: async () => null,
        create: async ({ data }) => ({ id: 'app-manual-1', ...data }),
    },
    candidateScore: { findUnique: async ({ where }) => SCORES[where.id] || null },
    // manualUpload always looks up the candidate by email before deciding
    // create-vs-update; null keeps every call on the "new candidate" branch so a
    // refused request can be told apart from an allowed one by whether create ran.
    candidate: {
        findUnique: async () => null,
        create: async ({ data }) => ({ id: 'cand-manual-1', ...data }),
    },
    activityLog: { create: async () => ({}) },
    staff: {
        findUnique: async ({ where }) => ({ id: where.id || 'u-rm', companyId: 'company-b', companyIds: JSON.stringify(['company-b']), companyName: null }),
        update: async () => ({}),
    },
    company: { findMany: async () => [] },
    // freezeRubric looks up which pending applications already have a
    // BulkUploadItem (so it can attach that id to the enqueued job) — none of
    // these fixtures came through the bulk-upload path.
    bulkUploadItem: { findMany: async () => [] },
    // getCompileJob reads the ScoringJob row itself rather than going through the
    // runner: the compile is async and this row is the only place its outcome lives.
    // One row, on job-a, so the OWNER/OUTSIDER split below still turns on jobAccess and
    // not on which row exists.
    scoringJob: {
        findUnique: async ({ where }) => (where.id === 'compile-job-a'
            ? { id: 'compile-job-a', kind: 'compile', jobId: 'job-a', status: 'done', result: { version: 2 }, lastError: null }
            : null),
        // POST /ats/score returns an in-flight scoring job instead of starting
        // another; none is in flight in these fixtures.
        findFirst: async () => null,
    },
};

const REPLIES = {
    getRubric: { id: 'rubric-1', jobId: 'job-a' },
    compileForJob: { reused: false },
    updateRubric: { applied: true, requiresConfirmation: false },
    freezeRubric: { version: 3, frozenAt: new Date('2026-09-17T00:00:00Z') },
    addRecruiterParam: { recorded: true },
    synthesizeForJob: { warnings: [] },
    reviewQueue: { items: [] },
    recordReview: { id: 'score-a' },
    adverseImpactForJob: { cohorts: [] },
    setApplicationCohort: { cohort: 'a' },
    scoreAudit: { steps: [] },
};

// Records every runner method the handler reaches, so "refused" can be asserted
// as "the engine was never asked", not merely as a status code.
const runnerCalls = [];
const fakeRunner = new Proxy({}, {
    get: (_target, name) => async (...args) => {
        runnerCalls.push({ name, args });
        return REPLIES[name] ?? {};
    },
});

const scoreCalls = [];
const compileCalls = [];

const stub = (relative, exports) => {
    const filename = require.resolve(relative);
    const mod = new Module(filename, null);
    mod.filename = filename;
    mod.loaded = true;
    mod.exports = exports;
    require.cache[filename] = mod;
};

stub('../utils/prismaClient', fakePrisma);
stub('../services/screeningBridge', { getServices: () => ({ screeningRunner: fakeRunner }) });
stub('./applicationController', {
    processATSScore: async (id) => { scoreCalls.push(id); return { status: 'scored', applicationId: id }; },
});
// batchScoreJob/manualUpload/bulkCommit enqueue a durable ScoringJob row per
// application (services/jobs/scoringQueue.js) rather than calling processATSScore.
// scoreCalls is the record of "scoring was triggered for this application id",
// populated by the enqueue call, which is what these assertions need: was the refused
// request kept from starting any scoring at all.
// compileRubric only enqueues a compile job too, and compileCalls is the same kind of
// record: was a compile actually started for this refused/allowed request.
stub('../services/jobs', {
    getScoringQueue: () => ({
        enqueueScore: async ({ applicationId }) => { scoreCalls.push(applicationId); return {}; },
        enqueueCompile: async ({ jobId }) => { compileCalls.push(jobId); return { id: 'compile-job-a' }; },
    }),
});

const ctrl = require('./screeningRubricController');
const atsCtrl = require('./atsController');

// A company_hr at company B. Job `job-a` belongs to company A.
const OUTSIDER = { userId: 'u-b', role: 'company_hr', companyId: 'company-b' };
// The same role at the owning company, for the other direction.
const OWNER = { userId: 'u-a', role: 'company_hr', companyId: 'company-a', groupId: 'group-1' };
// Inside the owning company, but a different group.
const OTHER_GROUP = { userId: 'u-g', role: 'company_hr', companyId: 'company-a', groupId: 'group-2' };
// Internal staff allocated to company B only (allocation branch, not the
// company-id branch).
const ALLOCATED_ELSEWHERE = { userId: 'u-rm', role: 'recruitment_manager' };

/**
 * Every job-addressed handler on the screening controller, with the request that
 * addresses job-a, directly by jobId, or indirectly through an application or a
 * score id, which must resolve up to the job before the rule runs.
 */
const HANDLERS = {
    getRubric: () => ({ params: { jobId: 'job-a' } }),
    compileRubric: () => ({ params: { jobId: 'job-a' }, body: {} }),
    // The compile-job row itself is on job-a regardless of who asks — the guard
    // has to come from job-a's own company, not from which row exists.
    getCompileJob: () => ({ params: { id: 'compile-job-a' } }),
    updateRubricRules: () => ({ params: { jobId: 'job-a' }, body: { ruleUpdates: [] } }),
    freezeRubric: () => ({ params: { jobId: 'job-a' }, body: {} }),
    addRecruiterParam: () => ({ params: { jobId: 'job-a' }, body: { param: { kind: 'include', text: 'x' } } }),
    synthesizeRubric: () => ({ params: { jobId: 'job-a' }, body: {} }),
    getAdverseImpact: () => ({ params: { jobId: 'job-a' } }),
    getReviewQueue: () => ({ params: {}, query: { jobId: 'job-a' } }),
    recordReview: () => ({ params: { scoreId: 'score-a' }, body: { decision: 'approve' } }),
    getScoreAudit: () => ({ params: { scoreId: 'score-a' } }),
    setCohort: () => ({ params: { applicationId: 'app-a' }, body: { cohort: 'a' } }),
};

const fakeRes = () => ({
    code: 200,
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
});

const call = async (handler, user, req) => {
    runnerCalls.length = 0;
    scoreCalls.length = 0;
    compileCalls.length = 0;
    const res = fakeRes();
    await handler({ params: {}, query: {}, body: {}, ...req, user }, res);
    return { res, runnerCalls: [...runnerCalls], scoreCalls: [...scoreCalls], compileCalls: [...compileCalls] };
};

test('every screening handler refuses another company\'s job by id, before the engine is asked', async () => {
    for (const [name, buildReq] of Object.entries(HANDLERS)) {
        const { res, runnerCalls: reached, compileCalls: compiled } = await call(ctrl[name], OUTSIDER, buildReq());
        assert.equal(res.code, 403, `${name} let a company_hr at another company through (status ${res.code})`);
        assert.deepEqual(reached, [], `${name} reached the runner on a refused request: ${reached.map((c) => c.name).join(', ')}`);
        assert.deepEqual(compiled, [], `${name} enqueued a compile on a refused request`);
        assert.match(String(res.body?.error || ''), /Access denied/, `${name} must say why`);
    }
});

test('the per-candidate rescore refuses another company\'s candidate by application id', async () => {
    // The rescore is a write: a company_hr who cannot read a rubric must not be able
    // to trigger a scoring run against it either.
    const { res, scoreCalls: scored } = await call(atsCtrl.scoreApplication, OUTSIDER, { params: { applicationId: 'app-a' } });
    assert.equal(res.code, 403);
    assert.deepEqual(scored, [], 'a refused rescore must not score anybody');
});

// compileRubric answers 202 and only enqueues; the worker calls the runner later
// (services/jobs/index.js). getCompileJob answers from the ScoringJob row directly.
// Both need a different "did this actually do something, not just fall through a guard
// that refuses everyone" check than the rest of the table, which all call the runner
// synchronously.
const EXPECTED_STATUS = { compileRubric: 202 };
const reachedEngine = (name, reached, compiled, res) => {
    if (name === 'compileRubric') return compiled.length > 0;
    if (name === 'getCompileJob') return res.body && res.body.status !== undefined;
    return reached.length > 0;
};

test('the same handlers serve the company that owns the job', async () => {
    // The other direction, so a guard that refuses everything cannot pass the
    // test above.
    for (const [name, buildReq] of Object.entries(HANDLERS)) {
        const { res, runnerCalls: reached, compileCalls: compiled } = await call(ctrl[name], OWNER, buildReq());
        assert.equal(res.code, EXPECTED_STATUS[name] || 200, `${name} refused the owning company: ${JSON.stringify(res.body)}`);
        assert.ok(reachedEngine(name, reached, compiled, res), `${name} answered without asking the engine`);
    }

    const rescore = await call(atsCtrl.scoreApplication, OWNER, { params: { applicationId: 'app-a' } });
    assert.equal(rescore.res.code, 200);
    assert.deepEqual(rescore.scoreCalls, ['app-a']);
});

test('the routes apply the whole rule: group and allocation, not just the company id', async () => {
    // Two branches a guard that compared `user.companyId === job.companyId`
    // inline would miss, which is why the handlers call jobAccess rather than
    // re-deciding.
    const grouped = await call(ctrl.getRubric, OTHER_GROUP, { params: { jobId: 'job-a' } });
    assert.equal(grouped.res.code, 403);
    assert.match(grouped.res.body.error, /another group/);
    assert.deepEqual(grouped.runnerCalls, []);

    const allocated = await call(ctrl.getRubric, ALLOCATED_ELSEWHERE, { params: { jobId: 'job-a' } });
    assert.equal(allocated.res.code, 403);
    assert.match(allocated.res.body.error, /not allocated to/);
    assert.deepEqual(allocated.runnerCalls, []);

    const rescore = await call(atsCtrl.scoreApplication, ALLOCATED_ELSEWHERE, { params: { applicationId: 'app-a' } });
    assert.equal(rescore.res.code, 403);
    assert.deepEqual(rescore.scoreCalls, []);
});

test('a recruiter admitted to the read/review routes still only reaches their own companies\' jobs', async () => {
    // routes/screeningRoutes.js lets a recruiter past the role guard on these
    // four (routes/screeningRoutes.test.js). That widens who, not which job: a
    // recruiter allocated to company B must meet the same refusal as anyone else
    // at company A's rubric, queue and scores, and cannot ask for every job at once.
    const RECRUITER_ELSEWHERE = { userId: 'u-rec', role: 'recruiter' };
    for (const name of ['getRubric', 'getReviewQueue', 'getScoreAudit', 'recordReview']) {
        const { res, runnerCalls: reached } = await call(ctrl[name], RECRUITER_ELSEWHERE, HANDLERS[name]());
        assert.equal(res.code, 403, `${name} let a recruiter allocated elsewhere through (status ${res.code})`);
        assert.match(String(res.body?.error || ''), /not allocated to/);
        assert.deepEqual(reached, [], `${name} reached the runner for a recruiter allocated elsewhere`);
    }
    const crossJob = await call(ctrl.getReviewQueue, RECRUITER_ELSEWHERE, { query: {} });
    assert.equal(crossJob.res.code, 400);
    assert.deepEqual(crossJob.runnerCalls, []);
});

test('the batch rescore refuses another company\'s job; the role guard on the route is not a company guard', async () => {
    // POST /api/ats/batch-score/:jobId is roleGuard'd to hr_admin, super_admin and
    // recruitment_manager. A recruitment_manager is company-scoped by allocation, so the
    // handler also has to check the company: one allocated only to company B must not start
    // a scoring run over the applications on company A's job by id.
    const allocatedElsewhere = await call(atsCtrl.batchScoreJob, ALLOCATED_ELSEWHERE, { params: { jobId: 'job-a' } });
    assert.equal(allocatedElsewhere.res.code, 403);
    assert.deepEqual(allocatedElsewhere.scoreCalls, [], 'a refused batch must not score anybody');

    const outsider = await call(atsCtrl.batchScoreJob, OUTSIDER, { params: { jobId: 'job-a' } });
    assert.equal(outsider.res.code, 403);
    assert.deepEqual(outsider.scoreCalls, []);

    // The other direction, so a guard that refuses everyone cannot pass: the
    // owning company still gets its batch, and it still reaches the scorer.
    const owner = await call(atsCtrl.batchScoreJob, OWNER, { params: { jobId: 'job-a' } });
    assert.equal(owner.res.code, 200, JSON.stringify(owner.res.body));
    assert.deepEqual(owner.scoreCalls, ['app-pending-a']);
});

test('a company-scoped user cannot ask for the cross-job review queue', async () => {
    // The one handler where "no job id" is a request for every job at once. A
    // user who is scoped to companies has to name the job so the rule can run.
    const { res, runnerCalls: reached } = await call(ctrl.getReviewQueue, OUTSIDER, { query: {} });
    assert.equal(res.code, 400);
    assert.deepEqual(reached, []);
});

test('a new screening handler cannot ship without a scoping case here', async () => {
    // An unscoped route can come from adding an endpoint, not only from deleting a
    // guard. Every export is job-, application- or score-addressed, so every
    // export belongs in HANDLERS above, and once it is there the refusal
    // assertions apply to it.
    assert.deepEqual(Object.keys(ctrl).sort(), Object.keys(HANDLERS).sort());
});

/**
 * The same completeness check for atsController.
 *
 * The table above only covers `ctrl` (screeningRubricController). atsController is a
 * separate module with its own job-addressed handlers. manualUpload, for example, sits
 * on the candidate-intake path: recruiter and recruitment_manager are both scoped by
 * allocation rather than by role, so without a guardJob call either could attach a
 * candidate, resume and all, to a job outside their allocation.
 *
 * Two exports are named as exceptions rather than silently matched. parseResume takes
 * no jobId at all: it only extracts text from an uploaded file.
 * createApplicationFromResume is not an Express (req, res) handler; manualUpload and
 * bulkCommit call it directly after their own guardJob. Every other export must be in
 * ATS_HANDLERS.
 */
const ATS_NOT_JOB_ADDRESSED = ['parseResume', 'createApplicationFromResume'];
const ATS_HANDLERS = {
    scoreApplication: () => ({ params: { applicationId: 'app-a' } }),
    batchScoreJob: () => ({ params: { jobId: 'job-a' } }),
    manualUpload: () => ({
        params: {},
        body: { jobId: 'job-a', candidateName: 'Cross Company Candidate', candidateEmail: 'cross-company-candidate@example.com' },
    }),
    bulkParse: () => ({ params: {}, body: { jobId: 'job-a' }, files: [] }),
    bulkCommit: () => ({ params: { batchId: 'batch-a' }, body: { rows: [] } }),
    bulkStatus: () => ({ params: { batchId: 'batch-a' } }),
    bulkRetry: () => ({ params: { batchId: 'batch-a' } }),
    // Behavioural coverage (does it actually refuse, does it actually 409 on
    // an unscored application, does the filename sanitizer hold under attack)
    // lives in candidateReportRoute.test.js and candidateReportDownload.test.js.
    // This entry only keeps the completeness assertion below honest about
    // every job-addressed atsController export having a scoping case here.
    downloadCandidateReport: () => ({ params: { applicationId: 'app-a' } }),
};

test('a new atsController endpoint cannot ship without a scoping case here', () => {
    const jobAddressed = Object.keys(atsCtrl).filter((name) => !ATS_NOT_JOB_ADDRESSED.includes(name));
    assert.deepEqual(jobAddressed.sort(), Object.keys(ATS_HANDLERS).sort());
});

test('manual upload refuses another company\'s job', async () => {
    const req = ATS_HANDLERS.manualUpload();

    const allocatedElsewhere = await call(atsCtrl.manualUpload, ALLOCATED_ELSEWHERE, req);
    assert.equal(allocatedElsewhere.res.code, 403, JSON.stringify(allocatedElsewhere.res.body));
    assert.deepEqual(allocatedElsewhere.scoreCalls, [], 'a refused upload must never trigger ATS scoring');

    const outsider = await call(atsCtrl.manualUpload, OUTSIDER, req);
    assert.equal(outsider.res.code, 403, JSON.stringify(outsider.res.body));
    assert.deepEqual(outsider.scoreCalls, []);

    // The other direction, so a guard that refuses everyone cannot pass: the
    // owning company still gets the candidate in, and scoring still starts —
    // matching the batch rescore's shape above.
    const owner = await call(atsCtrl.manualUpload, OWNER, req);
    assert.equal(owner.res.code, 201, JSON.stringify(owner.res.body));
    assert.deepEqual(owner.scoreCalls, ['app-manual-1']);
});
