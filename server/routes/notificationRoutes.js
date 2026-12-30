const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth');
const notificationController = require('../controllers/notificationController');

// All notification routes require authentication
router.get('/unread-chat-counts', authMiddleware, notificationController.getUnreadChatCounts);
router.post('/mark-chat-read/:applicationId', authMiddleware, notificationController.markChatAsRead);
router.post('/mark-all-read', authMiddleware, notificationController.markAllChatsAsRead);

module.exports = router;
