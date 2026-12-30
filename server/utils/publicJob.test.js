const test = require('node:test');
const assert = require('node:assert/strict');
const { isStaffUser, toPublicJob, PUBLIC_JOB_SELECT } = require('./publicJob');

test('candidates and anonymous users are not staff', () => {
    assert.equal(isStaffUser(undefined), false);
    assert.equal(isStaffUser({ userId: 'c1', role: 'candidate' }), false);
    assert.equal(isStaffUser({ userId: 'c1' }), false);
    assert.equal(isStaffUser({ role: 'recruiter' }), true);
    assert.equal(isStaffUser({ roles: ['spoc'] }), true);
});

test('public select never includes assessment or contact fields', () => {
    for (const k of ['mcqQuestions', 'interviewQuestions', 'interviewSettings', 'parsedJD', 'pipelineConfig', 'spoc', 'spocId', 'questionTaskAssigneeId', 'vendorId']) {
        assert.equal(k in PUBLIC_JOB_SELECT, false, `${k} must not be public`);
    }
});

test('screening questions keep only candidate-facing keys', () => {
    const job = { id: 'j', screeningQuestions: JSON.stringify([{ question: 'Notice period?', type: 'text', required: true, idealAnswer: '30 days', weight: 5 }, 'Current CTC?']) };
    const out = JSON.parse(toPublicJob(job).screeningQuestions);
    assert.deepEqual(out, [{ question: 'Notice period?', type: 'text', required: true }, { question: 'Current CTC?' }]);
});
