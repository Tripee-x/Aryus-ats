const test = require('node:test');
const assert = require('node:assert/strict');
const { optionalFragments, requiredFragments } = require('./optionalSignals');

const phrases = (fragments) => fragments.map((f) => f.phrase);

// Every heading is in capitals, and the "NICE TO HAVE" section is followed by two
// headings the reader has no entry for. The optional section still has to close
// there, or the team-and-reporting paragraph ("You would be the sole owner of
// reconciliation") is read as optional and the P0 signals quoted from it are demoted.
test('an all-capitals heading closes the section above it, known or not', () => {
  const jd = [
    'NICE TO HAVE',
    '- Event streaming experience with Kafka in a transactional context.',
    '',
    'WHAT WE ARE NOT LOOKING FOR',
    '- Pure frontend or mobile backgrounds, however senior.',
    '',
    'TEAM AND REPORTING',
    'You would be the sole owner of reconciliation, working with the finance operations lead.',
  ].join('\n');

  assert.deepEqual(phrases(optionalFragments(jd)), [
    'Event streaming experience with Kafka in a transactional context.',
  ]);
});

// "Not a fit" is a title-case heading of its own.
test('a "Not a fit" heading closes the optional section above it', () => {
  const jd = 'Good to have\n- Experience with multi-tenant SaaS.\n\nNot a fit\n- Frontend-only or mobile-only engineers.';
  assert.deepEqual(phrases(optionalFragments(jd)), ['Experience with multi-tenant SaaS.']);
});

// This description ends its Requirements with "What You'll Get".
test('a "What You\'ll Get" heading closes the requirements section above it', () => {
  const jd = "Requirements\n- 7+ years of experience in Product Management.\n\nWhat You'll Get\n- High ownership and visibility in a fast-scaling SaaS organization";
  assert.deepEqual(phrases(requiredFragments(jd)), ['7+ years of experience in Product Management.']);
});

// A labelled line of a closing heading ("Not a fit: ...", "Compensation: ...") is
// not a requirement of the section it sits in.
test('a "Not a fit:" line inside Requirements is not itself a requirement', () => {
  const jd = 'Requirements\n- Advanced SQL (window functions, CTEs) is mandatory.\n\nNot a fit: pure data engineering or pure ML research profiles.';
  assert.deepEqual(phrases(requiredFragments(jd)), ['Advanced SQL (window functions, CTEs) is mandatory.']);
});

// Two optional items INSIDE Requirements, each ending "is a plus". A marker that
// counts only at the start of a clause would read them as requirements.
test('"X is a plus" is optional, never a requirement, even under a Requirements heading', () => {
  const jd = [
    'Requirements',
    '- Advanced SQL (window functions, CTEs) is mandatory.',
    '- Python or R for analysis is a plus.',
    '- Lending, payments or fintech domain exposure is a plus.',
  ].join('\n');

  assert.deepEqual(phrases(requiredFragments(jd)), ['Advanced SQL (window functions, CTEs) is mandatory.']);
  assert.deepEqual(phrases(optionalFragments(jd)), [
    'Python or R for analysis',
    'Lending, payments or fintech domain exposure',
  ]);
});

test('a trailing "not optional" is not an optional marker', () => {
  const jd = 'Advanced SQL is mandatory, not optional.';
  assert.deepEqual(optionalFragments(jd), []);
});

// Pasted descriptions often lose their bullet characters. A short line under a
// heading is a requirement, not a new heading, unless it is written as one.
test('a bullet-less list stays inside its section', () => {
  const jd = 'Requirements\nAdvanced SQL\nTableau or Looker dashboards\n\nNice to have\nPython';
  assert.deepEqual(phrases(requiredFragments(jd)), ['Advanced SQL', 'Tableau or Looker dashboards']);
  assert.deepEqual(phrases(optionalFragments(jd)), ['Python']);
});

// A bare qualifier after a comma is said of the last item only: the requirement
// in front of it stands. Reading the whole line as optional would demote a core
// requirement, the worse of the two errors.
test('"X, Kubernetes preferred." marks only Kubernetes optional and keeps X required', () => {
  const jd = 'Requirements\n- 3+ years building backend services in production, Kubernetes preferred.';
  assert.deepEqual(phrases(requiredFragments(jd)), ['3+ years building backend services in production, Kubernetes preferred.']);
  assert.deepEqual(phrases(optionalFragments(jd)), ['Kubernetes']);
});

// The verb form after a comma or semicolon is said of the last clause only when
// the part before it states something of its own: "Java is required, Kotlin is a
// plus." keeps the stated Java requirement.
test('"X is required, Y is a plus." keeps X required and makes only Y optional', () => {
  const jd = 'Requirements\n- Java is required, Kotlin is a plus.\n- Strong SQL is mandatory; Python is a plus.';
  assert.deepEqual(phrases(requiredFragments(jd)), [
    'Java is required, Kotlin is a plus.',
    'Strong SQL is mandatory; Python is a plus.',
  ]);
  assert.deepEqual(phrases(optionalFragments(jd)), ['Kotlin', 'Python']);
});

// An inline optional label is a line of the list it sits in, not a heading that
// ends it. Only headings that close a section ("Not a fit:", "Compensation:") do.
test('an inline "Nice to have:" line inside Requirements does not close Requirements', () => {
  const jd = 'Requirements\n- 5+ years Java\n- Nice to have: Kafka\n- Strong Postgres schema design';
  assert.deepEqual(phrases(requiredFragments(jd)), ['5+ years Java', 'Strong Postgres schema design']);
  assert.deepEqual(phrases(optionalFragments(jd)), ['Kafka']);
});

test('an inline "Bonus:" line inside a Nice to have list does not close the list', () => {
  const jd = 'Nice to have\n- Bonus: open source contributions\n- Kubernetes operators in production';
  assert.ok(phrases(optionalFragments(jd)).includes('Kubernetes operators in production'));
  assert.deepEqual(phrases(requiredFragments(jd)), []);
});

// Requirements stated under "Required Skills And Experience", a longer form of the
// heading, must still be read as required lines.
test('a long-form "Required ..." heading opens a required section', () => {
  for (const heading of [
    'Required Skills And Experience', 'Required Skills & Qualifications', 'Required qualifications',
    'Must have skills', 'Mandatory requirements', 'WHAT WE ARE LOOKING FOR (REQUIRED)',
  ]) {
    const jd = `About the role\nWe build payments.\n\n${heading}\n- 5+ years Java\n- Strong Postgres schema design\n\nNice to have\n- Terraform`;
    assert.deepEqual(phrases(requiredFragments(jd)), ['5+ years Java', 'Strong Postgres schema design'], heading);
  }
});

test('a long-form required heading is a heading, not a line that says something after "required"', () => {
  const jd = 'Required Skills & Qualifications\n- 5+ years Java';
  assert.deepEqual(phrases(requiredFragments(jd)), ['5+ years Java']);
});

test('the long forms are for the required direction only: "Preferred skills" stays an optional list', () => {
  const jd = 'Requirements\n- 5+ years Java\n\nPreferred Skills And Experience\n- Terraform';
  assert.deepEqual(phrases(requiredFragments(jd)), ['5+ years Java']);
});

test('a curly apostrophe does not hide a known heading', () => {
  const jd = 'What Weʼre Looking For\n- 5+ years Java';
  assert.deepEqual(phrases(requiredFragments(jd)), ['5+ years Java']);
});

test('"Preferred Skills And Experience" is an optional heading, and closes a required section', () => {
  const jd = 'Required Skills And Experience\n- 5+ years Java\n\nPreferred Skills And Experience\n- Terraform';
  assert.deepEqual(phrases(requiredFragments(jd)), ['5+ years Java']);
  assert.deepEqual(phrases(optionalFragments(jd)), ['Terraform']);
});
