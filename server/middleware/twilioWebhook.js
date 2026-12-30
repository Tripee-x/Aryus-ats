const twilio = require('twilio');

module.exports = (req, res, next) => {
    if (process.env.TWILIO_VALIDATE_SIGNATURES === 'false') return next();

    const authToken = String(process.env.TWILIO_AUTH_TOKEN || '').trim();
    const publicBaseUrl = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
    const signature = req.get('X-Twilio-Signature');
    if (!authToken || !publicBaseUrl || !signature) {
        return res.status(403).json({ error: 'Invalid Twilio webhook signature' });
    }

    const url = `${publicBaseUrl}${req.originalUrl}`;
    if (!twilio.validateRequest(authToken, signature, url, req.body || {})) {
        return res.status(403).json({ error: 'Invalid Twilio webhook signature' });
    }
    next();
};
