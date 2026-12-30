const dotenv = require('dotenv');
dotenv.config();

const express = require('express');
const http    = require('http');
const { Server: SocketIO } = require('socket.io');
const cors = require('cors');
const apiRoutes = require('./routes/api');
const path = require('path');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const isProduction = process.env.NODE_ENV === 'production';
const { isDemoMode } = require('./services/demo/config');
// A demo visitor clicks through many screens, and a whole office can share one IP.
const defaultRateLimit = isDemoMode() ? 3000 : (isProduction ? 200 : 2000);
const rateLimitMax = Number(process.env.RATE_LIMIT_MAX || defaultRateLimit);

// Rate limiting configuration
const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: rateLimitMax, // limit each IP per windowMs
    message: { error: 'Too many requests from your network. Please try again in 15 minutes.' },
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => req.method === 'OPTIONS',
});


const app        = express();
const httpServer = http.createServer(app);
app.set('trust proxy', 1);
const { parseBody, jsonReplacer, plainQuery, signedInNotStored, apiNotFound, errorHandler } = require('./middleware/httpEdge');
app.set('json replacer', jsonReplacer());

// Liveness for the host: no database, no rate limit, no CORS.
app.get('/api/healthz', (req, res) => res.json({ ok: true }));

// Same origin rule as HTTP CORS below (utils/corsOrigin).
const { corsOrigin } = require('./utils/corsOrigin');
const io = new SocketIO(httpServer, {
    // Must match the client's VITE_SOCKET_PATH. '/api/socket.io' where only /api reaches this process.
    path: process.env.SOCKET_IO_PATH || '/socket.io',
    // Signalling and chat messages are a few KB; the default would buffer 1 MB from any guest.
    maxHttpBufferSize: 128 * 1024,
    cors: {
        origin: corsOrigin,
        methods: ['GET', 'POST'],
        credentials: true
    }
});

// Attach WebRTC signaling handlers & candidate chat real-time listeners
const attachSignaling = require('./socket/signalingServer');
attachSignaling(io);
const { attachConversationRelayServer } = require('./services/voiceScreeningService');
attachConversationRelayServer(httpServer);
app.set('io', io);

app.use(helmet({ crossOriginResourcePolicy: false })); // allow static assets to be served across origins normally
const requestLogger = require('./middleware/requestLogger');

// Use the request logger middleware for all routes
app.use(requestLogger);
app.use(require('./middleware/sanitizeErrors'));
const PORT = process.env.PORT || 5000;

// Private-LAN origins only outside production, ngrok only with ALLOW_NGROK=true;
// the rule lives in utils/corsOrigin and is shared with Socket.IO.
app.use(cors({
    origin: corsOrigin,
    credentials: true
}));

// Apply the rate limiting middleware to API calls
app.use('/api', apiLimiter);
app.use('/api', plainQuery, signedInNotStored);
// Ahead of the body: a refused upload is not read.
app.use('/api', require('./services/demo/visitorLimits').createVisitorLimits({
    getPrisma: () => require('./utils/prismaClient'),
    getStorage: () => require('./services/screeningBridge').getServices().storage,
}));
app.use(parseBody());

// Static files for uploaded videos. Older interview videos are still read from
// /uploads (ReportPage.jsx). Resumes live in uploads/resumes and are served only
// through /api/files with an object check. isBlockedUploadPath normalises and
// decodes the path itself, so a traversal segment (encoded or not) that would
// otherwise reach uploads/resumes via express.static's own path resolution is
// caught before it gets there.
const { isBlockedUploadPath } = require('./utils/uploadsGuard');
app.use('/uploads', (req, res, next) => {
    if (isBlockedUploadPath(req.path)) return res.status(404).end();
    return next();
}, express.static(path.join(__dirname, 'uploads')));

// Authenticated download for documents stored by the storage driver
// (services/storage), which mints /api/files/... URLs. Files uploaded to
// Cloudinary do not go through here.
const { buildFilesRouter } = require('./routes/files.routes');
const { getServices } = require('./services/screeningBridge');
const authMiddleware = require('./middleware/auth');
app.use('/api/files', buildFilesRouter({ storage: getServices().storage, authMiddleware }));

// Routes
app.use('/api/demo', require('./routes/demoRoutes').buildDemoRouter());
app.use('/api', require('./services/demo/guard').createDemoGuard());
app.use('/api', apiRoutes);
app.use('/api', apiNotFound);

app.get('/', (req, res) => {
    res.send('AI Interview Agent API  is running');
});

// Create uploads directory if not exists
const fs = require('fs');
// Not fatal: a container may run this as another user or on a read-only disk, and
// then uses the Supabase storage driver.
try {
    fs.mkdirSync(path.join(__dirname, 'uploads'), { recursive: true });
} catch (err) {
    console.warn('[uploads] could not create the uploads directory:', err.message);
}

// Global Error Handler
app.use(errorHandler);

// A SCREENING_MODEL_* override naming a model its provider does not list
// (DeepSeek lists deepseek-flash and deepseek-v4-pro) is read as the default;
// this warns about it once at boot instead of on the first screening call.
require('./services/screening/modelPolicy').checkScreeningModels();

// Start Server
httpServer.listen(PORT, () => {
    console.log(`Server is running on http://localhost:${PORT}`);
});

// Durable background scoring worker. Not started under NODE_ENV=test: unit
// tests exercise the queue directly against a fake prisma
// (services/jobs/scoringQueue.test.js), never this process-wide singleton.
if (process.env.NODE_ENV !== 'test') {
    const { getScoringQueue, reconcileStrandedBulkItems } = require('./services/jobs');
    // Replays the item sync for any bulk row a restart stranded between its
    // job's terminal write and that sync (services/jobs/index.js). Idempotent.
    reconcileStrandedBulkItems()
        .then(({ reconciled }) => { if (reconciled) console.log(`[scoringQueue] reconciled ${reconciled} stranded bulk item(s) at start`); })
        .catch((e) => console.error('[scoringQueue] start-up reconciliation failed:', e && e.message));
    getScoringQueue().start();

    // Balance watchdog: a DeepSeek balance of zero makes every scoring call
    // fail with a 402. scoringQueue.js pauses a job that throws a BILLING error
    // instead of failing it (status 'paused_billing'); this is the other half:
    // poll the balance directly, alert once when it drops below threshold, and
    // resume the paused jobs once it recovers.
    const { createBalanceMonitor, fetchDeepSeekBalance } = require('./services/ai/balanceMonitor');
    const balanceMonitor = createBalanceMonitor({
        fetchBalance: fetchDeepSeekBalance,
        // Rupees; the provider's own figure rides along so a person can check the conversion.
        onLow: async (inr, original) => {
            const { formatInr } = require('./utils/money');
            const provider = original.map((b) => `${b.currency} ${b.amount}`).join(', ');
            console.error(`[ai] DeepSeek balance low: ${formatInr(inr)}${provider ? ` (provider reports ${provider})` : ''}`);
            if (process.env.ADMIN_ALERT_EMAIL) {
                await require('./services/emailService').sendEmail(
                    process.env.ADMIN_ALERT_EMAIL,
                    'ATS screening: AI balance low',
                    undefined,
                    `DeepSeek balance is ${formatInr(inr)}${provider ? ` (provider reports ${provider})` : ''}. Screening pauses at ${formatInr(0)}.`,
                );
            }
        },
        onRecovered: async (inr) => { console.log(`[ai] DeepSeek balance recovered: ${require('./utils/money').formatInr(inr)}`); },
        // Every funded check, not only a low -> ok change inside this process:
        // a restart after a top-up must still release the paused_billing rows.
        // updateMany on paused_billing is idempotent.
        onFunded: async () => {
            const { count } = await getScoringQueue().resumePaused();
            if (count) console.log(`[scoringQueue] resumed ${count} paused_billing job(s)`);
        },
    });
    app.locals.balanceMonitor = balanceMonitor;
    // With live AI off the demo makes no provider request at all, this one included.
    const watchBalance = () => (isDemoMode() && !require('./services/demo/aiGate').aiGate.isLive() ? Promise.resolve() : balanceMonitor.check());
    setInterval(() => watchBalance().catch((e) => console.error('[ai] balance check failed:', e.message)), 15 * 60 * 1000).unref();
    watchBalance().catch(() => {});
}

require('./services/shutdown').installShutdown({ httpServer, io });
