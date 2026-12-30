const express = require('express');
const router = express.Router();
const { memoryUpload } = require('../utils/uploads');
const authMiddleware = require('../middleware/auth');
const roleGuard = require('../middleware/roleGuard');
const ctrl = require('../controllers/workOrderController');
const { isDemoMode } = require('../services/demo/config');

const uploadMemory = memoryUpload();
// The demo has no admin or BDM login, so its manager gets the read-only pages too.
const staffRoles = ['hr_admin', 'super_admin', 'recruiter', 'bdm', ...(isDemoMode() ? ['recruitment_manager'] : [])];
const adminRoles = ['hr_admin', 'super_admin'];

router.get('/', authMiddleware, roleGuard(staffRoles), ctrl.listWorkOrders);
router.post('/', authMiddleware, roleGuard(adminRoles), ctrl.createWorkOrder);
router.get('/:id', authMiddleware, roleGuard(staffRoles), ctrl.getWorkOrder);
router.put('/:id', authMiddleware, roleGuard(adminRoles), ctrl.updateWorkOrder);
router.post('/:id/agreement', authMiddleware, roleGuard(adminRoles), uploadMemory.single('file'), ctrl.uploadAgreement);
router.patch('/:id/sign', authMiddleware, roleGuard(adminRoles), ctrl.signWorkOrder);

module.exports = router;
