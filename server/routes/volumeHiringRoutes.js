const express = require('express');
const router = express.Router();
const multer = require('multer');
const authMiddleware = require('../middleware/auth');
const permissionGuard = require('../middleware/permissionGuard');
const volumeHiringController = require('../controllers/volumeHiringController');

const uploadMemory = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 25 * 1024 * 1024 } // 25 MB limit
});

const allowVolumeView = (req, res, next) => {
    const user = req.user;
    if (['super_admin', 'hr_admin'].includes(user?.role)) return next();
    return permissionGuard('volume_hiring', 'view')(req, res, next);
};

const allowVolumeEdit = (req, res, next) => {
    const user = req.user;
    if (['super_admin', 'hr_admin'].includes(user?.role)) return next();
    return permissionGuard('volume_hiring', 'edit')(req, res, next);
};

// Staff only check for Excel import
const staffOnly = (req, res, next) => {
    const user = req.user;
    if (['spoc', 'candidate'].includes(user?.role)) {
        return res.status(403).json({ error: 'Excel import is restricted to internal staff users only.' });
    }
    next();
};

/**
 * Volume Hiring Routes
 */
router.post('/parse-excel', authMiddleware, allowVolumeEdit, staffOnly, uploadMemory.single('file'), volumeHiringController.parseVolumeExcel);
router.post('/commit-import', authMiddleware, allowVolumeEdit, staffOnly, volumeHiringController.commitVolumeImport);
router.get('/candidates', authMiddleware, allowVolumeView, volumeHiringController.listVolumeCandidates);
router.get('/export-columns', authMiddleware, allowVolumeView, volumeHiringController.getExportColumns);
router.post('/export-excel', authMiddleware, allowVolumeView, volumeHiringController.exportVolumeExcel);
router.post('/export-duplicates', authMiddleware, allowVolumeView, volumeHiringController.exportDuplicatesExcel);

module.exports = router;
