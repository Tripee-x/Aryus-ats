const { PrismaClient, Prisma } = require('@prisma/client');
const { encryptField, decryptField } = require('./encryption');
const { ENCRYPTED_FIELDS } = require('./encryptedFields');
const { isBusyRead, withRetry } = require('../utils/databaseRetry');

const WRITE_OPS = new Set(['create', 'update', 'upsert', 'createMany', 'updateMany']);

/**
 * Field encryption that follows nested writes and reads.
 *
 * The extension below fires once per top-level operation. Prisma does not re-enter it
 * for a relation written or read in the same call, so handling only that operation's own
 * model would silently skip anything nested, in both directions:
 *
 *   Write. `db.candidateScore.create({ data: { …, evidence: { create: rows } } })`
 *   would encrypt CandidateScore's fields but store EvidenceItem's `evidenceQuote`,
 *   which is verbatim candidate text, in the clear.
 *
 *   Read. `db.application.findUnique({ include: { notes: true } })` would return an
 *   encrypted note as `enc:…` ciphertext.
 *
 * The walk below therefore follows relations using the generated schema, and applies
 * each model's own allow-list at every level.
 */

/** relation field name → related model name, per model, straight from the schema. */
const RELATION_MODELS = (() => {
  const map = Object.create(null);
  for (const model of Prisma.dmmf.datamodel.models) {
    const relations = Object.create(null);
    for (const field of model.fields) {
      if (field.kind === 'object') relations[field.name] = field.type;
    }
    map[model.name] = relations;
  }
  return map;
})();

// A relation cycle (application → notes → application) would otherwise recurse
// forever on a hand-built object. Prisma results are trees, so this is a backstop
// rather than a limit anyone should reach.
const MAX_DEPTH = 8;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);

// Prisma.DbNull / JsonNull / AnyNull are objects, but they are instructions to Prisma,
// not values, so they pass through as-is. Encrypting them would make erasure's
// `parsedResumeJson: Prisma.DbNull` (retention.js) store `encj:` ciphertext of `{}`
// instead of SQL NULL.
const isPrismaNull = (v) => v === Prisma.DbNull || v === Prisma.JsonNull || v === Prisma.AnyNull;

/** The keys a nested write can hide rows under, and how to reach them. */
const NESTED_WRITE_KEYS = ['create', 'update', 'upsert', 'connectOrCreate', 'createMany', 'updateMany'];

function encryptRowInPlace(model, row, secret, depth) {
  if (!isPlainObject(row) || depth > MAX_DEPTH) return;

  const fields = ENCRYPTED_FIELDS[model] || [];
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(row, field) && !isPrismaNull(row[field])) {
      row[field] = encryptField(row[field], secret);
    }
  }

  const relations = RELATION_MODELS[model];
  if (!relations) return;

  for (const [key, relatedModel] of Object.entries(relations)) {
    const nested = row[key];
    if (!isPlainObject(nested)) continue;

    for (const op of NESTED_WRITE_KEYS) {
      const payload = nested[op];
      if (payload === undefined) continue;

      // createMany / updateMany wrap their rows one level deeper in `data`.
      const rows = (op === 'createMany' || op === 'updateMany')
        ? (isPlainObject(payload) ? payload.data : payload)
        : payload;

      for (const item of (Array.isArray(rows) ? rows : [rows])) {
        if (!isPlainObject(item)) continue;
        // `update`/`upsert` entries carry the row under create/data/update rather
        // than being the row themselves.
        if (op === 'update' || op === 'upsert' || op === 'connectOrCreate') {
          for (const inner of [item.create, item.update, item.data]) {
            encryptRowInPlace(relatedModel, inner, secret, depth + 1);
          }
          // A bare `update: { field: value }` with no wrapper is also legal.
          if (!item.create && !item.update && !item.data) {
            encryptRowInPlace(relatedModel, item, secret, depth + 1);
          }
        } else {
          encryptRowInPlace(relatedModel, item, secret, depth + 1);
        }
      }
    }
  }
}

function encryptArgsInPlace(model, args, secret) {
  if (!args) return;
  for (const target of [args.data, args.create, args.update].filter(Boolean)) {
    for (const row of (Array.isArray(target) ? target : [target])) {
      encryptRowInPlace(model, row, secret, 0);
    }
  }
}

function decryptResultInPlace(model, result, secret, depth = 0) {
  if (!result || depth > MAX_DEPTH) return;

  for (const row of (Array.isArray(result) ? result : [result])) {
    if (!isPlainObject(row)) continue;

    for (const field of (ENCRYPTED_FIELDS[model] || [])) {
      if (Object.prototype.hasOwnProperty.call(row, field)) {
        row[field] = decryptField(row[field], secret);
      }
    }

    const relations = RELATION_MODELS[model];
    if (!relations) continue;
    for (const [key, relatedModel] of Object.entries(relations)) {
      if (row[key] !== undefined && row[key] !== null) {
        decryptResultInPlace(relatedModel, row[key], secret, depth + 1);
      }
    }
  }
}

// One Prisma client, one place that owns field-level encryption. Every write
// path must go through this client: a second connection (e.g. a raw pg client for
// embeddings) bypasses the extension entirely and stores candidate text in the clear.
function createDbClient({ databaseUrl, encryptionKey }) {
  const base = new PrismaClient({
    datasources: databaseUrl ? { db: { url: databaseUrl } } : undefined,
  });

  return base.$extends({
    name: 'field-encryption',
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          // No early return on "this model has no encrypted fields": a model can carry
          // none of its own while its relations do, and returning early here would
          // miss the nested rows.
          if (WRITE_OPS.has(operation)) {
            encryptArgsInPlace(model, args, encryptionKey);
          }

          const result = await withRetry(() => query(args), { retryable: (err) => isBusyRead(err, operation), label: `${model}.${operation}` });
          decryptResultInPlace(model, result, encryptionKey);
          return result;
        },
      },
    },
  });
}

module.exports = { createDbClient, encryptArgsInPlace, decryptResultInPlace };
