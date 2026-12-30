/**
 * What a visitor of the public demo may not do, in one table.
 *
 * Mounted on /api ahead of the routers, and only acts in demo mode. Four kinds of
 * rule, first match wins:
 *   capture   the route takes a picture, a sound or a video of the visitor, or opens a call
 *   ai        the route starts or queues model work: refused up front when live AI
 *             is off or the day's budget is gone, instead of queueing work that fails
 *   external  the route exists to send an email, place a call or use a visitor's
 *             own provider key
 *   readonly  the shared accounts, the shared configuration and the seeded jobs
 *
 * This is the front door, not the only lock: services/demo/aiGate.js refuses every
 * model call, services/emailService.js every email and
 * services/voiceScreeningService.js every phone call, wherever they come from.
 */
'use strict';

const jwt = require('jsonwebtoken');
const { isDemoMode, isDemoAccountEmail, isDemoAccountId, isSeededJobId, NO_CAPTURE, DemoError, isDemoError, sendDemoError } = require('./config');
const { aiShare: sharedAiShare } = require('./visitorLimits');
const { NO_VIDEO } = require('./videoRound');

const SHARED_ACCOUNT = 'This is a shared demo account, so its password, email and profile cannot be changed. Register your own candidate account to try this.';
const SEEDED_JOB = 'This sample job is shared by everyone using the demo. Duplicate it and change your copy.';
const NO_CALLS = `${NO_CAPTURE} Video calls are therefore not available here.`;
const NO_EMAIL = 'The demo does not send emails.';

const ownAccountIsShared = (req) => isDemoAccountId(req.viewer.userId) || isDemoAccountEmail(req.viewer.email);
const seededJob = (req, match) => isSeededJobId(match[1]);
const CODE_BY_KIND = { capture: 'DEMO_CAMERA_DISABLED', external: 'DEMO_EXTERNAL_DISABLED', readonly: 'DEMO_READONLY' };

// [kind, methods, path, extra]. `when` narrows a rule.
const RULES = [
    // Refused before the upload is read. services/demo/videoRound.js leaves the round out of
    // every interview, utils/photoUpload.js refuses a photo inside another form and
    // socket/signalingServer.js the call itself.
    ['capture', 'POST', /^\/proctoring\/snapshot$/],
    ['capture', 'POST', /^\/video\/(?:init|check-mic|submit)$/, { message: NO_VIDEO }],
    // Refused before it starts, not after the visitor has done the other rounds.
    ['capture', 'POST', /^\/mock-interviews$/, { when: (req) => [].concat(req.body?.rounds || []).includes('video'), message: NO_VIDEO }],
    ['capture', 'POST', /^\/video-rooms(?:\/[^/]+\/verify-guest)?$/, { message: NO_CALLS }],
    ['capture', 'GET', /^\/video-rooms\/[^/]+\/(?:guest-link|ice-servers)$/, { message: NO_CALLS }],

    ['ai', 'POST', /^\/ats\/score\/[^/]+$/],
    ['ai', 'POST', /^\/ats\/batch-score\/[^/]+$/],
    ['ai', 'POST', /^\/ats\/bulk-upload\/[^/]+\/retry$/],
    ['ai', 'POST', /^\/screening\/jobs\/[^/]+\/rubric\/(?:compile|synthesize|freeze)$/],
    ['ai', 'POST', /^\/jobs\/(?:[^/]+\/)?parse-jd$/],
    ['ai', 'POST', /^\/jobs\/generate-mcqs$/],
    ['ai', 'POST', /^\/(?:start|chat)$/],
    ['ai', 'GET', /^\/topics\/[^/]+$/],
    ['ai', 'POST', /^\/mock-interviews(?:\/[^/]+\/pay)?$/],
    ['ai', 'POST', /^\/applications\/my\/[^/]+\/interview\/start$/],
    // Without ?retry the page shows the stored report; with it, a new one is generated.
    ['ai', 'GET', /^\/report\/[^/]+$/, { when: (req) => Boolean(req.query && req.query.retry) }],

    ['readonly', 'POST', /^\/auth\/forgot-password$/, { when: (req) => isDemoAccountEmail(req.body && req.body.email), message: SHARED_ACCOUNT }],
    ['external', 'POST', /^\/auth\/(?:forgot|reset)-password$/, { message: `${NO_EMAIL} Password resets are therefore not available here.` }],
    ['external', 'POST', /^\/applications\/[^/]+\/(?:resend-interview-email|selection-email)$/, { message: NO_EMAIL }],
    ['external', 'POST', /^\/applications\/[^/]+\/voice-screening\/approve-and-call$/, { message: 'The demo does not make phone calls.' }],
    ['external', 'POST', /^\/(?:jobs|ats\/opportunity-pool\/jobs)\/[^/]+\/recommendations\/send-mail$/, { message: NO_EMAIL }],
    ['external', 'POST', /^\/companies\/[^/]+\/spocs\/[^/]+\/resend-credentials$/, { message: NO_EMAIL }],
    ['external', 'POST', /^\/admin\/staff\/[^/]+\/resend-welcome$/, { message: NO_EMAIL }],
    ['external', 'POST', /^\/candidate-ai\/(?:validate-token|credentials)$/, { message: 'The demo does not accept or use personal AI keys.' }],

    ['readonly', 'POST', /^\/auth\/change-password$/, { when: ownAccountIsShared, message: SHARED_ACCOUNT }],
    ['readonly', 'PUT', /^\/user\/profile$/, { when: ownAccountIsShared, message: SHARED_ACCOUNT }],
    ['readonly', 'POST', /^\/user\/(?:photo|resume)$/, { when: ownAccountIsShared, message: SHARED_ACCOUNT }],
    ['capture', 'POST', /^\/user\/photo$/],
    ['readonly', 'DELETE', /^\/candidate\/me\/data$/, { when: ownAccountIsShared, message: SHARED_ACCOUNT }],
    ['readonly', 'DELETE', /^\/screening\/candidates\/[^/]+\/data$/],
    ['readonly', 'POST PUT PATCH DELETE', /^\/roles(?:\/.*)?$/, { message: 'Roles and permissions are shared by everyone using the demo, so they cannot be changed here.' }],
    ['readonly', 'POST PUT PATCH DELETE', /^\/admin\/staff(?:\/.*)?$/, { message: 'Staff accounts are shared by everyone using the demo, so they cannot be changed here.' }],
    ['readonly', 'PUT', /^\/candidate-ai\/legal-settings$/],
    ['readonly', 'PUT', /^\/ai-usage\/config$/],
    ['readonly', 'PUT PATCH', /^\/companies\/[^/]+(?:\/status)?$/, { message: 'Client companies are shared by everyone using the demo, so their details cannot be changed here.' }],
    ['readonly', 'DELETE PUT PATCH POST', /^\/companies\/[^/]+\/spocs\/[^/]+(?:\/(?:de)?activate)?$/, { message: 'Client contacts are shared by everyone using the demo. Add your own contact to try this.' }],
    ['readonly', 'PUT DELETE', /^\/jobs\/([^/]+)$/, { when: seededJob, message: SEEDED_JOB }],
    ['readonly', 'PATCH', /^\/jobs\/([^/]+)\/(?:status|interview-questions)$/, { when: seededJob, message: SEEDED_JOB }],
    ['readonly', 'POST', /^\/jobs\/([^/]+)\/parse-jd$/, { when: seededJob, message: SEEDED_JOB }],
    ['readonly', 'POST PATCH', /^\/screening\/jobs\/([^/]+)\/rubric\/.+$/, { when: seededJob, message: SEEDED_JOB }],
].map(([kind, methods, pattern, extra = {}]) => ({ kind, methods: methods.split(' '), pattern: new RegExp(pattern.source, 'i'), ...extra }));

// Express matches case-insensitively, ignores a trailing slash and decodes ids
// after matching, so the table has to see the path the same way.
const normalisePath = (path) => {
    const trimmed = String(path || '').replace(/\/+$/, '') || '/';
    try { return decodeURIComponent(trimmed); } catch { return trimmed; }
};

function viewerOf(req, secret) {
    const token = String(req.headers.authorization || '').split(' ')[1];
    if (!token) return {};
    // An invalid token is the route's own 401 to give.
    try { return jwt.verify(token, secret) || {}; } catch { return {}; }
}

function createDemoGuard({ env = process.env, aiGate = require('./aiGate').aiGate, aiShare = sharedAiShare } = {}) {
    return async function demoGuard(req, res, next) {
        if (!isDemoMode(env)) return next();
        try {
            const path = normalisePath(req.path);
            const method = req.method === 'HEAD' ? 'GET' : req.method;
            const context = { body: req.body, query: req.query, viewer: viewerOf(req, env.JWT_SECRET) };
            let usesAi = false;
            for (const rule of RULES) {
                if (!rule.methods.includes(method)) continue;
                const match = rule.pattern.exec(path);
                if (!match || (rule.when && !rule.when(context, match))) continue;
                if (rule.kind === 'ai') {
                    await aiGate.assertAvailable();
                    usesAi = true;
                } else throw new DemoError(CODE_BY_KIND[rule.kind], rule.message);
            }
            if (usesAi) aiShare.take(req);
            return aiShare.run(req, () => {
                const visit = aiShare.visit();
                // Refused or failed before any model was called: that costs the visitor nothing.
                if (usesAi) res.once('finish', () => { if (res.statusCode >= 400 && !visit.reachedModel) aiShare.giveBack(req); });
                return next();
            }, { counted: usesAi });
        } catch (err) {
            return isDemoError(err) ? sendDemoError(res, err) : next(err);
        }
    };
}

module.exports = { createDemoGuard, RULES };
