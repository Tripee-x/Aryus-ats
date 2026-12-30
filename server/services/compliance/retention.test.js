const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createRetentionService, RETENTION_DAYS, REASONS, MODES,
  APPLICATION_CONTENT_FIELDS, SCORE_CONTENT_FIELDS, storageKeyOf,
} = require('./retention');

const NOW = new Date('2026-09-14T00:00:00Z');
const daysAgo = (n) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);

// A fake Prisma: records every write; $transaction hands back the same fake.
const fakeDb = ({ candidates = [], applications = [], erasures = [], bulkItems = [] } = {}) => {
  const writes = [];
  const rec = (model, op) => async (args) => { writes.push({ model, op, args }); return { count: 1 }; };
  const db = {
    writes,
    candidate: {
      findUnique: async ({ where }) => candidates.find((c) => c.id === where.id) || null,
      update: rec('candidate', 'update'),
    },
    application: {
      findMany: async ({ where }) => applications.filter((a) => a.candidateId === where.candidateId),
      updateMany: rec('application', 'updateMany'),
      groupBy: async ({ having }) => {
        const cutoff = having.updatedAt._max.lt;
        const byCandidate = new Map();
        for (const a of applications) {
          const prev = byCandidate.get(a.candidateId);
          if (!prev || a.updatedAt > prev) byCandidate.set(a.candidateId, a.updatedAt);
        }
        return [...byCandidate].filter(([, max]) => max < cutoff).map(([candidateId, max]) => ({ candidateId, _max: { updatedAt: max } }));
      },
    },
    candidateScore: { updateMany: rec('candidateScore', 'updateMany') },
    evidenceItem: { updateMany: rec('evidenceItem', 'updateMany') },
    screeningDecisionLog: { updateMany: rec('screeningDecisionLog', 'updateMany') },
    bulkUploadItem: {
      findMany: async ({ where }) => bulkItems.filter((i) => where.applicationId.in.includes(i.applicationId)),
      updateMany: rec('bulkUploadItem', 'updateMany'),
    },
    erasureLog: {
      create: rec('erasureLog', 'create'),
      findMany: async ({ where }) => erasures.filter((e) => where.candidateId.in.includes(e.candidateId)),
    },
    $transaction: async (fn) => fn(db),
  };
  return db;
};

const fakeStorage = () => { const removed = []; return { removed, remove: async (k) => { removed.push(k); } }; };

test('storageKeyOf reads the key out of the authenticated file route and nothing else', () => {
  assert.equal(storageKeyOf('/api/files/resumes/abc-cv.pdf'), 'resumes/abc-cv.pdf');
  assert.equal(storageKeyOf('https://res.cloudinary.com/x/cv.pdf'), null);
  assert.equal(storageKeyOf(null), null);
});

test('content purge clears resume-derived fields on every application, the scores, the quotes, the logs, and deletes the files', async () => {
  const db = fakeDb({
    candidates: [{ id: 'c1', resumeUrl: '/api/files/resumes/c1.pdf', photoUrl: null }],
    applications: [
      { id: 'a1', candidateId: 'c1', resumeUrl: '/api/files/resumes/a1.pdf', photoUrl: '/api/files/photos/a1.jpg' },
      { id: 'a2', candidateId: 'c1', resumeUrl: null, photoUrl: null },
    ],
  });
  const storage = fakeStorage();
  const svc = createRetentionService({ db, storage, now: () => NOW });
  const out = await svc.purgeCandidateData({ candidateId: 'c1', reason: REASONS.RETENTION_EXPIRED, requestedBy: 'retention_sweep' });

  assert.equal(out.mode, MODES.CONTENT);
  assert.equal(out.applications, 2);
  assert.deepEqual(storage.removed.sort(), ['photos/a1.jpg', 'resumes/a1.pdf', 'resumes/c1.pdf']);

  const app = db.writes.find((w) => w.model === 'application');
  assert.deepEqual(app.args.where, { id: { in: ['a1', 'a2'] } });
  assert.deepEqual(app.args.data, { ...APPLICATION_CONTENT_FIELDS });
  assert.equal(app.args.data.resumeText, null);
  // scanHiddenText keeps up to 200 characters of the resume per hidden run as
  // quarantined_text, saved on this column at upload time.
  assert.equal(app.args.data.ingestionIntegrityJson, Prisma.DbNull);

  const score = db.writes.find((w) => w.model === 'candidateScore');
  assert.deepEqual(score.args.data, { ...SCORE_CONTENT_FIELDS });
  assert.equal('scoreMetricsJson' in score.args.data, false, 'rule verdicts stay for adverse-impact history');
  assert.equal('classification' in score.args.data, false);

  assert.deepEqual(db.writes.find((w) => w.model === 'evidenceItem').args.data, { evidenceQuote: null });
  assert.deepEqual(db.writes.find((w) => w.model === 'screeningDecisionLog').args.data, { detailJson: { erased: true } });

  const cand = db.writes.find((w) => w.model === 'candidate');
  assert.equal(cand.args.data.resumeText, null);
  assert.equal('email' in cand.args.data, false, 'content mode keeps the account');

  const log = db.writes.find((w) => w.model === 'erasureLog');
  assert.equal(log.args.data.reason, 'retention_expired');
  assert.equal(log.args.data.mode, 'content');
  assert.equal(log.args.data.requestedBy, 'retention_sweep');
  assert.deepEqual(log.args.data.filesDeleted.sort(), ['photos/a1.jpg', 'resumes/a1.pdf', 'resumes/c1.pdf']);
});

// Files are deleted only after the transaction commits. Deleting them first would
// mean that a failed transaction destroys the resume and photo for good while the
// rows keep the candidate's data and no ErasureLog row records the loss.
test('a transaction failure leaves every file intact — nothing is deleted before the rows commit', async () => {
  const db = fakeDb({
    candidates: [{ id: 'c1', resumeUrl: '/api/files/resumes/c1.pdf', photoUrl: null }],
    applications: [{ id: 'a1', candidateId: 'c1', resumeUrl: '/api/files/resumes/a1.pdf', photoUrl: '/api/files/photos/a1.jpg' }],
  });
  db.$transaction = async () => { throw new Error('deadlock detected'); };
  const storage = fakeStorage();
  const svc = createRetentionService({ db, storage, now: () => NOW });

  await assert.rejects(
    svc.purgeCandidateData({ candidateId: 'c1', reason: REASONS.ADMIN, requestedBy: 'admin1' }),
    /deadlock detected/
  );
  assert.deepEqual(storage.removed, [], 'a failed erasure must not have destroyed the candidate’s files');
});

// Once the rows are clear the erasure has happened, so a storage failure is an
// orphaned file to retry, never a failed request. Reporting an error would tell the
// candidate their erasure did not happen, and a retry would find nothing to erase.
test('a storage failure after the commit does not fail the erasure — the key is reported for retry', async () => {
  const db = fakeDb({
    candidates: [{ id: 'c1', resumeUrl: '/api/files/resumes/c1.pdf', photoUrl: null }],
    applications: [{ id: 'a1', candidateId: 'c1', resumeUrl: '/api/files/resumes/a1.pdf', photoUrl: null }],
  });
  const storage = {
    removed: [],
    remove: async (key) => {
      if (key === 'resumes/a1.pdf') throw new Error('bucket unreachable');
      storage.removed.push(key);
    },
  };
  const svc = createRetentionService({ db, storage, now: () => NOW });
  const out = await svc.purgeCandidateData({ candidateId: 'c1', reason: REASONS.ADMIN, requestedBy: 'admin1' });

  assert.deepEqual(out.filesDeleted, ['resumes/c1.pdf'], 'the reachable file is gone');
  assert.deepEqual(out.filesPending, ['resumes/a1.pdf'], 'the unreachable one is named, not swallowed');
  assert.equal(db.writes.find((w) => w.model === 'candidate').args.data.resumeText, null, 'the rows are still cleared');

  // The log holds the full authorised list, not just what succeeded — it is the
  // only place the orphaned key still exists once resumeUrl is null.
  const log = db.writes.find((w) => w.model === 'erasureLog');
  assert.deepEqual(log.args.data.filesDeleted.sort(), ['resumes/a1.pdf', 'resumes/c1.pdf']);
});

test('an erasure request is identity mode: the person is anonymised as well', async () => {
  const db = fakeDb({ candidates: [{ id: 'c1', resumeUrl: null, photoUrl: null }], applications: [] });
  const svc = createRetentionService({ db, now: () => NOW, randomToken: () => 'tok' });
  const out = await svc.purgeCandidateData({ candidateId: 'c1', reason: REASONS.CANDIDATE_REQUEST, requestedBy: 'self' });

  assert.equal(out.mode, MODES.IDENTITY);
  const cand = db.writes.find((w) => w.model === 'candidate');
  assert.equal(cand.args.data.name, 'Erased candidate');
  assert.equal(cand.args.data.email, 'erased-c1@erased.invalid');
  assert.equal(cand.args.data.phone, null);
  assert.equal(cand.args.data.pan, null);
  assert.equal(cand.args.data.password, 'tok');
  assert.ok(db.writes.find((w) => w.model === 'erasureLog').args.data.fieldsCleared.identity.includes('email'));
});

test('an unknown candidate purges nothing and returns null', async () => {
  const db = fakeDb();
  const svc = createRetentionService({ db, now: () => NOW });
  assert.equal(await svc.purgeCandidateData({ candidateId: 'nope', reason: REASONS.ADMIN }), null);
  assert.equal(db.writes.length, 0);
});

test('purgeExpired takes candidates whose latest application went quiet before the cutoff, skips ones already purged', async () => {
  const db = fakeDb({
    candidates: [{ id: 'old', resumeUrl: null, photoUrl: null }, { id: 'done', resumeUrl: null, photoUrl: null }, { id: 'fresh', resumeUrl: null, photoUrl: null }],
    applications: [
      { id: 'a1', candidateId: 'old', updatedAt: daysAgo(RETENTION_DAYS + 1) },
      { id: 'a2', candidateId: 'old', updatedAt: daysAgo(RETENTION_DAYS + 40) },
      { id: 'a3', candidateId: 'done', updatedAt: daysAgo(RETENTION_DAYS + 5) },
      { id: 'a4', candidateId: 'fresh', updatedAt: daysAgo(RETENTION_DAYS + 5) },
      { id: 'a5', candidateId: 'fresh', updatedAt: daysAgo(10) }, // one recent application keeps them
    ],
    erasures: [{ candidateId: 'done' }],
  });
  const svc = createRetentionService({ db, now: () => NOW });
  const out = await svc.purgeExpired();
  assert.deepEqual(out.candidateIds, ['old']);
  assert.equal(out.purged, 1);
  const logs = db.writes.filter((w) => w.model === 'erasureLog');
  assert.equal(logs.length, 1);
  assert.equal(logs[0].args.data.candidateId, 'old');
  assert.equal(logs[0].args.data.mode, 'content');
});

// The fake Prisma above accepts any write; the real one does not. A NOT NULL column
// handed `null` throws inside the transaction and rolls back the whole erasure, so
// every value a column is cleared to is checked against schema.prisma: null only
// where the column is nullable.
//
// Nullability is not enough for a `Json?` column. Prisma's write input for it is
// `NullableJsonNullValueInput | InputJsonValue`, and plain `null` is in neither, so
// a Json column must be cleared with Prisma.DbNull and a non-Json column must not be.
const { Prisma } = require('@prisma/client');
const assertJsonNullingIsLegal = (model, field, col, value) => {
  if (col.type === 'Json') {
    assert.equal(
      value, Prisma.DbNull,
      `${model}.${field} is Json — clearing it needs Prisma.DbNull, not ${JSON.stringify(value)}. `
      + 'Plain null throws PrismaClientValidationError and rolls the whole erasure back.',
    );
  } else {
    assert.notEqual(
      value, Prisma.DbNull,
      `${model}.${field} is ${col.type}, not Json — Prisma.DbNull is not a legal value for it.`,
    );
  }
};

test('every erased value is legal for its column in schema.prisma', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const schema = fs.readFileSync(path.join(__dirname, '..', '..', 'prisma', 'schema.prisma'), 'utf8');
  const columnsOf = (model) => {
    const block = schema.match(new RegExp(`model ${model} \\{([\\s\\S]*?)\\n\\}`));
    assert.ok(block, `model ${model} not found in schema`);
    const cols = new Map();
    for (const line of block[1].split('\n')) {
      const m = line.match(/^\s+(\w+)\s+(\w+)(\?)?/);
      if (m) cols.set(m[1], { type: m[2], nullable: Boolean(m[3]) });
    }
    return cols;
  };
  const { CANDIDATE_CONTENT_FIELDS, BULK_UPLOAD_ITEM_CONTENT_FIELDS } = require('./retention');
  const cases = [
    ['Application', APPLICATION_CONTENT_FIELDS],
    ['Candidate', CANDIDATE_CONTENT_FIELDS],
    ['CandidateScore', SCORE_CONTENT_FIELDS],
    ['BulkUploadItem', BULK_UPLOAD_ITEM_CONTENT_FIELDS],
  ];
  for (const [model, fields] of cases) {
    const cols = columnsOf(model);
    for (const [field, value] of Object.entries(fields)) {
      const col = cols.get(field);
      assert.ok(col, `${model}.${field} is not a column`);
      if (value === null) assert.ok(col.nullable, `${model}.${field} is NOT NULL but erasure writes null`);
      assertJsonNullingIsLegal(model, field, col, value);
    }
  }
});

// The check above reads the exported content maps, but an erasure request runs in
// identity mode (both routes in controllers/erasureController.js pass ADMIN or
// CANDIDATE_REQUEST; only RETENTION_EXPIRED is content mode), and the identity values
// are built by a helper that retention.js does not export. Some writes have no map
// either (EvidenceItem.evidenceQuote, ScreeningDecisionLog.detailJson and the
// ErasureLog row). So this drives the purge and checks what was actually written
// against schema.prisma, whichever mode wrote it.
test('an erasure request writes nothing illegal to any model it touches', async () => {
  const db = fakeDb({
    candidates: [{ id: 'c1', resumeUrl: null, photoUrl: null }],
    applications: [{ id: 'a1', candidateId: 'c1', resumeUrl: null, photoUrl: null }],
  });
  const svc = createRetentionService({ db, now: () => NOW, randomToken: () => 'tok' });
  // requestedBy null is the admin route's own path when the token carries no id.
  const out = await svc.purgeCandidateData({ candidateId: 'c1', reason: REASONS.ADMIN, requestedBy: null });
  assert.equal(out.mode, MODES.IDENTITY);

  const fs = require('node:fs');
  const path = require('node:path');
  const schema = fs.readFileSync(path.join(__dirname, '..', '..', 'prisma', 'schema.prisma'), 'utf8');
  const columnsOf = (model) => {
    const block = schema.match(new RegExp(`model ${model} \\{([\\s\\S]*?)\\n\\}`));
    assert.ok(block, `model ${model} not found in schema`);
    const cols = new Map();
    for (const line of block[1].split('\n')) {
      const m = line.match(/^\s+(\w+)\s+(\w+)(\?)?/);
      if (m) cols.set(m[1], { type: m[2], nullable: Boolean(m[3]) });
    }
    return cols;
  };

  // Named per write so a seventh model added to the transaction fails here
  // rather than on its first real request.
  const SCHEMA_MODEL = {
    application: 'Application',
    candidateScore: 'CandidateScore',
    evidenceItem: 'EvidenceItem',
    screeningDecisionLog: 'ScreeningDecisionLog',
    candidate: 'Candidate',
    erasureLog: 'ErasureLog',
    bulkUploadItem: 'BulkUploadItem',
  };
  assert.deepEqual(
    [...new Set(db.writes.map((w) => w.model))].sort(),
    Object.keys(SCHEMA_MODEL).sort(),
    'an erasure request must touch exactly these models — and each one is checked below',
  );

  for (const write of db.writes) {
    const model = SCHEMA_MODEL[write.model];
    const cols = columnsOf(model);
    for (const [field, value] of Object.entries(write.args.data)) {
      const col = cols.get(field);
      assert.ok(col, `${model}.${field} is not a column`);
      if (value === null) assert.ok(col.nullable, `${model}.${field} is NOT NULL but erasure writes null`);
      // detailJson is written an object, not a null — only nulling is constrained.
      if (value === null || value === Prisma.DbNull) assertJsonNullingIsLegal(model, field, col, value);
    }
  }

  // The identity write is the one with no exported map: assert it landed, so a
  // future field added there is inside the loop above rather than beside it.
  const cand = db.writes.find((w) => w.model === 'candidate');
  assert.equal(cand.args.data.email, 'erased-c1@erased.invalid');
  assert.equal(cand.args.data.password, 'tok');
});

// Bulk upload stores every parsed PDF at parse time and keeps its URL on the
// BulkUploadItem. When the application reuses an older file (a dedup hit), that
// stored PDF is referenced only by the item, so erasure has to look there too.
test('erasure deletes a bulk item\'s stored resume even when the application points at a different file, and clears the column', async () => {
  const db = fakeDb({
    candidates: [{ id: 'c1', resumeUrl: '/api/files/resumes/old.pdf', photoUrl: null }],
    applications: [{ id: 'a1', candidateId: 'c1', resumeUrl: '/api/files/resumes/old.pdf', photoUrl: null }],
    bulkItems: [{ id: 'i1', applicationId: 'a1', resumeUrl: '/api/files/resumes/bulk-new.pdf' }],
  });
  const storage = fakeStorage();
  const svc = createRetentionService({ db, storage, now: () => NOW });
  const out = await svc.purgeCandidateData({ candidateId: 'c1', reason: REASONS.CANDIDATE_REQUEST, requestedBy: 'c1' });

  assert.deepEqual(storage.removed.sort(), ['resumes/bulk-new.pdf', 'resumes/old.pdf'], 'each key once, the bulk copy included');
  assert.deepEqual(out.filesDeleted.sort(), ['resumes/bulk-new.pdf', 'resumes/old.pdf']);
  const item = db.writes.find((w) => w.model === 'bulkUploadItem');
  assert.equal(item.args.data.resumeUrl, null, 'the item must not keep pointing at the erased file');
  assert.equal(item.args.data.ingestionIntegrityJson, Prisma.DbNull, 'the parse-time hidden-text findings quote the resume');
  assert.equal(item.args.data.fileName, 'erased', 'real uploads carry the candidate\'s name in the file name');
  assert.ok(out.fieldsCleared.bulkUploadItem.includes('resumeUrl'));
});

// Reads the column list from the generated client itself (Prisma.dmmf, the model the
// real client validates writes against), so a new Json column on either model fails
// here until someone decides whether erasure clears it.
test('every Json column on Application and BulkUploadItem is erased or kept on purpose (real client datamodel)', () => {
  const { BULK_UPLOAD_ITEM_CONTENT_FIELDS } = require('./retention');
  // Columns that erasure deliberately leaves alone, with the reason.
  const KEPT = {
    Application: {},
    BulkUploadItem: {},
  };
  const cases = [['Application', APPLICATION_CONTENT_FIELDS], ['BulkUploadItem', BULK_UPLOAD_ITEM_CONTENT_FIELDS]];
  for (const [modelName, fields] of cases) {
    const model = Prisma.dmmf.datamodel.models.find((m) => m.name === modelName);
    assert.ok(model, `${modelName} missing from the generated client`);
    for (const f of model.fields.filter((x) => x.type === 'Json')) {
      if (f.name in KEPT[modelName]) continue;
      assert.ok(f.name in fields, `${modelName}.${f.name} is Json and neither erased nor listed as kept`);
      assert.equal(fields[f.name], Prisma.DbNull, `${modelName}.${f.name} must be cleared with Prisma.DbNull`);
    }
  }
  assert.equal(APPLICATION_CONTENT_FIELDS.ingestionIntegrityJson, Prisma.DbNull);
  assert.equal(BULK_UPLOAD_ITEM_CONTENT_FIELDS.ingestionIntegrityJson, Prisma.DbNull);
});
