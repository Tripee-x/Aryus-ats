const test = require('node:test');
const assert = require('node:assert/strict');
const {
    stripAnswers, gradeMcq, selectedFrom, candidateSubmitResponse, alreadySubmitted, maskResultsForReport,
    canRevealMcqAnswers, questionsForReport, stripAnswersJson, maskResultsJson,
} = require('./mcq');
const Q = [{ question: 'Q1', options: ['a', 'b'], correctOption: 1, type: 'mcq' }, { question: 'Q2', options: ['Yes', 'No'], correctOption: 0, type: 'yes_no' }];

test('stripAnswers removes correctOption', () => {
    assert.deepEqual(stripAnswers(Q), [{ question: 'Q1', options: ['a', 'b'], type: 'mcq' }, { question: 'Q2', options: ['Yes', 'No'], type: 'yes_no' }]);
});
test('gradeMcq grades on the server and ignores client claims', () => {
    const r = gradeMcq(Q, [1, 1]);
    assert.deepEqual(r.map((x) => x.isCorrect), [true, false]);
    assert.equal(gradeMcq(Q, [null, 0])[0].isCorrect, false);
});
test('selectedFrom accepts the new and the legacy payload', () => {
    assert.deepEqual(selectedFrom({ selectedOptions: [0, 1] }), [0, 1]);
    assert.deepEqual(selectedFrom({ results: [{ selectedOption: 1, isCorrect: true }, {}] }), [1, null]);
});
test('candidateSubmitResponse never includes correctOption or isCorrect', () => {
    const results = gradeMcq(Q, [1, 1]);
    const response = candidateSubmitResponse(results);
    assert.deepEqual(response, { answered: 2, total: 2 });
    assert.equal(JSON.stringify(response).includes('correctOption'), false);
    assert.equal(JSON.stringify(response).includes('isCorrect'), false);
});
test('candidateSubmitResponse counts only answered (non-null) selections', () => {
    const results = gradeMcq(Q, [null, 0]);
    assert.deepEqual(candidateSubmitResponse(results), { answered: 1, total: 2 });
});
test('alreadySubmitted is false until a graded, non-empty result is stored', () => {
    assert.equal(alreadySubmitted(undefined), false);
    assert.equal(alreadySubmitted('[]'), false);
    assert.equal(alreadySubmitted('not json'), false);
    assert.equal(alreadySubmitted(JSON.stringify(gradeMcq(Q, [1, 0]))), true);
});
test('maskResultsForReport keeps isCorrect/selectedOption but drops correctOption', () => {
    const results = gradeMcq(Q, [1, 1]);
    const masked = maskResultsForReport(results);
    assert.deepEqual(masked, [
        { question: 'Q1', selectedOption: 1, isCorrect: true },
        { question: 'Q2', selectedOption: 1, isCorrect: false },
    ]);
    assert.equal(JSON.stringify(masked).includes('correctOption'), false);
});
test('stripAnswers keeps explanation only when asked, still drops correctOption', () => {
    const withExplanation = [{ question: 'Q1', options: ['a', 'b'], correctOption: 1, explanation: 'Because...' }];
    assert.deepEqual(stripAnswers(withExplanation), [{ question: 'Q1', options: ['a', 'b'] }]);
    assert.deepEqual(stripAnswers(withExplanation, { keepExplanation: true }), [
        { question: 'Q1', options: ['a', 'b'], explanation: 'Because...' },
    ]);
});
test('canRevealMcqAnswers: staff always, mock only once submitted, assigned never for non-staff', () => {
    assert.equal(canRevealMcqAnswers({ isStaff: true, isMock: false, submitted: false }), true);
    assert.equal(canRevealMcqAnswers({ isStaff: true, isMock: true, submitted: true }), true);
    assert.equal(canRevealMcqAnswers({ isStaff: false, isMock: true, submitted: true }), true);
    assert.equal(canRevealMcqAnswers({ isStaff: false, isMock: true, submitted: false }), false);
    assert.equal(canRevealMcqAnswers({ isStaff: false, isMock: false, submitted: true }), false);
    assert.equal(canRevealMcqAnswers({ isStaff: false, isMock: false, submitted: false }), false);
});
test('questionsForReport drops explanation along with correctOption when reveal is not allowed', () => {
    const withExplanation = [
        { question: 'Q1', options: ['a', 'b'], correctOption: 1, explanation: 'so option B is correct' },
    ];
    assert.deepEqual(questionsForReport(withExplanation, false), [{ question: 'Q1', options: ['a', 'b'] }]);
});
test('questionsForReport returns the full bank, explanation included, once reveal is allowed', () => {
    const withExplanation = [
        { question: 'Q1', options: ['a', 'b'], correctOption: 1, explanation: 'so option B is correct' },
    ];
    assert.deepEqual(questionsForReport(withExplanation, true), withExplanation);
});
// The stored MCQ columns are JSON strings; the string forms mask the same way and hand
// back a string, so a caller that JSON.parses the field keeps working.
test('stripAnswersJson masks a stored bank and keeps it a JSON string', () => {
    const raw = JSON.stringify([{ question: 'Q1', options: ['a', 'b'], correctOption: 1, explanation: 'B is right', type: 'mcq' }]);
    assert.equal(stripAnswersJson(raw), JSON.stringify([{ question: 'Q1', options: ['a', 'b'], type: 'mcq' }]));
    assert.equal(stripAnswersJson(null), '[]');
    assert.equal(stripAnswersJson('not json'), '[]');
});
test('maskResultsJson drops correctOption from stored graded results and keeps it a JSON string', () => {
    const raw = JSON.stringify(gradeMcq(Q, [1, 1]));
    assert.deepEqual(JSON.parse(maskResultsJson(raw)), [
        { question: 'Q1', selectedOption: 1, isCorrect: true },
        { question: 'Q2', selectedOption: 1, isCorrect: false },
    ]);
    assert.equal(maskResultsJson(undefined), '[]');
});
