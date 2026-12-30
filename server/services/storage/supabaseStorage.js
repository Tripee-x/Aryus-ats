/**
 * Supabase Storage behind the same interface as createLocalStorage, for deployments
 * where local disk does not survive a redeploy.
 *
 * Deliberately uses the Storage REST API over global fetch rather than
 * @supabase/supabase-js. Node 20+ has fetch built in and the surface used here is
 * four endpoints, so an SDK would be dependency weight for no benefit.
 *
 * Service role key: uploads and reads run server-side with the service key, never
 * from the browser, and the bucket is private. Candidate documents must not be
 * world-readable by guessable path, so reads go through the authenticated download
 * route.
 */

'use strict';

const crypto = require('crypto');
const path = require('path');
const { storedName, cleanupError } = require('./storage');

const CONTENT_TYPES = Object.freeze({
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.txt': 'text/plain',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
});

// Objects per list page and per bulk delete.
const LIST_PAGE = 500;

const contentTypeFor = (fileName) =>
  CONTENT_TYPES[path.extname(String(fileName || '')).toLowerCase()] || 'application/octet-stream';

/**
 * A storage key is untrusted the moment it comes back out of the database. Refuse
 * anything that could climb out of the bucket prefix.
 */
function assertSafeKey(key) {
  const text = String(key || '');
  if (!text || text.startsWith('/') || text.includes('..') || text.includes('\\')) {
    throw new Error('Invalid storage key.');
  }
  return text;
}

/**
 * For cleanup only, where the keys come from list() and travel in a request body, not
 * in a URL: ".." inside a file name is then just part of the name. A key that climbs
 * folders is still refused.
 */
const namesObject = (key) => typeof key === 'string' && !key.includes('\\')
  && key.split('/').every((part) => part && part !== '.' && part !== '..');

/**
 * @param {object} config
 * @param {string} config.url          SUPABASE_URL, e.g. https://xyz.supabase.co
 * @param {string} config.serviceKey   SUPABASE_SERVICE_ROLE_KEY (server-side only)
 * @param {string} [config.bucket]     defaults to 'resumes'
 * @param {Function} [config.fetchImpl] injection seam for tests
 */
function createSupabaseStorage({ url, serviceKey, bucket = 'resumes', fetchImpl = globalThis.fetch } = {}) {
  if (!url) throw new Error('SUPABASE_URL is required for Supabase storage.');
  if (!serviceKey) throw new Error('SUPABASE_SERVICE_ROLE_KEY is required for Supabase storage.');

  const base = String(url).replace(/\/+$/, '');
  const objectUrl = (key) => `${base}/storage/v1/object/${bucket}/${encodeURI(key)}`;
  const authHeaders = () => ({
    Authorization: `Bearer ${serviceKey}`,
    apikey: serviceKey,
  });

  return {
    driver: 'supabase',

    async put(buffer, { fileName, prefix = 'resumes' } = {}) {
      // Same key scheme as the local driver, so a row written by either is readable
      // by either and a migration between them is a file copy, not a data rewrite.
      const safeName = storedName(fileName);
      const key = `${prefix}/${crypto.randomUUID()}-${safeName}`;

      const response = await fetchImpl(objectUrl(key), {
        method: 'POST',
        headers: {
          ...authHeaders(),
          'Content-Type': contentTypeFor(safeName),
          // Never silently replace an object. A collision here would mean two
          // candidates' documents sharing a key, and overwriting one of them is
          // strictly worse than failing loudly.
          'x-upsert': 'false',
        },
        body: buffer,
      });

      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(`Supabase storage upload failed (${response.status}): ${detail.slice(0, 300)}`);
      }

      return {
        key,
        // Served by the AUTHENTICATED download route, not a public bucket URL.
        url: `/api/files/${key}`,
        bytes: Buffer.isBuffer(buffer) ? buffer.length : undefined,
      };
    },

    async get(key) {
      const safeKey = assertSafeKey(key);
      const response = await fetchImpl(objectUrl(safeKey), { headers: authHeaders() });

      if (response.status === 404) {
        const err = new Error('Stored file not found.');
        err.code = 'NOT_FOUND';
        throw err;
      }
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(`Supabase storage read failed (${response.status}): ${detail.slice(0, 300)}`);
      }

      return Buffer.from(await response.arrayBuffer());
    },

    async remove(key) {
      const safeKey = assertSafeKey(key);
      const response = await fetchImpl(objectUrl(safeKey), {
        method: 'DELETE',
        headers: authHeaders(),
      });
      // A delete that finds nothing has already achieved what it was asked to do.
      if (!response.ok && response.status !== 404) {
        const detail = await response.text().catch(() => '');
        throw new Error(`Supabase storage delete failed (${response.status}): ${detail.slice(0, 300)}`);
      }
    },

    /** Objects directly under one of the app's own prefixes: [{ key, createdAt, bytes }]. */
    async list(prefix) {
      const safePrefix = assertSafeKey(prefix);
      const found = [];
      for (;;) {
        const response = await fetchImpl(`${base}/storage/v1/object/list/${bucket}`, {
          method: 'POST',
          headers: { ...authHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ prefix: safePrefix, limit: LIST_PAGE, offset: found.length, sortBy: { column: 'name', order: 'asc' } }),
        });
        if (!response.ok) {
          const detail = await response.text().catch(() => '');
          throw new Error(`Supabase storage list failed (${response.status}): ${detail.slice(0, 300)}`);
        }
        const page = await response.json();
        found.push(...page);
        if (page.length < LIST_PAGE) break;
      }
      // A folder comes back with a null id.
      return found.filter((o) => o.id).map((o) => ({ key: `${safePrefix}/${o.name}`, createdAt: new Date(o.created_at), bytes: Number(o.metadata?.size) || 0 }));
    },

    /**
     * Deletes what it can and returns how many. A key that is not a file of this
     * bucket is left out, and a file the storage refuses does not keep the others.
     */
    async removeMany(keys) {
      const known = keys.filter(namesObject);
      if (known.length < keys.length) console.warn(`[storage] ${keys.length - known.length} keys left out of a cleanup: not files of this storage.`);
      const removeBatch = async (batch) => {
        const response = await fetchImpl(`${base}/storage/v1/object/${bucket}`, {
          method: 'DELETE',
          headers: { ...authHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ prefixes: batch }),
        });
        if (response.ok) return;
        const detail = await response.text().catch(() => '');
        throw Object.assign(new Error(`Supabase storage delete failed (${response.status}): ${detail.slice(0, 300)}`), { status: response.status });
      };
      const failures = [];
      for (let i = 0; i < known.length; i += LIST_PAGE) {
        const batch = known.slice(i, i + LIST_PAGE);
        try {
          await removeBatch(batch);
        } catch (err) {
          // Only a request refused for what is in it is worth taking apart.
          if (err.status !== 400 && err.status !== 422) failures.push(...batch.map(() => err));
          else for (const key of batch) await removeBatch([key]).catch((e) => failures.push(e));
        }
      }
      if (failures.length) throw cleanupError(failures, known.length);
      return known.length;
    },

    /**
     * A time-limited direct URL, for the cases where streaming through the API is
     * wasteful (a large PDF opened in a viewer). Not used by default: the default
     * read path stays authenticated so access is always attributable.
     */
    async signedUrl(key, { expiresIn = 300 } = {}) {
      const safeKey = assertSafeKey(key);
      const response = await fetchImpl(`${base}/storage/v1/object/sign/${bucket}/${encodeURI(safeKey)}`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ expiresIn }),
      });

      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(`Supabase signed URL failed (${response.status}): ${detail.slice(0, 300)}`);
      }

      const body = await response.json();
      const signed = body && (body.signedURL || body.signedUrl);
      if (!signed) throw new Error('Supabase returned no signed URL.');
      return `${base}/storage/v1${signed.startsWith('/') ? '' : '/'}${signed}`;
    },
  };
}

module.exports = { createSupabaseStorage, assertSafeKey, contentTypeFor };
