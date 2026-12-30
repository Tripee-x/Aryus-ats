const test = require('node:test');
const assert = require('node:assert/strict');

const { createApplicationRepository } = require('./applicationRepository');

/**
 * listAll's `status` parameter carries three different vocabularies (see the
 * comment on listAll itself). A bucket name such as `status=ats_reviewed`, which the
 * Applicants list's own filter dropdown sends, must not reach
 * `db.application.findMany`: Prisma throws PrismaClientValidationError on it. These
 * tests use a stub db, so no Postgres connection is needed.
 */

const dbStub = ({ rows = [] } = {}) => {
    const calls = [];
    return {
        calls,
        db: {
            application: {
                findMany: async (args) => { calls.push(args); return rows; },
            },
        },
    };
};

const row = (over = {}) => ({
    id: 'app-1',
    status: 'applied',
    pipelineStage: 'shortlist',
    scores: [],
    reviewAssignments: [],
    ...over,
});

test('a real ApplicationStatus value with no bucket-name meaning goes straight to Prisma, unchanged', async () => {
    // 'withdrawn', deliberately not 'rejected' or 'applied': both of those are
    // real ApplicationStatus values that also happen to be bucket names, so
    // they correctly take the bucket path (bucketFor's own 'rejected' check is
    // exactly `status === 'rejected'`, so that path is equivalent, just not the
    // indexed one). 'withdrawn' has no bucket meaning at all, so it is the clean case.
    const { db, calls } = dbStub({ rows: [row({ status: 'withdrawn' })] });
    const repo = createApplicationRepository(db);

    await repo.listAll({ status: 'withdrawn' });

    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].where, { status: 'withdrawn' });
    assert.equal('reviewAssignments' in calls[0].include, false, 'the fast path never asks for it');
});

test('no status at all is still the fast path — the common case costs one query, not two', async () => {
    const { db, calls } = dbStub({ rows: [] });
    const repo = createApplicationRepository(db);

    await repo.listAll({ jobId: 'job-1' });

    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].where, { jobId: 'job-1' });
});

test('a legacy pipeline-bucket status (e.g. ats_reviewed) is resolved in code, not sent to Prisma', async () => {
    const { db, calls } = dbStub({
        rows: [
            row({ id: 'a', scores: [{ id: 's1' }] }),          // ats_reviewed
            row({ id: 'b', scores: [] }),                       // applied — filtered out
            row({ id: 'c', status: 'selected', pipelineStage: 'closing', scores: [{ id: 's2' }] }), // hired — filtered out
        ],
    });
    const repo = createApplicationRepository(db);

    const result = await repo.listAll({ status: 'ats_reviewed', jobId: 'job-1' });

    // Prisma never saw "ats_reviewed", which it would reject.
    assert.equal('status' in calls[0].where, false);
    assert.deepEqual(calls[0].where, { jobId: 'job-1' });
    assert.ok(calls[0].include.reviewAssignments, 'needed to compute the bucket');

    assert.equal(result.length, 1);
    assert.equal(result[0].id, 'a');
    // reviewAssignments is fetched only for bucketing: every listAll caller gets
    // rows without it, the same shape whichever path served the request.
    assert.equal('reviewAssignments' in result[0], false);
});

test('rejected is both a real status AND a bucket name — it takes the bucket path, correctly, since bucketFor checks status === \'rejected\' first and unconditionally', async () => {
    const { db, calls } = dbStub({ rows: [row({ id: 'r1', status: 'rejected' }), row({ id: 'r2', status: 'applied' })] });
    const repo = createApplicationRepository(db);

    const result = await repo.listAll({ status: 'rejected' });

    assert.equal('status' in calls[0].where, false, 'resolved in code, not sent to Prisma as a raw status filter');
    assert.equal(result.length, 1);
    assert.equal(result[0].id, 'r1');
});

test('on_hold resolves to the SAME status write the Hold button already uses (in_progress)', async () => {
    const { db, calls } = dbStub({ rows: [] });
    const repo = createApplicationRepository(db);

    await repo.listAll({ status: 'on_hold' });

    assert.deepEqual(calls[0].where, { status: 'in_progress' });
});

test('closed matches its own label — "Closed (Hired/Rejected)"', async () => {
    const { db, calls } = dbStub({ rows: [] });
    const repo = createApplicationRepository(db);

    await repo.listAll({ status: 'closed' });

    assert.deepEqual(calls[0].where, { status: { in: ['selected', 'rejected'] } });
});
