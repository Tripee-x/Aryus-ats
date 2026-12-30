'use strict';
// The /uploads static mount still serves older interview videos (client
// ReportPage.jsx), but resumes must only be reachable through /api/files with
// its per-object check (utils/fileAccess.js). A naive string-prefix
// check on the raw, un-normalised request path is bypassable with a traversal
// segment (`/x/../resumes/<key>`, its %2e%2e encodings, or an encoded slash
// like `/resumes%2fa.pdf`) because express.static resolves and normalises the
// path itself before serving, so it would serve a file the prefix check
// never saw coming. Decode once, normalise, and also reject any decoded path
// that still contains a literal `..` segment even if normalising it lands
// outside /resumes, since that is traversal intent regardless of destination.
const path = require('path');

function isBlockedUploadPath(rawPath) {
    let decoded;
    try {
        decoded = decodeURIComponent(String(rawPath ?? ''));
    } catch {
        return true; // malformed percent-encoding: refuse rather than guess.
    }
    const slashed = decoded.replace(/\\/g, '/');
    const hasDotDotSegment = slashed.split('/').includes('..');
    const normalized = path.posix.normalize(slashed).toLowerCase();
    return hasDotDotSegment || normalized.startsWith('/resumes');
}

module.exports = { isBlockedUploadPath };
