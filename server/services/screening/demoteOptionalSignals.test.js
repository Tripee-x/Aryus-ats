const test = require('node:test');
const assert = require('node:assert/strict');
const { demoteOptionalSignals } = require('./demoteOptionalSignals');
const { markRequiredSignals } = require('./markRequiredSignals');

const JD = `Senior Product Manager - Credit Management
Nice to have skills: Ability built Agents based on AI/ML/NLP/LLM.
Must have skills: O2C, ERP, Fintech, Account receivable experience.
Should have worked on B2B products, preferably in the finance domain.`;

/**
 * Shaped like a stored compiled config, deliberately: the weights live under
 * scoring_rubric.p0_weights and the scorer reads rubric_dsl.rules. A simplified
 * fixture with p0_weights at the top level would let the tests pass while the
 * feature did nothing to a stored rubric.
 */
const configWith = (rules) => ({
  scoring_rubric: { p0_weights: rules.map((r) => ({ ...r })) },
  rubric_dsl: {
    rules: rules.map((r) => ({
      rule_id: r.rule_id, type: 'p0', description: r.signal, weight: r.weight,
      ...(r.jd_quote ? { jd_quote: r.jd_quote } : {}),
    })),
  },
});

/** Both places a weight is stored must agree after a demotion. */
const weightOf = (config, ruleId) => {
  const w = config.scoring_rubric.p0_weights.find((r) => r.rule_id === ruleId);
  const d = config.rubric_dsl.rules.find((r) => r.rule_id === ruleId);
  assert.equal(w.weight, d.weight, `${ruleId}: scoring_rubric and rubric_dsl disagree`);
  return w.weight;
};

test('a capability the description calls optional is moved to the bottom', () => {
  // AI/ML agent-building is listed under "Nice to have" here but compiled to the
  // third-heaviest weight in the role.
  const config = configWith([
    { rule_id: 'P1', signal: 'Has owned a credit management or O2C module end to end', weight: 25 },
    { rule_id: 'P2', signal: 'Career shows a move from executing a roadmap to defining one', weight: 18 },
    { rule_id: 'P3', signal: 'Has built AI/ML/NLP/LLM-based agents within a finance product', weight: 11 },
    { rule_id: 'P4', signal: 'Has worked with global enterprise clients', weight: 7 },
  ]);

  const demotions = demoteOptionalSignals(config, JD);

  assert.equal(demotions.length, 1);
  assert.equal(demotions[0].rule_id, 'P3');
  const p3Weight = weightOf(config, 'P3');
  assert.ok(p3Weight < 7, 'must sort below the lightest stated requirement');
  assert.ok(p3Weight >= 1, 'never zero — that would delete a real signal');
  assert.equal(config.scoring_rubric.p0_weights.find((r) => r.rule_id === 'P3').demoted_as_optional.from, 11);
});

test('a mid-sentence "preferably" does not demote the core requirement', () => {
  // "Should have worked on B2B products, preferably in the finance domain"
  // qualifies a sub-clause of a requirement that stands. Reading it loosely
  // would demote the heaviest and most central rule in the rubric, and nothing
  // would show it.
  const config = configWith([
    { rule_id: 'P1', signal: 'Has owned a product or module in the B2B finance domain', weight: 25 },
    { rule_id: 'P2', signal: 'Has built AI/ML/NLP/LLM agents', weight: 11 },
  ]);

  demoteOptionalSignals(config, JD);
  assert.equal(weightOf(config, 'P1'), 25);
});

test('a description with no optional markers changes nothing', () => {
  const config = configWith([
    { rule_id: 'P1', signal: 'Has owned an O2C module', weight: 60 },
    { rule_id: 'P2', signal: 'Has built AI/ML agents', weight: 40 },
  ]);
  const demotions = demoteOptionalSignals(config, 'Requirements: 7+ years in product management.');
  assert.equal(demotions.length, 0);
  assert.equal(weightOf(config, 'P2'), 40);
});

test('an already-light optional rule is left where it is', () => {
  const config = configWith([
    { rule_id: 'P1', signal: 'Has owned an O2C module', weight: 90 },
    { rule_id: 'P2', signal: 'Has built AI/ML/NLP/LLM agents', weight: 2 },
  ]);
  const demotions = demoteOptionalSignals(config, JD);
  assert.equal(demotions.length, 0, 'nothing to demote — it is already at the floor');
  assert.equal(weightOf(config, 'P2'), 2);
  // The weight stays, the reading does not get lost: the rule is still optional.
  assert.ok(config.scoring_rubric.p0_weights.find((r) => r.rule_id === 'P2').demoted_as_optional);
  assert.ok(config.rubric_dsl.rules.find((r) => r.rule_id === 'P2').demoted_as_optional);
  assert.equal(config.rubric_dsl.rules.find((r) => r.rule_id === 'P1').demoted_as_optional, undefined);
});

// The P0 signals are quoted from the role's own responsibilities; the optional
// list's wrapped second line ("context rather than analytics.") shares two words
// with three of them.
const PAY = [
  'WHAT YOU WILL DO',
  '- Own the reconciliation service end to end: design, deployment, monitoring,',
  '  incident response, and the roadmap.',
  '- Carry the pager for it. Breaks surface at 2am on settlement days and someone',
  '  has to care.',
  '',
  'NICE TO HAVE',
  '- Event streaming experience — Kafka, Pulsar, or similar — in a transactional',
  '  context rather than analytics.',
  '- Experience with multi-tenant SaaS.',
].join('\n');

test('a signal quoted from the responsibilities is not demoted by words it shares with an optional line', () => {
  const config = configWith([
    {
      rule_id: 'P3', weight: 20, jd_quote: 'Carry the pager for it.',
      signal: 'work_experience shows a shift to owning outcomes rather than closing tickets, more than assigned work.',
    },
    { rule_id: 'P1', weight: 30, jd_quote: 'Own the reconciliation service end to end', signal: 'Owned a reconciliation service' },
    { rule_id: 'P2', weight: 10, jd_quote: 'Carry the pager for it.', signal: 'Carried the pager' },
  ]);

  assert.deepEqual(demoteOptionalSignals(config, PAY), []);
  assert.equal(weightOf(config, 'P3'), 20);
});

test('a signal quoted from the optional list is demoted even with no words in common', () => {
  const config = configWith([
    { rule_id: 'P1', weight: 30, jd_quote: 'Own the reconciliation service end to end', signal: 'Owned a reconciliation service' },
    { rule_id: 'P2', weight: 20, jd_quote: 'Carry the pager for it.', signal: 'Carried the pager' },
    { rule_id: 'P3', weight: 25, jd_quote: 'Experience with multi-tenant SaaS.', signal: 'Reasoned about tenant isolation and noisy neighbours' },
  ]);

  const demotions = demoteOptionalSignals(config, PAY);
  assert.deepEqual(demotions.map((d) => d.rule_id), ['P3']);
  assert.ok(weightOf(config, 'P3') < 20);
});

// "Experience with multi-tenant SaaS." is listed under Good to have but compiled
// to 10.5, the same weight as two stated signals. Being already the lightest is
// not enough: optional has to sort below every stated signal, in both copies of
// the weight.
test('an optional signal tied with the lightest stated signal is still moved below it', () => {
  const config = configWith([
    { rule_id: 'P1', weight: 24.5, jd_quote: 'Own the reconciliation service end to end', signal: 'Owned a service' },
    { rule_id: 'P2', weight: 14, jd_quote: 'Carry the pager for it.', signal: 'Carried the pager' },
    { rule_id: 'P3', weight: 10.5, jd_quote: 'Experience with multi-tenant SaaS.', signal: 'Reasoned about tenant isolation' },
    { rule_id: 'P4', weight: 10.5, jd_quote: 'Own the reconciliation service end to end', signal: 'Made architectural decisions' },
  ]);

  const demotions = demoteOptionalSignals(config, PAY);
  assert.deepEqual(demotions.map((d) => d.rule_id), ['P3']);
  assert.ok(weightOf(config, 'P3') < 10.5, 'must sort below the lightest stated signal');
  assert.equal(weightOf(config, 'P4'), 10.5);
});

// The same reading for the graded must-haves. A rubric can carry two "is a plus"
// items as one must-have, which the credit floor would count as a requirement. It
// is marked (both copies) so scoreModel can leave it out of the floor, and moved
// below the stated must-haves like any optional signal.
test('an optional item compiled as a graded must-have is marked optional in both copies', () => {
  const jd = [
    'Requirements',
    '- Advanced SQL (window functions, CTEs) is mandatory.',
    '- Experience designing and analysing A/B tests.',
    '- Python or R for analysis is a plus.',
  ].join('\n');
  const rows = [
    { rule_id: 'R2', check: 'Advanced SQL', weight: 7.5, jd_quote: 'Advanced SQL (window functions, CTEs) is mandatory.' },
    { rule_id: 'R3', check: 'A/B tests', weight: 7.5, jd_quote: 'Experience designing and analysing A/B tests.' },
    { rule_id: 'R6', check: 'Python or R used for analysis', weight: 7.5, jd_quote: 'Python or R for analysis is a plus.' },
    { rule_id: 'R1', check: 'Two years', reject_if_missing: true, jd_quote: 'Experience designing and analysing A/B tests.' },
  ];
  const config = {
    scoring_rubric: { baseline_checks: rows.map((r) => ({ ...r })), p0_weights: [] },
    rubric_dsl: {
      rules: rows.map((r) => ({
        rule_id: r.rule_id, type: 'baseline', description: r.check, weight: r.weight ?? null,
        hard_filter: Boolean(r.reject_if_missing), jd_quote: r.jd_quote,
      })),
    },
  };

  const demotions = demoteOptionalSignals(config, jd);
  assert.deepEqual(demotions.map((d) => d.rule_id), ['R6']);
  const check = config.scoring_rubric.baseline_checks.find((r) => r.rule_id === 'R6');
  const rule = config.rubric_dsl.rules.find((r) => r.rule_id === 'R6');
  assert.ok(check.demoted_as_optional && rule.demoted_as_optional);
  assert.ok(rule.weight < 7.5);
  assert.equal(config.rubric_dsl.rules.find((r) => r.rule_id === 'R2').weight, 7.5);
  assert.equal(config.rubric_dsl.rules.find((r) => r.rule_id === 'R1').demoted_as_optional, undefined, 'a knockout is not ours to touch');
});

// The Postgres must-have is quoted from WHAT WE ARE LOOKING FOR, and its text
// also mentions migrating a datastore without downtime, which the description
// lists under NICE TO HAVE. A rule whose own quote is a stated requirement is
// never demoted for what else its text mentions.
test('a stated must-have whose text also mentions an optional item is not demoted', () => {
  const jd = [
    'WHAT WE ARE LOOKING FOR',
    '- Strong relational database skills, specifically Postgres or MySQL at',
    '  production scale — schema design, query optimisation, transaction isolation.',
    '- Comfortable in a typed backend language: Go, Java, Kotlin.',
    '',
    'NICE TO HAVE',
    '- Experience migrating a datastore without downtime.',
  ].join('\n');
  const rows = [
    {
      rule_id: 'R4', weight: 11.3,
      jd_quote: 'Strong relational database skills, specifically Postgres or MySQL at production scale',
      check: 'work_experience shows owning Postgres or MySQL at production scale. PARTIAL if: tuned queries but never owned migrations. FAILS if: never migrating a datastore without downtime or owning schema.',
    },
    { rule_id: 'R7', weight: 9, jd_quote: 'Comfortable in a typed backend language: Go, Java, Kotlin.', check: 'Typed language' },
  ];
  const config = {
    scoring_rubric: { baseline_checks: rows.map((r) => ({ ...r })), p0_weights: [] },
    rubric_dsl: { rules: rows.map((r) => ({ rule_id: r.rule_id, type: 'baseline', description: r.check, weight: r.weight, hard_filter: false, jd_quote: r.jd_quote })) },
  };

  assert.deepEqual(demoteOptionalSignals(config, jd), []);
  assert.equal(config.rubric_dsl.rules[0].weight, 11.3);
});

// "Java is required, Kotlin is a plus." states one requirement and one optional.
// It has to be read clause by clause: read as a whole, the verb form would make
// the line optional and demote the Java must-have quoted from its own clause.
test('a stated requirement sharing its line with "…, Y is a plus" is not demoted', () => {
  const jd = 'Requirements\n- Java is required, Kotlin is a plus.\n- Strong SQL is mandatory; Python is a plus.';
  const rows = [
    { rule_id: 'R1', check: 'Java in production', weight: 10, jd_quote: 'Java is required' },
    { rule_id: 'R2', check: 'Kotlin', weight: 10, jd_quote: 'Kotlin is a plus.' },
    { rule_id: 'R3', check: 'Strong SQL', weight: 10, jd_quote: 'Strong SQL is mandatory' },
    { rule_id: 'R4', check: 'Python', weight: 10, jd_quote: 'Python is a plus.' },
  ];
  const config = {
    scoring_rubric: { baseline_checks: rows.map((r) => ({ ...r })), p0_weights: [] },
    rubric_dsl: { rules: rows.map((r) => ({ rule_id: r.rule_id, type: 'baseline', description: r.check, weight: r.weight, hard_filter: false, jd_quote: r.jd_quote })) },
  };

  assert.deepEqual(demoteOptionalSignals(config, jd).map((d) => d.rule_id), ['R2', 'R4']);
  const rule = (id) => config.rubric_dsl.rules.find((r) => r.rule_id === id);
  assert.equal(rule('R1').weight, 10);
  assert.equal(rule('R3').weight, 10);
  assert.equal(rule('R1').demoted_as_optional, undefined);
  assert.equal(rule('R3').demoted_as_optional, undefined);

  // Only the stated clauses are stated must-haves; a quote from the "is a plus"
  // tail of the same line belongs to the tail.
  assert.deepEqual(markRequiredSignals(config, jd).map((m) => m.rule_id), ['R1', 'R3']);
});
