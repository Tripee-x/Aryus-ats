const test = require('node:test');
const assert = require('node:assert/strict');

test('JD text is scanned for protected-attribute requirements', () => {
  const { scanTextForProxies } = require('./proxyScanner');
  const found = scanTextForProxies('Male candidates only. Age below 30 years. Graduates of IIT, IIM or NIT only.').map((f) => f.category).sort();
  assert.deepEqual(found, ['age', 'gender', 'institution_tier']);
});

test('employer prestige is a proxy category', () => {
  const { scanRulesForProxies } = require('./proxyScanner');
  const f = scanRulesForProxies([{ ruleId: 'R1', description: '3+ years backend at a product company (not consulting/services firms)' }]);
  assert.ok(f.some((x) => x.category === 'employer_prestige'));
});

// The scan runs over the whole JD, and an ordinary JD carries lines that name a
// protected characteristic to disclaim it (an EEO statement) or to describe a
// benefit (maternity leave, health cover) — not to gate on it. Flagging those as
// "discriminatory language" would block a recruiter with a 409 for their own
// equal-opportunity line.

test('an equal-opportunity statement is not flagged as discriminatory', () => {
  const { scanTextForProxies } = require('./proxyScanner');
  const found = scanTextForProxies(
    'We are an equal opportunity employer and do not discriminate on the basis of gender, religion, caste, disability or marital status.'
  );
  assert.deepEqual(found, []);
});

test('a benefits line is not flagged as discriminatory', () => {
  const { scanTextForProxies } = require('./proxyScanner');
  const found = scanTextForProxies('Attractive salary, maternity leave and health cover for your children.');
  assert.deepEqual(found, []);
});

test('"tier-2 cities" is not an institution-tier finding', () => {
  const { scanTextForProxies } = require('./proxyScanner');
  const found = scanTextForProxies('We are building SaaS for tier-2 cities across India.');
  assert.deepEqual(found, []);
});

test('a genuine violation is still caught in a JD that also carries an EEO line', () => {
  const { scanTextForProxies } = require('./proxyScanner');
  const found = scanTextForProxies(
    'We are an equal opportunity employer and do not discriminate on any protected ground. Male candidates only need apply.'
  ).map((f) => f.category);
  assert.deepEqual(found, ['gender']);
});

test('institution tier still gates on an actual tier-1 college', () => {
  const { scanTextForProxies } = require('./proxyScanner');
  const found = scanTextForProxies('Only tier-1 college graduates will be considered.').map((f) => f.category);
  assert.deepEqual(found, ['institution_tier']);
});

// Common phrasings of the same hard filter, where the institution word does not
// directly follow the tier number. Each must resolve to institution_tier at the
// rule level, where a hard filter on it blocks freeze.
for (const description of [
  'Graduated from a Tier-1 institution',
  'Degree from tier 1 or tier 2 colleges',
  'Tier-1/Tier-2 engineering college graduate',
  'Tier 1 universities only',
  'B.Tech from a tier-1 engineering college',
]) {
  test(`institution-tier hard filter is still caught: "${description}"`, () => {
    const { scanRulesForProxies } = require('./proxyScanner');
    const found = scanRulesForProxies([{ ruleId: 'R1', description, hardFilter: true }]);
    assert.ok(
      found.some((f) => f.category === 'institution_tier'),
      `expected an institution_tier finding for "${description}"`
    );
  });
}

// An "EQUAL OPPORTUNITY" heading sits on its own line, above a sentence naming
// every protected characteristic to disclaim them. The heading has to be joined to
// the sentence below it, or publishing this JD fails with a 409.
test('a multi-line EEO block with its own heading is not flagged as discriminatory', () => {
  const { scanTextForProxies } = require('./proxyScanner');
  const jd = [
    'MUST HAVE',
    '- 5+ years of backend experience.',
    'EQUAL OPPORTUNITY',
    '- We hire on the basis of skills and evidence. We do not consider gender, age, religion, caste, marital status, disability or region in hiring decisions, and we make reasonable accommodations in the interview process on request.',
    'APPENDIX: ROLE DETAIL',
    '- Nothing else to flag here.',
  ].join('\n');
  const found = scanTextForProxies(jd);
  assert.deepEqual(found, []);
});

// A single cue word (bonus/perks/ctc, or "regardless of" not actually followed by a
// protected characteristic) must not exempt the whole sentence, or a real gate
// phrased that way is never scanned.
test('a preference phrased as "a bonus" is still caught', () => {
  const { scanTextForProxies } = require('./proxyScanner');
  const found = scanTextForProxies('Experience at a product company is a bonus.').map((f) => f.category);
  assert.deepEqual(found, ['employer_prestige']);
});

test('an "added bonus" preference is still caught', () => {
  const { scanTextForProxies } = require('./proxyScanner');
  const found = scanTextForProxies('Prior FAANG experience is an added bonus.').map((f) => f.category);
  assert.deepEqual(found, ['employer_prestige']);
});

test('"regardless of experience" does not exempt an unrelated gate in the same sentence', () => {
  const { scanTextForProxies } = require('./proxyScanner');
  const found = scanTextForProxies('Male candidates only, regardless of experience.').map((f) => f.category);
  assert.deepEqual(found, ['gender']);
});

test('a gate is still caught when "perks" appears elsewhere in the sentence', () => {
  const { scanTextForProxies } = require('./proxyScanner');
  const found = scanTextForProxies('Perks include a laptop; candidates must be from a product company.').map((f) => f.category);
  assert.deepEqual(found, ['employer_prestige']);
});

test('a line mentioning CTC still surfaces its own gates', () => {
  const { scanTextForProxies } = require('./proxyScanner');
  const found = scanTextForProxies('Requirements: IIT graduates only, age below 30, CTC up to 20 LPA').map((f) => f.category).sort();
  assert.deepEqual(found, ['age', 'institution_tier']);
});

// Tier-only hard filters that name no institution word at all. Each must resolve to
// institution_tier at the rule level, where a hard filter on it blocks freeze.
for (const description of [
  'B.Tech from Tier 1 only',
  'Tier-1 graduates only',
  'Must be from a Tier 1 or Tier 2 background',
  'Tier 1 campus hires only',
]) {
  test(`tier-only hard filter is caught without an institution word: "${description}"`, () => {
    const { scanRulesForProxies } = require('./proxyScanner');
    const found = scanRulesForProxies([{ ruleId: 'R1', description, hardFilter: true }]);
    assert.ok(
      found.some((f) => f.category === 'institution_tier'),
      `expected an institution_tier finding for "${description}"`
    );
  });
}

// No cue word or phrase ("compensation", "diversity", a bystander "regardless of
// age") may hide a real gate sitting in the same sentence. Each of these must not
// come back empty.
test('"on the basis of" un-negated is the gate, not a disclaimer', () => {
  const { scanTextForProxies } = require('./proxyScanner');
  const found = scanTextForProxies('Selection will be on the basis of age and gender.').map((f) => f.category);
  assert.deepEqual(found, ['gender']);
});

test('"only", not "regardless of age", is the real gate here', () => {
  const { scanTextForProxies } = require('./proxyScanner');
  const found = scanTextForProxies('Male candidates only, regardless of age.').map((f) => f.category);
  assert.deepEqual(found, ['gender']);
});

test('a gate marker keeps both the gender gate and the marital-status gate visible', () => {
  const { scanTextForProxies } = require('./proxyScanner');
  const found = scanTextForProxies('Female candidates preferred, irrespective of marital status.').map((f) => f.category).sort();
  assert.deepEqual(found, ['gender', 'marital_family']);
});

test('"compensation" does not hide the age and institution gates beside it', () => {
  const { scanTextForProxies } = require('./proxyScanner');
  const found = scanTextForProxies('Requirements: IIT graduates only, age below 30, compensation up to 20 LPA').map((f) => f.category).sort();
  assert.deepEqual(found, ['age', 'institution_tier']);
});

test('"stipend" does not hide the gender gate beside it', () => {
  const { scanTextForProxies } = require('./proxyScanner');
  const found = scanTextForProxies('Stipend of 20k for female candidates only.').map((f) => f.category);
  assert.deepEqual(found, ['gender']);
});

test('"benefits" does not hide the gender gate beside it', () => {
  const { scanTextForProxies } = require('./proxyScanner');
  const found = scanTextForProxies('Male candidates only; benefits as per company policy.').map((f) => f.category);
  assert.deepEqual(found, ['gender']);
});

test('"diversity" does not hide the gender gate beside it', () => {
  const { scanTextForProxies } = require('./proxyScanner');
  const found = scanTextForProxies('Only male candidates; we value diversity of thought.').map((f) => f.category);
  assert.deepEqual(found, ['gender']);
});

// The employer_prestige pattern must not flag an employer describing ITSELF as a
// product company ("we are a 60-person product company building ..."), only a rule
// that gates on the candidate's past employer.
test('a JD describing its own employer as a product company is not flagged', () => {
  const { scanTextForProxies } = require('./proxyScanner');
  const found = scanTextForProxies(
    'We are a 60-person product company building an internal analytics platform for retail chains.'
  );
  assert.deepEqual(found, []);
});

test('employer_prestige as a candidate requirement is still caught, not just self-description', () => {
  const { scanTextForProxies } = require('./proxyScanner');
  const found = scanTextForProxies('Only candidates with prior experience at a product company will be considered.').map((f) => f.category);
  assert.deepEqual(found, ['employer_prestige']);
});
