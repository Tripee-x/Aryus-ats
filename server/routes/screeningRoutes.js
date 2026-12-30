const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth');
const roleGuard = require('../middleware/roleGuard');
const ctrl = require('../controllers/screeningRubricController');
const erasureCtrl = require('../controllers/erasureController');

// Who may shape how candidates are judged. Same set that may create and edit the
// job itself (jobRoutes.js): the rubric is the JD's screening half, so anyone
// trusted to write the requirements is trusted to weight them.
const RUBRIC_ROLES = ['hr_admin', 'super_admin', 'recruitment_manager', 'company_hr', 'company_admin', 'spoc'];
// Who may read a rubric and work the review queue. The recruiter
// works the candidates a rubric scores, so they need to see what judged them and
// to settle the ones the engine routed to a person, but not to shape the rubric.
// Which company's job is still decided per handler (utils/jobAccess).
const RUBRIC_READ_ROLES = [...RUBRIC_ROLES, 'recruiter'];

router.get('/jobs/:jobId/rubric', authMiddleware, roleGuard(RUBRIC_READ_ROLES), ctrl.getRubric);
router.post('/jobs/:jobId/rubric/compile', authMiddleware, roleGuard(RUBRIC_ROLES), ctrl.compileRubric);
router.get('/compile-jobs/:id', authMiddleware, roleGuard(RUBRIC_ROLES), ctrl.getCompileJob);
router.patch('/jobs/:jobId/rubric/rules', authMiddleware, roleGuard(RUBRIC_ROLES), ctrl.updateRubricRules);
router.post('/jobs/:jobId/rubric/freeze', authMiddleware, roleGuard(RUBRIC_ROLES), ctrl.freezeRubric);
router.post('/jobs/:jobId/rubric/params', authMiddleware, roleGuard(RUBRIC_ROLES), ctrl.addRecruiterParam);
router.post('/jobs/:jobId/rubric/synthesize', authMiddleware, roleGuard(RUBRIC_ROLES), ctrl.synthesizeRubric);

router.get('/jobs/:jobId/adverse-impact', authMiddleware, roleGuard(RUBRIC_ROLES), ctrl.getAdverseImpact);
router.patch('/applications/:applicationId/cohort', authMiddleware, roleGuard(RUBRIC_ROLES), ctrl.setCohort);
// Erasure is narrower than rubric work: admins only.
router.delete('/candidates/:candidateId/data', authMiddleware, roleGuard(['hr_admin', 'super_admin']), erasureCtrl.eraseCandidateByAdmin);
router.get('/review-queue', authMiddleware, roleGuard(RUBRIC_READ_ROLES), ctrl.getReviewQueue);
router.post('/scores/:scoreId/review', authMiddleware, roleGuard(RUBRIC_READ_ROLES), ctrl.recordReview);
router.get('/scores/:scoreId/audit', authMiddleware, roleGuard(RUBRIC_READ_ROLES), ctrl.getScoreAudit);

module.exports = router;
