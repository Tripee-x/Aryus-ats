/**
 * Re-weight rules the job description itself called optional.
 *
 * Runs once per compile, after consensus, on the reconciled config — so it acts
 * on the rubric that will actually judge people rather than on any single build.
 *
 * DEMOTED, NOT REMOVED. An optional capability is still a differentiator: a
 * candidate who has it should out-rank one who does not. What it may not do is
 * outweigh something the employer stated as a requirement, or cost a candidate
 * more than the requirements they did meet. So it is moved to the bottom of the
 * scored set rather than deleted.
 *
 * WEIGHTS ARE A SHARE, SO TAKING FROM ONE GIVES TO THE OTHERS. p0 weights are
 * rescaled downstream, which means demoting the optional rule automatically
 * raises every stated requirement's share of the score. That is the intended
 * effect and it is why nothing is redistributed by hand here.
 */

'use strict';

const { optionalFragments, matchRuleToFragments } = require('./optionalSignals');

/**
 * The floor an optional rule is moved to.
 *
 * The lowest weight already present in the set, minus a nudge so it sorts below
 * a stated requirement of equal size. Never below 1: zero would make the rule
 * unscoreable and silently delete a real signal, which is a different bug.
 */
function demotedWeight(weights) {
  const scored = weights.filter((w) => Number.isFinite(w) && w > 0);
  if (scored.length === 0) return 1;
  const lowest = Math.min(...scored);
  return Math.max(1, Math.round(lowest * 0.5));
}

/**
 * @param {object} config    the reconciled rubric config, mutated in place
 * @param {string} jdText    the description the rules were compiled from
 * @returns {{rule_id: string, from: number, to: number, phrase: string, matched: string[]}[]}
 */
function demoteOptionalSignals(config, jdText) {
  const fragments = optionalFragments(jdText);
  if (fragments.length === 0) return [];

  // Weights live in two places: scoring_rubric.p0_weights, and rubric_dsl.rules,
  // which is what the scorer actually reads. Both must be written. Changing only
  // the first is invisible: the compile succeeds and the scored rubric is
  // unchanged. The test uses a config shaped like a stored one for this reason.
  const dsl = Array.isArray(config?.rubric_dsl?.rules) ? config.rubric_dsl.rules : [];
  const p0 = demotePool({
    entries: [
      ...(Array.isArray(config?.scoring_rubric?.p0_weights) ? config.scoring_rubric.p0_weights : []),
      ...(Array.isArray(config?.p0_weights) ? config.p0_weights : []),
    ],
    textKey: 'signal',
    dslRules: dsl.filter((r) => r && r.type === 'p0'),
    fragments,
    jdText,
  });

  // The graded must-haves, the same way. An optional item the compile wrote as a
  // must-have ("Python or R for analysis is a plus") would be counted by the
  // must-have credit floor as a requirement, and a strong analyst without it would
  // be capped at Baseline. It is marked here, and scoreModel leaves a marked rule
  // out of the floor. Knockouts are not touched: they are gates, and carry no
  // weight.
  const mustHaves = demotePool({
    entries: (Array.isArray(config?.scoring_rubric?.baseline_checks) ? config.scoring_rubric.baseline_checks : [])
      .filter((c) => c && typeof c === 'object' && !c.reject_if_missing),
    textKey: 'check',
    dslRules: dsl.filter((r) => r && r.type === 'baseline' && !r.hard_filter),
    fragments,
    jdText,
  });

  return [...p0, ...mustHaves];
}

/**
 * Demote the optional rules of ONE scored pool, in both copies.
 */
function demotePool({ entries: weights, textKey, dslRules, fragments, jdText }) {
  if (weights.length === 0 && dslRules.length === 0) return [];

  // Which rules the description itself calls optional — decided once per copy,
  // before any weight moves, so the floor below is computed from the STATED
  // rules only.
  const entryMatch = new Map();
  for (const entry of weights) {
    if (!entry || typeof entry !== 'object') continue;
    const match = matchRuleToFragments({ text: entry[textKey], quote: entry.jd_quote }, fragments, jdText);
    if (match) entryMatch.set(entry, match);
  }
  // The dsl copy of a rule takes the SAME reading as its scoring_rubric twin.
  const matchById = new Map([...entryMatch].filter(([e]) => e.rule_id).map(([e, m]) => [e.rule_id, m]));
  const ruleMatch = new Map();
  for (const rule of dslRules) {
    const match = (rule.rule_id && matchById.get(rule.rule_id))
      || matchRuleToFragments({ text: rule.description, quote: rule.jd_quote }, fragments, jdText);
    if (match) ruleMatch.set(rule, match);
  }

  // The floor sits below the lightest STATED signal. Below the lightest signal of
  // any kind would not be enough: an optional rule that is already the lightest,
  // or tied with it, would be left level with requirements the employer did state.
  // An optional rule already below every stated one is left where it is: moving it
  // would churn the weight for no change in ranking.
  const weightOfItem = (w) => Number(w?.weight);
  const isScored = (w) => Number.isFinite(w) && w > 0;
  const stated = [
    ...weights.filter((e) => e && !entryMatch.has(e)),
    ...dslRules.filter((r) => !ruleMatch.has(r)),
  ].map(weightOfItem).filter(isScored);
  const everything = [...weights, ...dslRules].map(weightOfItem).filter(isScored);
  const floor = demotedWeight(stated.length > 0 ? stated : everything);
  const demotions = [];

  // The reading is recorded on every matched rule, whether or not its weight
  // moves. scoreModel keys the must-have credit floor on this mark, so a rule the
  // compile had already made light (3.8 next to stated must-haves at 7.5, floor 4)
  // must carry it too, or it keeps counting as a requirement and still caps the
  // candidate. `from` equal to the rule's weight means the weight was left where
  // it was.
  const markOptional = (item, current, match) => {
    item.demoted_as_optional = {
      from: Number.isFinite(current) ? current : null,
      because: (match.phrase || '').slice(0, 160),
    };
  };

  for (const [entry, match] of entryMatch) {
    const current = Number(entry.weight);
    if (!Number.isFinite(current) || current <= floor) { markOptional(entry, current, match); continue; }

    demotions.push({
      rule_id: entry.rule_id || null,
      from: current,
      to: floor,
      phrase: match.phrase,
      matched: match.shared,
    });
    entry.weight = floor;
    // Recorded ON the rule, so the reason travels with the rubric into storage
    // and the recruiter can see the compiler made a judgement rather than the
    // model simply rating it low.
    markOptional(entry, current, match);
  }

  // The compiled rules carry their own copy of the weight, and that copy is what
  // the scorer reads. Matched by rule_id where there is one, by text otherwise.
  const demotedIds = new Set(demotions.map((d) => d.rule_id).filter(Boolean));
  for (const [rule, match] of ruleMatch) {
    const current = Number(rule.weight);
    if (!Number.isFinite(current) || current <= floor) { markOptional(rule, current, match); continue; }

    const byId = rule.rule_id && demotedIds.has(rule.rule_id);
    if (!byId) {
      demotions.push({
        rule_id: rule.rule_id || null,
        from: current,
        to: floor,
        phrase: match.phrase,
        matched: match.shared,
      });
    }
    rule.weight = floor;
    markOptional(rule, current, match);
  }

  return demotions;
}

module.exports = { demoteOptionalSignals, demotedWeight };
