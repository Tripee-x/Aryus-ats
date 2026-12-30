const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitizeFilenameSegment, buildReportFilename } = require('./reportFilename');

test('sanitizeFilenameSegment leaves a plain name alone, spaces collapsed to dashes', () => {
    assert.equal(sanitizeFilenameSegment('Meera Raghavan', 'x'), 'Meera-Raghavan');
});

test('sanitizeFilenameSegment strips quotes and CR/LF that could break out of a Content-Disposition header', () => {
    const malicious = 'Rob"ert\r\nX-Injected: yes';
    const cleaned = sanitizeFilenameSegment(malicious, 'candidate');
    assert.ok(!cleaned.includes('"'), 'a quote survived');
    assert.ok(!cleaned.includes('\r'), 'a carriage return survived');
    assert.ok(!cleaned.includes('\n'), 'a newline survived');
    assert.match(cleaned, /^[A-Za-z0-9._-]+$/);
});

test('sanitizeFilenameSegment strips path traversal — no slash survives, so no ../ can form', () => {
    const cleaned = sanitizeFilenameSegment('../../etc/passwd', 'candidate');
    assert.ok(!cleaned.includes('/'), 'a slash survived');
    assert.ok(!cleaned.includes('..'), 'a dot-dot segment survived');
    assert.match(cleaned, /^[A-Za-z0-9._-]+$/);
});

test('sanitizeFilenameSegment falls back to the given default when nothing safe survives', () => {
    assert.equal(sanitizeFilenameSegment('???///', 'candidate'), 'candidate');
    assert.equal(sanitizeFilenameSegment('', 'candidate'), 'candidate');
    assert.equal(sanitizeFilenameSegment(null, 'candidate'), 'candidate');
    assert.equal(sanitizeFilenameSegment(undefined, 'candidate'), 'candidate');
});

test('buildReportFilename composes a single-line, fully allow-listed attachment filename end to end', () => {
    const name = buildReportFilename('Rob"ert\r\n../../etc/passwd', '"><script>alert(1)</script>');
    assert.match(name, /^[A-Za-z0-9._-]+\.pdf$/);
    assert.ok(name.endsWith('-report.pdf'));
});

test('buildReportFilename falls back for both segments when both are empty', () => {
    assert.equal(buildReportFilename('', ''), 'candidate-role-report.pdf');
});
