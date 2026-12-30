/**
 * Borderline escalation.
 *
 * Most candidates are clearly in or clearly out, and a cheap model settles them
 * correctly. A minority sit on the line, and those are the ones where a wrong
 * call costs someone a job. This decides which is which, so the expensive model
 * runs on the few rather than on everyone.
 *
 * The economics only work in one direction: cheap-first then escalate. Running
 * the expensive model on everyone and "de-escalating" saves nothing.
 */

const { REVIEW_REASON } = require('./reviewReasons');

const asArray = (v) => (Array.isArray(v) ? v : []);
const isCodeDecided = (item) => Boolean(item) && String(item.evaluator || '').toLowerCase() === 'deterministic';

/**
 * What a repeat pass can and cannot change.
 *
 * The borderline second opinion resends the same prompt at temperature 0: two extra CANDIDATE_SCORE
 * calls in the default configuration. Measured on 301 second opinions, the reconciled rules differed
 * for one candidate. It earns its price only where a repeat could actually move something, so these
 * signals, which a repeat cannot move, do not buy it:
 *
 *   - a rule decided in code (evaluator 'deterministic') that came back needs_review: the parser
 *     never recovered the field, and no model call supplies it;
 *   - a hard filter unproven for that same reason (HARD_FILTER_FIELD_UNESTABLISHED) and the thinness
 *     ratio computed from it (THIN_HARD_FILTER_PROOF);
 *   - a rule the gate sent to a person because the scorer's matched clause contradicted its verdict
 *     (CLAUSE_CONTRADICTS_VERDICT): a model that contradicts itself at temperature 0 does so again;
 *   - a hard filter failed by arithmetic (HARD_FILTER_FAILED on a code-decided rule): see
 *     hardMissDecidedByCode.
 *
 * Everything a repeat can change still counts: a quote that did not trace, a model-judged rule left
 * unsettled, the model's own low confidence or flag, a hard filter it never answered or passed without
 * a quote, an identity mismatch, and a computed score near the threshold.
 */
// QUOTE_IS_INSTRUCTION is here because the resume carries the instruction whatever the model does, and the
// same prompt at temperature 0 quotes it again.
const FUTILE_RULE_REASONS = Object.freeze([REVIEW_REASON.CLAUSE_CONTRADICTS_VERDICT, REVIEW_REASON.QUOTE_IS_INSTRUCTION]);

/** rule ids whose needs_review a repeat cannot change. */
function resampleFutileRuleIds(evidenceItems) {
  const out = new Set();
  for (const e of asArray(evidenceItems)) {
    if (!e || !e.rule_id || String(e.verdict || '').trim().toLowerCase() !== 'needs_review') continue;
    const reasons = asArray(e.review_reasons);
    const contradictionOnly = reasons.length > 0 && reasons.every((c) => FUTILE_RULE_REASONS.includes(c));
    if (isCodeDecided(e) || contradictionOnly) out.add(e.rule_id);
  }
  return out;
}

/** Hard-filter gate reasons a repeat could still change. */
function gateSignalIsFixable(reason, itemsByRule) {
  switch (reason && reason.code) {
    case REVIEW_REASON.HARD_FILTER_NOT_EVALUATED:
    case REVIEW_REASON.HARD_FILTER_PASS_WITHOUT_QUOTE:
    case REVIEW_REASON.HARD_FILTER_AMBIGUOUS_EVIDENCE:
    case REVIEW_REASON.UNSUBSTANTIATED_REJECT:
      return true;
    case REVIEW_REASON.HARD_FILTER_FAILED:
      return !isCodeDecided(itemsByRule.get(reason.rule_id));
    default:
      // HARD_FILTER_FIELD_UNESTABLISHED (data the parser never recovered) and THIN_HARD_FILTER_PROOF (a ratio
      // of the others) move only if one of the fixable ones does.
      return false;
  }
}

/**
 * The first pass, restricted to what a repeat could change, in the shape isBorderline reads.
 * `pass` is one scoring pass ({ gated, preGate, evidenceItems }); `computedScore` the P0 score computed from it.
 */
function borderlineViewOf(pass, computedScore) {
  const p = pass || {};
  const gated = p.gated || {};
  const preGate = p.preGate || {};
  const items = asArray(p.evidenceItems);
  const itemsByRule = new Map(items.filter((e) => e && e.rule_id).map((e) => [e.rule_id, e]));
  const futile = resampleFutileRuleIds(items);
  const gateFixable = asArray(gated.review_reasons).some((r) => gateSignalIsFixable(r, itemsByRule));
  // preGate is the answer after the evidence gate and before the hard-filter gate: the model's own confidence
  // and flag, plus whatever the evidence gate lowered (identity, unknown rule id, a quote that did not trace).
  const lowConfidence = String(preGate.confidence || '').toLowerCase() === 'low' || gateFixable;
  return {
    ...gated,
    needs_human_review: preGate.needs_human_review === true || gateFixable,
    confidence: lowConfidence ? 'low' : (gated.confidence === 'low' ? 'medium' : gated.confidence),
    field_matches: asArray(gated.field_matches).filter((m) => !(m && futile.has(String(m.rule_id || '').trim()))),
    overall_score: computedScore,
  };
}

/**
 * True when the candidate missed a hard requirement by arithmetic (a rule decided in code). That miss is settled:
 * a repeat of the scorer's judgement cannot change it, so it is not a reason to buy a second opinion. It says
 * nothing about the score's distance from the P0 threshold: the miss only withholds its own rule's marks and the
 * band follows the ordinary score, so the pipeline still escalates a score near the threshold.
 */
function hardMissDecidedByCode(pass) {
  const p = pass || {};
  const gated = p.gated || {};
  const itemsByRule = new Map(asArray(p.evidenceItems).filter((e) => e && e.rule_id).map((e) => [e.rule_id, e]));
  return asArray(gated.review_reasons).some(
    (r) => r && r.code === REVIEW_REASON.HARD_FILTER_FAILED && isCodeDecided(itemsByRule.get(r.rule_id))
  );
}

/** A candidate is borderline when the result is close to a boundary or unsure. */
function isBorderline(result, { lowerBand = 45, upperBand = 70 } = {}) {
  if (!result) return false;

  // Already flagged: a human is involved either way, so a better second opinion
  // is worth buying before their time is spent.
  if (result.needs_human_review) return true;

  if (String(result.confidence || '').toLowerCase() === 'low') return true;

  // Any unsettled verdict on a rule means the first pass could not decide.
  // `partial` is not unsettled: it is a decided half-credit verdict, and the
  // scoring prompt makes it the expected reading for near-miss evidence. Counting
  // it here would escalate nearly every candidate (measured: 10 of 10 on one job,
  // including an 89 and a 35) and double scoring spend for people nowhere near a
  // boundary.
  const matches = Array.isArray(result.field_matches) ? result.field_matches : [];
  if (matches.some((m) => String(m?.match || '').trim().toLowerCase() === 'needs_review')) {
    return true;
  }

  // Numerically near the classification boundary.
  const score = Number(result.overall_score);
  if (Number.isFinite(score) && score >= lowerBand && score <= upperBand) return true;

  return false;
}

/**
 * Why this candidate was escalated — recorded so the extra spend is auditable
 * and so a threshold that escalates everyone is visible rather than silent.
 */
function escalationReason(result, bands) {
  if (!result) return null;
  if (result.needs_human_review) return 'flagged for human review on the first pass';
  if (String(result.confidence || '').toLowerCase() === 'low') return 'first pass was low confidence';

  const matches = Array.isArray(result.field_matches) ? result.field_matches : [];
  const unsettled = matches.filter((m) => String(m?.match || '').trim().toLowerCase() === 'needs_review');
  if (unsettled.length) return `${unsettled.length} rule(s) were left unsettled by the first pass`;

  const score = Number(result.overall_score);
  const { lowerBand = 45, upperBand = 70 } = bands || {};
  if (Number.isFinite(score) && score >= lowerBand && score <= upperBand) {
    return `score ${score} sits in the borderline band ${lowerBand}-${upperBand}`;
  }
  return null;
}

/**
 * Reconcile the same rule's verdict from two independent scoring passes.
 *
 * WHY ADJACENT VERDICTS ARE NOT A DISAGREEMENT
 *
 * The verdicts sit on a ladder: fail < partial < pass. A one-step difference is a
 * shading judgement about the same underlying finding: both passes agree the
 * evidence is there, they differ on how completely it satisfies the rule. The
 * rule still counts as judged. Treating any difference as unresolved would lose
 * real information: measured, it took one strong candidate's coverage from 1.00
 * to 0.60 and into the review queue over pass-versus-partial shading alone.
 *
 * WHICH READING WINS. Taking the lower of the two is only "conservative" if the
 * second pass is a better judge. When both passes are the same model resampled,
 * it is a ratchet: two noisy samples, keep the minimum, and every candidate
 * drifts down with no change to their resume. So the reading whose quote verified
 * wins; when both did (or neither), the first pass stands and the disagreement is
 * recorded. The second pass is a check, not a second sample to take the min of.
 *
 * A two-step difference, `pass` against `fail`, is a real contradiction. The two
 * passes cannot both be describing the same resume correctly, and nothing in the
 * evidence lets us pick. That is genuine uncertainty and becomes `needs_review`,
 * which costs coverage rather than points.
 *
 * `needs_review` against a decided verdict is not a contradiction either. It most
 * often means one pass produced a quote that failed verification while the other
 * produced one that traced. The decided verdict is the better-evidenced of the two,
 * so it wins.
 */
const VERDICT_RANK = Object.freeze({ fail: 0, partial: 1, pass: 2 });

const reconcileVerdict = (a, b, { aVerified = null, bVerified = null } = {}) => {
    const x = String(a || '').trim().toLowerCase();
    const y = String(b || '').trim().toLowerCase();

    if (x === y) return { verdict: x, disagreed: false };

    const rx = VERDICT_RANK[x];
    const ry = VERDICT_RANK[y];

    // One pass could not decide. The decided one is better evidenced.
    if (rx === undefined && ry === undefined) return { verdict: 'needs_review', disagreed: false };
    if (rx === undefined) return { verdict: y, disagreed: false };
    if (ry === undefined) return { verdict: x, disagreed: false };

    // Adjacent on the ladder — a shading difference. The better-evidenced reading
    // wins; on a tie the first pass stands. `softened` records that the passes
    // shaded differently, whether or not the verdict moved.
    if (Math.abs(rx - ry) === 1) {
        const useSecond = bVerified === true && aVerified !== true;
        return { verdict: useSecond ? y : x, disagreed: false, softened: true };
    }

    // pass vs fail. A real contradiction, and nothing here can settle it.
    return { verdict: 'needs_review', disagreed: true };
};

module.exports = {
  isBorderline, escalationReason, reconcileVerdict, VERDICT_RANK,
  borderlineViewOf, hardMissDecidedByCode, resampleFutileRuleIds,
};
