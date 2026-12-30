const { jsonSafeColumns } = require('../jsonSafe');

// Every Json column a score write carries. db/jsonSafe.test.js checks both lists
// against schema.prisma, so a column added later cannot silently skip the guard.
const SCORE_JSON_COLUMNS = [
  'summaryJson', 'resumeQualityJson', 'integrityJson', 'lensJson', 'modelInfo',
  'scoreMetricsJson', 'modelReportedJson', 'gateJson', 'edgeCaseFlags', 'secondOpinionJson',
];
const EVIDENCE_JSON_COLUMNS = ['reviewReasons'];

function createScreeningRepository(db) {
  return {
    // ── Rubric versions ──────────────────────────────────────────────────────
    latestRubric: (jobId) =>
      db.rubricVersion.findFirst({
        where: { jobId },
        orderBy: { version: 'desc' },
        include: { rules: { orderBy: { ruleId: 'asc' } } },
      }),

    /// The rubric candidates are actually scored against: the newest FROZEN one.
    /// A draft must never score anyone — that human gate is the whole point.
    frozenRubric: (jobId) =>
      db.rubricVersion.findFirst({
        where: { jobId, status: 'frozen' },
        orderBy: { version: 'desc' },
        include: { rules: { orderBy: { ruleId: 'asc' } } },
      }),

    rubricById: (id) =>
      db.rubricVersion.findUnique({ where: { id }, include: { rules: true } }),

    createRubric: (data, rules) =>
      db.rubricVersion.create({
        data: { ...data, rules: { create: rules } },
        include: { rules: true },
      }),

    updateRubric: (id, data) => db.rubricVersion.update({ where: { id }, data }),

    /// Back-fills the rubric version on the usage rows of the compile or
    /// synthesis that produced it. Only rows still unattributed.
    attributeUsageToRubric: (correlationId, rubricVersionId) =>
      db.aiUsageLog.updateMany({
        where: { correlationId, rubricVersionId: null },
        data: { rubricVersionId },
      }),

    updateRule: (id, data) => db.rubricRule.update({ where: { id }, data }),

    /// Never deletes. A superseded rubric is still referenced by the scores it
    /// produced, and deleting it would orphan real hiring decisions.
    supersedePreviousRubrics: (jobId, exceptId) =>
      db.rubricVersion.updateMany({
        where: { jobId, id: { not: exceptId }, status: { not: 'superseded' } },
        data: { status: 'superseded' },
      }),

    // ── Runs ─────────────────────────────────────────────────────────────────
    createRun: (data) => db.screeningRun.create({ data }),
    runById: (id) => db.screeningRun.findUnique({ where: { id } }),
    updateRun: (id, data) => db.screeningRun.update({ where: { id }, data }),

    latestRunForJob: (jobId) =>
      db.screeningRun.findFirst({ where: { jobId }, orderBy: { createdAt: 'desc' } }),

    /// An unfinished run for this job, if there is one. Used to refuse starting a
    /// second batch over the same candidates — see batchScorer.start.
    activeRunForJob: (jobId) =>
      db.screeningRun.findFirst({
        where: { jobId, status: { in: ['queued', 'running'] } },
        orderBy: { createdAt: 'desc' },
      }),

    /// A run that is stopped but not finished. Kept separate from
    /// activeRunForJob because a paused run must NOT block starting a fresh one
    /// the way a live one does — but it does need to be findable, or a recruiter
    /// who paused yesterday has no way back to it.
    resumableRunForJob: (jobId) =>
      db.screeningRun.findFirst({
        where: { jobId, status: 'paused' },
        orderBy: { createdAt: 'desc' },
      }),

    /**
     * The candidates a paused run has not yet scored.
     *
     * Derived from the database, never from the in-memory queue, which dies with its
     * process. "Which applications for this job have no score under this run?" is
     * answerable from rows alone, so a paused run survives a redeploy.
     *
     * Scoped by runId rather than by application, so a candidate scored under an
     * earlier run is still scored again by this one. That is a re-run, and
     * silently skipping them would make a re-run mean something different from
     * what the recruiter asked for.
     */
    unscoredForRun: async (runId, jobId) => {
      const scored = await db.candidateScore.findMany({
        where: { screeningRunId: runId },
        select: { applicationId: true },
      });
      const done = new Set(scored.map((s) => s.applicationId));
      const applications = await db.application.findMany({
        where: { jobId },
        orderBy: { createdAt: 'desc' },
      });
      return applications.filter((a) => !done.has(a.id));
    },

    /**
     * Runs a person should still be told about.
     *
     * A batch is a row in this table that keeps advancing while the user is on another
     * screen, so the client needs a way to find it again when they come back.
     *
     * Returns anything still live, plus anything that finished recently enough
     * that its completion is still news.
     */
    trackableRuns: ({ finishedSince } = {}) =>
      db.screeningRun.findMany({
        where: {
          OR: [
            { status: { in: ['queued', 'running', 'paused'] } },
            ...(finishedSince ? [{ status: { in: ['completed', 'failed', 'cancelled'] }, finishedAt: { gte: finishedSince } }] : []),
          ],
        },
        orderBy: { createdAt: 'desc' },
        take: 25,
        include: { job: { select: { id: true, title: true } } },
      }),

    /// Read fresh on every item so a kill switch flipped mid-batch is seen.
    isCancelRequested: async (id) => {
      const run = await db.screeningRun.findUnique({ where: { id }, select: { cancelRequested: true } });
      return Boolean(run && run.cancelRequested);
    },

    /// Both stop flags in one read, so a worker checking between items makes ONE
    /// query rather than two. Which flag is set decides where the run settles:
    /// cancelled is terminal, paused is resumable.
    stopStateOf: async (id) => {
      const run = await db.screeningRun.findUnique({
        where: { id },
        select: { cancelRequested: true, pauseRequested: true },
      });
      if (!run) return { cancel: false, pause: false };
      return { cancel: Boolean(run.cancelRequested), pause: Boolean(run.pauseRequested) };
    },

    // ── Scores ───────────────────────────────────────────────────────────────
    /// Json columns go through jsonSafe first: Prisma rejects an undefined inside a
    /// JSON array, and one stray undefined must not cost a paid score its save.
    createScore: (data, evidence) =>
      db.candidateScore.create({
        data: {
          ...jsonSafeColumns(data, SCORE_JSON_COLUMNS),
          evidence: { create: Array.isArray(evidence) ? evidence.map((e) => jsonSafeColumns(e, EVIDENCE_JSON_COLUMNS)) : evidence },
        },
        include: { evidence: true },
      }),

    latestScoreForApplication: (applicationId) =>
      db.candidateScore.findFirst({
        where: { applicationId },
        orderBy: { createdAt: 'desc' },
        include: { evidence: true, rubricVersion: { include: { rules: true } } },
      }),

    // The Application relation is `candidate`, not `user`: select it the
    // same way and remap the key so callers can read `.application.user`.
    scoresForJob: async (jobId) => {
      const rows = await db.candidateScore.findMany({
        where: { application: { jobId } },
        orderBy: { createdAt: 'desc' },
        include: { application: { include: { candidate: { select: { id: true, name: true, email: true } } } } },
      });
      return rows.map(({ application, ...score }) => {
        const { candidate, ...appRest } = application;
        return { ...score, application: { ...appRest, user: candidate } };
      });
    },

    /// The human-in-the-loop exit. Everything the gates could not settle.
    ///
    /// Deduplicated to the LATEST score per application. Re-scoring a candidate
    /// (a rubric change, a batch re-run) writes a new row rather than mutating the
    /// old one, because historical decisions must stay auditable — but a recruiter
    /// seeing the same person listed three times has a queue they stop trusting.
    /// The old rows remain in the table; they are just not queued twice.
    /// @param {object} [opts]
    /// @param {string} [opts.jobId] restrict the queue to one job. Filtering by job
    ///   is safe to do in the query — an application belongs to exactly one job, so
    ///   it cannot change which row is "latest" for any application.
    reviewQueue: async ({ jobId } = {}) => {
      // Take the LATEST score per application FIRST, then ask whether that one
      // needs review. Filtering before deduplicating is subtly wrong: reviewing
      // a candidate's newest score would let an older, still-unreviewed row
      // resurface as "the latest unreviewed", so the candidate reappears in the
      // queue no matter how many times a human actions them.
      const latest = await db.candidateScore.findMany({
        where: jobId ? { application: { jobId } } : undefined,
        orderBy: { createdAt: 'desc' },
        distinct: ['applicationId'],
        // Evidence is deliberately NOT loaded. The queue shows the summary; the
        // per-rule quotes are verbatim candidate text and belong on the one
        // candidate's own screen, not shipped for every row of a work list.
        include: {
          application: {
            select: {
              id: true,
              jobId: true,
              candidate: { select: { id: true, name: true, email: true } },
              job: { select: { id: true, title: true } },
            },
          },
        },
      });

      return latest
        .filter((score) => score.needsHumanReview && !score.reviewedAt)
        .map(({ application, ...score }) => {
          const { candidate, ...appRest } = application;
          return { ...score, application: { ...appRest, user: candidate } };
        })
        // Oldest-waiting first: the queue is a work list, not a newsfeed.
        .sort((a, b) => a.createdAt - b.createdAt);
    },

    scoreById: (id) => db.candidateScore.findUnique({ where: { id } }),
    scoreWithEvidence: (id) => db.candidateScore.findUnique({
      where: { id },
      include: { evidence: true, rubricVersion: { include: { rules: true } } },
    }),

    markReviewed: (id, data) => db.candidateScore.update({ where: { id }, data }),

    // ── Decision log (append-only) ───────────────────────────────────────────
    log: (data) => db.screeningDecisionLog.create({ data }),

    logsForApplication: (applicationId) =>
      db.screeningDecisionLog.findMany({ where: { applicationId }, orderBy: { createdAt: 'desc' } }),

    /// Full decision-log history for a job, oldest first — the source the synthesis
    /// loop replays to accumulate every recruiter parameter and review across all
    /// iterations. Optionally filtered to a single action (e.g. 'recruiter_param').
    logsForJob: (jobId, action = null) =>
      db.screeningDecisionLog.findMany({
        where: { jobId, ...(action ? { action } : {}) },
        orderBy: { createdAt: 'asc' },
      }),
  };
}

module.exports = { createScreeningRepository, SCORE_JSON_COLUMNS, EVIDENCE_JSON_COLUMNS };
