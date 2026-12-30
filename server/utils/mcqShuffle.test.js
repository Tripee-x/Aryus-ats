'use strict';
// Models put the right answer first more often than not, so the options are reordered
// once, when the questions are made. Saved questions are never touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const { shuffleOptions, gradeMcq } = require('./mcq');

const options = ['right', 'b', 'c', 'd'];
const question = (over = {}) => ({ question: 'Q?', options, correctOption: 0, type: 'mcq', ...over });

test('the options move and the stored index follows the right one', () => {
    const seen = new Set();
    for (let i = 0; i < 400; i += 1) {
        const [q] = shuffleOptions([question()]);
        assert.equal(q.options[q.correctOption], 'right');
        assert.deepEqual([...q.options].sort(), [...options].sort());
        assert.equal(gradeMcq([q], [q.options.indexOf('right')])[0].isCorrect, true);
        seen.add(q.correctOption);
    }
    assert.equal(seen.size, 4, 'every position comes up');
    assert.deepEqual(options, ['right', 'b', 'c', 'd'], 'the input is not changed');
});

test('questions whose wording depends on the order stay as they are', () => {
    const fixed = [
        question({ options: ['Yes', 'No'], type: 'yes_no' }),
        question({ options: ['Yes', 'No'] }),
        question({ options: ['True', 'False'] }),
        question({ options: ['a', 'b', 'c', 'All of the above'] }),
        question({ options: ['a', 'b', 'Both A and B', 'None of these'] }),
        question({ options: ['A) a', 'B) b', 'C) c', 'D) d'] }),
        question({ explanation: 'Option A is right because it locks the state.' }),
        question({ explanation: 'The first option keeps order.' }),
        question({ question: 'Which of these, (B) or (C), is faster?' }),
        question({ correctOption: 9 }),
        question({ correctOption: 'A' }),
        question({ options: null }),
    ];
    for (let i = 0; i < 30; i += 1) assert.deepEqual(shuffleOptions(fixed), fixed);
    assert.deepEqual(shuffleOptions([]), []);
    assert.equal(shuffleOptions(undefined), undefined, 'an answer that is no list is left for the caller to judge');
});

test('an explanation that names no position does not stop the shuffle', () => {
    const positions = new Set();
    for (let i = 0; i < 200; i += 1) positions.add(shuffleOptions([question({ explanation: 'A lock on the state file prevents this.' })])[0].correctOption);
    assert.equal(positions.size, 4);
});
