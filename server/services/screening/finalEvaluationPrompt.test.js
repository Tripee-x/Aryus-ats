const test = require('node:test');
const assert = require('node:assert/strict');
const { buildFinalEvaluationPrompt, splitCheck } = require('./finalEvaluationPrompt');

const rule = (over = {}) => ({
  rule_id: 'R1',
  type: 'baseline',
  description: 'work_experience contains a production role. FAILS if: only academic projects; internships described as full-time.',
  field_targets: ['work_experience'],
  weight: null,
  hard_filter: false,
  status: 'active',
  ...over,
});

const RUBRIC = {
  rubric_dsl: {
    rules: [
      rule({ rule_id: 'B1', hard_filter: true, description: 'work_experience contains 2+ years of professional engineering. FAILS if: tenure is internship months.' }),
      rule({ rule_id: 'B2', hard_filter: false, description: 'skills lists a typed language. FAILS if: only mentioned in a course list.' }),
      rule({ rule_id: 'B3', hard_filter: false, description: 'work_experience shows ownership of a shipped service.' }),
      rule({ rule_id: 'P1', type: 'p0', weight: 40, description: 'Owned an end-to-end system with measurable impact.' }),
      rule({ rule_id: 'P2', type: 'p0', weight: 60, description: 'Scope expanded across roles.' }),
      rule({ rule_id: 'F1', type: 'red_flag', description: 'All descriptions use contribution language with no owned outcomes.' }),
    ],
  },
};

const JD = {
  one_liner: 'An engineer who has shipped and owned production LLM systems.',
  role_context: { role: 'AI Engineer', seniority_level: 'mid', org_stage: 'growth', archetype: 'builder' },
};

const CALIBRATION = { top: 'owned RAG systems in production', mid: 'contributed to LLM features', weak: 'coursework only' };

test('only rules marked hard_filter appear as hard filters', () => {
  const prompt = buildFinalEvaluationPrompt({ rubric: RUBRIC, jdAnalysis: JD, calibration: CALIBRATION });
  const hardSection = prompt.split('SCORED REQUIREMENTS')[0];

  assert.match(hardSection, /FILTER 1 \[B1\]/);
  // B2 and B3 are baseline checks that are not hard filters, so the prompt must
  // not list them as "reject immediately if missing".
  assert.ok(!hardSection.includes('[B2]'), 'a non-hard-filter check was listed as a hard filter');
  assert.ok(!hardSection.includes('[B3]'), 'a non-hard-filter check was listed as a hard filter');
});

test('scored requirements are stated as costing only their own marks', () => {
  const prompt = buildFinalEvaluationPrompt({ rubric: RUBRIC, jdAnalysis: JD, calibration: CALIBRATION });

  assert.match(prompt, /SCORED REQUIREMENTS/);
  assert.match(prompt, /REQUIREMENT 1 \[B2\]/);
  assert.match(prompt, /REQUIREMENT 2 \[B3\]/);
  // No line of this prompt talks about rejecting or a candidacy ending.
  assert.match(prompt, /a miss costs only its own marks/i);
  assert.doesNotMatch(prompt, /rejection|end a candidacy/i);
});

test('no doubled full stops leak into the prompt', () => {
  const prompt = buildFinalEvaluationPrompt({ rubric: RUBRIC, jdAnalysis: JD, calibration: CALIBRATION });
  assert.ok(!/\w\.\./.test(prompt), prompt.match(/.{40}\w\.\..{20}/)?.[0]);
});

test('a rubric with no hard filters says so rather than implying everything is one', () => {
  const soft = { rubric_dsl: { rules: [rule({ rule_id: 'B2', hard_filter: false })] } };
  const prompt = buildFinalEvaluationPrompt({ rubric: soft, jdAnalysis: JD });

  assert.match(prompt, /HARD FILTERS: none/);
});

test('disabled rules are excluded from every section', () => {
  const withDisabled = {
    rubric_dsl: {
      rules: [
        rule({ rule_id: 'B1', hard_filter: true, status: 'disabled' }),
        rule({ rule_id: 'P9', type: 'p0', weight: 100, status: 'disabled', description: 'Disabled signal.' }),
        rule({ rule_id: 'B2' }),
      ],
    },
  };
  const prompt = buildFinalEvaluationPrompt({ rubric: withDisabled, jdAnalysis: JD });

  assert.ok(!prompt.includes('[B1]'), 'a disabled hard filter still reached the scorer');
  assert.ok(!prompt.includes('[P9]'));
  assert.match(prompt, /\[B2\]/);
});

test('each rule\'s whole check text appears exactly once, with its FAILS clause, and is not re-split into restated sections', () => {
  // One line per rule carrying the whole check text, rather than the same text again under
  // "WHAT COUNTS" and "WHAT DOES NOT COUNT".
  const prompt = buildFinalEvaluationPrompt({ rubric: RUBRIC, jdAnalysis: JD, calibration: CALIBRATION });

  assert.doesNotMatch(prompt, /WHAT COUNTS/);
  assert.doesNotMatch(prompt, /WHAT DOES NOT COUNT/);
  assert.match(prompt, /FILTER 1 \[B1\] \(work_experience\): work_experience contains 2\+ years of professional engineering\. FAILS if: tenure is internship months\./);
  assert.match(prompt, /REQUIREMENT 1 \[B2\] .*FAILS if: only mentioned in a course list\./);
  for (const fragment of ['tenure is internship months', 'only mentioned in a course list', 'shows ownership of a shipped service']) {
    assert.equal(prompt.split(fragment).length - 1, 1, `"${fragment}" should appear once`);
  }
});

test('p0 signals carry their weights', () => {
  const prompt = buildFinalEvaluationPrompt({ rubric: RUBRIC, jdAnalysis: JD, calibration: CALIBRATION });

  assert.match(prompt, /\[P1\] weight 40/);
  assert.match(prompt, /\[P2\] weight 60/);
});

test('red flags are listed only when their pattern is in the resume, and never decide a candidate', () => {
  const prompt = buildFinalEvaluationPrompt({ rubric: RUBRIC, jdAnalysis: JD, calibration: CALIBRATION });
  const flags = prompt.split('RED FLAGS')[1];

  assert.match(flags, /only when its pattern is in this resume, with a quote/i);
  assert.match(flags, /never decides a candidate by itself/i);
});

test('role context and the one-liner open the prompt', () => {
  const prompt = buildFinalEvaluationPrompt({ rubric: RUBRIC, jdAnalysis: JD, calibration: CALIBRATION });

  assert.match(prompt, /AI Engineer/);
  assert.match(prompt, /Seniority: mid/);
  assert.match(prompt, /SCREENING OBJECTIVE: An engineer who has shipped/);
});

test('a calibration section is always present — the compiler validates for one', () => {
  const withAnchors = buildFinalEvaluationPrompt({ rubric: RUBRIC, jdAnalysis: JD, calibration: CALIBRATION });
  assert.match(withAnchors, /SCORING CALIBRATION:/);
  assert.match(withAnchors, /owned RAG systems in production/);

  const withoutAnchors = buildFinalEvaluationPrompt({ rubric: RUBRIC, jdAnalysis: JD });
  assert.match(withoutAnchors, /SCORING CALIBRATION:/, 'a missing anchor must not remove the section');
  assert.match(withoutAnchors, /P0 score 80–100:/);
});

test('strengths are demanded, evidence-bound, and required even when a hard filter is not met', () => {
  const prompt = buildFinalEvaluationPrompt({ rubric: RUBRIC, jdAnalysis: JD, calibration: CALIBRATION });

  assert.match(prompt, /STRENGTHS/);
  assert.match(prompt, /strength with no supporting quote must not be reported/i);
  assert.match(prompt, /even when a hard filter is not met/i);
});

test('the absolute evaluation rule is present, worded without a batch or a Reject', () => {
  const prompt = buildFinalEvaluationPrompt({ rubric: RUBRIC, jdAnalysis: JD, calibration: CALIBRATION });

  assert.match(prompt, /ABSOLUTE EVALUATION RULE: this is not a competition/);
  assert.match(prompt, /no curve, no quota/);
  assert.doesNotMatch(prompt, /Returning all Rejects|classified Reject|batch/);
});

test('never throws on junk — a thin prompt beats a failed compile', () => {
  for (const input of [undefined, {}, { rubric: null }, { rubric: 'nope', jdAnalysis: 7, calibration: [] },
    { rubric: { rubric_dsl: { rules: 'not an array' } } }, { rubric: { rubric_dsl: { rules: [null, 3, {}] } } }]) {
    const prompt = buildFinalEvaluationPrompt(input);
    assert.equal(typeof prompt, 'string');
    assert.match(prompt, /SCORING CALIBRATION:/);
  }
});

test('splitCheck separates the halves the check already contains', () => {
  assert.deepEqual(
    splitCheck('work_experience contains a production role. FAILS if: only academic projects'),
    { passes: 'work_experience contains a production role', fails: 'only academic projects' }
  );
  assert.deepEqual(splitCheck('no fail clause here'), { passes: 'no fail clause here', fails: '' });
  assert.deepEqual(splitCheck(null), { passes: '', fails: '' });
});

test('a scored rule at weight 0 is left out of the brief, exactly like a disabled one', () => {
  const rubric = {
    ...RUBRIC,
    rubric_dsl: {
      ...RUBRIC.rubric_dsl,
      rules: [
        ...RUBRIC.rubric_dsl.rules,
        rule({ rule_id: 'Z1', type: 'p0', weight: 0, hard_filter: false, description: 'work_experience shows a hobby project in Rust.' }),
        rule({ rule_id: 'D1', type: 'p0', weight: 30, hard_filter: false, status: 'disabled', description: 'work_experience shows a conference talk.' }),
      ],
    },
  };
  const text = buildFinalEvaluationPrompt({ rubric });
  assert.doesNotMatch(text, /Z1|hobby project in Rust/);
  assert.doesNotMatch(text, /D1|conference talk/);
});

// ── Interview probes are not briefed ─────────────────────────────────────────

test('an interview probe never reaches the scorer, whatever its row says', () => {
  const question = 'Ask what was tried and abandoned on the settlement engine, and why.';
  const probes = [
    rule({ rule_id: 'IP1', type: 'interview_probe', description: question }),
    rule({ rule_id: 'IP2', type: 'interview_probe', weight: 30, hard_filter: true, description: `${question} FAILS if: nothing was abandoned.` }),
  ];
  const withProbes = { rubric_dsl: { rules: [...RUBRIC.rubric_dsl.rules, ...probes] } };
  const plain = buildFinalEvaluationPrompt({ rubric: RUBRIC, jdAnalysis: JD, calibration: CALIBRATION });
  const briefed = buildFinalEvaluationPrompt({ rubric: withProbes, jdAnalysis: JD, calibration: CALIBRATION });

  assert.equal(briefed, plain, 'the prompt is byte-identical with and without probes');
  assert.ok(!briefed.includes('IP1') && !briefed.includes('IP2'));
  assert.ok(!briefed.includes('abandoned'));
  // A probe with a hard_filter flag must not become the rubric's only hard filter either.
  const onlyProbe = buildFinalEvaluationPrompt({ rubric: { rubric_dsl: { rules: [probes[1]] } }, jdAnalysis: JD });
  assert.match(onlyProbe, /HARD FILTERS: none/);
});
