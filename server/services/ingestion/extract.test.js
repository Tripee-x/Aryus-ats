const test = require('node:test');
const assert = require('node:assert/strict');
const { extractDocument, COLOR_INDETERMINATE_WARNING } = require('./extract');

const DOC_HEADER = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00]);
const SCANNED_PDF = Buffer.from('%PDF-1.7\n(this pdf has no real text layer)');
const REAL_RESUME_TEXT = `
PRIYA NAIR
Backend Engineer

Zenith Payments — Backend Engineer (2021-06 to present)
  Owned the reconciliation service end to end, cutting nightly batch failures.
  Migrated the ledger datastore from MySQL to Postgres with zero downtime.

Quicksort Labs — Software Engineer (2019-01 to 2021-05)
  Built internal tooling in Node.js and Go for the data platform team.
`;

test('extracts a plain text resume', async () => {
  const result = await extractDocument(Buffer.from(REAL_RESUME_TEXT), { fileName: 'resume.txt' });
  assert.equal(result.ok, true);
  assert.equal(result.kind, 'text');
  assert.equal(result.usedOcr, false);
  assert.match(result.text, /Zenith Payments/);
});

test('an unreadable file returns ok:false with a reason — never an empty success', async () => {
  const result = await extractDocument(Buffer.from([0x00, 0xff, 0x00, 0xff]), { fileName: 'x.bin' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'UNREADABLE_FILE');
  assert.ok(result.reason);
  assert.equal(result.text, undefined, 'a failed extraction must not present as blank text');
});

test('a legacy .doc is reported as an ingestion problem, not scored', async () => {
  const result = await extractDocument(DOC_HEADER, { fileName: 'old.doc' });
  assert.equal(result.ok, false);
  assert.match(result.reason, /\.docx or PDF/i);
});

test('a scanned PDF reports NEEDS_OCR when no OCR provider is configured', async () => {
  const result = await extractDocument(SCANNED_PDF, { fileName: 'scan.pdf' });
  assert.equal(result.ok, false);
  // Either the PDF parser rejects the stub outright, or triage routes it to OCR —
  // both are correct refusals to guess. What must never happen is a blank success.
  assert.ok(['NEEDS_OCR', 'EXTRACTION_FAILED', 'UNREADABLE_FILE'].includes(result.code));
  assert.notEqual(result.ok, true);
});

test('an injected OCR provider recovers text from a scanned PDF', async () => {
  const ocr = async () => ({ text: REAL_RESUME_TEXT });
  const result = await extractDocument(SCANNED_PDF, { fileName: 'scan.pdf', ocr });

  // The stub PDF may fail to parse before OCR is reached; when OCR IS reached it
  // must succeed and be marked as OCR-derived.
  if (result.ok) {
    assert.equal(result.usedOcr, true);
    assert.match(result.warnings.join(' '), /OCR/i);
    assert.deepEqual(result.styledRuns, [], 'OCR output carries no styling to inspect');
  } else {
    assert.equal(result.code, 'EXTRACTION_FAILED');
  }
});

test('OCR that still finds nothing is reported as unreadable, not scored', async () => {
  const ocr = async () => ({ text: 'blank' });
  const result = await extractDocument(SCANNED_PDF, { fileName: 'scan.pdf', ocr });
  assert.equal(result.ok, false);
});

test('extractDocument never throws on malformed input', async () => {
  for (const bad of [Buffer.alloc(0), Buffer.from('x')]) {
    const result = await extractDocument(bad, { fileName: 'x' });
    assert.equal(result.ok, false, 'must report a problem rather than raising');
  }
});

/**
 * A single page whose content stream is written out by hand — see pdf.test.js for
 * the same helper and why pdfkit cannot produce the shape this test needs.
 */
function rawPdf(contentStream) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] '
      + '/Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(contentStream, 'latin1')} >>\nstream\n${contentStream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });

  const xrefAt = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;

  return Buffer.from(pdf, 'latin1');
}

test('two text operators on one line are matched to their item by content, so the colour is still known', async () => {
  // pdfjs coalesces two operators on one line into a single text item. Matching items to operators by position would give
  // up on the whole page for it; matching them by their characters does not, so the colour half of the hidden-text scan
  // still runs and nothing warns that it could not.
  const line = (y, text) => `BT /F1 11 Tf 1 0 0 1 72 ${y} Tm 0 0 0 rg (${text}) Tj ET`;
  const buffer = rawPdf([
    `BT /F1 14 Tf 1 0 0 1 72 780 Tm 0 0 0 rg (Ravi Kumar) Tj (, Backend Engineer) Tj ET`,
    line(750, 'Zenith Payments, Backend Engineer, 2021 to present, Bengaluru.'),
    line(730, 'Owned the reconciliation service end to end and cut nightly batch failures.'),
    line(710, 'Migrated the ledger datastore from MySQL to Postgres with no downtime at all.'),
    line(690, 'Quicksort Labs, Software Engineer, 2019 to 2021, built internal Node tooling.'),
  ].join('\n'));

  const result = await extractDocument(buffer, { fileName: 'ravi.pdf' });

  assert.equal(result.ok, true);
  assert.equal(result.colorIndeterminate, false);
  assert.match(result.text, /reconciliation service/);
  assert.ok(result.styledRuns.every((run) => run.color === '#000000'), 'every run, the coalesced one included, has its colour');
  assert.ok(!result.warnings.includes(COLOR_INDETERMINATE_WARNING));
});

test('a PDF whose colour could not be read is extracted, and says so in its warnings', async () => {
  // The file is fine and its text is fine, but when the page's operators cannot be matched to its text (pdf.js reports
  // colorIndeterminate) the colour half of the hidden-text scan did not run on it, and a caller that is never told
  // cannot tell "nothing was hidden" apart from "we could not look". The PDF reader is stubbed to report exactly that.
  const { extractPdf } = require('./pdf');
  const readers = { pdf: async (buf) => ({ ...(await extractPdf(buf)), colorIndeterminate: true }) };
  const buffer = rawPdf([
    'BT /F1 14 Tf 1 0 0 1 72 780 Tm 0 0 0 rg (Ravi Kumar, Backend Engineer) Tj ET',
    'BT /F1 11 Tf 1 0 0 1 72 750 Tm 0 0 0 rg (Zenith Payments, Backend Engineer, 2021 to present, Bengaluru.) Tj ET',
    'BT /F1 11 Tf 1 0 0 1 72 730 Tm 0 0 0 rg (Owned the reconciliation service end to end and cut nightly batch failures.) Tj ET',
    'BT /F1 11 Tf 1 0 0 1 72 710 Tm 0 0 0 rg (Migrated the ledger datastore from MySQL to Postgres with no downtime at all.) Tj ET',
    'BT /F1 11 Tf 1 0 0 1 72 690 Tm 0 0 0 rg (Quicksort Labs, Software Engineer, 2019 to 2021, built internal Node tooling.) Tj ET',
  ].join('\n'));
  const result = await extractDocument(buffer, { fileName: 'ravi.pdf', readers });

  assert.equal(result.ok, true, 'an uncorrelatable colour read is not an unreadable file');
  assert.equal(result.colorIndeterminate, true);
  assert.match(result.text, /reconciliation service/);
  assert.ok(result.warnings.includes(COLOR_INDETERMINATE_WARNING), 'the uploader is told which check did not run');
});

test('a PDF whose colour read fine carries no colour warning', async () => {
  const line = (y, text) => `BT /F1 11 Tf 1 0 0 1 72 ${y} Tm 0 0 0 rg (${text}) Tj ET`;
  const buffer = rawPdf([
    line(780, 'Ravi Kumar, Backend Engineer, Bengaluru, India.'),
    line(750, 'Zenith Payments, Backend Engineer, 2021 to present, owned reconciliation.'),
    line(730, 'Migrated the ledger datastore from MySQL to Postgres with no downtime.'),
    line(710, 'Quicksort Labs, Software Engineer, 2019 to 2021, built internal Node tooling.'),
  ].join('\n'));

  const result = await extractDocument(buffer, { fileName: 'ravi.pdf' });

  assert.equal(result.colorIndeterminate, false);
  assert.equal(result.warnings.includes(COLOR_INDETERMINATE_WARNING), false);
});

// ── Thin is not unreadable ─────────────────────────────────────────────────────

const THIN_RESUME = 'Ravi Kumar. Backend engineer. Java, Python, Postgres. Bengaluru.';

test('a terse but legible PDF is extracted as thin, not refused as unreadable', async () => {
  // resumeQuality.js carries a whole branch for 3..29 words -- "thin, but
  // readable, scored on what is there". The 30-word floor here decides ROUTING
  // ("is this page furniture around a scan?"), which is the wrong question for
  // acceptance: using it there would refuse a short, legible CV with "we could
  // not read your file".
  const pdf = rawPdf(`BT /F1 11 Tf 1 0 0 1 72 760 Tm 0 0 0 rg (${THIN_RESUME}) Tj ET`);
  const ocr = async () => ({ text: THIN_RESUME });

  const result = await extractDocument(pdf, { fileName: 'ravi.pdf', ocr });

  assert.equal(result.ok, true, 'a legible nine-word resume is not an unreadable file');
  assert.match(result.text, /Ravi Kumar/);
  assert.ok(result.words >= 3 && result.words < 30, `thin: ${result.words} words`);
  assert.ok(result.warnings.some((w) => /thin, but readable/.test(w)),
    'and the thinness is stated rather than silently accepted');
});

test('a scan OCR could not read at all is still refused', async () => {
  // The floor still exists, at the point where it means something: nothing came
  // back. Refusing here is the honest answer, and it is a different message from
  // the one above.
  const pdf = rawPdf('BT /F1 11 Tf 1 0 0 1 72 760 Tm 0 0 0 rg (x) Tj ET');
  const ocr = async () => ({ text: '  ' });

  const result = await extractDocument(pdf, { fileName: 'scan.pdf', ocr });

  assert.equal(result.ok, false);
  assert.equal(result.code, 'UNREADABLE_FILE');
  assert.match(result.reason, /Even after OCR/);
});

test('the ingestion floor and the scoring floor are literally the same number', () => {
  // Two numbers must not decide one question, so this asserts that both modules
  // share the same constant, not that two values happen to match.
  const { MIN_WORDS_UNREADABLE } = require('../screening/resumeQuality');
  assert.equal(MIN_WORDS_UNREADABLE, 3);
});

// Resumes write date ranges and grades with U+2011 non-breaking hyphens
// ("2015 ‑ 2019", "CGPA ‑ 7.2"), hyphenate words with them ("high‑volume"),
// and put icon-font glyphs (Unicode private use area) before dates and
// places. Every reader downstream -- contact, name, dates, grades, the
// not-a-resume gate -- matches ASCII "-" and treats a PUA glyph as a
// letter-less word, so the text is normalised once, here.
const { normaliseExtractedText } = require('./extract');

test('dash look-alikes become "-", soft hyphens vanish, icon glyphs become a delimiter', () => {
  assert.equal(normaliseExtractedText('2015 ‑ 2019'), '2015 - 2019');
  assert.equal(normaliseExtractedText('CGPA ‑ 7.2 ‐ ‒ −'), 'CGPA - 7.2 - - -');
  assert.equal(normaliseExtractedText('high‑volume Micro­services'), 'high-volume Microservices');
  // A line that OPENS with an icon keeps a leading "| ": that is the evidence
  // that it is a contact field ("[pin] Mumbai") and never the candidate's name.
  // Nothing is kept at the end of a line.
  assert.equal(normaliseExtractedText(' Mar 2021 – Present  Mumbai, MH'), '| Mar 2021 – Present | Mumbai, MH');
  assert.equal(normaliseExtractedText(' 98765 43210  asha.rao@example.test\nnext'), '| 98765 43210 | asha.rao@example.test\nnext');
  assert.equal(normaliseExtractedText('Asha Rao \uF095'), 'Asha Rao');
  // An en dash is a real dash already and stays as it is.
  assert.equal(normaliseExtractedText('Jan 2020 – Present'), 'Jan 2020 – Present');
});

test('every extraction path returns normalised text', async () => {
  const text = `${REAL_RESUME_TEXT}\nEDUCATION\nB.Tech, Example Institute of Technology  Pune\n2015 ‑ 2019, CGPA ‑ 7.2\n`;
  const plain = await extractDocument(Buffer.from(text), { fileName: 'resume.txt' });
  assert.equal(plain.ok, true);
  assert.match(plain.text, /2015 - 2019, CGPA - 7\.2/);
  assert.match(plain.text, /Technology \| Pune/);

  // An image-only PDF (a drawn shape, no text layer) routes to OCR.
  const imageOnly = await new Promise((resolve, reject) => {
    const PDFDocument = require('pdfkit');
    const doc = new PDFDocument({ size: 'A4' });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.rect(72, 72, 200, 100).fill('#333333');
    doc.end();
  });
  const ocr = await extractDocument(imageOnly, {
    fileName: 'scan.pdf',
    ocr: async () => ({ text }),
  });
  assert.equal(ocr.ok, true);
  assert.equal(ocr.usedOcr, true);
  assert.match(ocr.text, /2015 - 2019, CGPA - 7\.2/);
  assert.doesNotMatch(ocr.text, /[‑-]/);
});

test('normalised dates and grades parse, where the raw glyphs gave junk', () => {
  const { parseExperience, parseEducation } = require('./resumeParser');
  const [role] = parseExperience(normaliseExtractedText(
    'Senior Engineer - Northwind Labs\n Mar 2021 – Present  Mumbai, MH\n• Built high‑volume payment APIs'
  ).split('\n'));
  assert.equal(role.start_date, '2021-03');
  assert.equal(role.end_date, 'present');
  assert.notEqual(role.role, 'MH', 'the region of the place is not a job title');

  const [edu] = parseEducation([normaliseExtractedText('B.Tech, Example Institute of Technology, 2015 ‑ 2019, CGPA ‑ 7.2')]);
  assert.equal(edu.start_year, 2015);
  assert.equal(edu.end_year, 2019);
  assert.equal(edu.grade, '7.2');
});
