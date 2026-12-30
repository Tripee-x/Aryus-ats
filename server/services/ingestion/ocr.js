/**
 * Local OCR.
 *
 * A scanned resume is pixels, and PII lives in those pixels — there is no way to
 * mask a face, a name or a phone number out of an image before sending it to a
 * cloud model without first reading it. So OCR runs ENTIRELY LOCALLY (poppler's
 * pdftoppm to rasterise, then tesseract to recognise). Nothing leaves the machine,
 * it costs no API tokens, and the recovered text then flows through the same
 * deterministic parse + PII-masking path as any other resume.
 *
 * This is the injected `ocr(buffer, { fileName })` the ingestion orchestrator
 * (extract.js) expects. If the local binaries are absent it throws a NEEDS_OCR
 * IngestionError rather than crashing — the file is refused, never silently
 * scored as blank.
 */

'use strict';

const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { IngestionError } = require('./extract');
const { createLimiter } = require('./isolate');

const execFileP = promisify(execFile);

// Bound the work: a resume is a handful of pages, and OCR is the slow path. A
// 200-page scan is almost certainly the wrong file, not a CV.
const MAX_PAGES = Number(process.env.OCR_MAX_PAGES || 15);
// The long side of a page in pixels: A4 at 300 dpi. A page may claim any size.
const PAGE_PIXELS = 3500;
const DEADLINE_MS = Number(process.env.OCR_DEADLINE_MS || 90 * 1000);
const oneAtATime = createLimiter(1);
const TESSERACT_LANG = process.env.TESSERACT_LANG || 'eng';
const PDFTOPPM = process.env.PDFTOPPM_BIN || 'pdftoppm';
const TESSERACT = process.env.TESSERACT_BIN || 'tesseract';

const binaryMissing = (err) => err && (err.code === 'ENOENT' || /ENOENT/.test(String(err.message)));

const needsOcr = (message) => new IngestionError(message, { code: 'NEEDS_OCR' });

const isPdf = (buffer) => Buffer.isBuffer(buffer) && buffer.slice(0, 5).toString('latin1') === '%PDF-';

/** Recognise text from a single image file. */
async function ocrImageFile(imgPath, limits) {
    // `tesseract <img> stdout` writes the recognised text to stdout.
    const { stdout } = await execFileP(TESSERACT, [imgPath, 'stdout', '-l', TESSERACT_LANG], {
        ...limits,
        maxBuffer: 20 * 1024 * 1024,
    });
    return stdout || '';
}

/**
 * @param {Buffer} buffer            raw scanned file bytes (PDF or image)
 * @param {object} [opts]
 * @param {string} [opts.fileName]
 * @returns {Promise<{ text: string, pages: number }>}
 */
async function readPages(buffer, { fileName = 'scan', deadlineMs = DEADLINE_MS } = {}) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        throw needsOcr('There is no file content to run OCR on.');
    }

    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ats-ocr-'));
    const safeBase = path.basename(String(fileName)).replace(/[^\w.-]/g, '_') || 'scan';
    const cleanup = () => fs.rm(workDir, { recursive: true, force: true }).catch(() => {});

    const endsAt = Date.now() + deadlineMs;
    const limits = () => ({ timeout: Math.max(1, endsAt - Date.now()), killSignal: 'SIGKILL' });
    const failure = (err, message) => needsOcr(err.killed ? 'This scan took too long to read. Please upload a file with a text layer.' : message);

    try {
        let imagePaths = [];

        if (isPdf(buffer)) {
            // Rasterise the PDF to PNG pages at about 300 DPI (a good OCR default).
            const pdfPath = path.join(workDir, `${safeBase}.pdf`);
            await fs.writeFile(pdfPath, buffer);
            const outPrefix = path.join(workDir, 'page');
            try {
                await execFileP(PDFTOPPM, ['-png', '-scale-to', String(PAGE_PIXELS), '-l', String(MAX_PAGES), pdfPath, outPrefix], {
                    ...limits(),
                    maxBuffer: 64 * 1024 * 1024,
                });
            } catch (err) {
                if (binaryMissing(err)) throw needsOcr('OCR needs poppler (pdftoppm), which is not installed on this server.');
                throw failure(err, `Could not rasterise the scanned PDF for OCR: ${err.message}`);
            }
            const entries = await fs.readdir(workDir);
            imagePaths = entries
                .filter((f) => f.startsWith('page') && f.endsWith('.png'))
                .sort()
                .map((f) => path.join(workDir, f));
        } else {
            // Assume an image file; hand it straight to tesseract.
            const imgPath = path.join(workDir, safeBase.includes('.') ? safeBase : `${safeBase}.img`);
            await fs.writeFile(imgPath, buffer);
            imagePaths = [imgPath];
        }

        if (imagePaths.length === 0) {
            throw needsOcr('No pages could be extracted from the scanned file for OCR.');
        }

        const texts = [];
        for (const img of imagePaths.slice(0, MAX_PAGES)) {
            try {
                texts.push(await ocrImageFile(img, limits()));
            } catch (err) {
                if (binaryMissing(err)) throw needsOcr('OCR needs tesseract, which is not installed on this server.');
                throw failure(err, `OCR failed on a page of the scanned file: ${err.message}`);
            }
        }

        const text = texts.join('\n').replace(/\n{3,}/g, '\n\n').trim();
        return { text, pages: imagePaths.length };
    } finally {
        await cleanup();
    }
}

/** One document at a time: each page image takes hundreds of MB and a full core. */
const localOcr = (buffer, options) => oneAtATime(() => readPages(buffer, options));

module.exports = { localOcr, MAX_PAGES };
