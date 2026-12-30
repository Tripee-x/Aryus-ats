/**
 * The company routes act only on a company the caller belongs to or is
 * allocated to, and only on contacts and documents of that company.
 *
 * Drives each route's real handlers (all but authMiddleware) over a stubbed
 * database.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

let contacts;
let documents;
let staff;
let writes;
let companyInclude;
let mail;

const matches = (row, where = {}) => Object.entries(where).every(([key, want]) => {
    if (want && typeof want === 'object' && want.in) return want.in.includes(row[key]);
    if (want && typeof want === 'object' && 'not' in want) return row[key] !== want.not;
    return want === undefined || row[key] === want;
});
const table = (name, rows) => ({
    findUnique: async ({ where }) => rows().find((r) => matches(r, where)) || null,
    findFirst: async ({ where }) => rows().find((r) => matches(r, where)) || null,
    findMany: async ({ where } = {}) => rows().filter((r) => matches(r, where)),
    count: async ({ where }) => rows().filter((r) => matches(r, where)).length,
    create: async ({ data }) => { writes.push({ table: name, op: 'create', data }); return { id: `new-${name}`, ...data }; },
    update: async ({ where, data }) => {
        writes.push({ table: name, op: 'update', where, data });
        const row = rows().find((r) => matches(r, where));
        for (const [key, value] of Object.entries(data)) if (value !== undefined) row[key] = value;
        return row;
    },
    updateMany: async ({ where, data }) => {
        const hit = rows().filter((r) => matches(r, where));
        for (const row of hit) { writes.push({ table: name, op: 'update', where: { id: row.id }, data }); Object.assign(row, data); }
        return { count: hit.length };
    },
    upsert: async ({ where, update, create }) => {
        const row = rows().find((r) => matches(r, where));
        writes.push({ table: name, op: row ? 'update' : 'create', where: row && { id: row.id }, data: row ? update : create });
        return row || create;
    },
    delete: async ({ where }) => { writes.push({ table: name, op: 'delete', where }); return {}; },
    deleteMany: async ({ where }) => {
        const count = rows().filter((r) => matches(r, where)).length;
        if (count) writes.push({ table: name, op: 'delete', where });
        return { count };
    },
});

const companies = [
    { id: 'co-1', name: 'Sample Co', portalAccessCode: 'sample', nextGroupCounter: 1 },
    { id: 'co-2', name: 'Other Co', portalAccessCode: 'other', nextGroupCounter: 1 },
];
const groups = [{ id: 'g-1', companyId: 'co-1' }, { id: 'g-2', companyId: 'co-1' }, { id: 'g-other', companyId: 'co-2' }];
const stub = (request, exports) => {
    const path = require.resolve(request);
    require.cache[path] = { id: path, filename: path, loaded: true, exports };
};
stub('../utils/prismaClient', {
    company: {
        ...table('company', () => companies),
        findUnique: async ({ where, include }) => {
            companyInclude = include;
            const company = companies.find((c) => matches(c, where));
            return company ? { ...company, companySpocs: contacts, documents: [] } : null;
        },
    },
    companySpoc: table('companySpoc', () => contacts),
    companyDocument: table('companyDocument', () => documents),
    companyGroup: table('companyGroup', () => groups),
    staff: table('staff', () => staff),
    rolePermission: { findUnique: async () => null, findMany: async () => [] },
});
stub('../services/emailService', { sendWelcomeStaffEmail: async () => mail() });
stub('../utils/uploadToCloudinary', { uploadBufferAsRaw: async () => ({ secure_url: 'https://files.example.com/doc.pdf' }) });

const router = require('./companyRoutes');
const authMiddleware = require('../middleware/auth');

test.beforeEach(() => {
    mail = () => ({ messageId: 'm-1' });
    writes = [];
    contacts = [
        { id: 'own-1', companyId: 'co-1', groupId: 'g-1', name: 'One', email: 'one@example.com', role: 'spoc', isDeactivated: false, mustChangePassword: true },
        { id: 'own-2', companyId: 'co-1', groupId: 'g-1', name: 'Two', email: 'two@example.com', role: 'spoc', isDeactivated: false, mustChangePassword: true },
        { id: 'other-1', companyId: 'co-2', groupId: null, name: 'Three', email: 'three@example.com', role: 'spoc', isDeactivated: false, mustChangePassword: true },
    ];
    documents = [{ id: 'doc-1', companyId: 'co-1' }, { id: 'doc-2', companyId: 'co-2' }];
    staff = [{ id: 'staff-1', companyId: 'co-1', companyIds: '["co-1"]', companyName: null, email: 'staff@example.com', role: 'recruitment_manager' }];
});

const drive = async (method, url, { user, params, body = {}, query = {} }) => {
    const layer = router.stack.find((l) => l.route && l.route.path === url && l.route.methods[method]);
    assert.ok(layer, `${method} ${url} exists`);
    const out = { status: 200 };
    const req = { user, params, body, query, headers: {}, file: { buffer: Buffer.from('x'), originalname: 'doc.pdf' } };
    const res = { status(code) { out.status = code; return this; }, json(payload) { out.body = payload; return this; } };
    for (const { handle } of layer.route.stack) {
        if (handle === authMiddleware || handle.name === 'multerMiddleware') continue;
        let next = false;
        await handle(req, res, () => { next = true; });
        if (!next) break;
    }
    return out;
};

const admin = { userId: 'own-1', role: 'company_admin', roles: ['company_admin'], companyId: 'co-1', companyIds: ['co-1'] };
const manager = { userId: 'staff-1', role: 'recruitment_manager', roles: ['recruitment_manager'] };
const superAdmin = { userId: 'root', role: 'super_admin', roles: ['super_admin'] };

const companyRoutes = router.stack
    .filter((l) => l.route && l.route.path.startsWith('/:id'))
    .flatMap((l) => Object.keys(l.route.methods).map((method) => [method, l.route.path]));

test('every route of one company refuses a caller from another company', async () => {
    assert.ok(companyRoutes.length >= 16);
    for (const [method, url] of companyRoutes) {
        for (const user of [admin, manager]) {
            const out = await drive(method, url, { user, params: { id: 'co-2', spocId: 'other-1', docId: 'doc-2' }, body: { name: 'Changed', email: 'new@example.com', groupName: 'New', groupId: 'g-2', status: 'inactive', type: 'msa' } });
            assert.equal(out.status, 403, `${user.role} ${method} ${url}`);
        }
    }
    assert.deepEqual(writes, []);
});

test('a contact or document of another company is not found under the caller\'s own', async () => {
    for (const [method, url] of companyRoutes.filter(([, path]) => /:spocId|:docId/.test(path))) {
        const out = await drive(method, url, { user: admin, params: { id: 'co-1', spocId: 'other-1', docId: 'doc-2' }, body: { name: 'Changed' } });
        assert.equal(out.status, 404, `${method} ${url}`);
    }
    assert.deepEqual(writes, []);
});

test('a company admin still manages their own company, and allocated staff theirs', async () => {
    for (const user of [admin, manager, superAdmin]) {
        const params = { id: 'co-1', spocId: 'own-2', docId: 'doc-1' };
        assert.equal((await drive('get', '/:id/groups', { user, params })).status, 200);
        assert.equal((await drive('post', '/:id/groups', { user, params, body: { groupName: 'New group' } })).status, 201);
        assert.equal((await drive('put', '/:id/spocs/:spocId', { user, params, body: { name: 'Renamed' } })).body.name, 'Renamed');
        assert.equal((await drive('patch', '/:id/spocs/:spocId/deactivate', { user, params })).status, 200);
        assert.equal((await drive('patch', '/:id/spocs/:spocId/activate', { user, params })).status, 200);
        assert.equal((await drive('delete', '/:id/documents/:docId', { user, params })).status, 200);
    }
});

test('a contact can only be given a company role', async () => {
    const params = { id: 'co-1', spocId: 'own-2' };
    const refused = await drive('put', '/:id/spocs/:spocId', { user: admin, params, body: { role: 'super_admin' } });
    assert.equal(refused.status, 200);
    assert.equal(contacts[1].role, 'spoc');
    await drive('put', '/:id/spocs/:spocId', { user: admin, params, body: { roles: ['hr_admin'] } });
    assert.equal(contacts[1].role, 'spoc');
    assert.equal(contacts[1].roles, undefined);
    await drive('put', '/:id/spocs/:spocId', { user: admin, params, body: { role: 'company_hr' } });
    assert.equal(contacts[1].role, 'company_hr');
    assert.equal(contacts[1].roles, '["company_hr"]');
});

test('new credentials for a contact leave a staff account with the same email alone', async () => {
    contacts[1].email = 'staff@example.com';
    const out = await drive('post', '/:id/spocs/:spocId/resend-credentials', { user: admin, params: { id: 'co-1', spocId: 'own-2' } });
    assert.equal(out.status, 200);
    assert.ok(out.body.temporaryPassword);
    assert.deepEqual(writes.map((w) => w.table), ['companySpoc']);
});

test('staff limited to some companies can go on with a company they just created', async () => {
    staff[0].role = 'company_onboarder';
    const onboarder = { userId: 'staff-1', role: 'company_onboarder', roles: ['company_onboarder'] };
    assert.equal((await drive('post', '/', { user: onboarder, params: {}, body: { name: 'New Co', portalAccessCode: 'newco' } })).status, 201);
    assert.deepEqual(JSON.parse(staff[0].companyIds), ['co-1', 'new-company']);
});

test('a contact can only be put into a group of the same company', async () => {
    const params = { id: 'co-1', spocId: 'own-2' };
    for (const user of [admin, superAdmin]) {
        for (const groupId of ['g-other', 'missing']) {
            const created = await drive('post', '/:id/spocs', { user, params, body: { name: 'New', email: 'new@example.com', groupId } });
            const moved = await drive('put', '/:id/spocs/:spocId', { user, params, body: { groupId } });
            assert.deepEqual([created.status, moved.status], [400, 400], `${user.role} ${groupId}`);
            assert.match(moved.body.error, /group of this company/);
        }
    }
    assert.deepEqual(writes, []);
    assert.equal((await drive('post', '/:id/spocs', { user: admin, params, body: { name: 'New', email: 'new@example.com', groupId: 'g-2' } })).status, 201);
    assert.equal((await drive('put', '/:id/spocs/:spocId', { user: admin, params, body: { groupId: 'g-2' } })).status, 200);
    assert.equal(contacts[1].groupId, 'g-2');
});

const inGroup1 = { ...admin, groupId: 'g-1' };
const contactRoutes = companyRoutes.filter(([, url]) => url.includes('/:spocId'));

test('a company user of one group manages the contacts of that group only', async () => {
    contacts[1].groupId = 'g-2';
    for (const [method, url] of contactRoutes) {
        const out = await drive(method, url, { user: inGroup1, params: { id: 'co-1', spocId: 'own-2' }, body: { name: 'Changed', resetPassword: true } });
        assert.equal(out.status, 404, `${method} ${url}`);
    }
    const params = { id: 'co-1', spocId: 'own-1' };
    assert.equal((await drive('post', '/:id/spocs', { user: inGroup1, params, body: { name: 'New', email: 'new@example.com', groupId: 'g-2' } })).status, 403);
    assert.equal((await drive('put', '/:id/spocs/:spocId', { user: inGroup1, params, body: { groupId: 'g-2' } })).status, 403);
    assert.deepEqual(writes, []);
    assert.equal((await drive('put', '/:id/spocs/:spocId', { user: inGroup1, params, body: { name: 'Renamed', groupId: 'g-1' } })).body.name, 'Renamed');
    const added = await drive('post', '/:id/spocs', { user: inGroup1, params, body: { name: 'New', email: 'new@example.com' } });
    assert.equal(added.status, 201);
    assert.equal(added.body.groupId, 'g-1');
});

test('a login that also opens another group is changed by someone who manages both', async () => {
    contacts.push({ ...contacts[1], id: 'own-2b', groupId: 'g-2', email: 'Two@example.com' });
    const change = (user, body, spocId = 'own-2') => drive('put', '/:id/spocs/:spocId', { user, params: { id: 'co-1', spocId }, body });
    assert.equal((await change(inGroup1, { resetPassword: true })).status, 403);
    assert.equal((await change(inGroup1, { email: 'changed@example.com' })).status, 403);
    assert.equal((await change(inGroup1, { email: 'two@example.com' }, 'own-1')).status, 403, 'an address used in another group');
    assert.equal((await drive('post', '/:id/spocs/:spocId/resend-credentials', { user: inGroup1, params: { id: 'co-1', spocId: 'own-2' } })).status, 403);
    assert.deepEqual(writes, []);
    assert.equal((await change(inGroup1, { email: 'two@example.com', phone: '5550100' })).status, 200, 'the address is unchanged');
    assert.equal((await change(admin, { resetPassword: true })).status, 200, 'no group: the whole company');
    assert.equal((await change(manager, { resetPassword: true })).status, 200);
});

test('a company user of one group reads the contacts of that group only', async () => {
    contacts[1].groupId = 'g-2';
    await drive('get', '/:id', { user: inGroup1, params: { id: 'co-1' } });
    assert.deepEqual(companyInclude.companySpocs.where, { groupId: 'g-1' });
    await drive('get', '/:id', { user: superAdmin, params: { id: 'co-1' } });
    assert.equal(companyInclude.companySpocs.where, undefined);
});

test('the answer about a contact\'s password says whether an email really went out', async () => {
    const params = { id: 'co-1', spocId: 'own-2' };
    const add = () => drive('post', '/:id/spocs', { user: admin, params, body: { name: 'New', email: 'new@example.com', groupId: 'g-1' } });
    const resend = () => drive('post', '/:id/spocs/:spocId/resend-credentials', { user: admin, params });
    for (const [answer, emailSent, reason] of [
        [() => ({ messageId: 'm-1' }), true, null],
        [() => ({ suppressed: true, messageId: null }), false, 'The demo does not send emails.'],
        [() => null, false, 'No email was sent.'],
        [() => { throw new Error('mailbox full'); }, false, 'mailbox full'],
    ]) {
        mail = answer;
        for (const send of [add, resend]) {
            const { status, body } = await send();
            assert.ok(status < 300, JSON.stringify(body));
            assert.deepEqual([body.emailSent, body.mailError], [emailSent, reason]);
            assert.ok(body.temporaryPassword);
            if (body.message) assert.equal(/email resent/.test(body.message), emailSent);
        }
    }
    const edited = await drive('put', '/:id/spocs/:spocId', { user: admin, params, body: { resetPassword: true } });
    assert.ok(edited.body.temporaryPassword);
    assert.equal(edited.body.emailSent, false, 'an edit sends no email');
});
