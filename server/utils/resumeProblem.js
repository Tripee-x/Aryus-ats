'use strict';
/**
 * What a candidate is told when their file cannot be used as a resume. The error itself
 * can name parsers, tools or hosts, so it stays in the log.
 */
const REASONS = {
    NOT_A_RESUME: 'This file does not look like a resume: no experience, education or skills sections were found.',
    UNREADABLE_FILE: 'No text could be read from this file. Please upload your resume as a PDF or Word (.docx) file.',
    EXTRACTION_FAILED: 'This file could not be opened. It may be damaged or password protected. Please save it again as a PDF or Word (.docx) file.',
    NEEDS_OCR: 'This file looks like a scan and its text could not be read. Please upload a PDF or Word (.docx) file with text that can be selected.',
};
const OTHER = 'We could not process this file. Please try again, or upload your resume as another PDF or Word (.docx) file.';

const resumeProblem = (err) => (Object.hasOwn(REASONS, err?.code || '')
    ? { error: REASONS[err.code], code: err.code }
    : { error: OTHER });

module.exports = { resumeProblem };
