const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth');
const roleGuard = require('../middleware/roleGuard');
const { getStats, getLogs, getConfig, updateConfig, getAttribution, getBalance } = require('../controllers/aiUsageController');

const adminOnly = roleGuard(['hr_admin', 'super_admin']);

router.get('/stats',  authMiddleware, adminOnly, getStats);
router.get('/logs',   authMiddleware, adminOnly, getLogs);
// Per-job / per-candidate / per-outcome spend, screening engine only.
router.get('/attribution', authMiddleware, adminOnly, getAttribution);
router.get('/config', authMiddleware, adminOnly, getConfig);
router.put('/config', authMiddleware, adminOnly, updateConfig);
// Last-polled AI provider balance; see balanceMonitor.js.
router.get('/balance', authMiddleware, adminOnly, getBalance);

module.exports = router;
