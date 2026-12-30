const express = require('express');
const path = require('path');
const { contentTypeFor } = require('../services/storage/supabaseStorage');
const { createFileAccess } = require('../utils/fileAccess');
const { isValidFileSignature } = require('../utils/signedFileUrl');

/**
 * Authenticated download for stored candidate documents.
 *
 * Resumes must not be readable by guessing a path, so they are never served by a
 * static mount.
 *
 * It also makes the storage driver invisible to the client. Both the local and the
 * Supabase adapters mint `/api/files/<key>`, so a row written under one driver is
 * readable under the other and switching backends is a file copy rather than a
 * database rewrite.
 *
 * Access is per object. A key must resolve to an Application or Candidate row
 * whose resumeUrl matches, and the requesting user must own that row (a candidate)
 * or hold job access to it (staff, via assertJobAccess); see utils/fileAccess.js.
 * A key that matches nothing, or that the caller may not read, is a 404: existence
 * is not confirmed to someone who may not read it.
 */
function buildFilesRouter({ storage, authMiddleware }) {
  const router = express.Router();

  // Everything after /api/files/ is the storage key.
  //
  // Express 5 hands a named wildcard back as an array of already-decoded path
  // segments, not a string. String() would join them with a comma, so
  // `resumes/<uuid>-cv.pdf` would be looked up as `resumes,<uuid>-cv.pdf`. Rejoin on
  // '/' and do not decode again: a second decode turns a literal '%' in a filename
  // into a malformed escape.
  const keyOf = (req) => {
    const splat = req.params.splat ?? req.params[0];
    return (Array.isArray(splat) ? splat.join('/') : String(splat ?? '')).trim();
  };

  // A signed link (utils/signedFileUrl.js) stands in for the session: whoever
  // minted it had already checked that its reader may open the file.
  const signedOrAuth = (req, res, next) => {
    req.signedFile = isValidFileSignature(keyOf(req), req.query);
    return req.signedFile ? next() : authMiddleware(req, res, next);
  };

  router.get('/*splat', signedOrAuth, async (req, res, next) => {
    try {
      const key = keyOf(req);
      if (!key) return res.status(400).json({ error: 'No file key was given.' });

      if (!req.signedFile) {
        const { canReadFile } = createFileAccess({ prisma: require('../utils/prismaClient'), assertJobAccess: require('../utils/jobAccess').assertJobAccess });
        if (!(await canReadFile(req.user, key))) return res.status(404).json({ error: 'That file is no longer stored.' });
      }

      const buffer = await storage.get(key);

      res.setHeader('Content-Type', contentTypeFor(key));
      // inline: the PDF viewer renders in-page rather than forcing a download.
      res.setHeader('Content-Disposition', `inline; filename="${path.basename(key).replace(/"/g, '')}"`);
      // Candidate documents must never be cached by a shared proxy.
      res.setHeader('Cache-Control', 'private, max-age=0, no-store');
      return res.send(buffer);
    } catch (err) {
      if (err && (err.code === 'NOT_FOUND' || err.code === 'ENOENT')) {
        return res.status(404).json({ error: 'That file is no longer stored.' });
      }
      if (err && /Invalid storage key/i.test(err.message || '')) {
        return res.status(400).json({ error: 'Invalid file key.' });
      }
      return next(err);
    }
  });

  return router;
}

module.exports = { buildFilesRouter };
