/**
 * Asking for a password reset answers the same, and before any account is looked up, so
 * neither the text nor the time shows whether an address is known. One route serves
 * candidates, staff and company contacts.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';

const test = require('node:test');
const assert = require('node:assert/strict');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
};
const people = { candidate: 'candidate@example.com', staff: 'staff@example.com', companySpoc: 'contact@example.com' };
let lookup;
let mailed;
const find = (table) => async ({ where }) => { await lookup(); return where.email === people[table] ? { id: table, email: where.email, name: 'Sample', password: 'x'.repeat(20) } : null; };
stub('../utils/prismaClient', { candidate: { findUnique: find('candidate') }, staff: { findUnique: find('staff') }, companySpoc: { findFirst: find('companySpoc') } });
stub('../services/emailService', { sendPasswordResetEmail: async (_name, email) => { mailed.push(email); } });

const { forgotPassword } = require('./authController');

test.beforeEach(() => { mailed = []; lookup = async () => {}; });

const ask = (email) => {
    const out = { status: 200 };
    const res = { status(code) { out.status = code; return this; }, json(body) { out.body = body; return this; } };
    out.finished = forgotPassword({ body: { email } }, res);
    return out;
};
const ADDRESSES = [...Object.values(people), 'nobody@example.com'];

test('known and unknown addresses get one answer, and only known ones an email', async () => {
    const answers = [];
    for (const email of ADDRESSES) {
        const out = ask(email);
        await out.finished;
        answers.push([out.status, out.body]);
    }
    for (const answer of answers) assert.deepEqual(answer, answers.at(-1));
    assert.match(answers[0][1].message, /^If an account/);
    assert.deepEqual(mailed, Object.values(people));
});

test('the answer does not wait for the lookup', async () => {
    for (const email of ADDRESSES) {
        let release;
        lookup = () => new Promise((resolve) => { release = resolve; });
        const out = ask(email);
        assert.ok(out.body, `${email} is answered while the lookup is still open`);
        lookup = async () => {};
        release();
        await out.finished;
    }
});

test('a failing lookup is not shown', async () => {
    lookup = async () => { throw new Error('database down'); };
    const out = ask(people.staff);
    await out.finished;
    assert.equal(out.status, 200);
    assert.ok(!JSON.stringify(out.body).includes('database'));
});

test('an empty address is refused', async () => {
    assert.equal(ask(' ').status, 400);
});
