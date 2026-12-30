const { jobToDomain, jobToRow, toSelectClause } = require('./jobFieldAdapter');

const PUBLIC_FIELDS = [
  'id', 'title', 'description', 'department', 'location', 'employmentType',
  'minExperience', 'maxExperience', 'minSalary', 'maxSalary', 'skills',
  'publishedAt', 'createdAt',
];

function createJobRepository(db) {
  return {
    findById: async (id) => jobToDomain(await db.job.findUnique({ where: { id } })),

    findByIdWithCounts: async (id) =>
      jobToDomain(await db.job.findUnique({ where: { id }, include: { _count: { select: { applications: true } } } })),

    countPublished: () => db.job.count({ where: { status: 'published' } }),

    list: async ({ status } = {}) =>
      (await db.job.findMany({
        where: status ? { status } : undefined,
        orderBy: { createdAt: 'desc' },
        include: { _count: { select: { applications: true } } },
      })).map(jobToDomain),

    // Public board: published jobs only, and never the internal fields.
    listPublished: async ({ search, location, department } = {}) =>
      (await db.job.findMany({
        where: {
          status: 'published',
          ...(search ? { title: { contains: search, mode: 'insensitive' } } : {}),
          ...(location ? { location: { equals: location, mode: 'insensitive' } } : {}),
          ...(department ? { department: { equals: department, mode: 'insensitive' } } : {}),
        },
        orderBy: { publishedAt: 'desc' },
        select: toSelectClause(PUBLIC_FIELDS),
      })).map(jobToDomain),

    /**
     * One published job, for someone who is not signed in.
     *
     * Published only, and the same field selection as the public board: a draft
     * must not be readable by URL, and neither must the internal columns
     * (pipelineConfig, interviewSettings, createdById).
     */
    findPublishedById: async (id) =>
      jobToDomain(await db.job.findFirst({
        where: { id, status: 'published' },
        select: toSelectClause([...PUBLIC_FIELDS, 'status']),
      })),

    create: async (data) => jobToDomain(await db.job.create({ data: jobToRow(data) })),
    update: async (id, data) => jobToDomain(await db.job.update({ where: { id }, data: jobToRow(data) })),
    delete: (id) => db.job.delete({ where: { id } }),

    // JobOption has no `value`/`isActive` column: it uses `label`/`normalizedLabel`
    // and every row is live. Adapt the shape to what callers expect.
    listOptions: async () =>
      (await db.jobOption.findMany({ orderBy: { label: 'asc' } }))
        .map(({ label, ...rest }) => ({ ...rest, value: label, isActive: true })),
  };
}

module.exports = { createJobRepository };
