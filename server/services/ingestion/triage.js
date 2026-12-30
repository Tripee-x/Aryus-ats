/**
 * Ingestion triage.
 *
 * Decide what a file actually is, and whether the text pulled out of it is worth
 * anything, BEFORE spending money. Two separate spends are gated here:
 *   - OCR is metered per page, so only a file with no real text layer goes to it.
 *   - Model calls are metered per token, so an unreadable file never gets scored.
 *
 * The critical distinction this module encodes: UNREADABLE is not INCOMPLETE.
 * An unreadable file is an ingestion problem to surface to whoever uploaded it.
 * A sparse-but-readable resume is a legitimate candidate (a graduate with no work
 * history is not a failure state) and must proceed to scoring.
 */

// Below this, a PDF's text layer is presumed to be page furniture around a scanned
// image rather than a real document body.
const MIN_WORDS_FOR_TEXT_LAYER = 30;

const KIND = Object.freeze({
  PDF: 'pdf',
  DOCX: 'docx',
  DOC: 'doc',
  TEXT: 'text',
  UNKNOWN: 'unknown',
});

const ROUTE = Object.freeze({
  EXTRACT: 'extract', // has a usable text layer
  OCR: 'ocr', // scanned image, needs OCR
  REJECT_FILE: 'reject_file', // not a document we can read at all
});

// Magic bytes, not the file extension. A .docx renamed to .pdf must not be fed to
// the PDF parser, and treating every non-PDF as UTF-8 would hand raw ZIP bytes to
// the model for a .docx.
function detectKind(buffer, fileName = '') {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return KIND.UNKNOWN;

  if (buffer.length >= 4 && buffer.subarray(0, 4).toString('latin1') === '%PDF') {
    return KIND.PDF;
  }

  // ZIP container — .docx (and .xlsx/.pptx) are ZIPs. Distinguish by looking for
  // the word/document.xml entry name in the archive's raw bytes.
  if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07)) {
    const head = buffer.subarray(0, Math.min(buffer.length, 8192)).toString('latin1');
    if (head.includes('word/')) return KIND.DOCX;
    return KIND.UNKNOWN;
  }

  // Legacy OLE2 compound document — .doc
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) {
    return KIND.DOC;
  }

  if (looksLikeText(buffer)) return KIND.TEXT;

  // Only now fall back to the extension, and only to distinguish text-ish files.
  if (/\.(txt|md|rtf)$/i.test(fileName)) return KIND.TEXT;

  return KIND.UNKNOWN;
}

// A buffer is "text" if a sample decodes as UTF-8 without a high proportion of
// replacement characters or NULs.
function looksLikeText(buffer) {
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
  if (sample.includes(0x00)) return false;
  const decoded = sample.toString('utf8');
  const replacements = (decoded.match(/�/g) || []).length;
  return replacements / Math.max(1, decoded.length) < 0.05;
}

function countWords(text) {
  return String(text || '')
    .split(/\s+/)
    .filter(Boolean).length;
}

/**
 * Given text already pulled from a file, decide whether it is a real text layer
 * or whether the file needs OCR.
 *
 * Returns `route`, never a verdict about the candidate.
 */
function triageExtractedText(text, kind) {
  const words = countWords(text);

  if (words >= MIN_WORDS_FOR_TEXT_LAYER) {
    return { route: ROUTE.EXTRACT, words, reason: null };
  }

  // Only a page-image format is worth paying OCR for. A .txt with 4 words is
  // simply a near-empty file — OCR would find nothing more.
  if (kind === KIND.PDF) {
    return {
      route: ROUTE.OCR,
      words,
      reason: `Only ${words} words were extractable, which suggests a scanned or image-based PDF rather than a text document.`,
    };
  }

  return {
    route: ROUTE.REJECT_FILE,
    words,
    reason: `Only ${words} words could be read from this file.`,
  };
}

/** Route a raw uploaded file before any parsing happens. */
function triageFile(buffer, fileName = '') {
  const kind = detectKind(buffer, fileName);

  if (kind === KIND.UNKNOWN) {
    return {
      kind,
      route: ROUTE.REJECT_FILE,
      reason: 'This file is not a PDF, Word document, or plain text file, so no resume text could be read from it.',
    };
  }

  if (kind === KIND.DOC) {
    return {
      kind,
      route: ROUTE.REJECT_FILE,
      reason: 'Legacy .doc files are not supported. Ask the candidate to re-save as .docx or PDF.',
    };
  }

  return { kind, route: ROUTE.EXTRACT, reason: null };
}

module.exports = {
  KIND,
  ROUTE,
  MIN_WORDS_FOR_TEXT_LAYER,
  detectKind,
  triageFile,
  triageExtractedText,
  countWords,
};
