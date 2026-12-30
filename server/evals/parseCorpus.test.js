'use strict';
// parseCorpus --anonymise runs over real candidates' resumes. Every string it
// writes that came out of a resume must be a keyed hash: a career gap's
// neighbouring roles ("Title @ Company, City") were once written as plain text.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.PARSE_CORPUS_SALT = 'unit-test-salt-not-a-secret-0123';
const { toRecord } = require('./parseCorpus');

// Synthetic values only.
const facts = {
    work_experience: [
        { role: 'Data Analyst', company: 'Northwind Traders', location: 'Pune', start_date: '2019-01', end_date: '2020-06', stack: 'SQL, Python' },
        { role: 'Senior Analyst', company: 'Contoso Retail', start_date: '2021-09', end_date: null },
    ],
    total_experience_years: 4.1,
    career_gaps_months: [
        { after_role: 'Data Analyst @ Northwind Traders, Pune', before_role: 'Senior Analyst @ Contoso Retail', gap_months: 15 },
    ],
};
const item = { status: 'parsed', candidateName: 'Asha Verma', candidateEmail: 'asha.verma@example.com', phone: '+91 90000 00000', resumeText: 'x' };
const contact = { location: 'Pune', linkedIn: 'linkedin.com/in/asha-verma-example', github: null };
const PLAIN = ['Data Analyst', 'Northwind', 'Senior Analyst', 'Contoso', 'Pune', 'Asha', 'Verma', 'example', '@'];

const isShape = (v) => v && typeof v === 'object' && /^[0-9a-f]{8}$/.test(v.h) && Number.isInteger(v.words);

test('an anonymised record hashes the roles a career gap sits between', () => {
    const rec = toRecord({ file: 'resume_one.pdf', item, facts, contact, anon: true });
    assert.equal(rec.gaps.length, 1);
    assert.ok(isShape(rec.gaps[0].afterRole), 'afterRole is a hash');
    assert.ok(isShape(rec.gaps[0].beforeRole), 'beforeRole is a hash');
    assert.equal(rec.gaps[0].months, 15);
});

test('an anonymised record carries no resume text anywhere', () => {
    const json = JSON.stringify(toRecord({ file: 'resume_one.pdf', item, facts, contact, anon: true }));
    for (const value of PLAIN) assert.ok(!json.includes(value), `"${value}" leaked into the anonymised record`);
    assert.ok(!json.includes('resume_one'), 'file name leaked');
});

test('the same gap label hashes the same way across runs, so before/after still line up', () => {
    const a = toRecord({ file: 'resume_one.pdf', item, facts, contact, anon: true });
    const b = toRecord({ file: 'resume_one.pdf', item, facts, contact, anon: true });
    assert.deepEqual(a.gaps, b.gaps);
});

test('without --anonymise the gap labels stay readable', () => {
    const rec = toRecord({ file: 'resume_one.pdf', item, facts, contact, anon: false });
    assert.equal(rec.gaps[0].afterRole, 'Data Analyst @ Northwind Traders, Pune');
    assert.equal(rec.gaps[0].beforeRole, 'Senior Analyst @ Contoso Retail');
});
