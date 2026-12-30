const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth');
const mockInterviewController = require('../controllers/mockInterviewController');

router.get('/my',            authMiddleware, mockInterviewController.getMyMockInterviews);
router.post('/',             authMiddleware, mockInterviewController.createMockInterview);
router.get('/:id',           authMiddleware, mockInterviewController.getMockInterview);
router.post('/:id/pay',      authMiddleware, mockInterviewController.payMockInterview);
router.get('/:id/continue',  authMiddleware, mockInterviewController.continueMockInterview);

module.exports = router;
