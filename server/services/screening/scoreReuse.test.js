'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { resumeHashOf, findReusableScore } = require('./scoreReuse');

const TEXT = 'Staff engineer. Owned the payments service end to end.';

const fakeDb = ({ latest = null, frozen = { id: 'rub-2' } } = {}) => {
  const calls = [];
  return {
    calls,
    candidateScore: { findFirst: async (args) => { calls.push(['candidateScore', args]); return latest; } },
    rubricVersion: { findFirst: async (args) => { calls.push(['rubricVersion', args]); return frozen; } },
  };
};

test('resumeHashOf is a stable sha256 of the exact text, and null for no text', () => {
  assert.match(resumeHashOf(TEXT), /^[0-9a-f]{64}$/);
  assert.equal(resumeHashOf(TEXT), resumeHashOf(TEXT));
  assert.notEqual(resumeHashOf(TEXT), resumeHashOf(`${TEXT} `));
  assert.equal(resumeHashOf(''), null);
  assert.equal(resumeHashOf(null), null);
});

test('the latest score is reused when it was made against the current frozen rubric from the same resume', async () => {
  const latest = { id: 's1', rubricVersionId: 'rub-2', resumeHash: resumeHashOf(TEXT), overallScore: 71, classification: 'P0' };
  const db = fakeDb({ latest });
  const out = await findReusableScore(db, { applicationId: 'app-1', jobId: 'job-1', resumeText: TEXT });
  assert.equal(out, latest);
  const [, frozenArgs] = db.calls.find(([m]) => m === 'rubricVersion');
  assert.deepEqual(frozenArgs.where, { jobId: 'job-1', status: 'frozen' });
});

test('no reuse when the rubric moved, the resume changed, the row predates the hash, or nothing is frozen', async () => {
  const base = { id: 's1', rubricVersionId: 'rub-2', resumeHash: resumeHashOf(TEXT) };
  const cases = [
    ['older rubric version', fakeDb({ latest: { ...base, rubricVersionId: 'rub-1' } }), TEXT],
    ['resume re-uploaded', fakeDb({ latest: base }), `${TEXT} Also led the ledger migration.`],
    ['row written before resumeHash existed', fakeDb({ latest: { ...base, resumeHash: null } }), TEXT],
    ['never scored', fakeDb({ latest: null }), TEXT],
    ['no frozen rubric', fakeDb({ latest: base, frozen: null }), TEXT],
    ['no resume text', fakeDb({ latest: base }), ''],
  ];
  for (const [name, db, text] of cases) {
    assert.equal(await findReusableScore(db, { applicationId: 'app-1', jobId: 'job-1', resumeText: text }), null, name);
  }
});
