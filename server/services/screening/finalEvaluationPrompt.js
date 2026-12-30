/**
 * The scorer's instruction, assembled in code from the reconciled rubric.
 *
 * Why this is not model output:
 *
 * 1. Latency. Written by the model it was about 60% of each RUBRIC_BUILD call
 *    (~2,355 of ~3,900 output tokens), and consensus could keep only one of the
 *    three copies, all while a recruiter waits. Nothing is lost by assembling
 *    instead: the text only restates the clauses that already live inside every
 *    check string.
 *
 * 2. Over-rejection. The scorer sees only this prompt, so if a model lists every
 *    baseline check as a hard filter here, the rubric's own reject_if_missing
 *    decisions stop mattering. Assembled in code, a rule is listed under
 *    HARD FILTERS if and only if `hard_filter === true`.
 *
 * Pure. Never throws — missing or malformed input yields a shorter prompt rather than
 * failing a compile, because a rubric with a thin instruction is recoverable and a
 * crashed compile is not.
 */

'use strict';

const { ruleIsConsidered } = require('./ruleScope');

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const asArray = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (v === null || v === undefined ? '' : String(v).trim());

const ACTIVE = 'active';

/**
 * Every check is written as "<what passes>. FAILS if: <edge case>; <edge case>."
 * Both halves are already there; this only separates them so each can be stated
 * under the heading a reader needs it under.
 */
const splitCheck = (description) => {
  const text = str(description);
  const match = text.match(/\bFAILS?\s+if\s*:/i);
  // Trailing punctuation is stripped on BOTH paths, because every caller appends its
  // own full stop — leaving it produced "…a shipped service.." in the prompt.
  if (!match) return { passes: text.replace(/[.;,]+$/, ''), fails: '' };
  const at = text.indexOf(match[0]);
  return {
    passes: text.slice(0, at).trim().replace(/[.;,]+$/, ''),
    fails: text.slice(at + match[0].length).trim().replace(/^[\s:]+/, ''),
  };
};

// Only rules that COUNT are briefed (ruleScope.js): a disabled rule, or a
// scored rule the recruiter set to weight 0, is not a requirement of the role.
// A rule decided in code (deterministicRules.js) is not briefed either: the
// model is not asked it, cannot answer it, and any answer would be replaced —
// so telling it the requirement only invites reasoning that goes nowhere.
// An interview probe is not briefed either: it is a question for the
// interviewer that a resume cannot answer, never a criterion. ruleIsConsidered is false for
// it (ruleScope.js), so no section below can list one, whatever weight or hard_filter flag
// its row carries - a scorer that is never told about a probe cannot score one.
const decidedInCode = (rule) => rule.evaluator === 'deterministic' && isPlainObject(rule.predicate);
const rulesOfType = (rules, type) => asArray(rules).filter(
  (rule) => isPlainObject(rule) && rule.type === type && ruleIsConsidered(rule) && !decidedInCode(rule)
);

// A rule's text as one sentence: trailing punctuation is stripped on every path because the caller
// adds its own full stop (leaving it produced "…a shipped service.." in the prompt).
const sentence = (description) => {
  const text = str(description).replace(/[.;,]+$/, '');
  return text ? `${text}.` : '';
};

const fieldList = (rule) => {
  const fields = asArray(rule.field_targets).map(str).filter(Boolean);
  if (fields.length > 0) return fields.join(', ');
  return str(rule.field_target) || 'work_experience';
};

/**
 * @param {object} input
 * @param {object} [input.rubric]       compiled config — reads `rubric_dsl.rules`
 * @param {object} [input.jdAnalysis]   for role_context and one_liner
 * @param {object} [input.calibration]  { top, mid, weak } P0 anchors from the model
 * @param {boolean} [input.forScorer]   true for the copy the SCORING CALL reads. That call answers per-rule
 *                                      verdicts and outputs no score, so the SCORING CALIBRATION block,
 *                                      whose model-written anchors also restate years, is left out of it.
 *                                      The copy stored with the rubric keeps the block: rubricCompiler's
 *                                      freeze validation requires it.
 * @returns {string}
 */
function buildFinalEvaluationPrompt({
  rubric, jdAnalysis, calibration, forScorer = false,
} = {}) {
  const config = isPlainObject(rubric) ? rubric : {};
  const dsl = isPlainObject(config.rubric_dsl) ? config.rubric_dsl : {};
  const rules = asArray(dsl.rules);
  const jd = isPlainObject(jdAnalysis) ? jdAnalysis : {};
  const context = isPlainObject(jd.role_context) ? jd.role_context : {};
  const anchors = isPlainObject(calibration) ? calibration : {};

  const baseline = rulesOfType(rules, 'baseline');
  // The single most consequential line in this file: hard filters are those the
  // rubric actually marked as such, never "all of them".
  const hardFilters = baseline.filter((rule) => rule.hard_filter === true);
  const scored = baseline.filter((rule) => rule.hard_filter !== true);
  const p0 = rulesOfType(rules, 'p0');
  const redFlags = rulesOfType(rules, 'red_flag');

  const out = [];

  // ── 1. Who we are screening for ────────────────────────────────────────────
  const role = str(context.role) || str(jd.role) || 'this role';
  const seniority = str(context.seniority_level);
  const orgStage = str(context.org_stage);
  const archetype = str(context.archetype);
  const header = [`You are screening resumes for ${role.replace(/\.+$/, '')}.`];
  if (seniority) header.push(`Seniority: ${seniority}.`);
  if (orgStage) header.push(`Organisation stage: ${orgStage}.`);
  if (archetype) header.push(`Role archetype: ${archetype}.`);
  out.push(header.join(' '));

  const oneLiner = str(jd.one_liner);
  if (oneLiner) out.push(`SCREENING OBJECTIVE: ${oneLiner}`);

  // ── 2. Hard filters ────────────────────────────────────────────────────────
  // Each rule's whole check text appears once in this prompt. The scorer also reads it in the
  // SCORING RUBRIC json, so sections that only re-split the same text would be pure duplication.
  if (hardFilters.length > 0) {
    out.push([
      // No rule of this prompt talks about rejecting. A miss is recorded against the
      // rule (its own marks are withheld, in code) and the recruiter decides.
      'HARD FILTERS — must-have requirements. Answer each like any other rule; a miss is recorded against that rule and the recruiter decides.',
      ...hardFilters.map((rule, i) => `FILTER ${i + 1} [${rule.rule_id}] (${fieldList(rule)}): ${sentence(rule.description)}`),
    ].join('\n'));
  } else {
    out.push('HARD FILTERS: none.');
  }

  // ── 3. Scored requirements ─────────────────────────────────────────────────
  // Stated explicitly as non-disqualifying, because a scorer that reads them as
  // hard filters rejects on them.
  if (scored.length > 0) {
    out.push([
      'SCORED REQUIREMENTS — each is fully evaluated; a miss costs only its own marks.',
      ...scored.map((rule, i) => `REQUIREMENT ${i + 1} [${rule.rule_id}] (${fieldList(rule)}): ${sentence(rule.description)}`),
    ].join('\n'));
  }

  // ── 4. P0 signals ──────────────────────────────────────────────────────────
  if (p0.length > 0) {
    out.push([
      // Not "weights sum to 100": the signals shown here exclude any rule decided in code, so they do not.
      'P0 SIGNALS — what separates a strong hire from an adequate one (weight shown per signal).',
      ...p0.map((rule) => `[${rule.rule_id}] weight ${rule.weight === null || rule.weight === undefined ? 0 : rule.weight} (${fieldList(rule)}): ${str(rule.description)}`),
    ].join('\n'));
  }

  // ── 5. Red flags ───────────────────────────────────────────────────────────
  if (redFlags.length > 0) {
    out.push([
      'RED FLAGS — list one only when its pattern is in this resume, with a quote. A red flag never decides a candidate by itself.',
      ...redFlags.map((rule) => `[${rule.rule_id}] (${fieldList(rule)}): ${sentence(rule.description)}`),
    ].join('\n'));
  }

  // ── 7. Calibration ─────────────────────────────────────────────────────────
  // Not in the scorer's copy (forScorer): the scorer outputs no score, so the anchors steer nothing it
  // writes, and the model-written ones carry years ("Shows 7-10 years of backend engineering"), a second
  // years signal beside the computed one. The stored copy keeps the block.
  const top = str(anchors.top);
  const mid = str(anchors.mid);
  const weak = str(anchors.weak);
  if (forScorer) {
    // nothing
  } else if (top || mid || weak) {
    out.push([
      'SCORING CALIBRATION:',
      `P0 score 80–100: ${top || 'the candidate matches the highest-weighted P0 signals with owned, evidenced outcomes.'}`,
      `P0 score 50–79: ${mid || 'the candidate meets some P0 signals, with contribution rather than ownership on the rest.'}`,
      `P0 score below 50: ${weak || 'the candidate clears the filters but shows little evidence against the P0 signals.'}`,
    ].join('\n'));
  } else {
    // The compiler validates for a calibration section; a rubric that lost its
    // anchors still gets comparable scoring rather than none.
    out.push([
      'SCORING CALIBRATION:',
      'P0 score 80–100: strong, owned, evidenced outcomes against the highest-weighted P0 signals.',
      'P0 score 50–79: partial P0 evidence, or contribution language where ownership was required.',
      'P0 score below 50: filters cleared but little evidence against the P0 signals.',
    ].join('\n'));
  }

  // ── 8. Strengths ───────────────────────────────────────────────────────────
  // Without this section the scorer reports only failures and red flags, and a
  // recruiter reads a list of what was wrong and a number. Strengths are
  // evidence-bound like every other claim: one with no quote behind it is not a
  // strength.
  out.push(
    'STRENGTHS — record what this person is genuinely good at, not only what they lack. For every requirement '
    + 'or P0 signal the candidate clearly meets, state the strength in one plain sentence and attach the resume '
    + 'text that shows it. A strength with no supporting quote must not be reported. Report strengths even when a '
    + 'hard filter is not met: a person can miss one requirement and still be strong elsewhere, and hiding that '
    + 'turns a screening result into an argument rather than an assessment.'
  );

  // ── 9. Method and the absolute rule ────────────────────────────────────────
  // Every rule is answered, whatever any single answer is. Asking for the P0 signals only "for candidates
  // who passed" would let a literal model skip them after a miss and leave rules uncovered.
  // Absence is a fail; needs_review is only for text that cannot be read.
  out.push(
    'METHOD: answer every rule above for this candidate (hard filters, scored requirements and P0 signals), '
    + 'whatever any single answer is; then note the red flags you actually see; then record strengths. Never infer '
    + 'evidence that is not in the resume: plain absence is fail; needs_review is only for a passage you cannot '
    + 'read or that contradicts itself.'
  );

  out.push(
    'ABSOLUTE EVALUATION RULE: this is not a competition. Judge this one candidate against the rule text only: '
    + 'no curve, no quota, no ranking against anyone else, and never soften or harden a verdict to reach or avoid any overall result. '
    + 'The server computes the score and the band from your verdicts.'
  );

  return out.filter(Boolean).join('\n\n');
}

module.exports = { buildFinalEvaluationPrompt, splitCheck };
