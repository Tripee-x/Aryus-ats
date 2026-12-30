'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { tracesToJd } = require('./jdQuote');

// Synthetic description with bullets, an em dash joining two words, a hyphenated
// compound, curly quotes and a line wrap.
const JD = [
    'Backend Engineer (SDE-2)',
    'What you will do',
    '• Own services in production: on-call rotation, dashboards, alerts.',
    '- Write the data model and the migrations, and keep queries fast as tenants grow.',
    '- Carry the pager—breaks surface on settlement days and someone has to care.',
    'Must have',
    '- 3+ years building backend services that run in production. Not prototypes,',
    '  not internal tools that nobody depended on.',
    '- A “product mindset” for multi-tenant SaaS.',
].join('\n');

test('a verbatim span traces, whatever its case and punctuation', () => {
    assert.equal(tracesToJd('3+ years building backend services that run in production', JD), true);
    assert.equal(tracesToJd('Write the data model and the migrations', JD), true);
});

test('a quote traces across the line wrap the JD happens to have', () => {
    assert.equal(tracesToJd('Not prototypes, not internal tools that nobody depended on', JD), true);
});

test('a quote traces when only its dashes differ from the JD', () => {
    // The JD writes "on-call", the model "on call"; the JD joins two words with an
    // em dash, the model spaces it out. The fold fuses letter-dash-letter, so on
    // the fold alone neither of these is found.
    assert.equal(tracesToJd('on call rotation, dashboards, alerts', JD), true);
    assert.equal(tracesToJd('Carry the pager — breaks surface on settlement days', JD), true);
    assert.equal(tracesToJd('multi tenant SaaS', JD), true);
});

test('a quote traces when only its quote marks or bullets differ from the JD', () => {
    assert.equal(tracesToJd('A "product mindset" for multi-tenant SaaS', JD), true);
    assert.equal(tracesToJd('- Own services in production: on-call rotation', JD), true);
    assert.equal(tracesToJd('• 3+ years building backend services', JD), true);
});

test('an ellipsis-joined quote traces when each part does, in order', () => {
    assert.equal(tracesToJd('Write the data model … keep queries fast as tenants grow', JD), true);
    assert.equal(tracesToJd('Write the data model ... keep queries fast as tenants grow', JD), true);
});

test('an ellipsis-joined quote does not trace when a part is invented or out of order', () => {
    assert.equal(tracesToJd('Write the data model … at a product company', JD), false);
    assert.equal(tracesToJd('keep queries fast as tenants grow … Write the data model', JD), false);
});

test('a paraphrase does not trace', () => {
    assert.equal(tracesToJd('Has spent 3+ years building backend services that run in production', JD), false);
    assert.equal(tracesToJd('owned a production service with on-call responsibility', JD), false);
});

test('an invented knockout does not trace', () => {
    // A condition the JD never states.
    assert.equal(tracesToJd('3+ years backend at a product company (not consulting/services firms)', JD), false);
    assert.equal(tracesToJd('services firms', JD), false);
});

test('an empty quote or an empty JD never traces', () => {
    assert.equal(tracesToJd('', JD), false);
    assert.equal(tracesToJd(' … ', JD), false);
    assert.equal(tracesToJd('backend services', ''), false);
});
