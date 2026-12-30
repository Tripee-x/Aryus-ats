const test = require('node:test');
const assert = require('node:assert/strict');
const { createDedup, normalizePhone, normalizeEmail } = require('./dedup');

test('normalizePhone keeps the last ten digits whatever the prefix or punctuation', () => {
  assert.equal(normalizePhone('+91 98765-43210'), '9876543210');
  assert.equal(normalizePhone('09876543210'), '9876543210');
  assert.equal(normalizePhone('9876543210'), '9876543210');
  assert.equal(normalizePhone('12345'), null);
  assert.equal(normalizePhone(null), null);
});

test('normalizeEmail lowercases and trims', () => {
  assert.equal(normalizeEmail('  Jane.Doe@Example.com '), 'jane.doe@example.com');
  assert.equal(normalizeEmail(''), null);
});

const fakeDb = ({ byHash = null, byPhone = [], byEmail = null } = {}) => {
  const calls = [];
  return {
    calls,
    application: {
      findFirst: async (args) => {
        calls.push(args);
        if (args.where.resumeHash) return byHash;
        if (args.where.candidate) return byEmail;
        return null;
      },
    },
    $queryRaw: async (strings, ...values) => { calls.push({ raw: true, values }); return byPhone; },
  };
};

test('a matching resume hash under another account on the same job is the earliest duplicate', async () => {
  const db = fakeDb({ byHash: { id: 'app-old', candidateId: 'cand-old' } });
  const out = await createDedup({ db }).findDuplicate({ jobId: 'j', candidateId: 'cand-new', resumeHash: 'h', phone: '9876543210' });
  assert.deepEqual(out, { applicationId: 'app-old', candidateId: 'cand-old', matchedOn: 'resumeHash' });
  assert.equal(db.calls.length, 1, 'hash match short-circuits');
  assert.deepEqual(db.calls[0].where, { jobId: 'j', resumeHash: 'h', candidateId: { not: 'cand-new' } });
});

test('a matching phone under another account is found by normalised digits', async () => {
  const db = fakeDb({ byPhone: [{ id: 'app-old', candidateId: 'cand-old' }] });
  const out = await createDedup({ db }).findDuplicate({ jobId: 'j', candidateId: 'cand-new', resumeHash: 'h', phone: '+91 98765 43210' });
  assert.equal(out.matchedOn, 'phone');
  const raw = db.calls.find((c) => c.raw);
  assert.ok(raw.values.includes('9876543210'), 'the last ten digits are what is compared');
});

test('no hash, no phone, no email match: null — and the same account is never its own duplicate', async () => {
  const db = fakeDb();
  const out = await createDedup({ db }).findDuplicate({ jobId: 'j', candidateId: 'c', resumeHash: 'h', phone: '9876543210', email: 'x@example.com' });
  assert.equal(out, null);
  for (const c of db.calls.filter((x) => !x.raw)) assert.deepEqual(c.where.candidateId, { not: 'c' });
});

test('missing job or candidate id looks nothing up', async () => {
  const db = fakeDb({ byHash: { id: 'x', candidateId: 'y' } });
  assert.equal(await createDedup({ db }).findDuplicate({ jobId: null, candidateId: 'c', resumeHash: 'h' }), null);
  assert.equal(db.calls.length, 0);
});
