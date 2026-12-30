const { isPipelineBucketKey, bucketFor } = require('../../services/application/pipelineBucket');

/**
 * Field and relation names differ between the screening pipeline and the Application
 * model. They are adapted here so everything above the repository uses one vocabulary:
 *
 *   pipeline name           column or relation in schema.prisma
 *   userId               -> candidateId
 *   user (relation)      -> candidate (relation, to the Candidate model)
 *   jobId_userId unique  -> no compound unique; use findFirst
 *   Note.body            -> Note.content
 *   questionnaireAnswers -> JSON-encoded string, not native Json
 *
 * parsedResumeJson/recruiterEnteredJson/candidateEnteredJson/
 * ingestionRefusalJson and ActivityLog.actor have the same name and shape on both
 * sides, so they need no adapting.
 */

const CANDIDATE_SUMMARY = { id: true, name: true, email: true, phone: true };
const JOB_SUMMARY = { id: true, title: true, department: true, location: true, status: true };

const LATEST_SCORE = {
  orderBy: { createdAt: 'desc' },
  take: 1,
  select: {
    id: true,
    rubricVersionId: true,
    modelInfo: true,
    classification: true,
    overallScore: true,
    p0Score: true,
    baselinePass: true,
    confidence: true,
    needsHumanReview: true,
    summaryJson: true,
    reviewedAt: true,
    createdAt: true,
    evidenceCoverage: true,
    coverageLimited: true,
  },
};

function parseJsonString(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function stringifyIfNeeded(value) {
  if (value === undefined) return undefined;
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

// Application row -> pipeline shape. Renames candidateId/candidate to
// userId/user, and any nested `candidate`/`author`/`actor` inclusion the
// same way, without disturbing fields that already match.
function applicationToDomain(row) {
  if (!row) return row;
  const { candidateId, candidate, questionnaireAnswers, ...rest } = row;
  const out = { ...rest };
  if (candidateId !== undefined) out.userId = candidateId;
  if (candidate !== undefined) out.user = candidate;
  if (questionnaireAnswers !== undefined) out.questionnaireAnswers = parseJsonString(questionnaireAnswers, []);
  if (Array.isArray(out.notes)) out.notes = out.notes.map(noteToDomain);
  return out;
}

function noteToDomain(row) {
  if (!row) return row;
  const { content, ...rest } = row;
  return { ...rest, body: content };
}

function applicationToRow(data) {
  if (!data) return data;
  const { userId, questionnaireAnswers, ...rest } = data;
  const row = { ...rest };
  if (userId !== undefined) row.candidateId = userId;
  if (questionnaireAnswers !== undefined) row.questionnaireAnswers = stringifyIfNeeded(questionnaireAnswers);
  return row;
}

function createApplicationRepository(db) {
  return {
    findById: async (id) =>
      applicationToDomain(await db.application.findUnique({
        where: { id },
        include: {
          candidate: { select: CANDIDATE_SUMMARY },
          job: { select: JOB_SUMMARY },
          scores: LATEST_SCORE,
          notes: {
            orderBy: { createdAt: 'desc' },
            take: 50,
            include: { author: { select: { id: true, name: true } } },
          },
          activities: {
            orderBy: { createdAt: 'desc' },
            take: 100,
            include: { actor: { select: { id: true, name: true } } },
          },
        },
      })),

    findByJobAndUser: async (jobId, userId) =>
      applicationToDomain(await db.application.findFirst({ where: { jobId, candidateId: userId } })),

    create: async (data) => applicationToDomain(await db.application.create({ data: applicationToRow(data) })),
    update: async (id, data) => applicationToDomain(await db.application.update({ where: { id }, data: applicationToRow(data) })),

    /// A candidate's own list deliberately carries NO score.
    listForCandidate: async (userId) =>
      (await db.application.findMany({
        where: { candidateId: userId },
        orderBy: { createdAt: 'desc' },
        include: { job: { select: JOB_SUMMARY } },
      })).map(applicationToDomain),

    listForJob: async (jobId) =>
      (await db.application.findMany({
        where: { jobId },
        orderBy: { createdAt: 'desc' },
        include: { candidate: { select: CANDIDATE_SUMMARY }, scores: LATEST_SCORE },
      })).map(applicationToDomain),

    listAll: async ({ status, pipelineStage, jobId, take } = {}) => {
      if (status && isPipelineBucketKey(status)) {
        const rows = await db.application.findMany({
          where: {
            ...(pipelineStage ? { pipelineStage } : {}),
            ...(jobId ? { jobId } : {}),
          },
          orderBy: { createdAt: 'desc' },
          include: {
            candidate: { select: CANDIDATE_SUMMARY },
            job: { select: JOB_SUMMARY },
            scores: LATEST_SCORE,
            reviewAssignments: { select: { stage: true, submittedAt: true } },
          },
        });
        return rows.filter((app) => bucketFor(app) === status)
          .map(({ reviewAssignments: _drop, ...rest }) => applicationToDomain(rest));
      }

      const STATUS_ALIASES = {
        on_hold: { status: 'in_progress' },
        closed: { status: { in: ['selected', 'rejected'] } },
      };
      const statusFilter = status && STATUS_ALIASES[status] ? STATUS_ALIASES[status] : (status ? { status } : {});

      return (await db.application.findMany({
        where: {
          ...statusFilter,
          ...(pipelineStage ? { pipelineStage } : {}),
          ...(jobId ? { jobId } : {}),
        },
        orderBy: { createdAt: 'desc' },
        ...(take ? { take } : {}),
        include: { candidate: { select: CANDIDATE_SUMMARY }, job: { select: JOB_SUMMARY }, scores: LATEST_SCORE },
      })).map(applicationToDomain);
    },

    dashboardRows: (({ jobId } = {}) =>
      db.application.findMany({
        where: jobId ? { jobId } : {},
        select: {
          id: true,
          status: true,
          pipelineStage: true,
          scores: { select: { id: true }, take: 1 },
          reviewAssignments: { select: { stage: true, submittedAt: true } },
        },
      })),

    addNote: async (data) => {
      const { applicationId, authorId, body } = data;
      const row = await db.note.create({ data: { applicationId, authorId, content: body } });
      return noteToDomain(row);
    },

    listNotes: async (applicationId) =>
      (await db.note.findMany({
        where: { applicationId },
        orderBy: { createdAt: 'desc' },
        include: { author: { select: { id: true, name: true, role: true } } },
      })).map(noteToDomain),

    // ── Reviewer assignments ─────────────────────────────────────────────────
    assignReviewer: ({ applicationId, reviewerId, stage, assignedById }) =>
      db.reviewAssignment.upsert({
        where: { applicationId_reviewerId_stage: { applicationId, reviewerId, stage } },
        create: { applicationId, reviewerId, stage, assignedById },
        update: { assignedById, submittedAt: null, feedback: null, recommendation: null },
        include: { reviewer: { select: { id: true, name: true, email: true, role: true } } },
      }),

    findAssignment: (applicationId, reviewerId, stage) =>
      db.reviewAssignment.findUnique({
        where: { applicationId_reviewerId_stage: { applicationId, reviewerId, stage } },
      }),

    submitReviewerFeedback: (id, data) =>
      db.reviewAssignment.update({ where: { id }, data }),

    listReviewsForReviewer: async (reviewerId) => {
      const assignments = await db.reviewAssignment.findMany({
        where: { reviewerId },
        orderBy: { createdAt: 'desc' },
        include: {
          application: {
            include: {
              candidate: { select: CANDIDATE_SUMMARY },
              job: { select: JOB_SUMMARY },
              scores: LATEST_SCORE,
            },
          },
        },
      });

      return assignments.map(({ application, ...assignment }) => {
        const app = applicationToDomain(application);
        return { ...app, candidate: app.user, myAssignment: assignment };
      });
    },

    listAssignments: (applicationId) =>
      db.reviewAssignment.findMany({
        where: { applicationId },
        include: { reviewer: { select: { id: true, name: true, email: true, role: true } } },
      }),

    // Append-only — there is deliberately no update or delete here.
    logActivity: (data) => db.activityLog.create({ data }),

    listActivities: (applicationId) =>
      db.activityLog.findMany({
        where: { applicationId },
        orderBy: { createdAt: 'desc' },
        include: { actor: { select: { id: true, name: true, role: true } } },
      }),
  };
}

module.exports = { createApplicationRepository };
