/**
 * The two ends of every request: how a body is read, and what is answered when no
 * route matches or something throws. Always JSON under /api, because the client
 * reads `error` from the answer.
 */
'use strict';
const express = require('express');
const multer = require('multer');
const { isDemoMode } = require('../services/demo/config');
const { withoutSnapshots } = require('../services/demo/noSnapshots');

// A bulk commit of 1,000 resumes is about 155 KB and an inline photo up to 1.4 MB.
const JSON_LIMIT = '2mb';

const parseBody = () => [express.json({ limit: JSON_LIMIT }), express.urlencoded({ extended: true })];

/** Last line only: whatever a controller forgets to select, a bcrypt hash is never sent. */
const withoutHashes = (key, value) => (key === 'password' && typeof value === 'string' && /^\$2[aby]\$/.test(value) ? undefined : value);

/**
 * Query values as every route expects them: text, once per name. A repeated name keeps its
 * last value. A zero byte is refused, because the database cannot hold one.
 */
function plainQuery(req, res, next) {
    if (/%00/i.test(req.originalUrl)) return res.status(400).json({ error: 'The address contains a character that cannot be used.' });
    const query = Object.fromEntries(Object.entries(req.query).map(([name, value]) => [name, Array.isArray(value) ? value.at(-1) : value]));
    // Express reads the query anew on every access, so the plain one is put in its place.
    Object.defineProperty(req, 'query', { value: query, writable: true, configurable: true, enumerable: true });
    return next();
}

/** What a signed-in person is sent is theirs: no browser or proxy keeps a copy. A route can still set its own rule. */
function signedInNotStored(req, res, next) {
    if (req.headers.authorization) res.setHeader('Cache-Control', 'private, no-store');
    next();
}

/** What every answer passes through on its way out. */
const jsonReplacer = (env = process.env) => (isDemoMode(env)
    ? (key, value) => withoutSnapshots(key, withoutHashes(key, value))
    : withoutHashes);

const apiNotFound = (req, res) => res.status(404).json({ error: 'There is nothing at this address.' });

const TOO_LARGE = 'That is too much data for one request. Please send something smaller.';

/** The status and sentence for a request that was wrong, or null when the fault is ours. */
function requestFault(err) {
    if (err.message === 'Not allowed by CORS') return [403, 'CORS Error: Origin not allowed'];
    if (err instanceof multer.MulterError) {
        if (/^LIMIT_(?:FILE_SIZE|FIELD_VALUE)$/.test(err.code)) return [413, 'That file is too large. Please upload one under 10 MB.'];
        return [400, 'That upload carried a file or field this page does not accept.'];
    }
    if (err.type === 'entity.too.large') return [413, TOO_LARGE];
    if (err.type === 'entity.parse.failed') return [400, 'The request body is not valid JSON.'];
    const status = err.status || err.statusCode;
    // body-parser (`type`), a malformed %-escape in the URL, a broken multipart body.
    if (status >= 400 && status < 500 && (err.type || err instanceof URIError)) return [status, 'The request could not be read.'];
    if (/^(?:Unexpected end of form|Multipart: Boundary not found|Malformed part header)$/.test(err.message)) return [400, 'The upload was cut off or is not valid. Please try again.'];
    return null;
}

function errorHandler(err, req, res, next) {
    if (res.headersSent) return next(err);
    const fault = requestFault(err);
    if (fault) return res.status(fault[0]).json({ error: fault[1] });
    console.error('Unhandled Express Error:', err);
    if (process.env.NODE_ENV === 'production') return res.status(500).json({ error: 'Something went wrong on our side.' });
    return res.status(500).json({ error: err.message, stack: err.stack });
}

module.exports = { parseBody, jsonReplacer, plainQuery, signedInNotStored, apiNotFound, errorHandler };
