/**
 * Filling the application form from a saved resume reads files this service stored.
 * An address in the request, or a stored one on another host, is never requested.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
};
const db = {};
const stored = [];
stub('../utils/prismaClient', db);
stub('../services/screeningBridge', {
    getServices: () => ({ db: {}, storage: { get: async (key) => { stored.push(key); return null; } } }),
    parseApplicantResume: async () => null,
});
stub('../services/ragService', { getOrCreateVectorStore: async () => null });

const { parseSavedResumeForCandidate } = require('./applicationController');

let requested;
let profile;
const realFetch = globalThis.fetch;
test.beforeEach(() => {
    requested = [];
    stored.length = 0;
    globalThis.fetch = async (url) => { requested.push(String(url)); return { ok: false }; };
    profile = { id: 'cand-1', name: 'Sample', resumeText: null, resumeUrl: null };
    for (const table of ['candidateExperience', 'candidateEducation', 'candidateProject']) db[table] = { findMany: async () => [] };
    db.candidate = { findUnique: async () => profile };
});
test.after(() => { globalThis.fetch = realFetch; });

const parse = async (body) => {
    const out = { status: 200 };
    const res = { status(code) { out.status = code; return this; }, json(payload) { out.body = payload; return this; } };
    await parseSavedResumeForCandidate({ user: { userId: 'cand-1', role: 'candidate' }, body }, res);
    return out;
};

test('an address in the request is not fetched', async () => {
    for (const resumeUrl of ['http://127.0.0.1:9/', 'https://files.example.com/resume.pdf', 'https://res.cloudinary.com/demo/raw/upload/a.pdf']) {
        assert.equal((await parse({ resumeUrl })).status, 200);
        assert.equal((await parse({ sourceType: 'profile', resumeUrl })).status, 200);
    }
    assert.deepEqual(requested, []);
});

test('a stored resume is read from our storage or our upload host only', async () => {
    for (const url of ['http://res.cloudinary.com/a.pdf', 'https://files.example.com/a.pdf', 'https://res.cloudinary.com.example.com/a.pdf', 'not an address']) {
        profile.resumeUrl = url;
        assert.equal((await parse({ sourceType: 'profile' })).status, 200);
    }
    assert.deepEqual(requested, []);
    profile.resumeUrl = '/api/files/resumes/a.pdf';
    await parse({ sourceType: 'profile' });
    assert.deepEqual(stored, ['resumes/a.pdf']);
    profile.resumeUrl = 'https://res.cloudinary.com/demo/raw/upload/a.pdf';
    await parse({ sourceType: 'profile' });
    assert.deepEqual(requested, [profile.resumeUrl]);
});
