const test = require('node:test');
const assert = require('node:assert/strict');
const { isBlockedUploadPath } = require('./uploadsGuard');

test('resumes paths are blocked, case-insensitively', () => {
    assert.equal(isBlockedUploadPath('/resumes/a.pdf'), true);
    assert.equal(isBlockedUploadPath('/RESUMES/a.pdf'), true);
});

test('traversal into resumes is blocked, plain and encoded', () => {
    assert.equal(isBlockedUploadPath('/x/../resumes/a.pdf'), true);
    assert.equal(isBlockedUploadPath('/x/%2e%2e/resumes/a.pdf'), true);
    assert.equal(isBlockedUploadPath('/%2e%2e/resumes/a.pdf'), true);
});

test('an encoded slash into resumes is blocked', () => {
    assert.equal(isBlockedUploadPath('/resumes%2fa.pdf'), true);
});

test('malformed percent-encoding is blocked rather than guessed at', () => {
    assert.equal(isBlockedUploadPath('/%E0%A4%A'), true);
});

test('a traversal segment is blocked even when it does not land under resumes', () => {
    assert.equal(isBlockedUploadPath('/../etc/passwd'), true);
});

test('legacy interview videos are unaffected', () => {
    assert.equal(isBlockedUploadPath('/videos/a.webm'), false);
    assert.equal(isBlockedUploadPath('/interview-123.webm'), false);
});
