const isPdfFile = (file) => {
    if (!file) return false;

    const originalName = file.originalname || file.name || file.filename || '';
    const ext = originalName.toLowerCase().split('.').pop();
    const mime = (file.mimetype || file.type || '').toLowerCase();

    const hasPdfExt = ext === 'pdf';
    const hasPdfMime = mime.includes('pdf');

    // If buffer is available, verify PDF magic header (%PDF-)
    if (file.buffer && Buffer.isBuffer(file.buffer) && file.buffer.length >= 4) {
        const header = file.buffer.slice(0, 4).toString('utf-8');
        if (header !== '%PDF') {
            return false;
        }
    }

    return hasPdfExt || hasPdfMime;
};

const validatePdfMiddleware = (req, res, next) => {
    if (req.file) {
        if (req.file.fieldname !== 'photo' && !isPdfFile(req.file)) {
            return res.status(400).json({ error: 'Only PDF files (.pdf) are allowed for resume uploads.' });
        }
    } else if (req.files) {
        let filesList = [];
        if (Array.isArray(req.files)) {
            filesList = req.files.filter(f => f.fieldname !== 'photo');
        } else if (typeof req.files === 'object') {
            if (req.files.resume) {
                filesList = filesList.concat(req.files.resume);
            }
            if (req.files.document) {
                filesList = filesList.concat(req.files.document);
            }
        }
        for (const f of filesList) {
            if (!isPdfFile(f)) {
                return res.status(400).json({ error: 'Only PDF files (.pdf) are allowed for resume uploads.' });
            }
        }
    }
    next();
};

// ─── Resume files: PDF or Word, judged one file at a time ───
const { detectKind, KIND } = require('../services/ingestion/triage');

// The one per-resume size cap. routes/atsRoutes.js hands the same number to
// multer on the single-file routes, so the two can never disagree.
const MAX_RESUME_BYTES = 10 * 1024 * 1024;
const RESUME_KINDS = new Set([KIND.PDF, KIND.DOCX]);

/**
 * Can this one uploaded file be read as a resume? Size first, then what the
 * bytes say it is (magic bytes via triage.detectKind, never the extension, so
 * an executable renamed .pdf is refused and a real .docx is not). Returns the
 * sentence to show next to the file, so a bulk batch can fail just this file.
 */
const validateResumeFile = (buffer, name = '') => {
    if (Buffer.isBuffer(buffer) && buffer.length > MAX_RESUME_BYTES) {
        return { ok: false, reason: `This file is over the ${MAX_RESUME_BYTES / 1024 / 1024} MB limit per resume.` };
    }
    if (!RESUME_KINDS.has(detectKind(buffer, name))) {
        return { ok: false, reason: 'Only PDF or Word (.docx) resumes can be read.' };
    }
    return { ok: true, reason: null };
};

// Single-file resume routes (ATS manual upload, parse-resume). No file is not
// this check's business: manual upload allows a candidate without a resume.
const validateResumeMiddleware = (req, res, next) => {
    if (req.file && req.file.fieldname !== 'photo') {
        const { ok, reason } = validateResumeFile(req.file.buffer, req.file.originalname);
        if (!ok) return res.status(400).json({ error: reason });
    }
    next();
};

module.exports = {
    isPdfFile,
    validatePdfMiddleware,
    MAX_RESUME_BYTES,
    validateResumeFile,
    validateResumeMiddleware,
};
