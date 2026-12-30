const express = require('express');
const router = express.Router();
const multer = require('multer');
const authMiddleware = require('../middleware/auth');
const roleGuard = require('../middleware/roleGuard');
const atsController = require('../controllers/atsController');

const { MAX_RESUME_BYTES, validateResumeMiddleware } = require('../utils/pdfValidator');
const { createBudgetedMemoryStorage, LIMIT_BATCH_SIZE } = require('../utils/budgetedMemoryStorage');

// Size limits, because this is memoryStorage. Every uploaded byte is held in the
// process heap until the request ends, so an uncapped upload is a way to exhaust
// the server's memory from outside. Resumes are typically around 0.1 MB, so 10 MB
// per file refuses nothing legitimate and keeps the worst case bounded. The number
// itself lives with the per-file resume check (utils/pdfValidator.js), so both read
// one copy.
const MAX_FILE_BYTES = MAX_RESUME_BYTES;
const BULK_MAX_FILES = 100;
// A per-file cap alone still allows 100 x 10 MB in one request, so the batch gets
// a total budget as well. Checked against Content-Length before multer reads a
// byte, so an oversized batch is refused rather than buffered and then refused.
const BULK_MAX_TOTAL_BYTES = 150 * 1024 * 1024;

const uploadMemory = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES } });
// Bulk: multer's per-file cap is the batch cap. At 10 MB here, one oversized resume
// would make multer abort the whole request and every other file in it; instead it
// arrives, and the per-file check in createParseBatch fails just that file ("over
// the 10 MB limit per resume"). The storage bounds memory by counting the whole
// request against the batch cap even when no Content-Length was sent.
const uploadBulk = multer({
    storage: createBudgetedMemoryStorage(BULK_MAX_TOTAL_BYTES),
    limits: { fileSize: BULK_MAX_TOTAL_BYTES, files: BULK_MAX_FILES },
});

const rejectOversizedBatch = (req, res, next) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > BULK_MAX_TOTAL_BYTES) {
        return res.status(413).json({
            error: `That batch is ${(declared / 1024 / 1024).toFixed(0)} MB, over the ${BULK_MAX_TOTAL_BYTES / 1024 / 1024} MB limit for one upload. Split it into smaller batches.`,
        });
    }
    next();
};

// Multer throws rather than calling next() with a usable message. Uncaught, that is
// Express's default HTML 500, which the client renders as an unexplained failure
// after a long upload. Each limit gets the sentence that says what to do about it.
//
// `maxFiles` is what makes this reusable across both shapes of route, and it is
// not cosmetic: multer raises LIMIT_UNEXPECTED_FILE both when .array()'s count is
// exceeded and when a file arrives on a field name the route never declared. On
// the bulk route the first reading is the real one; on a .single() route only the
// second is possible, and telling someone there they sent "more than 100 files"
// would send them looking for a problem they do not have.
const explainUploadLimits = ({ maxFiles = null } = {}) => (err, req, res, next) => {
    // The budgeted bulk storage's own refusal: a batch that went over the total
    // without declaring it up front (see createBudgetedMemoryStorage).
    if (err && err.code === LIMIT_BATCH_SIZE) {
        return res.status(413).json({
            error: `That batch is over the ${BULK_MAX_TOTAL_BYTES / 1024 / 1024} MB limit for one upload. Split it into smaller batches.`,
        });
    }
    if (!(err instanceof multer.MulterError)) return next(err);
    if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
            error: `One of those files is over the ${MAX_FILE_BYTES / 1024 / 1024} MB limit per resume.`,
        });
    }
    if (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') {
        return res.status(413).json({
            error: maxFiles
                ? `That is more than ${maxFiles} files. Upload at most ${maxFiles} resumes at a time.`
                : 'That upload carried a file this endpoint does not accept. Attach the resume as "resume".',
        });
    }
    return res.status(400).json({ error: `Upload rejected: ${err.message}` });
};

const clientPoolController = require('../controllers/clientPoolController');
const { createPoolSearchHandler } = require('../controllers/poolSearchController');
const { createPoolQueryParser } = require('../services/poolQueryParser');
const { loadDirectory } = require('../services/recruiterTalentPool');

const ALL_STAFF_ROLES = [
    'hr_admin', 'super_admin', 'recruitment_manager', 'recruiter',
    'employee', 'bdm', 'hiring_manager', 'company_onboarder',
    'spoc', 'company_hr', 'company_admin'
];

const permissionGuard = require('../middleware/permissionGuard');

// The hiring manager (company portal) may re-score too: the rubric is theirs to
// shape, so a fresh read against it is theirs to ask for. Which job they may do
// that on is decided inside the handler (utils/jobAccess.js), not by role alone.
router.post('/score/:applicationId', authMiddleware, roleGuard(['hr_admin', 'super_admin', 'recruitment_manager', 'company_hr', 'company_admin', 'spoc']), atsController.scoreApplication);
router.post('/batch-score/:jobId', authMiddleware, roleGuard(['hr_admin', 'super_admin', 'recruitment_manager']), atsController.batchScoreJob);
router.get(
    '/applications/:applicationId/report.pdf',
    authMiddleware,
    roleGuard(['hr_admin', 'super_admin', 'recruiter', 'recruitment_manager', 'company_hr']),
    atsController.downloadCandidateReport
);
// PDF or Word (.docx), by magic bytes: the extractor reads both.
router.post('/parse-resume', authMiddleware, roleGuard(['hr_admin', 'super_admin', 'recruiter', 'recruitment_manager']), uploadMemory.single('resume'), explainUploadLimits(), validateResumeMiddleware, atsController.parseResume);
router.post('/manual-upload', authMiddleware, roleGuard(['hr_admin', 'super_admin', 'recruiter', 'recruitment_manager']), uploadMemory.single('resume'), explainUploadLimits(), validateResumeMiddleware, atsController.manualUpload);

// Bulk upload: many resumes at once against one job. `.array` not `.single`,
// capped at 100 files: past that a browser upload is a worse tool than a
// scheduled import, and an unbounded cap is a memory-exhaustion lever.
// The size caps above are the other half of that same argument: a file count
// bounds how many buffers exist, not how large they are.
// No whole-request file-type check here, because one unreadable file must not
// reject the batch. bulkParse judges each file and fails only that one.
const bulkUploadIntake = [
    rejectOversizedBatch,
    uploadBulk.array('resumes', BULK_MAX_FILES),
    explainUploadLimits({ maxFiles: BULK_MAX_FILES }),
];
router.post(
    '/bulk-upload/parse',
    authMiddleware,
    roleGuard(['hr_admin', 'super_admin', 'recruiter', 'recruitment_manager']),
    ...bulkUploadIntake,
    atsController.bulkParse
);
router.post(
    '/bulk-upload/:batchId/commit',
    authMiddleware,
    roleGuard(['hr_admin', 'super_admin', 'recruiter', 'recruitment_manager']),
    atsController.bulkCommit
);
router.get(
    '/bulk-upload/:batchId/status',
    authMiddleware,
    roleGuard(['hr_admin', 'super_admin', 'recruiter', 'recruitment_manager']),
    atsController.bulkStatus
);
router.post(
    '/bulk-upload/:batchId/retry',
    authMiddleware,
    roleGuard(['hr_admin', 'super_admin', 'recruiter', 'recruitment_manager']),
    atsController.bulkRetry
);

// ── Client pool & Naukri Mapping Routes ──
router.get('/client-pool/stats', authMiddleware, permissionGuard('client_pool', 'view'), clientPoolController.getStats);
router.get('/client-pool/directory', authMiddleware, permissionGuard('client_pool', 'view'), clientPoolController.getDirectory);
router.get('/client-pool/directory-filters', authMiddleware, permissionGuard('client_pool', 'view'), clientPoolController.getDirectoryFilters);
router.get('/client-pool/parsed-candidates', authMiddleware, permissionGuard('client_pool', 'view'), clientPoolController.getParsedCandidates);
router.get('/client-pool/candidates', authMiddleware, permissionGuard('client_pool', 'view'), clientPoolController.getCandidates);
router.get('/client-pool/candidates/:id', authMiddleware, permissionGuard('client_pool', 'view'), clientPoolController.getCandidateById);
router.get('/client-pool/resumes/:id/viewer-details', authMiddleware, permissionGuard('client_pool', 'view'), clientPoolController.getResumeViewerDetails);
router.get('/client-pool/resumes/:id/hands-on', authMiddleware, permissionGuard('client_pool', 'view'), clientPoolController.getHandsOnDetails);

// Edit/Action routes for client pool
router.get('/client-pool/resumes/:id/download', authMiddleware, permissionGuard('client_pool', 'edit'), clientPoolController.downloadResume);
router.get('/client-pool/export', authMiddleware, permissionGuard('client_pool', 'edit'), clientPoolController.exportCandidatesCsv);
router.post('/client-pool/sync-naukri', authMiddleware, permissionGuard('client_pool', 'edit'), clientPoolController.syncNaukri);
router.get('/client-pool/candidates/:id/notes', authMiddleware, permissionGuard('client_pool', 'view'), clientPoolController.getCandidateNotes);
router.post('/client-pool/candidates/:id/notes', authMiddleware, permissionGuard('client_pool', 'view'), clientPoolController.addCandidateNote);

// Plain-English search over the same directory. The parser is built on first use,
// from the logged gateway, so its model calls land on the AI usage page and a
// missing AI key fails a search rather than the server's boot.
let poolQueryParser = null;
router.post('/client-pool/search', authMiddleware, permissionGuard('client_pool', 'view'), createPoolSearchHandler({
    loadRows: () => loadDirectory(require('../utils/resumePrismaClient')),
    getParser: () => {
        if (!poolQueryParser) {
            const { getServices } = require('../services/screeningBridge');
            poolQueryParser = createPoolQueryParser({ callModel: getServices().screeningModelGateway.callModel });
        }
        return poolQueryParser;
    },
}));

// ── Opportunity Pool (Scraped Job Descriptions) Routes ──
const opportunityPoolController = require('../controllers/opportunityPoolController');
router.get('/opportunity-pool/stats', authMiddleware, permissionGuard('opportunity_pool', 'view'), opportunityPoolController.getStats);
router.get('/opportunity-pool/filters', authMiddleware, permissionGuard('opportunity_pool', 'view'), opportunityPoolController.getFilters);
router.get('/opportunity-pool/directory', authMiddleware, permissionGuard('opportunity_pool', 'view'), opportunityPoolController.getDirectory);
router.get('/opportunity-pool/jobs/:id', authMiddleware, permissionGuard('opportunity_pool', 'view'), opportunityPoolController.getJobById);
router.get('/opportunity-pool/jobs/:id/recommendations', authMiddleware, permissionGuard('opportunity_pool', 'view'), opportunityPoolController.getOpportunityRecommendations);
router.post('/opportunity-pool/jobs/:id/recommendations/send-mail', authMiddleware, permissionGuard('opportunity_pool', 'edit'), opportunityPoolController.sendOpportunityRecommendationMail);

module.exports = router;
// Hung off the router so the upload guards above are testable without mounting
// the whole app. They decide whether HR sees a sentence they can act on or an
// unexplained failure after a long upload, which is worth pinning.
module.exports.uploadLimits = {
    MAX_FILE_BYTES,
    BULK_MAX_FILES,
    BULK_MAX_TOTAL_BYTES,
    rejectOversizedBatch,
    explainUploadLimits,
    bulkUploadIntake,
};
