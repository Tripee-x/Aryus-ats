'use strict';
// Small files and texts that can stop or kill the server for every visitor if parsing them is not bounded.
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const ExcelJS = require('exceljs');

const { extractDocument } = require('./extract');
const { runIsolated, createLimiter } = require('./isolate');
const { localOcr } = require('./ocr');
const { parsePDF } = require('../pdfService');
const { xlsxBufferToGrid, MAX_ROWS } = require('../../utils/xlsxGrid');
const { boundText, MAX_CHARS } = require('../../utils/boundText');
const { parseContact } = require('./resumeContact');
const { parseResume } = require('./resumeParser');
const { resumeSignals } = require('./resumeSignals');
const { maskResume } = require('../screening/piiMask');

/** A zip with one deflated entry; `claim` is the unpacked size it writes in its headers. */
function zipOf(name, content, claim = content.length) {
    const data = zlib.deflateRawSync(content, { level: 9 });
    const fileName = Buffer.from(name);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0); common.writeUInt16LE(8, 4);
    common.writeUInt32LE(zlib.crc32(content), 10); common.writeUInt32LE(data.length, 14); common.writeUInt32LE(claim, 18);
    common.writeUInt16LE(fileName.length, 22);
    const local = Buffer.concat([Buffer.from('504b0304', 'hex'), common, fileName, data]);
    const directory = Buffer.concat([Buffer.from('504b01021400', 'hex'), common, Buffer.alloc(14), fileName]);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
    end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(local.length, 16);
    return Buffer.concat([local, directory, end]);
}

function pdfOf(pageCount, { stream = Buffer.from('BT /F1 12 Tf 20 100 Td (Asha Rao page text) Tj ET'), size = '300 200' } = {}) {
    const packed = zlib.deflateSync(stream);
    const parts = [Buffer.from('%PDF-1.4\n')];
    const offsets = [];
    let at = parts[0].length;
    const add = (body) => {
        const chunk = Buffer.concat([Buffer.from(`${offsets.length + 1} 0 obj\n`), Buffer.isBuffer(body) ? body : Buffer.from(body), Buffer.from('\nendobj\n')]);
        offsets.push(at); parts.push(chunk); at += chunk.length;
    };
    add('<</Type/Catalog/Pages 2 0 R>>');
    add(`<</Type/Pages/Count ${pageCount}/Kids[${Array.from({ length: pageCount }, (_, i) => `${i + 5} 0 R`).join(' ')}]>>`);
    add('<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>');
    add(Buffer.concat([Buffer.from(`<</Length ${packed.length}/Filter/FlateDecode>>stream\n`), packed, Buffer.from('\nendstream')]));
    for (let i = 0; i < pageCount; i += 1) add(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${size}]/Contents 4 0 R/Resources<</Font<</F1 3 0 R>>>>>>`);
    const xref = `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    parts.push(Buffer.from(`${xref}trailer<</Size ${offsets.length + 1}/Root 1 0 R>>\nstartxref\n${at}\n%%EOF`));
    return Buffer.concat(parts);
}

const timed = async (fn) => { const t0 = Date.now(); const value = await fn(); return { value, ms: Date.now() - t0 }; };

test('a Word file that unpacks to 100 MB is refused, whatever size it claims', async () => {
    const bomb = zipOf('word/document.xml', Buffer.alloc(100 * 1024 * 1024, 'a'), 10);
    assert.ok(bomb.length < 200 * 1024);
    const result = await extractDocument(bomb, { fileName: 'cv.docx' });
    assert.equal(result.ok, false);
    assert.match(result.reason, /unpacks to more data/);
});

test('a sheet with two cells in opposite corners is refused instead of being laid out', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('S');
    sheet.getCell('A1').value = 'x';
    sheet.getCell('XFD1048576').value = 'y';
    await assert.rejects(xlsxBufferToGrid(Buffer.from(await workbook.xlsx.writeBuffer())), (err) => err.status === 422 && /too large/.test(err.message));
});

test('empty formatted rows below the data do not count as rows', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('S');
    sheet.getCell('B2').value = 'x';
    sheet.getCell(`A${MAX_ROWS + 50}`).font = { bold: true };
    assert.deepEqual((await xlsxBufferToGrid(Buffer.from(await workbook.xlsx.writeBuffer()))).grid, [['', ''], ['', 'x']]);
});

test('only the first 30 pages of a PDF are read, and the server answers meanwhile', async () => {
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 10);
    const { value } = await timed(() => parsePDF(pdfOf(3000)));
    clearInterval(timer);
    assert.equal(value.text.match(/Asha Rao/g).length, 30);
    assert.ok(ticks > 3, 'the event loop kept running');
});

test('a parse that never ends is stopped, and one that needs too much memory ends only its worker', async () => {
    const fixtures = require.resolve('./__fixtures__/hostileFunctions.js');
    const tooComplex = (err) => err.code === 'DOCUMENT_TOO_COMPLEX' && err.status === 422;
    await assert.rejects(runIsolated(fixtures, 'spin', [], { timeoutMs: 300 }), tooComplex);
    await assert.rejects(runIsolated(fixtures, 'fillHeap', [], { heapMb: 32 }), tooComplex);
    await assert.rejects(runIsolated(fixtures, 'fillBuffers', [], { maxGrowthBytes: 150 * 1024 * 1024 }), tooComplex);
    assert.equal(await runIsolated(fixtures, 'echo', [Buffer.from('ok')]), 'ok');
    await assert.rejects(runIsolated(fixtures, 'fail', []), (err) => err.code === 'MINE' && err.message === 'no');
});

test('the limiter runs `max` at a time and tells a long waiter to try again', async () => {
    const limit = createLimiter(1, { maxWaitMs: 30 });
    let release;
    const first = limit(() => new Promise((r) => { release = r; }));
    await assert.rejects(limit(async () => 'second'), (err) => err.code === 'BUSY' && err.status === 503);
    release('first');
    assert.equal(await first, 'first');
    assert.equal(await limit(async () => 'third'), 'third');
});

test('OCR of a scan stops at its deadline', async () => {
    const { value, ms } = await timed(() => localOcr(pdfOf(15, { size: '2400 2400' }), { deadlineMs: 200 }).catch((err) => err));
    assert.equal(value.code, 'NEEDS_OCR');
    if (!/not installed/.test(value.message)) assert.match(value.message, /took too long/);
    assert.ok(ms < 5000, `${ms} ms`);
});

test('text made to be slow is read quickly', async () => {
    const units = ['a', '- ', '-', ' ', '\n', '1 ', '1', 'a.', 'a@', '@a.', 'a-', 'www.', 'Reference ', 'A ', '(', '\t\n'];
    for (const unit of units) {
        const text = boundText(`Asha Rao\n${unit.repeat(Math.ceil(300000 / unit.length))}x`);
        const { ms } = await timed(async () => { parseContact(text); parseResume(text); maskResume(text, { candidateName: 'Asha Rao' }); resumeSignals(text); });
        assert.ok(ms < 2500, `${JSON.stringify(unit)}: ${ms} ms`);
    }
});

test('ordinary text passes through unchanged', () => {
    const text = 'Asha Rao\nasha.rao@example.com | +91 98765 43210\n\n\nEXPERIENCE\n  Built   things, 2019 - 2023\n';
    assert.equal(boundText(text), text);
    assert.equal(boundText(null), '');
    assert.ok(boundText('ab '.repeat(MAX_CHARS)).length <= MAX_CHARS + 1000);
});
