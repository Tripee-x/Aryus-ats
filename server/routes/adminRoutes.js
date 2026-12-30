const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth');
const roleGuard = require('../middleware/roleGuard');
const permissionGuard = require('../middleware/permissionGuard');
const requirePortal = require('../middleware/requirePortal');
const adminDashboardController = require('../controllers/adminDashboardController');

const DASHBOARD_ROLES = ['hr_admin', 'super_admin', 'recruitment_manager', 'recruiter', 'spoc', 'company_hr', 'company_admin'];
router.get('/dashboard',        authMiddleware, roleGuard(DASHBOARD_ROLES), adminDashboardController.getDashboardStats);
router.get('/recent-activity',  authMiddleware, roleGuard(DASHBOARD_ROLES), adminDashboardController.getRecentActivity);
router.get('/interviews',       authMiddleware, roleGuard(DASHBOARD_ROLES), adminDashboardController.getAllInterviews);
router.get('/analytics',        authMiddleware, roleGuard(DASHBOARD_ROLES), adminDashboardController.getAnalytics);
router.get('/candidates/:userId/profile', authMiddleware, roleGuard(DASHBOARD_ROLES), adminDashboardController.getCandidateProfile);

// Internal accounts only. A client company manages its own contacts under /companies/:id/spocs.
router.use('/staff', authMiddleware, requirePortal('staff'));
const allowStaffView = permissionGuard('staff_management', 'view');
const allowStaffEdit = permissionGuard('staff_management', 'edit');

router.get('/staff',                          allowStaffView, adminDashboardController.listStaff);
router.post('/staff',                         allowStaffEdit, adminDashboardController.createStaff);
router.put('/staff/:userId',                  allowStaffEdit, adminDashboardController.updateStaff);
router.post('/staff/:userId/resend-welcome',   allowStaffEdit, adminDashboardController.resendStaffWelcomeEmail);
router.patch('/staff/:userId/deactivate',     allowStaffEdit, adminDashboardController.deactivateStaff);
router.patch('/staff/:userId/activate',       allowStaffEdit, adminDashboardController.activateStaff);

module.exports = router;
