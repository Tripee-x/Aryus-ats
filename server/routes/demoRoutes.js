const express = require('express');
const crypto = require('crypto');
const { isDemoMode, publicConfig, DEMO_ACCOUNTS, DEMO_ACCOUNT_IDS, DemoError, sendDemoError } = require('../services/demo/config');
const { createDemoEntryLimit } = require('../middleware/loginLimits');

const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest();

/** Constant time; a deployment without CRON_SECRET accepts nobody. */
function isCronRequest(authorization, secret) {
    if (!secret) return false;
    return crypto.timingSafeEqual(sha256(authorization || ''), sha256(`Bearer ${secret}`));
}

/**
 * The answer of an ordinary login, for one of the fixed demo accounts. The account is
 * read by its fixed id and must still hold the role it is offered under, so nothing a
 * visitor sends, and no change to the row, can open a different or stronger account.
 */
async function openDemoSession({ key, role }) {
    const prisma = require('../utils/prismaClient');
    const { candidateSession, staffSession } = require('../controllers/authController');
    const where = { id: DEMO_ACCOUNT_IDS[key] };
    if (role === 'candidate') {
        const user = await prisma.candidate.findUnique({ where });
        return user && candidateSession(user);
    }
    const user = await prisma.staff.findUnique({ where, include: { company: true } });
    return user && user.role === role && !user.isDeactivated ? staffSession(user) : null;
}

/**
 * GET  /api/demo/config   public: is this the demo, which roles it offers, what is hidden
 * POST /api/demo/session  public, demo only: enter as one of those roles, no password
 * GET  /api/demo/reset    the daily cron only (services/demo/reset.js)
 */
function buildDemoRouter({ env = process.env, aiGate = require('../services/demo/aiGate').aiGate, resetDemo } = {}) {
    const router = express.Router();
    const reset = resetDemo || ((...args) => require('../services/demo/reset').resetDemo(...args));

    router.get('/config', (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.json(publicConfig({ env, liveAi: aiGate.isLive() }));
    });

    const demoOnly = (req, res, next) => (isDemoMode(env) ? next() : res.status(404).json({ error: 'Not found.' }));
    router.post('/session', demoOnly, createDemoEntryLimit(), async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const account = DEMO_ACCOUNTS.find((a) => a.key === req.body?.role);
        if (!account) return res.status(400).json({ error: `Choose one of these roles: ${DEMO_ACCOUNTS.map((a) => a.key).join(', ')}.` });
        try {
            const session = await openDemoSession(account);
            if (session) return res.json(session);
        } catch (err) {
            console.error('[demo] could not open a session:', err);
        }
        // Missing or unreadable: normal for a moment while the daily reset replaces the data.
        return sendDemoError(res, new DemoError('DEMO_ACCOUNT_UNAVAILABLE'));
    });

    router.get('/reset', async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        if (!isCronRequest(req.headers.authorization, env.CRON_SECRET)) return res.status(401).json({ error: 'Not authorised.' });
        if (!isDemoMode(env)) return res.status(404).json({ error: 'Not found.' });
        try {
            res.json(await reset());
        } catch (err) {
            console.error('[demo] reset failed:', err);
            res.status(err.status || 500).json({ error: err.message, code: err.code });
        }
    });

    return router;
}

module.exports = { buildDemoRouter, isCronRequest };
