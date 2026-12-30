const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth');
const roleGuard = require('../middleware/roleGuard');
const {
    listClientSubmissions,
    getClientSubmission,
    updateClientSubmission,
    exportClientSubmissions
} = require('../controllers/clientSubmissionController');

const TRACKER_ROLES = ['hr_admin', 'super_admin', 'recruitment_manager', 'recruiter', 'bdm'];

router.get('/',         authMiddleware, roleGuard(TRACKER_ROLES), listClientSubmissions);
router.get('/export',   authMiddleware, roleGuard(TRACKER_ROLES), exportClientSubmissions);
router.get('/:id',      authMiddleware, roleGuard(TRACKER_ROLES), getClientSubmission);
router.patch('/:id',    authMiddleware, roleGuard(TRACKER_ROLES), updateClientSubmission);

module.exports = router;
