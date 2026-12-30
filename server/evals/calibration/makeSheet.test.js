const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
    buildSheetRows, resolveRules, normalizeRules, resumeIds, SYNTHETIC_RULES, main, HEADER,
} = require('./makeSheet');
const { toCsv, parseCsv } = require('./csv');
const { parseSheet } = require('./agreement');

test('the sheet has one row per resume x rule, 25 resumes by default, three empty reviewer columns', () => {
    const rows = buildSheetRows({ rules: SYNTHETIC_RULES });
    assert.deepEqual(rows[0], [...HEADER, 'reviewer_1', 'reviewer_2', 'reviewer_3']);
    assert.equal(rows.length - 1, 25 * SYNTHETIC_RULES.length);
    for (const r of rows.slice(1)) assert.deepEqual(r.slice(3), ['', '', '']);
});

test('resumes are anonymous ids, in order, with a row for every rule under each', () => {
    assert.deepEqual(resumeIds(3), ['R01', 'R02', 'R03']);
    const rows = buildSheetRows({ rules: SYNTHETIC_RULES, resumes: 2 });
    assert.deepEqual(rows.slice(1).map((r) => r[0]), [...SYNTHETIC_RULES.map(() => 'R01'), ...SYNTHETIC_RULES.map(() => 'R02')]);
});

test('the sheet is blind: rule labels only, no verdict, score or model output anywhere in it', () => {
    const csv = toCsv(buildSheetRows({ rules: SYNTHETIC_RULES }));
    const rows = parseCsv(csv);
    assert.equal(rows[0].length, 6);
    // Every cell in the id and label columns is one of: the resume id, a rule id, a rule label.
    const allowed = new Set([...resumeIds(25), ...SYNTHETIC_RULES.map((r) => r.ruleId), ...SYNTHETIC_RULES.map((r) => r.description)]);
    for (const r of rows.slice(1)) for (const cell of r.slice(0, 3)) assert.ok(allowed.has(cell), `unexpected cell ${cell}`);
    assert.doesNotMatch(csv, /@|\+91|score|evidence|quote/i);
});

test('a sheet round-trips through the agreement parser with every reviewer cell blank', () => {
    const csv = toCsv(buildSheetRows({ rules: [{ ruleId: 'X', description: 'Has "quoted", comma text' }], resumes: 2 }));
    const parsed = parseSheet(csv);
    assert.equal(parsed.items.length, 2);
    assert.deepEqual(parsed.reviewers, ['reviewer_1', 'reviewer_2', 'reviewer_3']);
    assert.deepEqual(Object.values(parsed.items[0].ratings), [null, null, null]);
    assert.equal(parseCsv(csv)[1][2], 'Has "quoted", comma text');
});

test('csv fields with commas, quotes and newlines survive', () => {
    const rows = [['a', 'b,c', 'd"e', 'f\ng'], ['', '1', '2', '3']];
    assert.deepEqual(parseCsv(toCsv(rows)), rows);
});

test('without a job or file the rules are the synthetic example when there is no audit fixture', async () => {
    const r = await resolveRules({ fixturePath: path.join(os.tmpdir(), 'no-such-fixture.json') });
    assert.equal(r.source, 'synthetic example');
    assert.equal(r.rules.length, SYNTHETIC_RULES.length);
});

test('without a job the audit fixture rules are used when the fixture exists', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cal-'));
    const file = path.join(dir, 'rules.json');
    fs.writeFileSync(file, JSON.stringify({ rules: [{ ruleId: 'F1', description: 'Fixture rule' }] }));
    const r = await resolveRules({ fixturePath: file });
    assert.deepEqual(r, { rules: [{ ruleId: 'F1', description: 'Fixture rule' }], source: 'audit fixture' });
});

test('--job reads only the latest frozen rubric active rules (stub db, select only)', async () => {
    const seen = [];
    const db = {
        rubricVersion: { findFirst: async (q) => { seen.push(['rubricVersion.findFirst', q.where]); return { id: 'v9' }; } },
        rubricRule: { findMany: async (q) => { seen.push(['rubricRule.findMany', q.where]); return [{ ruleId: 'P0-1', description: 'Five years of Java' }]; } },
    };
    const r = await resolveRules({ jobId: 'job-1', db });
    assert.deepEqual(r.rules, [{ ruleId: 'P0-1', description: 'Five years of Java' }]);
    assert.deepEqual(seen[0][1], { jobId: 'job-1', status: 'frozen' });
    assert.deepEqual(seen[1][1], { rubricVersionId: 'v9', status: 'active' });
    await assert.rejects(resolveRules({ jobId: 'j', db: { rubricVersion: { findFirst: async () => null } } }), /no frozen rubric/);
});

test('normalizeRules accepts an array or {rules}, and id/label spellings', () => {
    assert.deepEqual(normalizeRules([{ id: 'a', label: 'A rule' }]), [{ ruleId: 'a', description: 'A rule' }]);
    assert.deepEqual(normalizeRules({ rules: [{ ruleId: 'b', description: 'B' }] }), [{ ruleId: 'b', description: 'B' }]);
});

test('main with no arguments prints a 25-resume synthetic sheet to stdout and needs no key or database', async () => {
    let out = '';
    const errs = [];
    const code = await main([], { write: (s) => { out += s; }, err: (s) => errs.push(s) });
    assert.equal(code, 0);
    assert.equal(parseCsv(out).length, 1 + 25 * SYNTHETIC_RULES.length);
    assert.match(errs.join(''), /synthetic example/);
});

test('main --out writes the file', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cal-')), 'sheet.csv');
    assert.equal(await main(['--resumes', '2', '--out', file], { write: () => {}, err: () => {} }), 0);
    assert.equal(parseCsv(fs.readFileSync(file, 'utf8')).length, 1 + 2 * SYNTHETIC_RULES.length);
});
