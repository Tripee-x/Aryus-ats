/**
 * Which company accounts a signed-in contact may open.
 *
 * One person can be a contact for several groups of a company, with one row per
 * group. The account list, the switcher and the login picker all offer the same
 * set: active contacts of the caller's company with the caller's email.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const COMPANIES = { 'co-1': { id: 'co-1', name: 'Sample Co', portalAccessCode: 'SAMPLE', status: 'active' }, 'co-2': { id: 'co-2', name: 'Other Co', portalAccessCode: 'OTHER', status: 'active' } };
const PASSWORD = 'first-password';
const SECOND_PASSWORD = 'second-password';
const hash = bcrypt.hashSync(PASSWORD, 4);
const secondHash = bcrypt.hashSync(SECOND_PASSWORD, 4);

const contact = (id, over = {}) => ({
    id, companyId: 'co-1', groupId: null, name: 'Sample Contact', email: 'contact@example.com', role: 'spoc', roles: null,
    password: hash, mustChangePassword: false, isDeactivated: false, ...over,
});

let contacts;
let updates;
const matches = (row, where) => Object.entries(where).every(([key, want]) => {
    if (want && typeof want === 'object' && want.in) return want.in.includes(row[key]);
    if (want && typeof want === 'object' && want.not) return row[key] !== want.not;
    if (want && typeof want === 'object' && want.mode) return String(row[key]).toLowerCase() === String(want.equals).toLowerCase();
    return row[key] === want;
});
const withRelations = (row) => (row ? { ...row, group: null, company: COMPANIES[row.companyId] } : null);

const fakePrisma = {
    company: { findFirst: async ({ where }) => Object.values(COMPANIES).find((c) => matches(c, where)) || null },
    companyGroup: { findMany: async () => [], findFirst: async () => null },
    companySpoc: {
        findUnique: async ({ where }) => withRelations(contacts.find((c) => c.id === where.id)),
        findFirst: async ({ where }) => withRelations(contacts.find((c) => matches(c, where))),
        findMany: async ({ where }) => contacts.filter((c) => matches(c, where)).map(withRelations),
        update: async ({ where, data }) => { updates.push({ ids: [where.id], data }); return {}; },
        updateMany: async ({ where, data }) => { updates.push({ ids: contacts.filter((c) => matches(c, where)).map((c) => c.id), data }); return {}; },
    },
    staff: { findUnique: async () => null, findFirst: async () => null },
    candidate: { findUnique: async () => null, findFirst: async () => null },
};
const path = require.resolve('../utils/prismaClient');
require.cache[path] = { id: path, filename: path, loaded: true, exports: fakePrisma };

const auth = require('./authController');
const { updateProfile } = require('./userController');

test.beforeEach(() => {
    updates = [];
    contacts = [
        contact('me'),
        contact('me-second-group', { groupId: 'GRP2', email: ' Contact@Example.com ' }),
        contact('me-deactivated', { groupId: 'GRP3', isDeactivated: true }),
        contact('colleague', { email: 'colleague@example.com' }),
        contact('me-elsewhere', { companyId: 'co-2' }),
        contact('stranger', { companyId: 'co-2', email: 'stranger@example.com' }),
    ];
});

const call = async (handler, { user, body = {} }) => {
    const out = { status: 200 };
    const res = { status(code) { out.status = code; return this; }, json(payload) { out.body = payload; return this; } };
    await handler({ user, body }, res);
    return out;
};
const sessionOf = (id, over = {}) => ({ userId: id, portal: 'client', role: 'spoc', email: 'contact@example.com', companyId: 'co-1', ...over });
const switchTo = (targetSpocId, user = sessionOf('me')) => call(auth.switchAccount, { user, body: { targetSpocId } });
const idsOf = (out) => out.body.accounts.map((a) => a.spocId).sort();

test('a contact can switch to their own account in a second group', async () => {
    const out = await switchTo('me-second-group');
    assert.equal(out.status, 200);
    assert.equal(jwt.verify(out.body.token, process.env.JWT_SECRET).userId, 'me-second-group');
    assert.deepEqual(idsOf(out), ['me', 'me-second-group']);
});

test('switching back works when the stored email of the current account has other case and spaces', async () => {
    const out = await switchTo('me', sessionOf('me-second-group'));
    assert.equal(out.status, 200);
    assert.equal(out.body.user.id, 'me');
});

test('every other account gets the same answer as an id that does not exist', async () => {
    const missing = await switchTo('no-such-id');
    assert.equal(missing.status, 404);
    for (const id of ['colleague', 'stranger', 'me-elsewhere', 'me-deactivated', { not: 'me' }]) {
        assert.deepEqual(await switchTo(id), missing, JSON.stringify(id));
    }
});

test('the database decides who the caller is, not the email or company in the session', async () => {
    const missing = await switchTo('no-such-id');
    assert.deepEqual(await switchTo('colleague', sessionOf('me', { email: 'colleague@example.com' })), missing);
    assert.deepEqual(await switchTo('me-elsewhere', sessionOf('me', { companyId: 'co-2' })), missing);
    assert.deepEqual(await switchTo('me', sessionOf('removed-contact')), missing);
});

test('a deactivated caller can neither switch nor list accounts', async () => {
    const missing = await switchTo('no-such-id');
    assert.deepEqual(await switchTo('me', sessionOf('me-deactivated')), missing);
    assert.deepEqual((await call(auth.getMyAccounts, { user: sessionOf('me-deactivated') })).body, { accounts: [] });
});

test('the account list offers exactly the accounts the switcher accepts', async () => {
    const listed = idsOf(await call(auth.getMyAccounts, { user: sessionOf('me') }));
    const accepted = [];
    for (const { id } of contacts) if ((await switchTo(id)).status === 200) accepted.push(id);
    assert.deepEqual(listed, accepted.sort());
    assert.deepEqual((await call(auth.getMyAccounts, { user: sessionOf('removed-contact') })).body, { accounts: [] });
});

const logIn = (body) => call(auth.companySpocLogin, { body: { accessCode: 'SAMPLE', email: 'contact@example.com', password: PASSWORD, ...body } });

test('login offers a choice when the password opens several accounts', async () => {
    const out = await logIn({ email: ' CONTACT@example.com' });
    assert.equal(out.body.multipleAccounts, true);
    assert.deepEqual(idsOf(out), ['me', 'me-second-group']);
    assert.equal((await logIn({ spocId: 'me-second-group' })).body.user.id, 'me-second-group');
});

test('login checks the password of the account it opens', async () => {
    contacts.find((c) => c.id === 'me-second-group').password = secondHash;
    const refused = await logIn({ spocId: 'me-second-group' });
    assert.equal(refused.status, 400);
    assert.equal(refused.body.error, 'Incorrect password.');
    assert.equal(refused.body.token, undefined);
    assert.deepEqual(updates, [], 'no stored password changes at login');

    assert.equal((await logIn({ spocId: 'me-second-group', password: SECOND_PASSWORD })).body.user.id, 'me-second-group');
    assert.equal((await logIn({})).body.user.id, 'me', 'one match needs no choice');
    assert.equal((await logIn({ password: SECOND_PASSWORD })).body.user.id, 'me-second-group');
});

test('login refuses an account id that is not one of the accounts for that email', async () => {
    for (const spocId of ['colleague', 'stranger', 'me-elsewhere', 'me-deactivated', 'no-such-id']) {
        const out = await logIn({ spocId });
        assert.equal(out.status, 400, spocId);
        assert.equal(out.body.error, 'Incorrect password.', spocId);
    }
});

test('a changed password applies to all accounts of the same person and nobody else', async () => {
    const out = await call(auth.changePassword, { user: sessionOf('me'), body: { newPassword: 'a-new-password' } });
    assert.equal(out.status, 200);
    assert.deepEqual(updates.flatMap((u) => u.ids).sort(), ['me', 'me-deactivated', 'me-second-group']);
});

test('a session whose account is gone cannot act on another account with the same email', async () => {
    const user = sessionOf('removed-contact');
    assert.equal((await call(auth.changePassword, { user, body: { newPassword: 'a-new-password' } })).status, 404);
    assert.equal((await call(updateProfile, { user, body: { name: 'Changed' } })).status, 404);
    assert.deepEqual(updates, []);
});

test('a contact cannot take a colleague\'s email by changing its case or adding spaces', async () => {
    const out = await call(updateProfile, { user: sessionOf('me'), body: { email: ' Colleague@Example.com ' } });
    assert.equal(out.status, 400);
    assert.equal(out.body.error, 'Email already in use by another account');
    assert.deepEqual(updates, []);
});
