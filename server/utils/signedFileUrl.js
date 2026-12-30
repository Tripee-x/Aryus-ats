'use strict';
/**
 * Short-lived signed links for stored documents that are opened by a plain
 * <a href> (company documents, work-order agreements, application documents). A
 * browser navigation cannot carry the Authorization header /api/files needs, so
 * the endpoint that already checked the reader's access signs the link instead.
 *
 * Resumes are not signed: their viewer fetches with the header and is checked per
 * object (utils/fileAccess.js).
 */
const crypto = require('crypto');

const FILE_PATH = '/api/files/';
const TTL_MS = 2 * 60 * 60 * 1000;

const signature = (key, exp, secret) => crypto.createHmac('sha256', secret).update(`file:${key}:${exp}`).digest('hex');

function signFileUrl(url, { secret = process.env.JWT_SECRET, now = Date.now() } = {}) {
    if (!secret || typeof url !== 'string' || !url.startsWith(FILE_PATH) || url.includes('?')) return url;
    const exp = now + TTL_MS;
    return `${url}?exp=${exp}&sig=${signature(url.slice(FILE_PATH.length), exp, secret)}`;
}

function isValidFileSignature(key, { exp, sig } = {}, { secret = process.env.JWT_SECRET, now = Date.now() } = {}) {
    if (!secret || typeof sig !== 'string' || !(Number(exp) > now)) return false;
    const expected = Buffer.from(signature(key, exp, secret));
    const given = Buffer.from(sig);
    return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

module.exports = { signFileUrl, isValidFileSignature };
