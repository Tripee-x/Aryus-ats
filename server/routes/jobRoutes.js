const express = require('express');
const router = express.Router();
const multer = require('multer');
const authMiddleware = require('../middleware/auth');
const roleGuard = require('../middleware/roleGuard');
const optionalAuth = require('../middleware/optionalAuth');
const jobController = require('../controllers/jobController');
const { createRecommendationHandler, createSendRecommendationMailHandler } = require('../controllers/jobRecommendationController');

const getRecommendations = createRecommendationHandler({
    jobs: require('../utils/prismaClient'),
    pool: require('../utils/resumePrismaClient'),
    allocatedCompanyIds: require('../utils/staffCompanyHelper').getAllocatedCompanyIds,
});

const sendRecommendationMail = createSendRecommendationMailHandler({
    jobs: require('../utils/prismaClient'),
    allocatedCompanyIds: require('../utils/staffCompanyHelper').getAllocatedCompanyIds,
});

const uploadJD = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
    fileFilter: (req, file, cb) => {
        // By type or by name: a browser without Word installed sends .docx with no type.
        // An old .doc passes here so that parseJD can say what to do instead.
        const allowed = ['application/pdf', 'text/plain', 'text/markdown',
            'application/msword',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document'];
        if (allowed.includes(file.mimetype) || /\.(?:pdf|docx?|txt|md)$/i.test(file.originalname)) return cb(null, true);
        cb(new Error('Please upload the job description as PDF, .docx, .txt or .md.'));
    }
}).single('jdFile');

const handleJDUpload = (req, res, next) => uploadJD(req, res, err => err ? res.status(400).json({ error: err.message }) : next());

// Public routes
router.get('/public', jobController.listPublicJobs);
router.get('/options', optionalAuth, jobController.getJobOptions);

// JD parsing & AI question utilities
router.post('/parse-jd', authMiddleware, roleGuard(['hr_admin', 'super_admin', 'recruitment_manager', 'company_hr', 'company_admin', 'spoc']), handleJDUpload, jobController.parseJD);
router.post('/generate-mcqs', authMiddleware, roleGuard(['hr_admin', 'super_admin', 'recruitment_manager', 'company_hr', 'company_admin', 'spoc']), jobController.generateJobMcqs);
router.post('/classify-questions', authMiddleware, roleGuard(['hr_admin', 'super_admin', 'recruitment_manager', 'employee', 'company_hr', 'company_admin', 'spoc']), jobController.classifyQuestionsHandler);

router.get('/pipeline-stages', authMiddleware, roleGuard(['hr_admin', 'super_admin', 'recruiter', 'employee', 'recruitment_manager', 'company_hr', 'company_admin', 'spoc']), jobController.getAvailablePipelineStages);
router.get('/my-question-tasks', authMiddleware, roleGuard(['hr_admin', 'super_admin', 'employee', 'recruitment_manager', 'company_hr', 'company_admin', 'spoc']), jobController.getMyQuestionTasks);

router.get('/:id', optionalAuth, jobController.getJob);

const jobListRoles = ['hr_admin', 'super_admin', 'recruiter', 'employee', 'recruitment_manager', 'bdm', 'hiring_manager', 'spoc', 'company_hr', 'company_admin'];
const jobPostRoles = ['hr_admin', 'super_admin', 'recruitment_manager', 'bdm', 'hiring_manager', 'company_hr', 'company_admin', 'spoc'];
const jobManageRoles = ['hr_admin', 'super_admin', 'recruitment_manager', 'bdm', 'hiring_manager', 'company_hr', 'company_admin', 'spoc'];

router.post('/', authMiddleware, roleGuard(jobPostRoles), jobController.createJob);
router.get('/', authMiddleware, roleGuard(jobListRoles), jobController.listJobs);
router.get('/:id/recommendations', authMiddleware, roleGuard(jobListRoles), getRecommendations);
router.post('/:id/recommendations/send-mail', authMiddleware, roleGuard(jobListRoles), sendRecommendationMail);

// A manage role says what may be done to a job, not to which job. The handlers
// only compare a company-portal user's companyId, and a staff member with a
// companyId in the token is not a company user, so without this check a bdm or
// hiring_manager allocated to company B would reach company A's job by id. The
// job-access rule (utils/jobAccess: allocation for staff, company and group for
// company users; an internal job is open) runs first.
const { guardJob } = require('../utils/jobAccess');
async function requireJobAccess(req, res, next) {
    if (await guardJob(req, res, req.params.id)) next();
}

// Edit job content
router.put('/:id', authMiddleware, roleGuard(jobManageRoles), requireJobAccess, jobController.updateJob);
router.post('/:id/duplicate', authMiddleware, roleGuard(jobManageRoles), requireJobAccess, jobController.duplicateJob);
router.post('/:id/parse-jd', authMiddleware, roleGuard(jobManageRoles), requireJobAccess, jobController.parseJD);

// Job publishing and status changes
router.patch('/:id/status', authMiddleware, roleGuard(jobManageRoles), requireJobAccess, jobController.updateJobStatus);
router.delete('/:id', authMiddleware, roleGuard(jobManageRoles), requireJobAccess, jobController.deleteJob);

// Interview questions — feedback roles
// An employee edits them as an assigned reviewer, which the handler checks.
const jobAccessUnlessReviewer = (req, res, next) => (req.user.role === 'employee' ? next() : requireJobAccess(req, res, next));
router.patch('/:id/interview-questions', authMiddleware, roleGuard(['hr_admin', 'super_admin', 'employee', 'recruitment_manager', 'company_hr', 'company_admin', 'spoc']), jobAccessUnlessReviewer, jobController.updateInterviewQuestions);

module.exports = router;
