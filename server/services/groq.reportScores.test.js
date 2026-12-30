'use strict';
// An answer nobody assessed has no score, and stays out of the averages of the report.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    require.cache[filename] = Object.assign(new Module(filename), { filename, loaded: true, exports });
};
let answers; let prompts;
stub('../utils/prismaClient', { aIConfig: { findUnique: async () => { throw new Error('no database in this test'); } } });
stub('openai', class {
    chat = { completions: { create: async ({ messages }) => {
        const prompt = messages.at(-1).content;
        prompts.push(prompt);
        const reply = prompt.startsWith('Finalize') ? answers.summary : answers[/Question: "(.*?)"/.exec(prompt)[1]];
        return { choices: [{ message: { content: JSON.stringify(reply) } }], usage: {} };
    } } };
});
process.env.GROQ_API_KEY ||= 'test-key';
const { generateReport } = require('./groq');

const report = (rounds, replies = {}, options = { includeChatScore: false }) => {
    prompts = [];
    answers = { summary: { chat_score: null, summary: 'Done.', strengths: [], areas_for_improvement: [] }, ...replies };
    return generateReport('QA', [], rounds, options);
};
const answered = (question) => ({ question, transcript: 'I test every release by hand.' });
const lost = (question) => ({ question, transcript: '', transcriptionFailed: true });

test('an answer that could not be transcribed is left out of the averages', async () => {
    const result = await report([answered('A'), lost('B'), answered('C')], { A: { score: 90, feedback: 'Good' }, C: { score: 80, feedback: 'Good' } });
    assert.deepEqual(result.video_round_ratings.map((r) => r.score), [90, null, 80]);
    assert.equal(result.video_average_score, 85);
    assert.equal(result.score, 85);
    assert.match(result.video_round_ratings[1].feedback, /not assessed/);
    assert.match(prompts.at(-1), /Round 2 Q: B\n {3}Score: not assessed\n/);
    assert.match(prompts.at(-1), /Round 1 Q: A\n {3}Score: 90\n/);
});

test('an answer the model gave no score for is not assessed, and a real 0 still counts', async () => {
    const result = await report([answered('A'), answered('B'), answered('C')], { A: { score: 0, feedback: 'Off topic' }, B: { feedback: 'Hm' }, C: 'not an object' });
    assert.deepEqual(result.video_round_ratings.map((r) => r.score), [0, null, null]);
    assert.equal(result.video_average_score, 0);
});

test('a report in which nothing was assessed has no overall score', async () => {
    const result = await report([lost('A')]);
    assert.deepEqual([result.score, result.video_average_score, result.generation_failed], [null, null, undefined]);
    assert.equal(result.summary, 'Done.');
    assert.equal((await report([lost('A')], {}, { includeChatScore: false, mcqScore: 60 })).score, 60);
});
