/**
 * The public demo: who can sign in, what it says about itself, and the errors a
 * visitor can see. Everything here is inert unless DEMO_MODE=true.
 *
 * GET /api/demo/config returns publicConfig(); the client reads it to show the
 * notice, the roles a visitor can enter as and which modules to leave out of the
 * menu. POST /api/demo/session opens one of those roles without a password.
 */
'use strict';

// For signing in by hand on the ordinary login pages. The entry page does not need it.
const DEMO_PASSWORD = 'ats-demo-2026';

// Fixed ids, so a signed-in session and a bookmarked page survive the daily reset.
const DEMO_ACCOUNT_IDS = Object.freeze({
    manager: 'de300000-0000-4000-8000-000000000001',
    recruiter: 'de300000-0000-4000-8000-000000000002',
    candidate: 'de300000-0000-4000-8000-000000000003',
});
const DEMO_JOB_IDS = Object.freeze({
    backend: 'de300000-0000-4000-8000-000000000101',
    frontend: 'de300000-0000-4000-8000-000000000102',
    analyst: 'de300000-0000-4000-8000-000000000103',
    qa: 'de300000-0000-4000-8000-000000000104',
    node: 'de300000-0000-4000-8000-000000000105',
});

// No super_admin or hr_admin here on purpose: those roles bypass permissionGuard.
const DEMO_ACCOUNTS = Object.freeze([
    { key: 'manager', label: 'Recruitment manager', role: 'recruitment_manager', email: 'manager@ats.demo' },
    { key: 'recruiter', label: 'Recruiter', role: 'recruiter', email: 'recruiter@ats.demo' },
    { key: 'candidate', label: 'Candidate', role: 'candidate', email: 'candidate@ats.demo' },
].map(Object.freeze));

const DEMO_ACCOUNT_EMAILS = new Set(DEMO_ACCOUNTS.map((a) => a.email));

// Modules that read tables another service fills (resume_service.*, external_jobs.*).
// Those schemas do not exist in the demo database.
const HIDDEN_MODULES = Object.freeze(['client_pool', 'opportunity_pool']);

const NOTICE = 'This is a public demo with fictional candidates; the data resets every day, so please do not upload real resumes or personal details.';

// Any visitor can open the staff side, where interview pictures and recordings are shown.
const NO_CAPTURE = 'This demo is shared by all its visitors, so it takes nothing from your camera, microphone or screen.';

// The row that marks a database as a demo database. JobOption is used so the
// demo needs no schema change; no dropdown reads this type.
const DEMO_MARKER = Object.freeze({ type: '__demo__', label: 'demo database', normalizedLabel: 'demo database' });

const isDemoMode = (env = process.env) => env.DEMO_MODE === 'true';

const isDemoAccountEmail = (email) => DEMO_ACCOUNT_EMAILS.has(String(email || '').trim().toLowerCase());

const isDemoAccountId = (id) => Object.values(DEMO_ACCOUNT_IDS).includes(id);
const isSeededJobId = (id) => Object.values(DEMO_JOB_IDS).includes(id);

const STATUS_BY_CODE = {
    DEMO_READONLY: 403,
    DEMO_AI_DISABLED: 503,
    DEMO_AI_BUDGET_REACHED: 429,
    DEMO_EXTERNAL_DISABLED: 503,
    DEMO_ACCOUNT_UNAVAILABLE: 503,
    DEMO_VIDEO_UNAVAILABLE: 400,
    DEMO_CAMERA_DISABLED: 403,
};

const MESSAGE_BY_CODE = {
    DEMO_READONLY: 'This part of the shared demo cannot be changed.',
    DEMO_AI_DISABLED: 'Live AI is turned off in this demo, so nothing new can be scored or generated.',
    DEMO_AI_BUDGET_REACHED: 'The demo has used its AI allowance for today, which all visitors share. Saved results still work, and scoring opens again at midnight UTC.',
    DEMO_EXTERNAL_DISABLED: 'The demo does not send emails or make phone calls.',
    DEMO_CAMERA_DISABLED: NO_CAPTURE,
    DEMO_ACCOUNT_UNAVAILABLE: 'The demo is being refreshed. Please try again in a minute.',
};

/**
 * `status` and `statusCode` are both set because controllers here read one or the
 * other; `demo` lets a retry loop tell a refusal from a failure worth retrying.
 */
class DemoError extends Error {
    constructor(code, message = MESSAGE_BY_CODE[code]) {
        super(message);
        this.name = 'DemoError';
        this.code = code;
        this.status = STATUS_BY_CODE[code];
        this.statusCode = this.status;
        this.demo = true;
    }
}

const isDemoError = (err) => Boolean(err && err.demo === true && STATUS_BY_CODE[err.code]);

// For the one function each kind of outbound traffic funnels through.
const assertExternalAllowed = (message, env = process.env) => {
    if (isDemoMode(env)) throw new DemoError('DEMO_EXTERNAL_DISABLED', message);
};

// The three shared accounts keep their identity whatever a visitor imports or uploads.
const assertNotDemoAccount = (email, env = process.env) => {
    if (isDemoMode(env) && isDemoAccountEmail(email)) {
        throw new DemoError('DEMO_READONLY', 'This email belongs to a shared demo account, so its details cannot be changed.');
    }
};

// A 503 the visitor is meant to read; middleware/sanitizeErrors leaves it alone.
const isPublicDemoBody = (body, env = process.env) => isDemoMode(env) && Object.hasOwn(STATUS_BY_CODE, body.code);

const sendDemoError = (res, err) => res.status(err.status).json({ error: err.message, code: err.code });

function publicConfig({ env = process.env, liveAi = false } = {}) {
    if (!isDemoMode(env)) return { demoMode: false };
    return {
        demoMode: true,
        liveAi: Boolean(liveAi),
        notice: NOTICE,
        hiddenModules: [...HIDDEN_MODULES],
        // Do not ask for the camera, the microphone or the screen: the server refuses them.
        cameraDisabled: true,
        accounts: DEMO_ACCOUNTS.map(({ key, label, role }) => ({ key, label, role })),
    };
}

module.exports = {
    DEMO_PASSWORD, DEMO_ACCOUNTS, HIDDEN_MODULES, NOTICE, NO_CAPTURE, DEMO_MARKER,
    DEMO_ACCOUNT_IDS, DEMO_JOB_IDS, isDemoMode, isDemoAccountEmail, isDemoAccountId, isSeededJobId, DemoError, isDemoError, assertExternalAllowed, assertNotDemoAccount, sendDemoError, isPublicDemoBody, publicConfig,
};
