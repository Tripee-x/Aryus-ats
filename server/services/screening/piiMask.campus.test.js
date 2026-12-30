// A campus town left beside the mask ("B.Tech, Computer Science and Engineering - [institution], Surathkal")
// names the institution as surely as its name does (Surathkal is an NIT campus), while the scorer and lens
// prompts tell the model institutions are masked on purpose. So the town goes with the name.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { maskResume } = require('./piiMask');

test('the campus town after a parsed institution is masked with it', () => {
    const { masked } = maskResume('B.Tech in Computer Science, Riverside University, Sonipat (2021-2025)\nProjects', {
        institutions: ['Riverside University'],
    });
    assert.equal(masked.includes('Sonipat'), false, masked);
    assert.equal(masked.includes('Riverside'), false);
    assert.match(masked, /\[institution\] \(2021-2025\)/);
});

test('the campus town is masked when only the keyword backstop found the institution', () => {
    const { masked } = maskResume('Riverside University, Sonipat\nB.Tech Computer Science');
    assert.equal(masked.includes('Sonipat'), false, masked);
    assert.equal(masked.split('\n')[0], '[institution]');
    assert.match(masked, /B\.Tech Computer Science/);
});

test('a campus town after a masked institution goes, the degree stays', () => {
    const { masked } = maskResume(
        'B.Tech, Computer Science and Engineering - National Institute of Technology, Surathkal',
        { institutions: ['National Institute of Technology'] },
    );
    assert.equal(masked, 'B.Tech, Computer Science and Engineering - [institution]');
});

test('a city and a state after the institution both go', () => {
    const { masked } = maskResume('Lakeview Institute of Technology, Greater Noida, Uttar Pradesh | 2019', {
        institutions: ['Lakeview Institute of Technology'],
    });
    assert.equal(masked.includes('Noida'), false, masked);
    assert.equal(masked.includes('Pradesh'), false, masked);
    assert.match(masked, /2019/);
});

test('a parenthesised campus after the institution goes', () => {
    const { masked } = maskResume('Northfield University (Sonipat Campus), B.Tech', { institutions: ['Northfield University'] });
    assert.equal(masked.includes('Sonipat'), false, masked);
    assert.match(masked, /B\.Tech/);
});

test('a degree or field after the institution is NOT mistaken for a town', () => {
    for (const tail of ['Computer Science', 'Bachelor of Technology', 'Electronics and Communication', 'Mechanical Engineering', 'Honours', 'B.Tech', 'CSE', 'Data Science']) {
        const { masked } = maskResume(`Northfield University, ${tail}`, { institutions: ['Northfield University'] });
        assert.equal(masked, `[institution], ${tail}`, tail);
    }
});

test('the town never reaches onto the next line', () => {
    const { masked } = maskResume('Northfield University,\nSonipat\nExperience', { institutions: ['Northfield University'] });
    assert.match(masked, /Sonipat/);
});

test('a comma followed by lowercase prose or a year is left alone', () => {
    assert.equal(maskResume('Northfield University, 2021', { institutions: ['Northfield University'] }).masked, '[institution], 2021');
    assert.equal(maskResume('Northfield University, with distinction', { institutions: ['Northfield University'] }).masked, '[institution], with distinction');
});
