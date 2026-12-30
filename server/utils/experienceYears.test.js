const test = require('node:test');
const assert = require('node:assert/strict');
const { experienceYears } = require('./experienceYears');

// The JD autofill sends minExperience: 0 as a number. Stored as null, it would make the
// rubric compiler grade a fresher role on the mid-level bar.
test('a zero-year minimum is kept as 0, whether sent as a number or a string', () => {
    assert.equal(experienceYears(0), 0);
    assert.equal(experienceYears('0'), 0);
});

test('a typed number of years is parsed to an integer', () => {
    assert.equal(experienceYears(3), 3);
    assert.equal(experienceYears('7'), 7);
});

test('an empty or missing field stays unknown (null), not zero', () => {
    assert.equal(experienceYears(''), null);
    assert.equal(experienceYears(null), null);
    assert.equal(experienceYears(undefined), null);
    assert.equal(experienceYears('abc'), null);
});
