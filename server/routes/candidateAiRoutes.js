const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth');
const roleGuard = require('../middleware/roleGuard');
const candidateAiController = require('../controllers/candidateAiController');

router.get('/status',               authMiddleware, candidateAiController.getStatus);
router.post('/validate-token',       authMiddleware, candidateAiController.validateTokenOnly);
router.post('/credentials',          authMiddleware, candidateAiController.saveCredential);
router.delete('/credentials/active', authMiddleware, candidateAiController.removeActiveCredential);

// Legal Compliance Settings. Every signed-in user reads the published versions
// (a candidate accepts them before a BYOK unlock); only the manager roles may publish
// new text, so a recruiter, reviewer or candidate cannot rewrite the terms
// candidates accept.
const LEGAL_EDITOR_ROLES = ['super_admin', 'hr_admin', 'recruitment_manager'];
router.get('/legal-settings',        authMiddleware, candidateAiController.getLegalSettings);
router.put('/legal-settings',        authMiddleware, roleGuard(LEGAL_EDITOR_ROLES), candidateAiController.updateLegalSettings);

module.exports = router;
