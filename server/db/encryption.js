const crypto = require('crypto');

const ALGO = 'aes-256-gcm';
const IV_LEN = 12;

// The prefix records the original type, not just "this is encrypted".
//
// A JSONB column (parsedResumeJson, questionnaireAnswers, evidence payloads) holds
// an object. Encrypting it necessarily serialises it to a string, and without a
// type marker there is no way to know, on read, whether that string was originally
// a string or an object, so it would come back as JSON text. Every consumer doing
// `facts.work_experience` would then silently read undefined, and employment history
// would stop reaching the screening engine.
//
// 'enc': the plaintext was a string, return it as a string
// 'encj': the plaintext was JSON, parse it back into an object/array
const PREFIX_STRING = 'enc';
const PREFIX_JSON = 'encj';

// Wire-compatible with utils/encryption.js, deliberately.
//
// utils/prismaClient.js has its own field-encryption layer, and both layers read and
// write some of the same columns (resumeText, questionnaireAnswers, parsedResume). Both
// use an `enc:` prefix and AES-256-GCM, so the encoding (hex) and the key derivation
// (ENCRYPTION_KEY decoded as hex) must match exactly, or a value written by one layer is
// unreadable by the other.
function deriveKey(secret) {
  const str = String(secret);
  if (/^[0-9a-f]{64}$/i.test(str)) return Buffer.from(str, 'hex');
  // Fallback for a key that isn't 64 hex chars: keeps this module usable even
  // if ENCRYPTION_KEY does not satisfy the stricter format check in utils/encryption.js.
  return crypto.createHash('sha256').update(str).digest();
}

// null passthrough; format: <prefix>:<iv_hex>:<tag_hex>:<ciphertext_hex>.
function encryptField(value, secret) {
  if (value === null || value === undefined) return value;
  if (isEncrypted(value)) return value; // idempotent re-encrypt

  const isString = typeof value === 'string';
  const prefix = isString ? PREFIX_STRING : PREFIX_JSON;
  const plaintext = isString ? value : JSON.stringify(value);

  const key = deriveKey(secret);
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [prefix, iv.toString('hex'), tag.toString('hex'), ciphertext.toString('hex')].join(':');
}

function isEncrypted(value) {
  return (
    typeof value === 'string' &&
    (value.startsWith(`${PREFIX_STRING}:`) || value.startsWith(`${PREFIX_JSON}:`))
  );
}

// Some older rows use a different format: base64-encoded, with key = sha256(secret).
// Try hex first (the current format), then fall back to base64, so both kinds of row
// stay readable.
function tryDecipher(ivBuf, tagBuf, dataBuf, key) {
  const decipher = crypto.createDecipheriv(ALGO, key, ivBuf);
  decipher.setAuthTag(tagBuf);
  return Buffer.concat([decipher.update(dataBuf), decipher.final()]).toString('utf8');
}

function decryptField(value, secret) {
  if (value === null || value === undefined) return value;
  if (!isEncrypted(value)) return value; // idempotent: plain values pass through

  const prefix = value.startsWith(`${PREFIX_JSON}:`) ? PREFIX_JSON : PREFIX_STRING;
  const rest = value.slice(prefix.length + 1);
  const [ivPart, tagPart, ciphertextPart] = rest.split(':');
  if (!ivPart || !tagPart || !ciphertextPart) return value; // malformed — return raw, never throw on read

  let plaintext;
  try {
    plaintext = tryDecipher(
      Buffer.from(ivPart, 'hex'), Buffer.from(tagPart, 'hex'), Buffer.from(ciphertextPart, 'hex'),
      deriveKey(secret)
    );
  } catch {
    try {
      const legacyKey = crypto.createHash('sha256').update(String(secret)).digest();
      plaintext = tryDecipher(
        Buffer.from(ivPart, 'base64'), Buffer.from(tagPart, 'base64'), Buffer.from(ciphertextPart, 'base64'),
        legacyKey
      );
    } catch {
      // Wrong key, tampered data, or a format neither layer recognises — a read
      // path must not become the thing that loses a candidate's record.
      return value;
    }
  }

  if (prefix === PREFIX_JSON) {
    try {
      return JSON.parse(plaintext);
    } catch {
      // Decryption succeeded but the payload is not valid JSON. Returning the raw
      // string is better than throwing: the caller can still see the data, and a
      // read path must not become the thing that loses a candidate's record.
      return plaintext;
    }
  }

  return plaintext;
}

module.exports = { encryptField, decryptField, isEncrypted };
