/**
 * Thin Prisma access for AiUsageLog. No business logic — aggregation lives in
 * services/ai/usageStats.js so it can be tested without a database.
 */

function createAiUsageRepository(db) {
  return {
    create: (data) => db.aiUsageLog.create({ data }),

    /**
     * Rows in a window. `since === null` means everything ever.
     *
     * Deliberately capped. This feeds a dashboard, and an unbounded findMany over a
     * table that grows by one row per model call is a query that works fine for a
     * month and then takes the page down.
     */
    listSince: (since, { take = 20000 } = {}) =>
      db.aiUsageLog.findMany({
        where: since ? { createdAt: { gte: since } } : undefined,
        orderBy: { createdAt: 'desc' },
        take,
      }),

    /** One page of the raw call log, newest first. */
    page: async ({ since, feature, jobId, applicationId, outcome, skip = 0, take = 25 }) => {
      const where = {
        ...(since ? { createdAt: { gte: since } } : {}),
        ...(feature ? { feature } : {}),
        ...(jobId ? { jobId } : {}),
        ...(applicationId ? { applicationId } : {}),
        ...(outcome ? { outcome } : {}),
      };
      const [rows, total] = await Promise.all([
        db.aiUsageLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take }),
        db.aiUsageLog.count({ where }),
      ]);
      return { rows, total };
    },

    /**
     * Spend grouped by what it was spent on.
     *
     * "For which job" and "for which candidate" are the questions someone actually asks
     * when a bill looks wrong, and answering them needs the names, which live in other
     * tables.
     *
     * Two grouped queries plus one lookup each, rather than a join per row.
     */
    attribution: async ({ since } = {}) => {
      // Rupees only: estimatedCostUsd stays in the table as the audit column and is not
      // part of what the screen reads.
      const where = since ? { createdAt: { gte: since } } : {};

      const [byJob, byApplication] = await Promise.all([
        db.aiUsageLog.groupBy({
          by: ['jobId'],
          where: { ...where, jobId: { not: null } },
          _count: { _all: true },
          _sum: { estimatedCostInr: true, totalTokens: true },
        }),
        db.aiUsageLog.groupBy({
          by: ['applicationId'],
          where: { ...where, applicationId: { not: null } },
          _count: { _all: true },
          _sum: { estimatedCostInr: true, totalTokens: true },
        }),
      ]);

      const [jobs, applications] = await Promise.all([
        db.job.findMany({
          where: { id: { in: byJob.map((r) => r.jobId) } },
          select: { id: true, title: true },
        }),
        db.application.findMany({
          where: { id: { in: byApplication.map((r) => r.applicationId) } },
          select: {
            id: true,
            resumeFileName: true,
            // The Application relation is `candidate`, not `user`.
            candidate: { select: { name: true, email: true } },
            job: { select: { id: true, title: true } },
          },
        }),
      ]);

      return {
        byJob,
        byApplication,
        jobs,
        applications: applications.map(({ candidate, ...rest }) => ({ ...rest, user: candidate })),
      };
    },

    /** Spend split by what became of the call. A failed call still costs money. */
    byOutcome: ({ since } = {}) =>
      db.aiUsageLog.groupBy({
        by: ['outcome'],
        where: since ? { createdAt: { gte: since } } : {},
        _count: { _all: true },
        _sum: { estimatedCostInr: true, totalTokens: true },
      }),
  };
}

module.exports = { createAiUsageRepository };
