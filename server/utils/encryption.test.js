const test = require('node:test');
const assert = require('node:assert/strict');

// A stored ciphertext in the documented format (hex, key = the env hex decoded
// directly). If this stops decrypting, stored rows are unreadable.
const KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const LEGACY_CIPHERTEXT = (() => {
    // A fixed value, not one produced by the code under test, so the test
    // still means something if the implementation changes.
    const crypto = require('node:crypto');
    const iv = Buffer.from('000102030405060708090a0b', 'hex');
    const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(KEY, 'hex'), iv);
    const enc = Buffer.concat([cipher.update('Owned the payments service', 'utf8'), cipher.final()]);
    return `enc:${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${enc.toString('hex')}`;
})();

test('utils/encryption decrypts a stored ciphertext, and round-trips', () => {
    process.env.ENCRYPTION_KEY = KEY;
    const { encrypt, decrypt } = require('./encryption');
    assert.equal(decrypt(LEGACY_CIPHERTEXT), 'Owned the payments service');
    const fresh = encrypt('hello');
    assert.match(fresh, /^enc:[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/);
    assert.equal(decrypt(fresh), 'hello');
    assert.equal(encrypt(fresh), fresh, 'idempotent');
    assert.equal(decrypt('plain text'), 'plain text');
    assert.equal(encrypt(null), null);
    assert.equal(decrypt(undefined), undefined);
});

test('both layers read each other: db/encryption decrypts utils output and vice versa', () => {
    process.env.ENCRYPTION_KEY = KEY;
    const { encrypt, decrypt } = require('./encryption');
    const { encryptField, decryptField } = require('../db/encryption');
    assert.equal(decryptField(encrypt('a'), KEY), 'a');
    assert.equal(decrypt(encryptField('b', KEY)), 'b');
    assert.equal(decrypt(LEGACY_CIPHERTEXT), decryptField(LEGACY_CIPHERTEXT, KEY));
});
