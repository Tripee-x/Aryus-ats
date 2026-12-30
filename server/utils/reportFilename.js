'use strict';

/**
 * The candidate report's Content-Disposition filename is built from two
 * values that people type: a candidate's name
 * and a job's title. Either can carry a quote, a CR/LF, or a `../` sequence,
 * enough to break out of the `filename="..."` quoted string (header
 * injection) or to read as a path if some client or proxy ever resolves it
 * naively (path traversal). Node's own `res.setHeader` already refuses a raw
 * CR/LF in a header value (throws ERR_INVALID_CHAR), which would turn a
 * candidate whose name happens to contain a newline into a 500 instead of a
 * download. Sanitizing here keeps the download working for every candidate
 * and keeps the header safe either way.
 *
 * Allow-list only: anything outside
 * [A-Za-z0-9._-] is replaced. A run of the replacement collapses to one
 * separator, and a run of just dots/dashes at either end is trimmed, so
 * "../../etc/passwd" (no `/` survives the allow-list) can't leave a bare ".."
 * segment at the front, and a name that is nothing but punctuation or emoji
 * falls back to `fallback` rather than producing an empty or dot-only
 * filename.
 */
const DISALLOWED_RUN = /[^A-Za-z0-9._-]+/g;
const REPEATED_DASH = /-+/g;
const EDGE_DOTS_DASHES = /^[-.]+|[-.]+$/g;

function sanitizeFilenameSegment(value, fallback) {
    const cleaned = String(value == null ? '' : value)
        .replace(DISALLOWED_RUN, '-')
        .replace(REPEATED_DASH, '-')
        .replace(EDGE_DOTS_DASHES, '');
    return cleaned || fallback;
}

function buildReportFilename(candidateName, jobTitle) {
    const candidate = sanitizeFilenameSegment(candidateName, 'candidate');
    const role = sanitizeFilenameSegment(jobTitle, 'role');
    return `${candidate}-${role}-report.pdf`;
}

module.exports = { sanitizeFilenameSegment, buildReportFilename };
