const test = require('node:test');
const assert = require('node:assert/strict');

const { PIPELINE_BUCKET_KEYS, isPipelineBucketKey, bucketFor } = require('./pipelineBucket');

const app = (over = {}) => ({
    status: 'applied',
    pipelineStage: 'shortlist',
    scores: [],
    reviewAssignments: [],
    ...over,
});

test('isPipelineBucketKey recognises the eight legacy names and rejects everything else', () => {
    for (const key of PIPELINE_BUCKET_KEYS) assert.equal(isPipelineBucketKey(key), true);
    assert.equal(isPipelineBucketKey('on_hold'), false, 'a real alias, but not a bucket — resolved separately');
    assert.equal(isPipelineBucketKey('closed'), false);
    assert.equal(isPipelineBucketKey('applied_x'), false);
    assert.equal(isPipelineBucketKey(undefined), false);
});

test('a fresh, unscored application is applied', () => {
    assert.equal(bucketFor(app()), 'applied');
});

test('any score at all moves an untouched application to ats_reviewed', () => {
    assert.equal(bucketFor(app({ scores: [{ id: 's1' }] })), 'ats_reviewed');
});

test('a pending review assignment at any stage is under_review', () => {
    assert.equal(bucketFor(app({ scores: [{ id: 's1' }], reviewAssignments: [{ stage: 'recruiter_screen', submittedAt: null }] })), 'under_review');
});

test('having moved past shortlist is under_review even with no assignment row', () => {
    assert.equal(bucketFor(app({ pipelineStage: 'tech_team_review' })), 'under_review');
});

test('a pending real_interview assignment is interview_assigned', () => {
    assert.equal(bucketFor(app({ reviewAssignments: [{ stage: 'real_interview', submittedAt: null }] })), 'interview_assigned');
});

test('a submitted real_interview assignment is interview_completed', () => {
    assert.equal(bucketFor(app({ reviewAssignments: [{ stage: 'real_interview', submittedAt: new Date() }] })), 'interview_completed');
});

test('status selected is shortlisted, unless the pipeline stage is closing (then hired)', () => {
    assert.equal(bucketFor(app({ status: 'selected', pipelineStage: 'tech_team_review' })), 'shortlisted');
    assert.equal(bucketFor(app({ status: 'selected', pipelineStage: 'closing' })), 'hired');
});

test('status rejected wins over every other signal', () => {
    assert.equal(bucketFor(app({
        status: 'rejected',
        pipelineStage: 'closing',
        reviewAssignments: [{ stage: 'real_interview', submittedAt: new Date() }],
    })), 'rejected');
});

test('missing reviewAssignments/scores arrays never throw — defensive against a caller that forgot to select them', () => {
    assert.equal(bucketFor({ status: 'applied', pipelineStage: 'shortlist' }), 'applied');
});
