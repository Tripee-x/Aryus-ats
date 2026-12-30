const express = require('express');
const router = express.Router();
const { memoryUpload } = require('../utils/uploads');
const authMiddleware = require('../middleware/auth');
const permissionGuard = require('../middleware/permissionGuard');
const { getAllocatedCompanyIds } = require('../utils/staffCompanyHelper');
const ctrl = require('../controllers/companyController');

const uploadMemory = memoryUpload();

// Helpers to allow either company portal roles or internal staff with module permission
const allowCompanyView = (req, res, next) => {
    const role = req.user?.role;
    if (['super_admin', 'hr_admin', 'spoc', 'company_hr', 'company_admin', 'recruiter', 'recruitment_manager', 'bdm', 'hiring_manager', 'employee'].includes(role)) {
        return next();
    }
    return permissionGuard('companies', 'view')(req, res, next);
};

const allowCompanyEdit = (req, res, next) => {
    const role = req.user?.role;
    if (['super_admin', 'hr_admin', 'company_admin', 'bdm', 'recruitment_manager'].includes(role)) {
        return next();
    }
    return permissionGuard('companies', 'edit')(req, res, next);
};

const allowCompanyCreate = (req, res, next) => {
    const role = req.user?.role;
    const roles = Array.isArray(req.user?.roles) ? req.user.roles : (role ? [role] : []);
    if (roles.some(r => ['super_admin', 'company_onboarder'].includes(r))) {
        return next();
    }
    return res.status(403).json({ error: 'Access denied: Only Super Admin and Company Onboarding Manager can create new companies.' });
};

router.get('/', authMiddleware, allowCompanyView, ctrl.listCompanies);
router.post('/', authMiddleware, allowCompanyCreate, ctrl.createCompany);
// Everything below names one company: the caller's own, or one they are allocated to.
const requireCompanyAccess = async (req, res, next) => {
    const allocatedIds = await getAllocatedCompanyIds(req.user);
    if (allocatedIds !== null && !allocatedIds.includes(req.params.id)) {
        return res.status(403).json({ error: 'Access denied: You do not have permission to view this company' });
    }
    return next();
};
const viewCompany = [authMiddleware, allowCompanyView, requireCompanyAccess];
const editCompany = [authMiddleware, allowCompanyEdit, requireCompanyAccess];

router.get('/:id', viewCompany, ctrl.getCompany);
router.put('/:id', editCompany, ctrl.updateCompany);
router.patch('/:id/status', editCompany, ctrl.updateCompanyStatus);
router.post('/:id/documents', editCompany, uploadMemory.single('file'), ctrl.uploadDocument);
router.delete('/:id/documents/:docId', editCompany, ctrl.deleteDocument);

router.get('/:id/groups', viewCompany, ctrl.listCompanyGroups);
router.post('/:id/groups', editCompany, ctrl.createCompanyGroup);

router.get('/:id/spocs', viewCompany, ctrl.listSpocs);
router.post('/:id/spocs', editCompany, ctrl.createSpoc);
router.put('/:id/spocs/:spocId', editCompany, ctrl.updateSpoc);
router.patch('/:id/spocs/:spocId/deactivate', editCompany, ctrl.deactivateSpoc);
router.post('/:id/spocs/:spocId/deactivate', editCompany, ctrl.deactivateSpoc);
router.patch('/:id/spocs/:spocId/activate', editCompany, ctrl.activateSpoc);
router.post('/:id/spocs/:spocId/activate', editCompany, ctrl.activateSpoc);
router.delete('/:id/spocs/:spocId', editCompany, ctrl.deleteSpoc);
router.post('/:id/spocs/:spocId/resend-credentials', editCompany, ctrl.resendSpocCredentials);

module.exports = router;
