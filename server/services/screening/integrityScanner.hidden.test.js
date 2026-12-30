// scanHiddenText compares a run with the fill actually under it, catches pale text that is small, and never flags
// on a colour it does not know.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { scanHiddenText } = require('./integrityScanner');

const types = (runs, opts) => scanHiddenText(runs, opts).map((f) => f.type);
const run = (over) => ({ text: 'some resume text', fontSize: 10, color: '#000000', ...over });

test('white on the page is hidden; white on a dark backdrop is a heading', () => {
    assert.deepEqual(types([run({ color: '#ffffff' })]), ['hidden_text_color']);
    assert.deepEqual(types([run({ color: '#ffffff', backdrop: '#0b3c5d' })]), []);
});

test('white on a white backdrop is hidden, and dark on dark is hidden', () => {
    assert.deepEqual(types([run({ color: '#ffffff', backdrop: '#ffffff' })]), ['hidden_text_color']);
    assert.deepEqual(types([run({ color: '#0b3c5d', backdrop: '#0b3c5d' })]), ['hidden_text_color']);
    assert.deepEqual(types([run({ color: '#0d3d5f', backdrop: '#0b3c5d' })]), ['hidden_text_color']);
});

test('the backdrop replaces the page, not the other way round: dark page, dark shape, dark text', () => {
    assert.deepEqual(types([run({ color: '#101010', backdrop: '#ffffff' })]), []);
    assert.deepEqual(types([run({ color: '#ffffff' })], { backgroundColor: '#101010' }), []);
});

test('an unknown colour or an unknown backdrop never flags on colour alone', () => {
    assert.deepEqual(types([run({ color: null })]), []);
    assert.deepEqual(types([run({ color: undefined })]), []);
    assert.deepEqual(types([run({ color: '#ffffff', backdropUnknown: true })]), []);
    assert.deepEqual(types([run({ color: 'url(#pattern)' })]), []);
});

test('text a later shape covers is hidden whatever its colour, and costs one finding', () => {
    const found = scanHiddenText([run({ color: '#111111', covered: true })]);
    assert.deepEqual(found.map((f) => f.type), ['hidden_text_covered']);
    assert.equal(found[0].severity, 'high');
    assert.equal(found[0].quarantined_text, 'some resume text');
});

test('tiny text is still caught by size alone, and is one finding even when it is also white', () => {
    assert.deepEqual(types([run({ fontSize: 1.5 })]), ['hidden_text_tiny']);
    assert.deepEqual(types([run({ fontSize: 1.5, color: '#ffffff' })]), ['hidden_text_tiny']);
});

test('pale text at a small size is hidden even just outside the colour-distance threshold', () => {
    // #e6e6e6 on white is 43 apart (the plain threshold is 40) and has a contrast ratio of 1.25: nobody reads it.
    assert.deepEqual(types([run({ color: '#e6e6e6', fontSize: 4.2 })]), ['hidden_text_color']);
    assert.deepEqual(types([run({ color: '#e6e6e6', fontSize: 6 })]), ['hidden_text_color']);
});

test('the same pale colour at an ordinary size, and ordinary grey at a small size, are design choices', () => {
    assert.deepEqual(types([run({ color: '#e6e6e6', fontSize: 9 })]), [], 'a pale grey watermark or footer at body size is left alone');
    assert.deepEqual(types([run({ color: '#999999', fontSize: 5 })]), [], 'readable grey at a small size');
    assert.deepEqual(types([run({ color: '#777777', fontSize: 4.5 })]), []);
    assert.deepEqual(types([run({ color: '#cccccc', fontSize: 5 })]), [], 'contrast 1.6 is faint but not invisible');
});

test('pale small text on a dark backdrop is judged against the backdrop', () => {
    assert.deepEqual(types([run({ color: '#e6e6e6', fontSize: 5, backdrop: '#0b3c5d' })]), []);
});

test('no runs, malformed runs and whitespace runs are fine', () => {
    assert.deepEqual(scanHiddenText([]), []);
    assert.deepEqual(scanHiddenText(null), []);
    assert.deepEqual(scanHiddenText([null, undefined, {}, { text: '   ', color: '#ffffff' }, { text: 4 }]), []);
});
