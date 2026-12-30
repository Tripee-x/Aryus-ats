/**
 * Field encryption for the main Prisma client (utils/prismaClient.js) and the
 * few controllers that call encrypt/decrypt directly.
 *
 * This is an adapter, so that the cipher has one implementation, in
 * db/encryption.js. Callers get a string-only contract: strings in, `enc:` strings
 * out, null/undefined pass through, decrypt never throws. db/encryption.js also
 * handles the `encj:` JSON form and an older base64 form.
 */
const { encryptField, decryptField } = require('../db/encryption');

function getKey() {
    const hex = process.env.ENCRYPTION_KEY;
    if (!hex) throw new Error('ENCRYPTION_KEY is not set in environment variables');
    if (hex.length !== 64) throw new Error('ENCRYPTION_KEY must be 32 bytes (64 hex chars)');
    return hex;
}

function encrypt(value) {
    if (value === null || value === undefined) return value;
    // This layer always stringifies; a non-string here is a caller's slip,
    // not a request for the JSON form.
    return encryptField(typeof value === 'string' ? value : String(value), getKey());
}

// For a Json column: an object/array comes back as the `encj:` ciphertext, which
// decrypt() parses back into the object. Already-encrypted input is returned as
// it is (encryptField is idempotent), so a copied ciphertext is never
// double-wrapped.
function encryptJson(value) {
    if (value === null || value === undefined) return value;
    return encryptField(value, getKey());
}

function decrypt(value) {
    if (value === null || value === undefined) return value;
    if (typeof value !== 'string') return value;
    return decryptField(value, getKey());
}

module.exports = { encrypt, encryptJson, decrypt };
