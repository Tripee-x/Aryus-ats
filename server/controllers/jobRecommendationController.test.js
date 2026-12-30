const test = require('node:test');
const assert = require('node:assert/strict');
const { createRecommendationHandler, createSendRecommendationMailHandler } = require('./jobRecommendationController');

const CLIENT_POOL = '{"recommendationPool":"client_pool"}';
async function request({ company = 'Example Client', pipelineConfig = CLIENT_POOL, allowed = ['c1'], user = {}, missing = false, fail = false, candidates = [] } = {}) {
    let poolReads = 0;
    const job = { id: 'job', companyId: 'c1', groupId: 'group', title: 'Backend Engineer', pipelineConfig,
        company: { name: company }, requiredSkills: '["Java"]', preferredSkills: '[]', minExperience: 3 };
    const handler = createRecommendationHandler({
        jobs: { job: { findUnique: async () => missing ? null : job } },
        pool: { $queryRawUnsafe: async () => { poolReads++; if (fail) throw new Error('offline'); return candidates; } },
        allocatedCompanyIds: async () => allowed,
    });
    const response = { code: 200, headers: {}, setHeader(key, value) { this.headers[key] = value; },
        status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await handler({ params: { id: 'job' }, user }, response);
    return { ...response, poolReads };
}

test('only the pipeline marker enables recommendations, whatever the company is called', async () => {
    for (const pipelineConfig of [null, '{}', '{broken', '{"recommendationPool":"other"}']) {
        const result = await request({ company: 'Client pool', pipelineConfig });
        assert.equal(result.code, 404); assert.equal(result.poolReads, 0);
    }
    assert.equal((await request()).body.job.company, 'Example Client');
    assert.equal((await request({ company: null })).body.job.company, 'Client pool');
});
test('a job without the marker never reads the pool', async () => {
    const result = await request({ pipelineConfig: '{}' });
    assert.equal(result.code, 404); assert.equal(result.poolReads, 0);
});
test('unallocated users and mismatched company/group cannot read the pool', async () => {
    for (const options of [{ allowed: [] }, { allowed: ['other'] }, { user: { companyId: 'other' } }, { user: { groupId: 'other' } }]) {
        const result = await request(options);
        assert.equal(result.code, 403); assert.equal(result.poolReads, 0);
    }
});
test('missing job does not read the pool', async () => {
    const result = await request({ missing: true });
    assert.equal(result.code, 404); assert.equal(result.poolReads, 0);
});
test('authorized request ranks parsed resumes and does not expose metadata', async () => {
    const result = await request({ candidates: [{ id: 'c', candidateName: 'Candidate', metadata: JSON.stringify({
        primarySkills: ['Java'], originalJobTitle: 'Backend Engineer', yearsOfExperience: 4, resumeAsset: { type: 'authenticated', secret: true },
        resumeAttachments: { ['a'.repeat(64)]: { type: 'authenticated', extension: 'docx', secret: true } },
    }) }] });
    assert.equal(result.code, 200);
    assert.equal(result.body.total, 1);
    assert.equal(result.body.candidates[0].category, 'ready_to_review');
    assert.equal(result.body.candidates[0].score, undefined);
    assert.equal(result.body.candidates[0].metadata, undefined);
    assert.equal(result.body.candidates[0].resumeCandidateId, 'c');
    assert.equal(result.body.candidates[0].resumeAvailable, true);
    assert.deepEqual(result.body.candidates[0].resumeVersions, [{ hash: 'a'.repeat(64), extension: 'docx' }]);
    assert.equal(JSON.stringify(result.body).includes('secret'), false);
    assert.equal(result.headers['Cache-Control'], 'private, no-store');
});
test('empty pool produces a valid empty response for unrestricted admins', async () => {
    const result = await request({ allowed: null });
    assert.equal(result.code, 200); assert.deepEqual(result.body.candidates, []);
});
test('pool outage returns a retryable response without changing job state', async () => {
    const result = await request({ fail: true });
    assert.equal(result.code, 503); assert.match(result.body.error, /job is saved/);
});

test('send-mail handler validates email format and dispatches invitation', async () => {
    const job = { id: 'job', companyId: 'c1', groupId: 'group', title: 'CATIA Specialist', pipelineConfig: CLIENT_POOL, company: { name: 'Example Client' } };
    const handler = createSendRecommendationMailHandler({
        jobs: { job: { findUnique: async () => job } },
        allocatedCompanyIds: async () => ['c1'],
    });

    const createRes = () => ({
        code: 200,
        status(c) { this.code = c; return this; },
        json(b) { this.body = b; return this; }
    });

    // Invalid email test
    const res1 = createRes();
    await handler({ params: { id: 'job' }, user: {}, body: { recipientEmail: 'not-an-email' } }, res1);
    assert.equal(res1.code, 400);
    assert.match(res1.body.error, /valid recipient email/);

    // Empty email test
    const res2 = createRes();
    await handler({ params: { id: 'job' }, user: {}, body: {} }, res2);
    assert.equal(res2.code, 400);

    // Valid email test (under NODE_ENV=test the message is built but not sent)
    const res3 = createRes();
    await handler({
        params: { id: 'job' },
        user: {},
        body: {
            candidateName: 'John Doe',
            recipientEmail: 'test.candidate@example.com',
            subject: 'AI Interview Invite',
            message: 'We would love to invite you to interview'
        }
    }, res3);
    assert.equal(res3.code, 200);
    assert.equal(res3.body.success, true);
    assert.equal(res3.body.recipientEmail, 'test.candidate@example.com');
    assert.match(res3.body.message, /sent successfully/);
});

