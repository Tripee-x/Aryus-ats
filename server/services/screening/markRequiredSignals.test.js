const test = require('node:test');
const assert = require('node:assert/strict');
const { markRequiredSignals } = require('./markRequiredSignals');

// A description's two qualifier sentences, plus one that must NOT be read as a
// qualifier.
const JD = `Senior Product Manager - Credit Management
Nice to have skills: Ability built Agents based on AI/ML/NLP/LLM.
Must have skills: O2C, ERP, Fintech, Account receivable experience.
Should have worked on B2B products, preferably in the finance domain.`;

/**
 * Shaped like a stored compiled config: the checks live under
 * scoring_rubric.baseline_checks and the rules the scorer reads live under
 * rubric_dsl.rules. A simplified fixture would hide a mark written to one copy only.
 */
const configWith = (rules) => ({
  scoring_rubric: {
    baseline_checks: rules.map((r) => ({
      rule_id: r.rule_id, check: r.description, weight: r.weight,
      ...(r.reject_if_missing ? { reject_if_missing: true } : {}),
      ...(r.jd_quote ? { jd_quote: r.jd_quote } : {}),
    })),
  },
  rubric_dsl: {
    rules: rules.map((r) => ({
      rule_id: r.rule_id, type: 'baseline', description: r.description, weight: r.weight,
      hard_filter: Boolean(r.reject_if_missing),
      ...(r.jd_quote ? { jd_quote: r.jd_quote } : {}),
    })),
  },
});

const dslRule = (config, id) => config.rubric_dsl.rules.find((r) => r.rule_id === id);
const check = (config, id) => config.scoring_rubric.baseline_checks.find((r) => r.rule_id === id);

test('a rule covering the description’s stated must-have skills is marked, in both places', () => {
  const config = configWith([
    {
      rule_id: 'R2', weight: 6.939,
      description: 'work_experience includes at least one role in B2B finance domain (fintech, ERP, '
        + 'accounts receivable, order-to-cash, credit) with explicit mention of ERP systems.',
    },
  ]);

  const marks = markRequiredSignals(config, JD);

  assert.equal(marks.length, 1);
  assert.equal(marks[0].rule_id, 'R2');
  assert.match(marks[0].phrase, /O2C, ERP, Fintech/);
  // Both copies, and the SAME phrase in each — the dsl rule takes the check's
  // phrase across rather than re-deriving it.
  assert.equal(check(config, 'R2').required_by_description.phrase, marks[0].phrase);
  assert.equal(dslRule(config, 'R2').required_by_description.phrase, marks[0].phrase);
});

test('a rule about something the description called OPTIONAL is not marked mandatory', () => {
  const config = configWith([
    { rule_id: 'R9', weight: 5, description: 'work_experience shows building AI/ML/NLP/LLM-based agents.' },
  ]);

  assert.deepEqual(markRequiredSignals(config, JD), []);
  assert.equal(dslRule(config, 'R9').required_by_description, undefined);
});

test('"preferably in the finance domain" does not make the central requirement mandatory', () => {
  // The mirror of the demotion module's own worst case. That clause qualifies a
  // sub-clause of a requirement that stands; reading it as a label in either
  // direction changes the meaning of the heaviest rule in the role.
  const config = configWith([
    {
      rule_id: 'P1', weight: 23.1,
      description: 'work_experience shows a clear career inflection point where the candidate took full '
        + 'ownership of a product or module in B2B finance or ERP.',
    },
  ]);

  // Only one distinctive token in common with the must-have fragment ("erp"), and
  // the matcher needs two — "product" alone would match half a PM rubric.
  assert.deepEqual(markRequiredSignals(config, JD), []);
});

test('a hard filter is left alone — it is already a gate', () => {
  const config = configWith([
    {
      rule_id: 'R1', weight: null, reject_if_missing: true,
      description: 'work_experience shows 7 years in a B2B finance context (fintech, ERP, accounts receivable).',
    },
  ]);

  assert.deepEqual(markRequiredSignals(config, JD), []);
  assert.equal(dslRule(config, 'R1').required_by_description, undefined);
  assert.equal(check(config, 'R1').required_by_description, undefined);
});

test('a description with no mandatory marker marks nothing', () => {
  const config = configWith([
    { rule_id: 'R2', weight: 10, description: 'work_experience shows ERP and fintech exposure.' },
  ]);

  assert.deepEqual(markRequiredSignals(config, 'Product Manager. We move fast and value ownership.'), []);
  assert.equal(dslRule(config, 'R2').required_by_description, undefined);
});

test('a "Requirements" heading marks the requirements listed beneath it', () => {
  // A heading does not match on its own tokens: a bare heading leaves only a
  // stopword after the marker. The BULLETS BENEATH IT are the requirements, and they
  // match on theirs. Many descriptions list every requirement this way.
  const config = configWith([
    { rule_id: 'R2', weight: 10, description: 'work_experience shows ERP and fintech exposure.' },
  ]);

  const marks = markRequiredSignals(config, 'Requirements\n- ERP exposure\n- Fintech background');
  assert.equal(marks.length, 1);
  assert.equal(marks[0].rule_id, 'R2');
  assert.ok(dslRule(config, 'R2').required_by_description);
});

test('a bare heading does not mark a rule that has nothing to do with it', () => {
  // A heading must never mark the whole rubric just by existing.
  const config = configWith([
    { rule_id: 'R3', weight: 10, description: 'work_experience shows Kubernetes and Terraform operation.' },
  ]);

  assert.deepEqual(markRequiredSignals(config, 'Requirements\n- ERP exposure\n- Fintech background'), []);
  assert.equal(dslRule(config, 'R3').required_by_description, undefined);
});

test('a marked section stops at the next heading', () => {
  const config = configWith([
    { rule_id: 'R4', weight: 10, description: 'work_experience shows conference talks and public writing.' },
  ]);

  // "Public speaking" sits under Nice to have, so it is not a stated requirement.
  assert.deepEqual(
    markRequiredSignals(config, 'Requirements\n- ERP exposure\n\nNice to have\n- Conference talks and public writing'),
    []
  );
});

test('nothing is thrown at an empty or malformed config', () => {
  assert.deepEqual(markRequiredSignals(null, JD), []);
  assert.deepEqual(markRequiredSignals({}, JD), []);
  assert.deepEqual(markRequiredSignals({ scoring_rubric: { baseline_checks: [null, 'x'] } }, JD), []);
});

// ── A rule's own jd_quote decides, when it has one ────────────────────────────
//
// Every compiled rule carries a jd_quote that knockouts.js has already traced to
// the description word for word, so where the rule came from is known exactly.
// Matching two shared words against the first marked line is a guess: it would mark
// the Kafka rule (quoted from "About the role", and listed under Good to have) as a
// stated must-have because it shares "backend" and "services" with "3+ years
// building backend services".
const RECRO = [
  'About the role',
  'The backend is a set of Node.js services on AWS, with Kafka for events between services.',
  '',
  'Must have',
  '- 3+ years building backend services that run in production.',
  '- Experience with at least one cloud provider, preferably AWS (EC2/ECS, RDS, SQS or similar).',
  '- Evidence of owning a service: you shipped it, you were paged for it, you fixed it.',
  '',
  'Good to have',
  '- Kafka or another message broker in production.',
].join('\n');

test('a rule quoted from outside the must-have list is not marked, whatever words it shares', () => {
  const config = configWith([
    {
      rule_id: 'R5', weight: 4.3, jd_quote: 'with Kafka for events between services',
      description: 'work_experience shows a multi-service backend where services communicate through events or a message broker.',
    },
  ]);

  assert.deepEqual(markRequiredSignals(config, RECRO), []);
  assert.equal(dslRule(config, 'R5').required_by_description, undefined);
});

test('a rule is marked with the must-have line its jd_quote comes from', () => {
  const config = configWith([
    {
      rule_id: 'R2', weight: 8.6,
      jd_quote: 'Evidence of owning a service: you shipped it, you were paged for it, you fixed it.',
      description: 'work_experience contains at least one role with explicit first-person ownership of a production service: shipped it, was on the on-call rotation.',
    },
  ]);

  const marks = markRequiredSignals(config, RECRO);
  assert.equal(marks.length, 1);
  assert.match(marks[0].phrase, /^Evidence of owning a service/);
  assert.equal(dslRule(config, 'R2').required_by_description.phrase, marks[0].phrase);
  assert.equal(check(config, 'R2').required_by_description.phrase, marks[0].phrase);
});

test('a quote that spans a must-have line and prose outside it is not marked', () => {
  const config = configWith([
    {
      rule_id: 'R4', weight: 6,
      jd_quote: 'on AWS, with Kafka … Experience with at least one cloud provider',
      description: 'work_experience shows services operated on a cloud provider.',
    },
  ]);
  assert.deepEqual(markRequiredSignals(config, RECRO), []);
});

test('a rule whose jd_quote does not trace falls back to the words it shares', () => {
  // A recruiter-written rule, or one compiled before jd_quote existed: nothing to
  // locate, so shared words decide.
  const config = configWith([
    {
      rule_id: 'R2', weight: 6.939, jd_quote: 'a paraphrase the description never says',
      description: 'work_experience includes at least one role in B2B finance domain (fintech, ERP, '
        + 'accounts receivable, order-to-cash, credit) with explicit mention of ERP systems.',
    },
  ]);
  const marks = markRequiredSignals(config, JD);
  assert.equal(marks.length, 1);
  assert.match(marks[0].phrase, /O2C, ERP, Fintech/);
});

// The SQL rule is quoted from the responsibilities ("Write SQL against our data
// warehouse…") while the Requirements say "Advanced SQL (window functions, CTEs)
// is mandatory.", and the rule restates that line almost word for word. A rule that
// covers most of a marked line is still that line's rule, whichever sentence it
// happened to quote.
test('a rule quoted from elsewhere that restates a must-have line nearly in full is still marked', () => {
  const jd = [
    'Responsibilities',
    '- Write SQL against our data warehouse (BigQuery) to answer product questions within a day.',
    '',
    'Requirements',
    '- 2+ years in a product analytics, business analytics or data analyst role at a consumer internet company.',
    '- Advanced SQL (window functions, CTEs) is mandatory.',
  ].join('\n');
  const config = configWith([
    {
      rule_id: 'R2', weight: 7.5,
      jd_quote: 'Write SQL against our data warehouse (BigQuery) to answer product questions within a day.',
      description: 'work_experience or skills shows the candidate personally wrote advanced SQL — window functions, CTEs, or complex joins — against a real data warehouse to answer product questions.',
    },
  ]);

  const marks = markRequiredSignals(config, jd);
  assert.equal(marks.length, 1);
  assert.match(marks[0].phrase, /^Advanced SQL/);
});

test('a rule quoted from an optional line is never marked by restating a requirement', () => {
  const jd = [
    'Requirements',
    '- Advanced SQL (window functions, CTEs) is mandatory.',
    '- Python or R for analysis is a plus.',
  ].join('\n');
  const config = configWith([
    {
      rule_id: 'R6', weight: 3.8, jd_quote: 'Python or R for analysis is a plus.',
      description: 'work_experience shows Python or R for analysis beyond advanced SQL window functions and CTEs.',
    },
  ]);
  assert.deepEqual(markRequiredSignals(config, jd), []);
});
