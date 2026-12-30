const test = require('node:test');
const assert = require('node:assert/strict');

const { isPlaceName, isPlaceToken } = require('./placeNames');

test('cities from the repo lists, states and countries are places', () => {
    for (const place of ['Chandigarh', 'Indore', 'Noida', 'Bengaluru', 'Bangalore', 'Kochi', 'Pune', 'Navi Mumbai', 'Tamil Nadu', 'UK', 'Singapore', 'San Francisco']) {
        assert.equal(isPlaceName(place), true, place);
    }
});

test('a comma, dash or bullet list made only of places is a place', () => {
    assert.equal(isPlaceName('Pune, Maharashtra, India'), true);
    assert.equal(isPlaceName('Remote - Bengaluru'), true);
    assert.equal(isPlaceName('Chandigarh | India'), true);
});

test('a name, a title or a mixed line is not a place', () => {
    for (const text of ['Priya Nair', 'Karthik', 'Meera Joshi', 'Software Engineer', 'Pune Kumar', 'Indore, Priya', '']) {
        assert.equal(isPlaceName(text), false, text);
    }
});

test('a place that is also a common given name is not listed', () => {
    for (const name of ['Salem', 'Paris', 'Anand', 'Jordan', 'Austin', 'Victoria', 'Madison']) {
        assert.equal(isPlaceToken(name), false, name);
    }
});

test('case and full stops are ignored', () => {
    assert.equal(isPlaceName('CHANDIGARH'), true);
    assert.equal(isPlaceName('u.k.'), true);
});
