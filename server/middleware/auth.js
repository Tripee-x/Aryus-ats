const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET;

const authMiddleware = (req, res, next) => {
    if (!JWT_SECRET) {
        console.error('FATAL ERROR: JWT_SECRET is not defined.');
        return res.status(500).json({ error: 'Internal server error - misconfigured authentication' });
    }

    const authHeader = req.headers.authorization;

    if (!authHeader) {
        return res.status(401).json({ error: 'Authorization header missing' });
    }

    const token = authHeader.split(' ')[1]; // Bearer TOKEN

    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        // A password-reset token is signed with the same secret but is not a login.
        if (decoded.type === 'password_reset') {
            return res.status(401).json({ error: 'Invalid User Token' });
        }
        req.user = decoded;
        req.userId = decoded.userId; // Keeping for backward compatibility
        next();
    } catch (err) {
        console.error("JWT Verification Failed:", err.message);
        return res.status(401).json({ error: 'Invalid User Token' });
    }
};

module.exports = authMiddleware;
