'use strict';

// An INTERNAL error is our own bug, not the resume and not a passing outage: Prisma
// refused the data we built (PrismaClientValidationError, or an "Invalid `prisma.x()`
// invocation" message that lost its class name on the way up). The same input will
// be refused the same way every time, so retrying only pays for the work again.
//
// Other database failures (a pool timeout, a deadlock, a dropped connection) are
// transient and stay retryable, so a message that names one is never classed here.
const TRANSIENT_DB = /deadlock|write conflict|connection pool|timed out|can't reach database|connection (?:reset|refused|terminated|closed|lost)|ECONNRESET|ECONNREFUSED|ETIMEDOUT|too many connections/i;
function isInternalError(err) {
    if (!err) return false;
    if (err.name === 'PrismaClientValidationError') return true;
    // Any other Prisma class (Known, Unknown, Initialization, RustPanic) says what it is
    // by name and is judged by its own code: not ours to call a bug.
    if (/^PrismaClient/.test(err.name || '')) return false;
    const message = String(err.message || '');
    return /Invalid .* invocation/.test(message) && !TRANSIENT_DB.test(message);
}

const RULES = [
    // A refused non-resume (services/screening/screeningRunner.js,
    // services/screeningBridge.js) gets one short, actionable line instead of the
    // detector's diagnostic. First, so no later substring rule can claim it.
    [(e) => e && e.code === 'NOT_A_RESUME', 'This file does not look like a resume. Upload the candidate\'s CV instead.'],
    [(e) => e && e.code === 'BILLING', 'Scoring is paused: the AI balance ran out. It resumes automatically after a top-up.'],
    [(e) => /responded 40[13]/.test(e && e.message), 'The AI service rejected our credentials. An admin needs to check the API key.'],
    [(e) => /responded 400/.test(e && e.message), 'The AI service refused the request (model or settings). An admin needs to check the model configuration.'],
    [(e) => /responded 429|rate limit/i.test(e && e.message), 'The AI service is busy. Retry this candidate in a few minutes.'],
    // Every other provider status (402, 404, 5xx after retries). The gateway
    // inlines the response body in the message, so the pass-through below would
    // show it to recruiters. It sits before the substring rules so a
    // body that mentions "password" or "could not be read" is not blamed on the PDF.
    [(e) => (e && e.code === 'HTTP_ERROR') || /responded \d{3}/.test(e && e.message), 'The AI service returned an error. Retry this candidate; if it keeps failing, an admin needs to check the AI provider.'],
    // Our own bug (see isInternalError): said plainly, because "retry" is the wrong advice.
    // Before the generic Prisma rule below, which keeps the retry wording for transient ones.
    [isInternalError, 'This is an internal error on our side, not a problem with the resume. Retrying will not help; it has been logged for the team to fix.'],
    // Prisma errors quote the call and its arguments (email, password hash), so
    // they are internals too, and go ahead of the substring rules for the same reason.
    [(e) => /^PrismaClient/.test(e && e.name) || /Invalid `prisma\./.test(e && e.message), 'The database did not finish this step. Retry this candidate, or contact an admin if it repeats.'],
    [(e) => /timeout|gave up after/i.test(e && e.message), 'The AI service took too long. Retry this candidate.'],
    // Every other gateway failure (TRUNCATED, REASONING_EXHAUSTED_BUDGET,
    // INVALID_JSON, NETWORK_ERROR, NO_MODEL) names the call type, provider/model,
    // token caps and developer notes. After the timeout rule so a timed-out call
    // (thrown as NETWORK_ERROR) still reads as "took too long".
    [(e) => e && e.name === 'ScreeningModelError', 'The AI service could not finish scoring this candidate. Retry; if it keeps failing, an admin needs to check the AI settings.'],
    [(e) => /No password given|password/i.test(e && e.message), 'This PDF is password-protected. Ask the candidate for an unlocked copy.'],
    [(e) => /Invalid PDF structure|could not be read/i.test(e && e.message), 'This file is damaged or not a readable PDF.'],
];
function recruiterMessage(err) {
    for (const [match, text] of RULES) if (match(err)) return text;
    return String((err && err.message) || err || 'Scoring did not complete.').slice(0, 200);
}
module.exports = { recruiterMessage, isInternalError };
