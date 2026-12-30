/**
 * Client pool notes are encrypted at rest.
 *
 * Recruiter notes on talent-pool candidates live in a raw table,
 * resume_service.talent_candidate_notes. Raw SQL never passes through the
 * Prisma encryption extension that encrypts Note.content, so the handler
 * encrypts the content itself and decrypts it on the way out. Rows stored as
 * plain text read back unchanged.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const atRest = new Map();
const fakeResumePrisma = {
    $executeRawUnsafe: async (sql, ...params) => {
        if (/INSERT INTO resume_service\.talent_candidate_notes/.test(sql)) {
            const [id, candidateId, authorId, authorName, authorRole, authorType, content] = params;
            atRest.set(id, { id, candidateId, authorId, authorName, authorRole, authorType, content, createdAt: new Date('2026-09-29T08:00:00Z') });
        }
        return 1;
    },
    $queryRawUnsafe: async (sql, ...params) => {
        if (/WHERE id = \$1/.test(sql)) return [atRest.get(params[0])].filter(Boolean);
        return [{ id: 'legacy', candidateId: params[0], authorName: 'Recruiter A', authorRole: 'recruiter', authorType: 'staff', content: 'Legacy plaintext note.', createdAt: new Date('2026-09-01T08:00:00Z') },
            ...[...atRest.values()].filter((r) => r.candidateId === params[0])];
    },
};

const stub = (relative, exports) => {
    const filename = require.resolve(relative);
    const mod = new Module(filename, null);
    mod.filename = filename;
    mod.loaded = true;
    mod.exports = exports;
    require.cache[filename] = mod;
};
stub('../utils/resumePrismaClient', fakeResumePrisma);

const controller = require('./clientPoolController');

function fakeRes() {
    return {
        statusCode: 200,
        body: undefined,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; },
    };
}

test('a pool note is written as ciphertext and returned as plaintext', async () => {
    atRest.clear();
    const secret = 'Open to relocation; current CTC discussed on call.';
    const user = { userId: 'staff-a', role: 'recruiter', roles: ['recruiter'], name: 'Recruiter A' };

    const posted = fakeRes();
    await controller.addCandidateNote({ params: { id: 'cand-9' }, body: { content: secret }, user }, posted);
    assert.equal(posted.statusCode, 201, JSON.stringify(posted.body));
    const [row] = [...atRest.values()];
    assert.match(row.content, /^enc:/);
    assert.ok(!row.content.includes('relocation'));
    assert.equal(posted.body.content, secret);

    const listed = fakeRes();
    await controller.getCandidateNotes({ params: { id: 'cand-9' }, user }, listed);
    assert.equal(listed.statusCode, 200);
    assert.deepEqual(listed.body.map((n) => n.content), ['Legacy plaintext note.', secret]);
});
