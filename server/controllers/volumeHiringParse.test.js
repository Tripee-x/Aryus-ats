'use strict';
// Reading an uploaded candidate sheet: which column each value may come from.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    require.cache[filename] = Object.assign(new Module(filename), { filename, loaded: true, exports });
};
let grid = [];
let stored = [];
stub('../utils/xlsxGrid', { xlsxBufferToGrid: async () => ({ sheetName: 'Sheet1', grid }) });
stub('../utils/prismaClient', {
    company: { findMany: async () => [] },
    job: { findMany: async () => [], findUnique: async () => ({ id: 'job-1', title: 'Engineer', companyId: null, company: null }) },
    application: { findMany: async () => stored },
});
stub('../utils/staffCompanyHelper', { getAllocatedCompanyIds: async () => null });
const { parseVolumeExcel } = require('./volumeHiringController');

const parse = async (rows, body = {}) => {
    grid = rows;
    const out = { status: 200 };
    const res = { status(code) { out.status = code; return this; }, json(body) { out.body = body; return this; } };
    await parseVolumeExcel({ file: { originalname: 'people.xlsx', buffer: Buffer.alloc(1) }, body, query: {} }, res);
    assert.equal(out.status, 200, JSON.stringify(out.body));
    return out.body;
};

// The template: 25 columns, PAN in the sixth.
const TEMPLATE = ['BB', 'Client Name', 'POC', 'Job ID', 'Skill', 'PAN', 'Candidate Name', 'Mobile Number', 'Email Id',
    'Current / Last - Company Name', 'Total Years of experience', 'Relevant Years of experience'];
const row = (pan, name, email) => ['1', 'Example Ltd', 'P', 'J1', 'Java', pan, name, '9000000000', email, 'Old Ltd', '5', '3'];

test('a sheet without a PAN column does not read its sixth column as the PAN', async () => {
    const body = await parse([
        ['Name', 'Email', 'Phone', 'Skills', 'Location', 'Source'],
        ['Person A', 'a@example.com', '9000000001', 'Java', 'Pune', 'Referral'],
        ['Person B', 'b@example.com', '9000000002', 'Java', 'Pune', 'Referral'],
    ]);
    assert.equal(body.duplicateCount, 0, JSON.stringify(body.duplicateRecords));
    assert.deepEqual(body.uniqueRecords.map((r) => r.pan || ''), ['', '']);
});

test('an empty PAN stays empty when the sixth column is another known column', async () => {
    const body = await parse([
        ['Name', 'Email', 'PAN', 'Phone', 'Skills', 'Current Location'],
        ['Person A', 'a@example.com', '', '9000000001', 'Java', 'Pune'],
        ['Person B', 'b@example.com', '', '9000000002', 'Java', 'Pune'],
    ]);
    assert.equal(body.duplicateCount, 0);
    assert.deepEqual(body.uniqueRecords.map((r) => r.pan), ['', '']);
});

test('no other field is filled from a column with a different meaning', async () => {
    const body = await parse([
        ['Email', 'Name', 'Phone', 'Location', 'Education', 'Source', 'Grade', 'Batch', 'Hobby'],
        ['a@example.com', '', '', 'Pune', 'BE', 'Referral', 'A1', 'Morning', 'Chess'],
    ]);
    const [record] = body.uniqueRecords;
    assert.deepEqual([record.candidateName, record.phone, record.skill, record.clientName], ['', '', undefined, undefined]);
    assert.match(body.errors[0].error, /Missing Candidate Name/);
});

test('in the template layout a column with an unknown title is still read by its position', async () => {
    const header = TEMPLATE.map((title) => (title === 'PAN' ? 'PAN No.' : title === 'Candidate Name' ? 'Full Name' : title));
    const body = await parse([header, row('abcde1234f', 'Person A', 'a@example.com'), row('ABCDE1234F', 'Person B', 'b@example.com')]);
    assert.equal(body.uniqueRecords[0].candidateName, 'Person A');
    assert.equal(body.uniqueRecords[0].pan, 'abcde1234f');
    assert.equal(body.duplicateCount, 1, 'the same PAN twice is still a duplicate');
});

test('a value that is not a PAN is never taken as one by position', async () => {
    const header = TEMPLATE.map((title) => (title === 'PAN' ? 'Source' : title));
    const body = await parse([header, row('Referral', 'Person A', 'a@example.com'), row('Referral', 'Person B', 'b@example.com')]);
    assert.equal(body.duplicateCount, 0);
});

const PLACEHOLDERS = ['NA', 'N/A', 'n.a.', '-', '--', 'nil', 'None', 'Not available', '0', 'XXXXX0000'];

test('a placeholder in the PAN column does not make two people duplicates', async () => {
    for (const placeholder of PLACEHOLDERS) {
        const body = await parse([TEMPLATE, row(placeholder, 'Person A', 'a@example.com'), row(placeholder, 'Person B', 'b@example.com')]);
        assert.equal(body.duplicateCount, 0, placeholder);
        const repeated = await parse([TEMPLATE, row(placeholder, 'Person A', 'a@example.com'), row(placeholder, 'Person A', 'A@example.com')]);
        assert.equal(repeated.duplicateCount, 1, `${placeholder}: the email still finds a repeated row`);
    }
});

test('a placeholder does not match a stored candidate, and a PAN does however it is spaced', async () => {
    const application = (pan) => [{ id: 'app-1', jobId: 'job-1', pan, candidate: { email: 'stored@example.com', pan }, job: { companyId: null } }];
    try {
        stored = application('NA');
        assert.equal((await parse([TEMPLATE, row('NA', 'Person A', 'a@example.com')], { jobId: 'job-1' })).duplicateCount, 0);
        stored = application('ABCDE1234F');
        assert.equal((await parse([TEMPLATE, row('abcde 1234 f', 'Person A', 'a@example.com')], { jobId: 'job-1' })).duplicateCount, 1);
    } finally { stored = []; }
});
