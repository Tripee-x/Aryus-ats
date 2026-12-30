const test = require('node:test');
const assert = require('node:assert/strict');
const { shouldWaitForScreening, shouldScoreWhenAnswersArrive } = require('../utils/screeningAnswers');
const job = { screeningQuestions: JSON.stringify([{ question: 'Notice period?' }]) };

test('deferred and not-required applications are scored without answers', () => {
    assert.equal(shouldWaitForScreening({ submissionSource: 'staff_submission', screeningMode: 'deferred', questionnaireAnswers: '[]' }, job), false);
    assert.equal(shouldWaitForScreening({ submissionSource: 'staff_submission', screeningMode: 'not_required', questionnaireAnswers: '[]' }, job), false);
});
test('manual, ai_call and legacy staff submissions still wait for answers', () => {
    for (const screeningMode of ['manual', 'ai_call', null]) {
        assert.equal(shouldWaitForScreening({ submissionSource: 'staff_submission', screeningMode, questionnaireAnswers: '[]' }, job), true);
    }
});
test('candidate self-applications are unaffected', () => {
    assert.equal(shouldWaitForScreening({ submissionSource: 'candidate_self', screeningMode: null, questionnaireAnswers: '[]' }, job), false);
});

// Late answers never change a resume-based score.
test('answers arriving never re-score an application with a resume file that already has a score', () => {
    assert.equal(shouldScoreWhenAnswersArrive({ resumeFileName: 'resume.pdf', resumeUrl: '/api/files/resumes/a.pdf' }, { hasScore: true }), false);
    assert.equal(shouldScoreWhenAnswersArrive({ resumeFileName: null, resumeUrl: '/api/files/resumes/a.pdf' }, { hasScore: true }), false);
    assert.equal(shouldScoreWhenAnswersArrive({ resumeFileName: 'resume.pdf', resumeUrl: null }, { hasScore: true }), false);
});
test('answers arriving score an entered-profile application, and give a waiting resume its first score', () => {
    assert.equal(shouldScoreWhenAnswersArrive({ resumeFileName: null, resumeUrl: null }, { hasScore: true }), true);
    assert.equal(shouldScoreWhenAnswersArrive({ resumeFileName: null, resumeUrl: null }, { hasScore: false }), true);
    assert.equal(shouldScoreWhenAnswersArrive({ resumeFileName: 'resume.pdf', resumeUrl: null }, { hasScore: false }), true);
});
