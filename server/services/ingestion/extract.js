/**
 * Ingestion orchestrator: raw uploaded bytes -> text + styled runs, or an
 * explicit, human-readable ingestion problem.
 *
 * Contract: this module NEVER returns a score, a verdict, or a fabricated empty
 * result. Either it yields readable text, or it reports `ok: false` with a reason
 * a recruiter can act on ("ask the candidate to re-save as PDF"). An unreadable
 * file is an upload problem, not a judgement about the person, so a blank parse
 * must be distinguishable from a genuinely empty resume.
 *
 * The OCR provider is an injection seam, defaulting to "not configured" — OCR is
 * metered per page, so it must be a deliberate opt-in rather than something that
 * silently starts billing.
 */

const { KIND, ROUTE, triageFile, triageExtractedText } = require('./triage');
const { MIN_WORDS_UNREADABLE } = require('../screening/resumeQuality');
const { runIsolated } = require('./isolate');
const { boundText } = require('../../utils/boundText');

class IngestionError extends Error {
  constructor(message, { code, kind } = {}) {
    super(message);
    this.name = 'IngestionError';
    this.code = code; // UNREADABLE_FILE | NEEDS_OCR | EXTRACTION_FAILED
    this.kind = kind;
  }
}

// Surfaced to the uploader and carried into screening. A PDF whose colours could
// not be correlated to its text is not a bad file and is not refused — but the
// colour half of the hidden-text scan did not run on it, and a caller that never
// hears about that cannot tell "nothing was hidden" from "we could not look".
const COLOR_INDETERMINATE_WARNING = 'This PDF\'s colour information could not be read reliably, '
  + 'so it could not be checked for text hidden by colour. Its text was extracted normally.';

// One normalisation every consumer of extracted text sees (contact, name,
// dates, grades, the not-a-resume gate, the stored resume text). Resumes
// write ranges and grades with U+2011 non-breaking hyphens ("2015 \u2011 2019",
// "CGPA \u2011 7.2") and hyphenate words with them, and every reader matches an
// ASCII "-"; U+00AD soft hyphens are invisible line-break hints. Icon-font
// glyphs (Unicode private use areas: the phone, envelope, calendar and pin
// icons) sit where a separator would, so they become one: " | " between two
// fields, nothing at the end of a line, and "| " at the start. The leading
// "| " is kept on purpose: it is the evidence that the line is a contact field
// ("[pin] Bengaluru"), and without it a city above the name is read as the
// name. resumeParser and resumeSignals read headings and roles through it. Left
// raw, the glyphs turn "[calendar] Mar 2021 - Present [pin] Mumbai, MP" into a
// job titled "MP" at a company called "Mumbai".
//
// Only `text` is normalised. styledRuns keep their own strings: the hidden-text
// scan reads each run on its own and nothing maps text offsets back to runs
// (integrityScanner.scanHiddenText, integrityGate.hiddenTextFindingsAt).
const DASH_LOOKALIKES = /[\u2010\u2011\u2012\u2212]/g;
const SOFT_HYPHEN = /\u00AD/g;
const HAS_ICON_GLYPH = /[\uE000-\uF8FF\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/u;
const ICON_GLYPHS = /[ \t]*[\uE000-\uF8FF\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]+(?:[ \t]*[\uE000-\uF8FF\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]+)*[ \t]*/gu;

function normaliseExtractedText(text) {
  return boundText(text)
    .replace(DASH_LOOKALIKES, '-')
    .replace(SOFT_HYPHEN, '')
    .split('\n')
    .map((line) => (HAS_ICON_GLYPH.test(line)
      ? line.replace(ICON_GLYPHS, ' | ').replace(/^\s*\|\s*/, '| ').replace(/\s*\|\s*$/, '')
      : line))
    .join('\n');
}

// In a worker with limits: see isolate.js.
const READERS = {
  pdf: (buffer) => runIsolated(require.resolve('./pdf'), 'extractPdf', [buffer]),
  docx: (buffer) => runIsolated(require.resolve('./docx'), 'extractDocx', [buffer]),
};

function notConfiguredOcr() {
  throw new IngestionError(
    'This looks like a scanned or image-based document, and OCR is not configured on this server.',
    { code: 'NEEDS_OCR' }
  );
}

/**
 * @param {Buffer} buffer      raw uploaded bytes
 * @param {object} options
 * @param {string} options.fileName
 * @param {Function} options.ocr  async (buffer) => { text } — injected, metered
 */
async function extractDocument(buffer, { fileName = '', ocr = notConfiguredOcr, readers = READERS } = {}) {
  const triaged = triageFile(buffer, fileName);

  if (triaged.route === ROUTE.REJECT_FILE) {
    return { ok: false, code: 'UNREADABLE_FILE', kind: triaged.kind, reason: triaged.reason };
  }

  let extracted;
  try {
    extracted = await extractByKind(buffer, triaged.kind, readers);
    extracted = { ...extracted, text: normaliseExtractedText(extracted.text) };
  } catch (err) {
    // Never swallow this into an empty-but-successful result — a parser crash
    // must look different from a genuinely blank document.
    return {
      ok: false,
      code: 'EXTRACTION_FAILED',
      kind: triaged.kind,
      reason: `The ${triaged.kind.toUpperCase()} file could not be read: ${err.message}`,
    };
  }

  const textTriage = triageExtractedText(extracted.text, triaged.kind);

  if (textTriage.route === ROUTE.EXTRACT) {
    const colorIndeterminate = Boolean(extracted.colorIndeterminate);
    return {
      ok: true,
      kind: triaged.kind,
      text: extracted.text,
      styledRuns: extracted.styledRuns || [],
      colorIndeterminate,
      words: textTriage.words,
      usedOcr: false,
      pageCount: extracted.pageCount,
      warnings: [
        ...(extracted.warnings || []),
        ...(colorIndeterminate ? [COLOR_INDETERMINATE_WARNING] : []),
      ],
    };
  }

  if (textTriage.route === ROUTE.OCR) {
    try {
      const rawOcr = await ocr(buffer, { fileName });
      const ocrResult = { ...rawOcr, text: normaliseExtractedText(rawOcr && rawOcr.text) };
      const ocrTriage = triageExtractedText(ocrResult.text, triaged.kind);
      if (ocrTriage.route !== ROUTE.EXTRACT) {
        // OCR has now had its turn and the document is still short. That is the
        // moment to ask which kind of short it is, because the two have opposite
        // answers.
        //
        // The 30-word floor above decides ROUTING — "is this text layer page
        // furniture around a scanned image, worth paying OCR for?". It must not be
        // reused as an ACCEPTANCE test: that would refuse every genuinely terse
        // resume and tell a recruiter "we could not read your file" about a legible
        // CV. resumeQuality.js accepts 3..29 words as "thin, but readable — scored
        // on what is there".
        //
        // So: take whichever pass recovered more, and refuse only when what came
        // back is genuinely nothing. MIN_WORDS_UNREADABLE is imported from
        // resumeQuality rather than restated, so the two cannot disagree.
        const best = ocrTriage.words >= textTriage.words
          ? { text: ocrResult.text, words: ocrTriage.words, usedOcr: true }
          : { text: extracted.text, words: textTriage.words, usedOcr: false };

        if (best.words < MIN_WORDS_UNREADABLE) {
          return {
            ok: false,
            code: 'UNREADABLE_FILE',
            kind: triaged.kind,
            reason: `Even after OCR, only ${best.words} words could be read from this file.`,
          };
        }

        return {
          ok: true,
          kind: triaged.kind,
          text: best.text,
          // OCR carries no colour or font size; neither does a text layer this
          // thin, in any way worth trusting. Either way the hidden-text scan has
          // nothing to inspect, and says so rather than reporting a clean check.
          styledRuns: best.usedOcr ? [] : (extracted.styledRuns || []),
          colorIndeterminate: best.usedOcr ? false : Boolean(extracted.colorIndeterminate),
          words: best.words,
          usedOcr: best.usedOcr,
          pageCount: extracted.pageCount,
          warnings: [
            `Only ${best.words} words could be read from this file — thin, but readable. `
              + 'It is scored on what is there rather than refused.',
            ...(best.usedOcr ? ['Text was recovered by OCR and may contain recognition errors.'] : []),
          ],
        };
      }
      return {
        ok: true,
        kind: triaged.kind,
        text: ocrResult.text,
        // OCR output is a flat text layer — it carries no colour or font size, so
        // hidden-text detection has nothing to inspect on this path.
        styledRuns: [],
        colorIndeterminate: false,
        words: ocrTriage.words,
        usedOcr: true,
        pageCount: extracted.pageCount,
        warnings: ['Text was recovered by OCR and may contain recognition errors.'],
      };
    } catch (err) {
      return {
        ok: false,
        code: err.code || 'NEEDS_OCR',
        kind: triaged.kind,
        reason: err.message,
      };
    }
  }

  return { ok: false, code: 'UNREADABLE_FILE', kind: triaged.kind, reason: textTriage.reason };
}

function extractByKind(buffer, kind, readers) {
  switch (kind) {
    case KIND.PDF:
      return readers.pdf(buffer);
    case KIND.DOCX:
      return readers.docx(buffer);
    case KIND.TEXT:
      return Promise.resolve({ text: buffer.toString('utf8'), styledRuns: [] });
    default:
      return Promise.reject(new IngestionError(`No extractor for file kind "${kind}".`, { code: 'UNREADABLE_FILE', kind }));
  }
}

module.exports = { extractDocument, normaliseExtractedText, IngestionError, COLOR_INDETERMINATE_WARNING };
