'use strict';
// POST /api/jobs/parse-jd: what the model is given for each kind of file, and what is refused.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const zlib = require('node:zlib');
const express = require('express');
const jwt = require('jsonwebtoken');

// The stubs below keep .env from being read.
process.env.JWT_SECRET ||= 'test-secret';

const stub = (request, exports) => {
    const filename = require.resolve(request);
    require.cache[filename] = Object.assign(new Module(filename), { filename, loaded: true, exports });
};
let read = [];
const companies = [{ id: 'co-1', name: 'Sample Payments' }, { id: 'co-2', name: 'Example Labs' }];
stub('../utils/prismaClient', {
    company: { findMany: async ({ where }) => companies.filter((c) => !where.id || where.id.in.includes(c.id)) },
    staff: { findUnique: async () => null },
});
stub('../utils/resumePrismaClient', {});
stub('../services/screeningBridge', { parseJobDescription: async (text) => { read.push(text); return { title: 'Parsed' }; }, getServices: () => ({}) });

/** A zip of deflated entries, enough of a .docx for the reader. */
function zipOf(entries) {
    const locals = []; const directory = [];
    let offset = 0;
    for (const [name, text] of Object.entries(entries)) {
        const content = Buffer.from(text); const data = zlib.deflateRawSync(content); const fileName = Buffer.from(name);
        const common = Buffer.alloc(26);
        common.writeUInt16LE(20, 0); common.writeUInt16LE(8, 4);
        common.writeUInt32LE(zlib.crc32(content), 10); common.writeUInt32LE(data.length, 14); common.writeUInt32LE(content.length, 18);
        common.writeUInt16LE(fileName.length, 22);
        const local = Buffer.concat([Buffer.from('504b0304', 'hex'), common, fileName, data]);
        const position = Buffer.alloc(14); position.writeUInt32LE(offset, 10);
        directory.push(Buffer.from('504b01021400', 'hex'), common, position, fileName);
        locals.push(local); offset += local.length;
    }
    const central = Buffer.concat(directory);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(locals.length, 8); end.writeUInt16LE(locals.length, 10);
    end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, central, end]);
}
const JD = 'We are looking for a backend engineer with five years of experience in Node and Postgres. You will design services, review code, write tests, run them in production and help two junior colleagues grow.';
const docx = (text) => zipOf({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
});
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const OLD_DOC = Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(2000, 7)]);

let server;
test.before(async () => {
    server = express().use('/jobs', require('./jobRoutes')).listen(0, '127.0.0.1');
    await new Promise((resolve) => { server.once('listening', resolve); });
});
test.after(() => server.close());

async function send(bytes, name, type, claims = {}) {
    read = [];
    const form = new FormData();
    form.append('jdFile', new Blob([bytes], { type }), name);
    const token = jwt.sign({ userId: 's1', role: 'hr_admin', portal: 'staff', ...claims }, process.env.JWT_SECRET);
    const res = await fetch(`http://127.0.0.1:${server.address().port}/jobs/parse-jd`, { method: 'POST', body: form, headers: { Authorization: `Bearer ${token}` } });
    return { status: res.status, body: await res.json() };
}

test('a .docx is read as a Word document, whatever type the browser gives it', async () => {
    for (const type of [DOCX, 'application/octet-stream', '']) {
        const out = await send(docx(JD), 'role.docx', type);
        assert.equal(out.status, 200, JSON.stringify(out.body));
        assert.equal(read.length, 1);
        assert.equal(read[0].trim(), JD);
    }
});

test('an old .doc is refused with a way forward, and nothing reaches the model', async () => {
    for (const [name, type] of [['role.doc', 'application/msword'], ['role.doc', ''], ['renamed.docx', DOCX]]) {
        const out = await send(OLD_DOC, name, type);
        assert.equal(out.status, 422);
        assert.match(out.body.error, /\.doc\b.*not supported.*\.docx or PDF/);
        assert.equal(read.length, 0);
    }
});

test('a damaged .docx and a file of another kind are refused, not read as text', async () => {
    const damaged = await send(docx(JD).subarray(0, 400), 'role.docx', DOCX);
    assert.equal(damaged.status, 422);
    assert.ok(damaged.body.error);
    const sheet = await send(zipOf({ 'xl/workbook.xml': '<x/>' }), 'role.docx', DOCX);
    assert.equal(sheet.status, 422);
    const image = await send(Buffer.from('89504e470d0a1a0a00', 'hex'), 'role.png', 'image/png');
    assert.equal(image.status, 400);
    assert.match(image.body.error, /PDF, \.docx, \.txt or \.md/);
    assert.equal(read.length, 0);
});

test('plain text still works, however short', async () => {
    assert.equal((await send('Backend engineer, Node, Pune', 'role.txt', 'text/plain')).status, 200);
    assert.deepEqual(read, ['Backend engineer, Node, Pune']);
    assert.equal((await send('# Backend engineer', 'role.md', '')).status, 200);
});

test('the answer names the company of the description, with its id only if this user may post for it', async () => {
    const jd = Buffer.from(`About Example Labs\n${JD}`);
    const as = async (claims, bytes = jd) => { const { body } = await send(bytes, 'jd.txt', 'text/plain', claims); return [body.title, body.companyName, body.companyId]; };
    assert.deepEqual(await as({ role: 'super_admin' }), ['Parsed', 'Example Labs', 'co-2']);
    assert.deepEqual(await as({ role: 'recruitment_manager', companyIds: ['co-1'] }), ['Parsed', 'Example Labs', null]);
    assert.deepEqual(await as({ role: 'company_admin', portal: 'client', companyId: 'co-2' }), ['Parsed', 'Example Labs', 'co-2']);
    assert.deepEqual(await as({}, Buffer.from(JD)), ['Parsed', null, null]);
});
