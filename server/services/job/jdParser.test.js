const test = require('node:test');
const assert = require('node:assert/strict');
const { normalise, normaliseJobType, JOB_TYPES } = require('./jdParser');

// ── "Not stated" is not zero ──────────────────────────────────────────────────

test('a description that states no headcount or pay returns null, not 0', () => {
  // The prompt tells the model to answer null when a figure is absent, but
  // Number(null) is 0 and 0 is finite, so an unstated number must be caught before
  // coercion. Otherwise a recruiter reads "zero openings, no salary" where the
  // description did not say.
  const out = normalise({
    jobTitle: 'Senior Product Manager',
    minExperience: 7,
    numberOfOpenings: null,
    salaryMin: null,
    salaryMax: '',
  }, 'jd text');

  assert.equal(out.numberOfOpenings, null);
  assert.equal(out.salaryMin, null);
  assert.equal(out.salaryMax, null);
  assert.equal(out.minExperience, 7, 'a stated figure is untouched');
});

test('a genuine zero survives', () => {
  // Absence is told apart from the value; a stated value is kept.
  const out = normalise({ numberOfOpenings: 0, salaryMin: 0 }, 'jd text');
  assert.equal(out.numberOfOpenings, 0);
  assert.equal(out.salaryMin, 0);
});

test('unreadable numbers are still null', () => {
  const out = normalise({ numberOfOpenings: 'a few', salaryMin: {} }, 'jd text');
  assert.equal(out.numberOfOpenings, null);
  assert.equal(out.salaryMin, null);
});

test('named business capabilities reach the skill list', () => {
  // The shape rules in skillFilter would drop these on their ending alone.
  const out = normalise({
    requiredSkills: ['O2C', 'Workflow Management', 'Business Process Mapping', 'Data Visualization'],
  }, 'jd text');
  for (const kept of ['Workflow Management', 'Business Process Mapping', 'Data Visualization']) {
    assert.ok(out.requiredSkills.includes(kept), `${kept} must survive`);
  }
});

// ── jobType speaks the app's vocabulary ────────────────────────────────────────
// The prompt shows "full-time"; the job form's select holds full_time / part_time /
// contract / internship (and freelance), so a hyphenated answer matches no option.

test('the model\'s hyphenated or spaced job types become the app\'s underscore values', () => {
  for (const [said, expected] of [
    ['full-time', 'full_time'], ['Full-Time', 'full_time'], ['full time', 'full_time'], ['FULL_TIME', 'full_time'],
    ['fulltime', 'full_time'], ['  Full  Time ', 'full_time'], ['Permanent', 'full_time'],
    ['part-time', 'part_time'], ['Part time', 'part_time'], ['part_time', 'part_time'],
    ['contract', 'contract'], ['Contractor', 'contract'], ['Contractual', 'contract'], ['fixed-term', 'contract'],
    ['internship', 'internship'], ['Intern', 'internship'],
    ['freelance', 'freelance'],
  ]) {
    assert.equal(normalise({ jobType: said }, 'jd text').jobType, expected, `"${said}"`);
  }
});

test('every normalised job type is one the job form can show', () => {
  const formOptions = ['full_time', 'part_time', 'contract', 'internship', 'freelance'];
  assert.deepEqual([...JOB_TYPES].sort(), [...formOptions].sort());
  for (const said of ['full-time', 'part-time', 'contract', 'internship', 'freelance']) {
    assert.ok(formOptions.includes(normaliseJobType(said)), said);
  }
});

test('an unstated or unrecognisable job type is null, never guessed', () => {
  for (const said of [null, undefined, '', '   ', 'seasonal gig', 'remote', 42, {}, ['full-time']]) {
    assert.equal(normalise({ jobType: said }, 'jd text').jobType, null, JSON.stringify(said));
  }
});
