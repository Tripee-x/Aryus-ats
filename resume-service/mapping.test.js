const test = require('node:test');
const assert = require('node:assert/strict');
const { syncCandidateMapping, normalizeEmail, normalizePhone } = require('./mapping');

test('contact normalization rejects blank and short phone matches', () => {
    assert.equal(normalizeEmail(' Person@Example.com '), 'person@example.com');
    assert.equal(normalizePhone('+91 98765 43210'), '9876543210');
    for (const value of [null, '', '---', '12345']) assert.equal(normalizePhone(value), '');
});

test('missing contacts never query the tracker', async () => {
    assert.equal(await syncCandidateMapping({}, { id: 'candidate' }), 0);
});

test('unmatched candidates do not create mappings', async () => {
    assert.equal(await syncCandidateMapping({ $queryRaw: async () => [] }, { email: 'a@example.com' }), 0);
});

test('ambiguous tracker rows prefer both contacts and upsert each key only once', async () => {
    const writes = [];
    const tx = {
        $queryRaw: async () => [
            { id: 'phone-only', email: 'other@example.com', phone: '9876543210' },
            { id: 'email-only', email: 'person@example.com', phone: '1234567890' },
            { id: 'both', email: 'person@example.com', phone: '9876543210' },
        ],
        $executeRaw: async (sql, ...values) => { writes.push(values); },
    };
    assert.equal(await syncCandidateMapping(tx, { id: 'parsed', email: ' Person@Example.com ', phoneNumber: '+91 9876543210' }), 1);
    assert.deepEqual(writes[0].slice(0, 4), ['person@example.com', '9876543210', 'parsed', 'both']);
    assert.equal(writes[0][5], 'EXACT_BOTH');
});

test('phone matches use tracker email when the resume has none', async () => {
    let write;
    const tx = {
        $queryRaw: async () => [{ id: 'tracker', email: 'person@example.com', phone: '9876543210' }],
        $executeRaw: async (sql, ...values) => { write = values; },
    };
    await syncCandidateMapping(tx, { id: 'parsed', phoneNumber: '9876543210' });
    assert.equal(write[0], 'person@example.com');
    assert.equal(write[5], 'PHONE_MATCH');
});
