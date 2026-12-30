const express = require('express');
const controller = require('../controllers/voiceScreeningController');
const twilioWebhook = require('../middleware/twilioWebhook');

const router = express.Router();

router.post('/twiml/:sessionId', twilioWebhook, controller.twiml);
router.post('/status/:sessionId', twilioWebhook, controller.status);
router.post('/connect-complete/:sessionId', twilioWebhook, controller.connectComplete);

module.exports = router;
