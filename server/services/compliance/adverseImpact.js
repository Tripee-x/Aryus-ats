/**
 * Adverse-impact monitoring — the four-fifths rule.
 *
 * Compares selection rates across cohorts. If the lowest-selecting group's rate
 * is under 80% of the highest's, that is the threshold US enforcement guidance
 * treats as evidence of adverse impact, and it is the floor here too.
 *
 * TWO RULES THIS MODULE EXISTS TO ENFORCE:
 *
 * 1. Cohorts are RECRUITER-SUPPLIED, never inferred. Guessing gender from a first
 *    name or caste from a surname to "monitor bias" would mean building the exact
 *    classifier the monitoring is supposed to guard against, and would be wrong
 *    often enough to defame real people. If nobody supplied a cohort, there is
 *    nothing to analyse and this returns that plainly.
 *
 * 2. A ratio is NOT a verdict. Small groups swing wildly — one person in a group
 *    of three moves the rate by 33 points — so every result carries its sample
 *    size and is marked unreliable below a threshold. Reporting "0.4 — adverse
 *    impact" off two candidates would be statistically illiterate and would
 *    discredit the monitoring the first time someone checked.
 *
 * Engineering guidance, not legal advice.
 */

const FOUR_FIFTHS = 0.8;

// Below this, the ratio is arithmetic rather than evidence.
const MIN_RELIABLE_GROUP = 30;

/**
 * @param {Object<string, {selected: number, total: number}>} groups
 *   Recruiter-supplied cohort → counts. e.g. { female: {selected: 12, total: 100} }
 */
function fourFifthsAnalysis(groups) {
  const entries = Object.entries(groups || {}).filter(
    ([, v]) => v && Number.isFinite(Number(v.total)) && Number(v.total) > 0
  );

  if (entries.length < 2) {
    return {
      applicable: false,
      reason: 'Adverse impact needs at least two cohorts to compare. Nothing to analyse.',
      groups: [],
    };
  }

  const rates = entries.map(([name, v]) => {
    const total = Number(v.total);
    const selected = Number(v.selected) || 0;
    return {
      group: name,
      selected,
      total,
      rate: selected / total,
      reliable: total >= MIN_RELIABLE_GROUP,
    };
  });

  const highest = rates.reduce((a, b) => (b.rate > a.rate ? b : a));
  const lowest = rates.reduce((a, b) => (b.rate < a.rate ? b : a));

  // A zero top rate means nobody in any group was selected. That is not a
  // disparity — it is a batch where nobody cleared the bar, which the design
  // explicitly treats as a valid outcome.
  if (highest.rate === 0) {
    return {
      applicable: false,
      reason: 'No candidate in any cohort was selected, so there is no selection rate to compare.',
      groups: rates,
    };
  }

  const ratio = lowest.rate / highest.rate;
  const anyUnreliable = rates.some((r) => !r.reliable);

  return {
    applicable: true,
    ratio: Number(ratio.toFixed(3)),
    threshold: FOUR_FIFTHS,
    passesFourFifths: ratio >= FOUR_FIFTHS,
    highestGroup: highest.group,
    lowestGroup: lowest.group,
    groups: rates.map((r) => ({ ...r, rate: Number(r.rate.toFixed(3)) })),
    // Surfaced rather than hidden: a failing ratio on tiny groups is a prompt to
    // collect more data, not to conclude the system is biased.
    reliable: !anyUnreliable,
    caveat: anyUnreliable
      ? `At least one cohort has fewer than ${MIN_RELIABLE_GROUP} candidates. Treat this ratio as indicative only — small groups move a rate by tens of points with a single decision.`
      : null,
    interpretation:
      ratio >= FOUR_FIFTHS
        ? `The lowest-selecting cohort (${lowest.group}) is at ${Math.round(ratio * 100)}% of the highest (${highest.group}), which clears the 80% floor.`
        : `The lowest-selecting cohort (${lowest.group}) is at only ${Math.round(ratio * 100)}% of the highest (${highest.group}), below the 80% floor. This is a signal to investigate the rubric, not proof of discrimination.`,
  };
}

/**
 * Build the cohort counts from scored candidates plus a recruiter-supplied
 * cohort map. A candidate with no supplied cohort is EXCLUDED, never bucketed
 * into "unknown" and analysed — an inferred cohort is exactly what rule 1 forbids.
 */
function adverseImpactFromScores(scores, cohortByApplicationId, { isSelected } = {}) {
  const selected =
    isSelected || ((s) => s.classification === 'P0' || s.classification === 'Baseline');

  const groups = {};
  let unassigned = 0;

  for (const score of scores || []) {
    const cohort = cohortByApplicationId?.[score.applicationId];
    if (!cohort) {
      unassigned++;
      continue;
    }
    if (!groups[cohort]) groups[cohort] = { selected: 0, total: 0 };
    groups[cohort].total += 1;
    if (selected(score)) groups[cohort].selected += 1;
  }

  return {
    ...fourFifthsAnalysis(groups),
    unassignedCandidates: unassigned,
    note: unassigned
      ? `${unassigned} candidate(s) had no recruiter-supplied cohort and were excluded. Cohorts are never inferred.`
      : null,
  };
}

module.exports = { fourFifthsAnalysis, adverseImpactFromScores, FOUR_FIFTHS, MIN_RELIABLE_GROUP };
