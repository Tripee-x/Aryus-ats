const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const { localOcr } = require('./ocr');

const hasBin = (bin) => {
    try { execFileSync('command', ['-v', bin], { stdio: 'ignore', shell: '/bin/bash' }); return true; }
    catch { return false; }
};
const tesseractAvailable = hasBin('tesseract');

const FIXTURE = path.join(__dirname, '__fixtures__', 'scan.png');

test('localOcr recognises text from a scanned image (local, no network)', { skip: !tesseractAvailable && 'tesseract not installed' }, async () => {
    const buf = fs.readFileSync(FIXTURE);
    const { text } = await localOcr(buf, { fileName: 'scan.png' });
    const upper = text.toUpperCase();
    assert.ok(upper.includes('PRIYA'), `expected PRIYA in OCR output, got: ${text}`);
    assert.ok(upper.includes('BACKEND'), `expected BACKEND in OCR output, got: ${text}`);
});

test('localOcr refuses empty input with a NEEDS_OCR error', async () => {
    await assert.rejects(() => localOcr(Buffer.alloc(0), {}), (err) => {
        assert.equal(err.code, 'NEEDS_OCR');
        return true;
    });
});
