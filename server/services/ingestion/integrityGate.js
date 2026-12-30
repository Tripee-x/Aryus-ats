/**
 * Ingestion-time refusal that must stop a resume BEFORE it is stored or
 * scored — never a silent pass-through, and never folded into the generic
 * "unreadable file" message, because this is not a readability problem: the
 * file reads perfectly well.
 *
 * There is ONE named refusal:
 *
 *   LANGUAGE_UNSUPPORTED — the resume is coherent prose, just not in a script
 *     this deployment can evaluate. OCR is configured for English only
 *     (TESSERACT_LANG=eng) and every scoring prompt is written and tuned in
 *     English, so scoring a non-English resume would not be an honest
 *     assessment. This is deliberately distinct from resumeQuality.js's
 *     "garbled OCR" refusal: that one is Unicode-aware and does not fire on
 *     genuine non-Latin prose, so a human reading THIS error is told the true
 *     reason rather than "extraction failed".
 *
 * This stops ingestion outright — the caller must not proceed to storage or
 * scoring on it. It returns a distinct, named reason a person can act on.
 *
 * Hidden text (tiny font, colour matched to the page) is deliberately NOT a
 * refusal. Measured on 236 resumes, 14 of them (~6%) carry a HIGH-severity
 * hidden-text finding under this heuristic — overwhelmingly ordinary template
 * artefacts (a light-grey footer or watermark landing inside the tight
 * colour-distance threshold), not keyword stuffing. Refusing on it would turn
 * away legitimate candidates, which integrityScanner.js's "never a rejection"
 * invariant exists to prevent. `hiddenTextFindingsAt` below still runs the
 * scan, so a genuine 1pt keyword dump is detected; callers persist its result
 * and it becomes a scoring-time review flag via integrityScanner.scanIntegrity's
 * `precomputedHiddenTextFindings`, the same path every other integrity finding
 * takes.
 */

'use strict';

const { scanHiddenText } = require('../screening/integrityScanner');

// \p{Script=Latin} covers accented Latin (café, Müller). Measured on samples: an
// English resume with a foreign name reads as 0% non-Latin, one with a name
// written out in Devanagari reads as ~4%, a genuine Hindi resume reads as 100%.
const LATIN_LETTER = /\p{Script=Latin}/u;
const ANY_LETTER = /\p{L}/gu;

// Below this many letters, there is not enough text to judge a DOMINANT script
// at all — resumeQuality.js's own thin-document handling applies instead.
const MIN_LETTERS_TO_JUDGE = 40;
// Below this share, the non-Latin characters read as foreign proper nouns in an
// English document, not as the document's own language.
const MIN_NON_LATIN_SHARE_TO_FLAG = 0.4;

function detectUnsupportedLanguage(text) {
    const letters = String(text || '').match(ANY_LETTER) || [];
    if (letters.length < MIN_LETTERS_TO_JUDGE) return null;

    const latinCount = letters.filter((ch) => LATIN_LETTER.test(ch)).length;
    const nonLatinShare = 1 - latinCount / letters.length;
    if (nonLatinShare < MIN_NON_LATIN_SHARE_TO_FLAG) return null;

    return {
        code: 'LANGUAGE_UNSUPPORTED',
        reason: 'This resume appears to be written mostly in a language other than English. '
            + 'Screening for this role currently supports English-language resumes only, so '
            + 'this file was not scored automatically — a person should review it directly.',
    };
}

/**
 * @param {object} args
 * @param {string} args.text  extracted plain text
 * @returns {{code: string, reason: string} | null}  null means "proceed"
 */
function checkIngestionIntegrity({ text } = {}) {
    const languageFinding = detectUnsupportedLanguage(text);
    if (languageFinding) return languageFinding;

    return null;
}

/**
 * Hidden-text findings for a freshly-extracted file, computed while its
 * styledRuns still exist. Never a refusal (see module header) — the caller's
 * job is to PERSIST this (e.g. Application.ingestionIntegrityJson /
 * BulkUploadItem.ingestionIntegrityJson) so screeningRunner.js's scanIntegrity
 * can fold it into the scoring-time review flag later, once styledRuns
 * themselves are long gone.
 *
 * The colour read matches each text item to the operators that drew it by CONTENT, not by count, and also reports the
 * fill UNDER each run and any later shape painted over it (pdf.js paintWalk / alignRuns). That is what lets a white
 * heading on a dark banner pass (it is not hidden) while white text on the page, pale small text and text under a
 * covering rectangle are caught.
 *
 * "We could not check" (extractPdf's `colorIndeterminate`) is deliberately not
 * specially handled here beyond what scanHiddenText already does on its own.
 * It depends on the tool that generated the PDF, so refusing or flagging on it
 * would hit many ordinary CVs. The FONT-SIZE half of the hidden-text scan needs
 * no colour at all, so a 1pt keyword dump is still found on an indeterminate
 * page exactly as on a correlated one; the colour half simply has nothing to
 * compare on such a page and finds nothing.
 *
 * @param {object} args
 * @param {Array}  [args.styledRuns]     from extractPdf/extractDocx
 * @param {string} [args.backgroundColor] page background, when known
 * @returns {Array} scanHiddenText's findings — may be empty
 */
function hiddenTextFindingsAt({ styledRuns, backgroundColor } = {}) {
    return scanHiddenText(styledRuns, { backgroundColor });
}

module.exports = { checkIngestionIntegrity, detectUnsupportedLanguage, hiddenTextFindingsAt };
