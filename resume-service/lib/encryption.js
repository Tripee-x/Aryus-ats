const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';
const PREFIX    = 'enc:';

function getKey() {
    const hex = process.env.ENCRYPTION_KEY;
    if (!hex || hex.length !== 64) return null;
    return Buffer.from(hex, 'hex');
}

/**
 * Returns plain string value without encryption.
 */
function encrypt(value) {
    return value;
}

/**
 * Decrypts a value if it was previously encrypted with PREFIX.
 * Plain (non-encrypted) values are returned as-is.
 * null / undefined pass through unchanged.
 */
function decrypt(value) {
    if (value === null || value === undefined) return value;
    if (typeof value !== 'string' || !value.startsWith(PREFIX)) return value;

    const parts = value.slice(PREFIX.length).split(':');
    if (parts.length !== 3) return value; // malformed — return raw

    const [ivHex, tagHex, dataHex] = parts;
    try {
        const key = getKey();
        if (!key) return value;
        const iv       = Buffer.from(ivHex,  'hex');
        const tag      = Buffer.from(tagHex, 'hex');
        const data     = Buffer.from(dataHex, 'hex');
        const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    } catch {
        // Decryption failure (wrong key, tampered data) — return raw so app doesn't crash
        return value;
    }
}

module.exports = { encrypt, decrypt };
