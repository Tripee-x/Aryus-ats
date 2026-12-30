const test = require('node:test');
const assert = require('node:assert/strict');
const { recruiterMessage } = require('./recruiterMessage');
test('provider and parser errors become plain language', () => {
    assert.match(recruiterMessage(Object.assign(new Error('CANDIDATE_SCORE call to deepseek/x responded 401: {...}'), { code: 'HTTP_ERROR' })), /AI service rejected our credentials/);
    assert.match(recruiterMessage({ code: 'BILLING', message: 'x' }), /AI balance/);
    assert.match(recruiterMessage(new Error('The PDF file could not be read: No password given')), /password-protected/);
    assert.match(recruiterMessage(new Error('request exceeded the 240000ms timeout')), /took too long/);
    assert.equal(recruiterMessage(new Error('Already applied to this job')), 'Already applied to this job');
});

// No raw provider JSON or internals in what a recruiter reads. The gateway
// throws code HTTP_ERROR with the response body inlined for every non-OK status
// (services/ai/gateway.js), and 402 is what DeepSeek answers at a $0 balance.
const httpError = (status, body) => Object.assign(
    new Error(`CANDIDATE_SCORE call to deepseek/deepseek-chat responded ${status}: ${JSON.stringify(body)}`),
    { code: 'HTTP_ERROR', callType: 'CANDIDATE_SCORE', provider: 'deepseek', model: 'deepseek-chat' },
);

test('a provider status with no specific rule gets a plain sentence, never the provider body', () => {
    for (const [status, body] of [
        [402, { error: { message: 'Insufficient Balance', type: 'unknown_error' } }],
        [503, { error: { message: 'Service Unavailable' } }],
        [404, { error: { message: 'Model Not Exist' } }],
    ]) {
        const text = recruiterMessage(httpError(status, body));
        assert.match(text, /AI service returned an error/, `status ${status}`);
        assert.doesNotMatch(text, /responded|deepseek|\{/, `status ${status} leaked internals: ${text}`);
    }
});

test('a provider body that happens to mention a password is not blamed on the PDF', () => {
    const text = recruiterMessage(httpError(500, { error: { message: 'password rotation in progress' } }));
    assert.match(text, /AI service returned an error/);
});

test('a database error is named as one, never the Prisma invocation', () => {
    const raw = `Invalid \`prisma.candidate.create()\` invocation:\n\n{ data: { email: "a@example.com", password: "x" } }\n\nUnique constraint failed`;
    const text = recruiterMessage(Object.assign(new Error(raw), { name: 'PrismaClientKnownRequestError', code: 'P2002' }));
    assert.match(text, /database did not finish this step/);
    assert.doesNotMatch(text, /prisma|invocation|password-protected/i);
    const known = Object.assign(new Error('Timed out fetching a new connection from the connection pool.'), { name: 'PrismaClientKnownRequestError', code: 'P2024' });
    assert.match(recruiterMessage(known), /database did not finish this step/);
});

// The gateway's other failure modes (services/ai/gateway.js) carry the call
// type, provider/model, token caps and developer notes in their messages, and
// nothing between the gateway and bulkUpload's scoring catch intercepts them.
const { ScreeningModelError } = require('../services/ai/errors');
const modelError = (code, message) => new ScreeningModelError(message, {
    code, callType: 'CANDIDATE_SCORE', provider: 'deepseek', model: 'deepseek-chat',
});

test('every other AI engine failure gets a plain sentence, never the engine internals', () => {
    for (const err of [
        modelError('TRUNCATED', 'CANDIDATE_SCORE truncated: deepseek/deepseek-chat hit the 4000-token cap before finishing (trap #10 — never inherit the provider default, and never treat this as malformed JSON).'),
        modelError('REASONING_EXHAUSTED_BUDGET', 'CANDIDATE_SCORE: deepseek/deepseek-chat spent 2000 of 2000 completion tokens reasoning and returned no content. Raise max_tokens so the budget covers reasoning + output, not just output.'),
        modelError('INVALID_JSON', 'CANDIDATE_SCORE: could not extract JSON from deepseek/deepseek-chat response.'),
        modelError('NETWORK_ERROR', 'Network error calling deepseek/deepseek-chat: fetch failed'),
        modelError('NO_MODEL', 'CANDIDATE_SCORE: no model named for provider deepseek and it declares no default.'),
    ]) {
        const text = recruiterMessage(err);
        assert.match(text, /AI service could not finish scoring this candidate/, err.code);
        assert.doesNotMatch(text, /deepseek|trap|max_tokens|CANDIDATE_SCORE/, `${err.code} leaked internals: ${text}`);
    }
});

test('a gateway timeout wrapped as NETWORK_ERROR still reads as took too long', () => {
    const err = modelError('NETWORK_ERROR', 'Network error calling deepseek/deepseek-chat: request exceeded the 240000ms timeout');
    assert.match(recruiterMessage(err), /took too long/);
});

// A refused non-resume (screeningRunner / screeningBridge
// throw code NOT_A_RESUME) gets one short, actionable sentence, not the
// signal detector's longer diagnostic.
test('a document that is not a resume gets the one-line upload-a-CV message', () => {
    const err = Object.assign(new Error('This file does not look like a resume: no experience, education or skills sections were found.'), { code: 'NOT_A_RESUME' });
    assert.equal(recruiterMessage(err), 'This file does not look like a resume. Upload the candidate\'s CV instead.');
});

// ── Our own bug is not "retry" ──────────────────────────────────────────────────
// A PrismaClientValidationError means the database refused data we built. Telling a
// recruiter to retry is wrong: it fails identically every time.
const { isInternalError } = require('./recruiterMessage');
const validation = () => Object.assign(
    new Error('\nInvalid `prisma.candidateScore.create()` invocation:\n\n{ data: { reasoning: "Jane Doe led the payments team" } }\n\nInvalid value for argument `classifications[0]`'),
    { name: 'PrismaClientValidationError' },
);

test('an internal error gets its own plain sentence: not the resume, retrying will not help', () => {
    const text = recruiterMessage(validation());
    assert.match(text, /internal error/i);
    assert.match(text, /not a problem with the resume/i);
    assert.match(text, /Retrying will not help/);
    assert.doesNotMatch(text, /Retry this|did not finish|prisma|invocation|classifications|Jane/i, 'no internals or candidate text');
});

test('the same bug is recognised when the class name was lost on the way up', () => {
    const wrapped = new Error('Invalid `prisma.candidateScore.create()` invocation:\n\nInvalid value for argument `x`');
    assert.equal(isInternalError(wrapped), true);
    assert.match(recruiterMessage(wrapped), /Retrying will not help/);
});

test('transient database failures keep the retry wording and are not internal errors', () => {
    const cases = [
        Object.assign(new Error('Timed out fetching a new connection from the connection pool.'), { name: 'PrismaClientKnownRequestError', code: 'P2024' }),
        Object.assign(new Error('Invalid `prisma.scoringJob.update()` invocation: Transaction failed due to a write conflict or a deadlock. Please retry your transaction'), { name: 'PrismaClientKnownRequestError', code: 'P2034' }),
        Object.assign(new Error("Can't reach database server at `db:5432`"), { name: 'PrismaClientInitializationError' }),
        // Class name lost, but the message still names a transient condition.
        new Error('Invalid `prisma.candidateScore.create()` invocation: Timed out fetching a new connection from the connection pool'),
    ];
    for (const err of cases) {
        assert.equal(isInternalError(err), false, err.message);
        assert.match(recruiterMessage(err), /database did not finish this step\. Retry/, err.message);
    }
});

test('ordinary and absent errors are not internal errors', () => {
    for (const err of [null, undefined, new Error('boom'), new Error('Already applied to this job'), { code: 'BILLING', message: 'x' }]) {
        assert.equal(isInternalError(err), false);
    }
});
