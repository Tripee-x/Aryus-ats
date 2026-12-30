const express = require('express');
const router = express.Router();
const { memoryUpload } = require('../utils/uploads');
const authMiddleware = require('../middleware/auth');
const roleGuard = require('../middleware/roleGuard');
const requireApplicationJobAccess = require('../middleware/applicationJobAccess');
const applicationController = require('../controllers/applicationController');
const voiceScreeningController = require('../controllers/voiceScreeningController');

const { validatePdfMiddleware } = require('../utils/pdfValidator');

const uploadMemory = memoryUpload();

const uploadApplicationFiles = uploadMemory.fields([
    { name: 'resume', maxCount: 1 },
    { name: 'photo', maxCount: 1 }
]);

// Candidate routes
router.post('/parse-resume', authMiddleware, uploadMemory.single('resume'), validatePdfMiddleware, applicationController.parseResumeForCandidate);
router.post('/parse-saved-resume', authMiddleware, applicationController.parseSavedResumeForCandidate);
router.post('/', authMiddleware, uploadApplicationFiles, validatePdfMiddleware, applicationController.submitApplication);
router.get('/my', authMiddleware, applicationController.getMyApplications);
router.get('/my/:id', authMiddleware, applicationController.getMyCandidateApplication);
router.get('/my/:id/interview', authMiddleware, applicationController.getCandidateInterviewInvite);
router.post('/my/:id/interview/start', authMiddleware, applicationController.startCandidateAssignedInterview);

// HR/Admin/Company routes
// Only super_admin (and an hr_admin with no allocation) sees every company, so a
// role alone never admits a staff member to an application: every role-guarded
// /:id route below also resolves the application to its job and applies the
// job-access rule (utils/jobAccess). A pure employee reviewer is admitted by
// assignment instead, which submitReviewerFeedback and getApplicationDetail check
// themselves.
const { rolesOf } = require('../middleware/roleGuard');
const jobAccessUnlessAssignedReviewer = (req, res, next) => (
    rolesOf(req.user).every((r) => r === 'employee') ? next() : requireApplicationJobAccess(req, res, next)
);
const COMPANY_ROLES = ['spoc', 'company_hr', 'company_admin'];
const INTERNAL_STAFF_ROLES = ['hr_admin', 'super_admin', 'recruitment_manager', 'recruiter', 'employee', 'bdm', 'hiring_manager'];
const PIPELINE_ACTION_ROLES = ['hr_admin', 'super_admin', 'recruitment_manager', 'recruiter', 'bdm', 'hiring_manager'];
const APPLICANT_VIEW_ROLES = [...INTERNAL_STAFF_ROLES, ...COMPANY_ROLES];

// Follow-up routes
const FOLLOWUP_ROLES = ['hr_admin', 'super_admin', 'recruitment_manager', 'recruiter', 'bdm', 'hiring_manager', ...COMPANY_ROLES];
router.get('/upcoming-follow-ups', authMiddleware, roleGuard(FOLLOWUP_ROLES), applicationController.getUpcomingFollowUps);
router.post('/:id/follow-up',      authMiddleware, roleGuard(FOLLOWUP_ROLES), requireApplicationJobAccess, applicationController.addFollowUp);

router.get('/my-reviews', authMiddleware, roleGuard(['hr_admin', 'super_admin', 'employee', 'recruitment_manager', 'hiring_manager']), applicationController.getMyReviews);
router.get('/all', authMiddleware, roleGuard(APPLICANT_VIEW_ROLES), applicationController.getAllApplicants);
router.get('/job/:jobId', authMiddleware, roleGuard(APPLICANT_VIEW_ROLES), applicationController.getApplicantsByJob);
router.get('/:id', authMiddleware, roleGuard([...INTERNAL_STAFF_ROLES, ...COMPANY_ROLES]), jobAccessUnlessAssignedReviewer, applicationController.getApplicationDetail);
router.patch('/:id/status', authMiddleware, roleGuard([...PIPELINE_ACTION_ROLES, ...COMPANY_ROLES]), requireApplicationJobAccess, applicationController.updateApplicationStatus);
// Same list the real-time socket checks before a chat join (utils/noteAccess).
const { NOTE_ROLES, INTERNAL_NOTE_ROLES } = require('../utils/noteAccess');
router.post('/:id/note', authMiddleware, roleGuard(NOTE_ROLES), requireApplicationJobAccess, applicationController.addNote);
router.get('/:id/notes', authMiddleware, roleGuard(NOTE_ROLES), requireApplicationJobAccess, applicationController.getNotes);
// Internal notes are staff-only: no company role, and the same job-access rule
// as the discussion notes so an unallocated recruiter cannot read them either.
router.get('/:id/internal-notes', authMiddleware, roleGuard(INTERNAL_NOTE_ROLES), requireApplicationJobAccess, applicationController.getInternalNotes);
router.post('/:id/internal-notes', authMiddleware, roleGuard(INTERNAL_NOTE_ROLES), requireApplicationJobAccess, applicationController.addInternalNote);
router.post('/:id/company-schedule-round', authMiddleware, roleGuard([...PIPELINE_ACTION_ROLES, ...COMPANY_ROLES]), requireApplicationJobAccess, applicationController.companyScheduleRound);
router.post('/:id/company-update-meeting-link', authMiddleware, roleGuard([...PIPELINE_ACTION_ROLES, ...COMPANY_ROLES]), requireApplicationJobAccess, applicationController.companyUpdateMeetingLink);
router.post('/:id/candidate-respond-interview', authMiddleware, applicationController.candidateRespondInterview);
router.post('/:id/advance-company-round', authMiddleware, roleGuard([...PIPELINE_ACTION_ROLES, ...COMPANY_ROLES]), requireApplicationJobAccess, applicationController.advanceCompanyRound);
router.post('/:id/complete-company-round', authMiddleware, roleGuard([...PIPELINE_ACTION_ROLES, ...COMPANY_ROLES]), requireApplicationJobAccess, applicationController.completeCompanyRound);
router.post('/:id/company-select-candidate', authMiddleware, roleGuard([...PIPELINE_ACTION_ROLES, ...COMPANY_ROLES]), requireApplicationJobAccess, applicationController.companySelectCandidate);
router.post('/:id/company-reject-candidate', authMiddleware, roleGuard([...PIPELINE_ACTION_ROLES, ...COMPANY_ROLES]), requireApplicationJobAccess, applicationController.companyRejectCandidate);
router.post('/:id/company-hold-candidate', authMiddleware, roleGuard([...PIPELINE_ACTION_ROLES, ...COMPANY_ROLES]), requireApplicationJobAccess, applicationController.companyHoldCandidate);
router.post('/:id/admin-confirm-selection', authMiddleware, roleGuard(PIPELINE_ACTION_ROLES), requireApplicationJobAccess, applicationController.adminConfirmCompanySelection);
router.get('/:id/activities', authMiddleware, roleGuard(INTERNAL_STAFF_ROLES), requireApplicationJobAccess, applicationController.getActivities);
router.post('/:id/assign-interview', authMiddleware, roleGuard(PIPELINE_ACTION_ROLES), requireApplicationJobAccess, applicationController.assignInterview);
router.post('/:id/reassign-interview', authMiddleware, roleGuard(PIPELINE_ACTION_ROLES), requireApplicationJobAccess, applicationController.reassignInterview);
router.post('/:id/resend-interview-email', authMiddleware, roleGuard(PIPELINE_ACTION_ROLES), requireApplicationJobAccess, applicationController.resendInterviewEmail);
router.post('/:id/route-after-ai', authMiddleware, roleGuard(PIPELINE_ACTION_ROLES), requireApplicationJobAccess, applicationController.routeAfterAiInterview);
router.post('/:id/enable-video-round', authMiddleware, roleGuard(PIPELINE_ACTION_ROLES), requireApplicationJobAccess, applicationController.enableVideoRound);
router.post('/:id/voice-screening/approve-and-call', authMiddleware, roleGuard(PIPELINE_ACTION_ROLES), requireApplicationJobAccess, voiceScreeningController.approveAndCall);
router.get('/:id/voice-screenings', authMiddleware, roleGuard(INTERNAL_STAFF_ROLES), requireApplicationJobAccess, voiceScreeningController.getSessions);

// Pipeline management: internal staff can manage operational flow; admins can override.
router.post('/:id/assign-reviewer',   authMiddleware, roleGuard(PIPELINE_ACTION_ROLES), requireApplicationJobAccess, applicationController.assignReviewer);
router.post('/:id/reviewer-feedback', authMiddleware, roleGuard(INTERNAL_STAFF_ROLES), jobAccessUnlessAssignedReviewer, applicationController.submitReviewerFeedback);
router.post('/:id/advance',           authMiddleware, roleGuard(PIPELINE_ACTION_ROLES), requireApplicationJobAccess, applicationController.advanceToNextStage);
router.post('/:id/meeting-link',      authMiddleware, roleGuard(PIPELINE_ACTION_ROLES), requireApplicationJobAccess, applicationController.setMeetingLink);
router.post('/:id/documents',         authMiddleware, roleGuard(PIPELINE_ACTION_ROLES), requireApplicationJobAccess, uploadMemory.single('document'), applicationController.uploadDocuments);


// Client Interview Feedback routes
const FEEDBACK_ROLES = PIPELINE_ACTION_ROLES;
router.post('/:id/client-feedback', authMiddleware, roleGuard(FEEDBACK_ROLES), requireApplicationJobAccess, applicationController.submitClientFeedback);
router.get('/:id/client-feedback', authMiddleware, roleGuard(FEEDBACK_ROLES), requireApplicationJobAccess, applicationController.getClientFeedback);

// Offer & Financial routes
const OFFER_ROLES = PIPELINE_ACTION_ROLES;
router.post('/:id/offer',           authMiddleware, roleGuard(OFFER_ROLES), requireApplicationJobAccess, applicationController.setOffer);
router.patch('/:id/offer/status',   authMiddleware, roleGuard(OFFER_ROLES), requireApplicationJobAccess, applicationController.updateBillRateStatus);
router.post('/:id/purchase-order',  authMiddleware, roleGuard(OFFER_ROLES), requireApplicationJobAccess, applicationController.setPurchaseOrder);
router.post('/:id/selection-email', authMiddleware, roleGuard(OFFER_ROLES), requireApplicationJobAccess, applicationController.sendSelectionEmailHandler);

module.exports = router;
