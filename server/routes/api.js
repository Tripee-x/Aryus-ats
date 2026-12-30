const express = require('express');
const router = express.Router();
const { memoryUpload, recordingUpload } = require('../utils/uploads');
const authMiddleware = require('../middleware/auth');
const roleGuard = require('../middleware/roleGuard');
const requirePortal = require('../middleware/requirePortal');
const authController = require('../controllers/authController');
const { failedLogins, forgotPassword, resetPassword } = require('../middleware/loginLimits').createLoginLimits();
const interviewController = require('../controllers/interviewController');
const userController = require('../controllers/userController');

// ─── ATS Route Modules ───
const jobRoutes = require('./jobRoutes');
const applicationRoutes = require('./applicationRoutes');
const atsRoutes = require('./atsRoutes');
const adminRoutes = require('./adminRoutes');
const voiceScreeningRoutes = require('./voiceScreeningRoutes');

// Multer Setup
const uploadMemory = memoryUpload();

// Disk storage for video/audio that needs local transcription before Cloudinary upload
const uploadDisk = recordingUpload();

// Auth Routes
router.post('/auth/register',                   authController.register);
router.post('/auth/login',                      failedLogins, authController.login);        // candidates only
router.post('/auth/staff-login',                failedLogins, authController.staffLogin);   // staff only
router.post('/auth/google',                     authController.googleLogin);
router.post('/auth/forgot-password',            forgotPassword, authController.forgotPassword);
router.post('/auth/validate-reset-token',     authController.validateResetToken);
router.post('/auth/reset-password',             resetPassword, authController.resetPassword);
router.post('/auth/change-password',            authMiddleware, authController.changePassword);
router.post('/auth/verify-company-access-code', authController.verifyCompanyAccessCode);
router.post('/auth/company-spoc-login',         failedLogins, authController.companySpocLogin);
router.get('/auth/platform-stats',              authController.getPlatformStats);
router.get('/auth/my-accounts',                 authMiddleware, requirePortal('client'), authController.getMyAccounts);
router.post('/auth/switch-account',             authMiddleware, requirePortal('client'), authController.switchAccount);

const { validatePdfMiddleware } = require('../utils/pdfValidator');

// User Routes
router.get('/user', authMiddleware, userController.getProfile);
router.put('/user/profile', authMiddleware, userController.updateProfile);
// A recruiter needs the names to assign a reviewer, and gets only those (listUsers).
router.get('/users', authMiddleware, roleGuard(['hr_admin', 'super_admin', 'recruitment_manager', 'recruiter']), userController.listUsers);
router.post('/user/resume', authMiddleware, uploadMemory.single('resume'), validatePdfMiddleware, userController.updateResume);
router.post('/user/photo', authMiddleware, uploadMemory.single('photo'), userController.updatePhoto);

// Interview Routes (Protected)
router.post('/start', authMiddleware, uploadMemory.single('resume'), validatePdfMiddleware, interviewController.startInterview);
router.post('/chat', authMiddleware, interviewController.chat);
router.get('/topics/:id', authMiddleware, interviewController.getTopics);
router.post('/video/init', authMiddleware, interviewController.initVideoRound);
router.post('/video/check-mic', authMiddleware, uploadMemory.single('audio'), interviewController.checkMic);
router.post('/video/submit', authMiddleware, uploadDisk.single('video'), interviewController.submitVideoRound);
router.post('/video/abandon', authMiddleware, interviewController.abandonVideoInterview);
router.post('/mcq/submit', authMiddleware, interviewController.submitMcqResults);
router.post('/interview/:id/skip', authMiddleware, interviewController.skipInterview);
router.post('/cheat-warning', authMiddleware, interviewController.recordCheatWarning);
router.post('/proctoring/snapshot', authMiddleware, interviewController.recordProctoringSnapshot);
router.get('/report/:id', authMiddleware, interviewController.getReport);
router.get('/interview/:id', authMiddleware, interviewController.getInterviewDetails);

const recruiterController = require('../controllers/recruiterController');
const candidateController = require('../controllers/candidateController');

// Direct interview assignments are managed by recruitment managers or admins.
router.post('/recruiter/assignments', authMiddleware, roleGuard(['hr_admin', 'super_admin', 'recruitment_manager']), recruiterController.createAssignment);
router.get('/recruiter/assignments', authMiddleware, roleGuard(['hr_admin', 'super_admin', 'recruitment_manager']), recruiterController.getAssignments);

// Candidate Routes (Public/Token Access)
router.post('/candidate/verify-access', candidateController.verifyAssignmentAccess);
// A candidate erasing their own data (identity mode — see services/compliance/retention.js).
router.delete('/candidate/me/data', authMiddleware, requirePortal('candidate'), require('../controllers/erasureController').eraseOwnData);

// ─── ATS Platform Routes ───
router.use('/jobs', jobRoutes);
router.use('/applications', applicationRoutes);
router.use('/ats', authMiddleware, requirePortal('staff', 'client'), atsRoutes);
router.use('/admin', authMiddleware, requirePortal('staff', 'client'), adminRoutes);
router.use('/voice-screenings', voiceScreeningRoutes);

// ─── Video Room Routes ───
const videoRoomRoutes = require('./videoRoomRoutes');
router.use('/video-rooms', videoRoomRoutes);

// ─── Mock Interview Routes ───
const mockInterviewRoutes = require('./mockInterviewRoutes');
router.use('/mock-interviews', authMiddleware, requirePortal('candidate'), mockInterviewRoutes);

// ─── Candidate AI & BYOK Routes ───
const candidateAiRoutes = require('./candidateAiRoutes');
router.use('/candidate-ai', candidateAiRoutes);

// ─── Company Routes ───
const companyRoutes = require('./companyRoutes');
router.use('/companies', authMiddleware, requirePortal('staff', 'client'), companyRoutes);

// ─── Work Order Routes ───
const workOrderRoutes = require('./workOrderRoutes');
router.use('/work-orders', authMiddleware, requirePortal('staff'), workOrderRoutes);

// ─── AI Usage & Model Config Routes ───
const aiUsageRoutes = require('./aiUsageRoutes');
router.use('/ai-usage', authMiddleware, requirePortal('staff'), aiUsageRoutes);

// ─── Client Submission Tracker Routes ───
const clientSubmissionRoutes = require('./clientSubmissionRoutes');
router.use('/client-submissions', authMiddleware, requirePortal('staff', 'client'), clientSubmissionRoutes);

// ─── Volume Hiring Routes ───
const volumeHiringRoutes = require('./volumeHiringRoutes');
router.use('/volume-hiring', authMiddleware, requirePortal('staff', 'client'), volumeHiringRoutes);

// ─── Role & Module Permissions Routes ───
const roleRoutes = require('./roleRoutes');
router.use('/roles', roleRoutes);

// ─── City Master Routes ───
const cityRoutes = require('./cityRoutes');
router.use('/cities', cityRoutes);

// ─── Company Master Routes ───
const companyMasterRoutes = require('./companyMasterRoutes');
router.use('/companies-master', companyMasterRoutes);

// ─── Notifications Routes ───
const notificationRoutes = require('./notificationRoutes');
router.use('/notifications', notificationRoutes);

// ─── Screening Rubric Routes (recruiter review + freeze gate) ───
const screeningRoutes = require('./screeningRoutes');
router.use('/screening', authMiddleware, requirePortal('staff', 'client'), screeningRoutes);

module.exports = router;

