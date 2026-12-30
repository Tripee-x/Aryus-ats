const test = require('node:test');
const assert = require('node:assert/strict');
const { KIND, ROUTE, detectKind, triageFile, triageExtractedText, countWords } = require('./triage');

const PDF_HEADER = Buffer.from('%PDF-1.7\n%âãÏÓ\n');
const DOCX_HEADER = Buffer.concat([
  Buffer.from([0x50, 0x4b, 0x03, 0x04]),
  Buffer.from('...[Content_Types].xml...word/document.xml...'),
]);
const XLSX_HEADER = Buffer.concat([
  Buffer.from([0x50, 0x4b, 0x03, 0x04]),
  Buffer.from('...[Content_Types].xml...xl/workbook.xml...'),
]);
const DOC_HEADER = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00]);

test('detects file kind from magic bytes, not the extension', () => {
  assert.equal(detectKind(PDF_HEADER, 'resume.docx'), KIND.PDF, 'magic bytes must win over a lying extension');
  assert.equal(detectKind(DOCX_HEADER, 'resume.pdf'), KIND.DOCX);
  assert.equal(detectKind(DOC_HEADER, 'resume.doc'), KIND.DOC);
  assert.equal(detectKind(Buffer.from('Plain resume text here'), 'resume.txt'), KIND.TEXT);
});

test('a .docx is never mistaken for text — the trap that fed raw ZIP bytes to the model', () => {
  const kind = detectKind(DOCX_HEADER, 'jd.docx');
  assert.equal(kind, KIND.DOCX);
  assert.notEqual(kind, KIND.TEXT);
});

test('a non-Word ZIP (xlsx) is not accepted as a document', () => {
  assert.equal(detectKind(XLSX_HEADER, 'sheet.xlsx'), KIND.UNKNOWN);
});

test('binary junk and empty buffers are UNKNOWN, never TEXT', () => {
  assert.equal(detectKind(Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe]), 'x.bin'), KIND.UNKNOWN);
  assert.equal(detectKind(Buffer.alloc(0), 'empty'), KIND.UNKNOWN);
  assert.equal(detectKind(null, 'x'), KIND.UNKNOWN);
});

test('triageFile rejects an unreadable file with a recruiter-actionable reason', () => {
  const result = triageFile(Buffer.from([0x00, 0xff, 0x00, 0xff]), 'mystery.bin');
  assert.equal(result.route, ROUTE.REJECT_FILE);
  assert.match(result.reason, /not a PDF, Word document, or plain text/i);
});

test('triageFile rejects legacy .doc with an actionable next step', () => {
  const result = triageFile(DOC_HEADER, 'old.doc');
  assert.equal(result.route, ROUTE.REJECT_FILE);
  assert.match(result.reason, /re-save as \.docx or PDF/i);
});

test('a PDF with almost no extractable text routes to OCR, not to rejection', () => {
  const result = triageExtractedText('Page 1 of 2', KIND.PDF);
  assert.equal(result.route, ROUTE.OCR);
  assert.match(result.reason, /scanned or image-based/i);
});

test('a text file with almost no content is rejected rather than sent to paid OCR', () => {
  const result = triageExtractedText('hello there', KIND.TEXT);
  assert.equal(result.route, ROUTE.REJECT_FILE, 'OCR of a .txt would find nothing more and would cost money');
});

test('a resume with real content routes straight to extraction', () => {
  const realResume = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ');
  const result = triageExtractedText(realResume, KIND.PDF);
  assert.equal(result.route, ROUTE.EXTRACT);
  assert.equal(result.words, 60);
});

test('a sparse but readable resume (a graduate with no work history) still proceeds', () => {
  const graduateResume = `
    ANJALI SHARMA
    B.Tech Computer Science, VIT Vellore, 2025
    Skills: Python, Java, SQL, Git, React
    Projects: Built a campus event booking app used by 400 students
    Seeking an entry level software engineering role
  `;
  const result = triageExtractedText(graduateResume, KIND.PDF);
  assert.equal(result.route, ROUTE.EXTRACT, 'sparse is not unreadable — this is a legitimate candidate');
});

test('countWords ignores whitespace runs', () => {
  assert.equal(countWords('  a   b \n\n c  '), 3);
  assert.equal(countWords(''), 0);
  assert.equal(countWords(null), 0);
});
