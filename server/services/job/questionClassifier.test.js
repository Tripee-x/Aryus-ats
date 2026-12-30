/**
 * Questions as job descriptions and recruiters phrase them. The technical cases matter
 * most: a classifier that falls back to 'personal' would get all of them wrong.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { classifyQuestion, classifyQuestions } = require('./questionClassifier');

const categoryOf = (q, opts) => classifyQuestion(q, opts).category;

test('plainly technical questions are technical', () => {
  const questions = [
    'Explain how you would design a RAG pipeline over a 10M document corpus.',
    'How would you optimise a slow PostgreSQL query?',
    'What is the difference between a mutex and a semaphore?',
    'Walk me through the architecture of the last service you shipped.',
    'Write a function that reverses a linked list.',
    'How do you debug a memory leak in a Node.js process?',
    'What is the time complexity of your approach?',
    'How would you scale this API to 10k requests per second?',
  ];
  for (const q of questions) assert.equal(categoryOf(q), 'technical', q);
});

test('plainly personal questions are personal', () => {
  const questions = [
    'What is your notice period?',
    'What is your current CTC (in LPA)?',
    'Where do you see yourself in 5 years?',
    'What are your strengths and weaknesses?',
    'Why do you want to leave your current company?',
    'Are you willing to relocate to Bengaluru?',
    'When can you join?',
    'Tell me about yourself.',
  ];
  for (const q of questions) assert.equal(categoryOf(q), 'personal', q);
});

test('a question that names a technology but asks about the PERSON is personal', () => {
  // The trap case: the naive "contains Python therefore technical" rule gets it wrong.
  assert.equal(categoryOf('How many years of Python experience do you have?'), 'personal');
  assert.equal(categoryOf('What is your experience with Kubernetes, in years?'), 'personal');
});

test("a question that matches nothing is 'unclassified', never defaulted into a bucket", () => {
  // The classifier must be able to say it does not know.
  assert.equal(categoryOf('Describe your ideal working environment on a Tuesday.'), 'unclassified');
  assert.equal(categoryOf('Thoughts?'), 'unclassified');
  assert.equal(categoryOf(''), 'unclassified');
  assert.equal(categoryOf(null), 'unclassified');
});

test("a job's own skills classify questions about niche in-house technology", () => {
  const q = 'How have you used Finlytica Ledger Core in production?';
  assert.equal(categoryOf(q), 'unclassified');
  assert.equal(categoryOf(q, { jobSkills: ['Finlytica Ledger Core'] }), 'technical');
});

test('terms ending in punctuation still match — c++, node.js, ci/cd', () => {
  assert.equal(categoryOf('Do you write unit tests for your C++ code?'), 'technical');
  assert.equal(categoryOf('Describe your Node.js service layout.'), 'technical');
  assert.equal(categoryOf('How is your CI/CD set up?'), 'technical');
});

test('a substring of a longer word does not count as a match', () => {
  // 'go' inside 'goals', 'ml' inside 'html-ish' words: a naive includes() would
  // call a career question technical.
  assert.equal(categoryOf('What are your long term career goals?'), 'personal');
});

test('confidence rises with the weight of evidence', () => {
  const weak = classifyQuestion('Tell me about your database work.');
  const strong = classifyQuestion('How would you design a sharded PostgreSQL schema and index it for low latency queries?');
  assert.ok(strong.confidence > weak.confidence, `${strong.confidence} !> ${weak.confidence}`);
});

test('batch form preserves order, drops blanks and accepts both shapes', () => {
  const out = classifyQuestions([
    'What is your notice period?',
    '   ',
    { question: 'How would you debug a deadlock?' },
    null,
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0].category, 'personal');
  assert.equal(out[1].category, 'technical');
  assert.equal(out[1].question, 'How would you debug a deadlock?');
});

test('the batch never invents a category for an entry it cannot read', () => {
  const [only] = classifyQuestions(['Anything else we should know?']);
  assert.equal(only.category, 'unclassified');
});
