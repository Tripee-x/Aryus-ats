/**
 * Data retention and erasure.
 *
 * Candidate data does not live forever, and a candidate can have it removed. This
 * module is the single place both happen, so what "erased" means is one list, not
 * a guess.
 *
 * TWO MODES.
 *   content  — the resume and everything derived from it: text, parsed facts,
 *              questionnaire answers, evidence quotes, recruiter-facing summaries,
 *              stored files. The account and the fact that an application existed
 *              stay: a person can still log in, and a job's numbers still add up.
 *   identity — content, plus the person: name, email, phone, PAN, location,
 *              password. The account becomes unusable and unlinkable. This is
 *              what an erasure REQUEST means.
 *
 * WHAT STAYS, ON PURPOSE. CandidateScore.classification, overallScore and
 * scoreMetricsJson (rule ids and verdicts only — see fieldRegistry.js) remain so
 * that adverse-impact monitoring over past decisions still works after the
 * people in it are gone. The ErasureLog row itself carries no content.
 *
 * RETENTION_DAYS is read here and nowhere else. Default 365.
 */

'use strict';

// NULLING A `Json?` COLUMN NEEDS Prisma.DbNull, NOT `null`.
//
// Prisma's generated write input for a nullable Json field is
// `NullableJsonNullValueInput | InputJsonValue`, and plain `null` belongs to
// neither union — `NullableJsonNullValueInput` is `DbNull | JsonNull`, and
// `InputJsonValue` is string/number/boolean/object/array. Passing `null`
// therefore does not clear the column; it throws PrismaClientValidationError,
// and because every write below runs inside one transaction, the throw rolls
// the whole erasure back.
//
// `DbNull` (SQL NULL) rather than `JsonNull` (the JSON value `null`): these
// columns are absent-or-present, and the rest of the codebase reads them with
// `=== null` / falsy checks that a stored JSON `null` would satisfy less
// predictably.
//
// The fake Prisma in this module's tests records arguments without validating
// them, so it cannot catch this class of bug — see the real-client assertion
// at the bottom of retention.test.js.
const { Prisma } = require('@prisma/client');

const RETENTION_DAYS = Number(process.env.RETENTION_DAYS) > 0 ? Number(process.env.RETENTION_DAYS) : 365;

const REASONS = Object.freeze({
  RETENTION_EXPIRED: 'retention_expired',
  CANDIDATE_REQUEST: 'candidate_request',
  ADMIN: 'admin',
});

const MODES = Object.freeze({ CONTENT: 'content', IDENTITY: 'identity' });

// Application columns that hold the resume or something derived from it.
// `Json?` columns take Prisma.DbNull; `String?` columns take plain null.
const APPLICATION_CONTENT_FIELDS = Object.freeze({
  resumeText: null,
  parsedResumeJson: Prisma.DbNull,
  // NOT NULL with a default of '[]' — the same empty value the column starts with.
  questionnaireAnswers: '[]',
  candidateEnteredJson: Prisma.DbNull,
  // The same classes of data as candidateEnteredJson (phone, CTC, locations),
  // typed by a recruiter on a manual upload.
  recruiterEnteredJson: Prisma.DbNull,
  // Hidden-text findings from upload time. scanHiddenText keeps up to 200
  // characters of the resume per hidden run as quarantined_text, and tiny
  // header and footer text is where contact lines sit.
  ingestionIntegrityJson: Prisma.DbNull,
  // Why an upload was refused as not-a-resume; describes the document.
  ingestionRefusalJson: Prisma.DbNull,
  resumeUrl: null,
  resumeFileName: null,
  resumeHash: null,
  photoUrl: null,
  documentUrls: '[]',
});

// Bulk-upload rows carry their own copy of the candidate's identity and the FULL
// resume text, extracted at parse time and deliberately kept so the commit
// request (a separate HTTP call) can still read it. Nothing else prunes them, so
// without this an erased candidate's resume would survive here verbatim.
//
// resumeUrl: parse stores every PDF and keeps its URL here. The file behind it is
// deleted with the others below, and the column is cleared, even when the
// application ended up pointing at a different (older, reused) file.
//
// LIMIT, STATED PLAINLY: these rows are reachable from a candidate only through
// `applicationId`, which is set at commit. A batch that was parsed and never
// committed has no link to any candidate, so its rows are not cleared here.
// Their text is encrypted at rest (utils/prismaClient.js; the lists are in
// utils/prismaEncryption.js), but the stored PDF is not; clearing both needs a
// batch TTL that also deletes each item's file. Rows that were committed but did
// not end up owning their file (duplicates, failures, dedup hits) have it
// released at commit (services/ats/bulkUpload.js releaseStoredResume).
const BULK_UPLOAD_ITEM_CONTENT_FIELDS = Object.freeze({
  resumeText: null,
  candidateName: null,
  candidateEmail: null,
  phone: null,
  resumeUrl: null,
  // The parse-time copy of Application.ingestionIntegrityJson.
  ingestionIntegrityJson: Prisma.DbNull,
  // The original upload name. It often carries the candidate's name, so
  // keeping it would undo clearing candidateName. NOT NULL, hence a marker.
  fileName: 'erased',
});

const CANDIDATE_CONTENT_FIELDS = Object.freeze({
  resumeText: null,
  resumeFileName: null,
  resumeUrl: null,
  resumeHash: null,
  photoUrl: null,
});

// Score columns that quote or describe the person. Numbers and rule verdicts stay.
// `Json?` columns take Prisma.DbNull; `reasoning` and `reviewNote` are String? @db.Text.
const SCORE_CONTENT_FIELDS = Object.freeze({
  reasoning: null,
  summaryJson: Prisma.DbNull,
  lensJson: Prisma.DbNull,
  reviewNote: null,
  integrityJson: Prisma.DbNull,
  resumeQualityJson: Prisma.DbNull,
  secondOpinionJson: Prisma.DbNull,
  modelReportedJson: Prisma.DbNull,
  // A hash of the resume text, erased with the text itself (as Candidate.resumeHash is).
  resumeHash: null,
});

const FILE_ROUTE_PREFIX = '/api/files/';
const storageKeyOf = (url) => {
  const text = String(url || '');
  return text.startsWith(FILE_ROUTE_PREFIX) ? text.slice(FILE_ROUTE_PREFIX.length) : null;
};

const anonymisedIdentity = (candidateId, randomToken) => ({
  name: 'Erased candidate',
  email: `erased-${candidateId}@erased.invalid`,
  phone: null,
  pan: null,
  location: null,
  password: randomToken,
});

/**
 * @param {object} deps
 * @param {object} deps.db       the Prisma client (the encrypting one — writes of
 *                               null need no encryption, but reads for file keys do)
 * @param {object} [deps.storage] createStorage() driver; remove(key) per file
 * @param {() => Date} [deps.now]
 * @param {() => string} [deps.randomToken]
 */
function createRetentionService({ db, storage = null, now = () => new Date(), randomToken = () => require('node:crypto').randomBytes(24).toString('hex') }) {
  if (!db) throw new Error('createRetentionService: db is required');

  async function purgeCandidateData({ candidateId, reason, requestedBy = null, mode = null }) {
    if (!candidateId) throw new Error('candidateId is required');
    if (!Object.values(REASONS).includes(reason)) throw new Error(`unknown erasure reason "${reason}"`);
    const effectiveMode = mode || (reason === REASONS.RETENTION_EXPIRED ? MODES.CONTENT : MODES.IDENTITY);

    const candidate = await db.candidate.findUnique({
      where: { id: candidateId },
      select: { id: true, resumeUrl: true, photoUrl: true },
    });
    if (!candidate) return null;

    const applications = await db.application.findMany({
      where: { candidateId },
      select: { id: true, resumeUrl: true, photoUrl: true },
    });
    const applicationIds = applications.map((a) => a.id);
    const bulkItems = applicationIds.length > 0
      ? await db.bulkUploadItem.findMany({
        where: { applicationId: { in: applicationIds } },
        select: { resumeUrl: true },
      })
      : [];

    // The keys are READ here, before the transaction nulls the columns that hold
    // them — but nothing is DELETED until after the transaction commits. See the
    // deletion block below for why that order and not the other one.
    // A Set: the bulk item and its application usually name the same file.
    const fileKeys = [...new Set([
      ...applications.flatMap((a) => [storageKeyOf(a.resumeUrl), storageKeyOf(a.photoUrl)]),
      ...bulkItems.map((i) => storageKeyOf(i.resumeUrl)),
      storageKeyOf(candidate.resumeUrl),
      storageKeyOf(candidate.photoUrl),
    ].filter(Boolean))];

    const fieldsCleared = {
      application: Object.keys(APPLICATION_CONTENT_FIELDS),
      candidate: Object.keys(CANDIDATE_CONTENT_FIELDS),
      candidateScore: Object.keys(SCORE_CONTENT_FIELDS),
      evidenceItem: ['evidenceQuote'],
      screeningDecisionLog: ['detailJson'],
      bulkUploadItem: Object.keys(BULK_UPLOAD_ITEM_CONTENT_FIELDS),
      ...(effectiveMode === MODES.IDENTITY ? { identity: ['name', 'email', 'phone', 'pan', 'location', 'password'] } : {}),
    };

    await db.$transaction(async (tx) => {
      if (applicationIds.length > 0) {
        await tx.application.updateMany({ where: { id: { in: applicationIds } }, data: { ...APPLICATION_CONTENT_FIELDS } });
        await tx.candidateScore.updateMany({ where: { applicationId: { in: applicationIds } }, data: { ...SCORE_CONTENT_FIELDS } });
        await tx.evidenceItem.updateMany({
          where: { candidateScore: { applicationId: { in: applicationIds } } },
          data: { evidenceQuote: null },
        });
        await tx.screeningDecisionLog.updateMany({
          where: { applicationId: { in: applicationIds } },
          data: { detailJson: { erased: true } },
        });
        await tx.bulkUploadItem.updateMany({
          where: { applicationId: { in: applicationIds } },
          data: { ...BULK_UPLOAD_ITEM_CONTENT_FIELDS },
        });
      }
      await tx.candidate.update({
        where: { id: candidateId },
        data: {
          ...CANDIDATE_CONTENT_FIELDS,
          ...(effectiveMode === MODES.IDENTITY ? anonymisedIdentity(candidateId, randomToken()) : {}),
        },
      });
      // filesDeleted records what this erasure AUTHORISED for deletion, written
      // inside the transaction so the list commits or rolls back with the rows
      // that named it. The deletion itself happens after the commit, below.
      //
      // This log is the only surviving record of which keys to remove: once the
      // transaction clears resumeUrl/photoUrl, re-running purgeCandidateData for
      // this candidate finds no keys at all. So a file left behind by a storage
      // failure is recoverable from here and nowhere else.
      await tx.erasureLog.create({
        data: { candidateId, reason, mode: effectiveMode, requestedBy, fieldsCleared, filesDeleted: fileKeys },
      });
    });

    // FILES LAST, AFTER THE COMMIT — the order matters.
    //
    // Deleting first would mean that a transaction failure (deadlock, constraint,
    // dropped connection) leaves the resume and photo permanently destroyed while
    // the rows still hold the candidate's data and still point at URLs that now
    // 404 — and with no ErasureLog row either, because the log is written inside
    // the transaction that just rolled back.
    //
    // This way round the worst case is an orphaned file: the row state is correct,
    // the log names the key, and a sweeper can retry. remove() is idempotent
    // (force:true), so retrying costs nothing.
    const filesDeleted = [];
    const filesPending = [];
    if (storage && typeof storage.remove === 'function') {
      for (const key of fileKeys) {
        try {
          await storage.remove(key);
          filesDeleted.push(key);
        } catch (err) {
          // Never rethrow: the erasure itself succeeded — the data is already
          // unreadable in the database. Failing the request here would report a
          // completed erasure as an error, and the retry would find nothing left
          // to erase. Loud log, named in the return value, recoverable from the
          // ErasureLog row.
          filesPending.push(key);
          console.error(`[retention] erased candidate ${candidateId} but could not delete file "${key}":`, err?.message || err);
        }
      }
    }

    return {
      candidateId,
      mode: effectiveMode,
      applications: applicationIds.length,
      fieldsCleared,
      filesDeleted,
      // Non-empty means the rows are clear but these keys are still on disk.
      // ErasureLog.filesDeleted holds the full authorised list for a retry.
      filesPending,
    };
  }

  /**
   * Candidates whose every application went quiet more than RETENTION_DAYS ago
   * and who have not already been purged. Content mode: the account survives.
   */
  async function purgeExpired({ limit = 500 } = {}) {
    const cutoff = new Date(now().getTime() - RETENTION_DAYS * 24 * 60 * 60 * 1000);
    const stale = await db.application.groupBy({
      by: ['candidateId'],
      _max: { updatedAt: true },
      having: { updatedAt: { _max: { lt: cutoff } } },
      take: limit,
    });
    const candidateIds = stale.map((row) => row.candidateId);
    if (candidateIds.length === 0) return { purged: 0, candidateIds: [], cutoff };

    const already = await db.erasureLog.findMany({
      where: { candidateId: { in: candidateIds } },
      select: { candidateId: true },
    });
    const done = new Set(already.map((r) => r.candidateId));

    const purged = [];
    for (const candidateId of candidateIds) {
      if (done.has(candidateId)) continue;
      const result = await purgeCandidateData({ candidateId, reason: REASONS.RETENTION_EXPIRED, requestedBy: 'retention_sweep' });
      if (result) purged.push(candidateId);
    }
    return { purged: purged.length, candidateIds: purged, cutoff };
  }

  return { purgeCandidateData, purgeExpired };
}

module.exports = {
  createRetentionService,
  RETENTION_DAYS,
  REASONS,
  MODES,
  APPLICATION_CONTENT_FIELDS,
  CANDIDATE_CONTENT_FIELDS,
  SCORE_CONTENT_FIELDS,
  BULK_UPLOAD_ITEM_CONTENT_FIELDS,
  storageKeyOf,
};
