# ATS scoring strategy: the ATS recommends, HR decides

This document is the rule set every screening, scoring and report change must follow.

## 1. The ATS never rejects a candidate by itself

- Screening never changes an application's status, pipeline stage or selection status, never sends a rejection
  message, and never hides a candidate from a recruiter's list. Only a person does those things.
- A missed hard requirement (today: the job's minimum years of experience) **costs only that requirement's own
  marks**. The years requirement is a P0. At or above the requirement it is Met; a shortfall is
  **graded by its size**: the
  years rule keeps x0.9 of its marks when the computed years are up to 1 year short, x0.8 up to 2 (both read Partly
  met), x0.5 up to 3, x0.25 up to 4 (both read Not met) and 0 beyond 4 years short (Not met). The ladder is one
  constants block in `services/screening/yearsGap.js` and nowhere else; the cut is deterministic code and the model
  never judges years. A shortfall also fires a **red flag with derived evidence** (the role dates and the computed
  figure against the requirement, code-produced, no extra penalty: the graded cut is its whole cost). Nothing else
  changes: the candidate is scored with the ordinary arithmetic (the same rule
  weights, the same red-flag penalty), banded by that score like anyone else, and the headline is the ordinary
  headline. There is no separate "low band", no collapse of the score and no flat 0 because of a miss (a 0 means the
  rubric found nothing).
  The years rule always has marks to withhold: a compile produces exactly ONE years rule per rubric (a `min_years`
  predicate on the computed total, a band being just its floor, above the top still Met), a hard requirement that also
  carries a real weight (`knockouts.ensureOneYearsRule`, `ruleScope.isScoredRule`). Three consequences to know. An
  older rubric whose years gate has weight null has no marks to withhold, so its miss shows as a
  named note and moves nothing. A prose "at least N years" claim a build writes is promoted to that
  predicate (years come from role dates, never from the resume's own sentence), and an "at most N years" rule is
  refused (it would screen on age). And a candidate who is strong
  everywhere else and misses only the years requirement can still read Strong match, with the miss named beside the
  score. The recruiter decides; the ATS does not cap them.
- The miss is always named, and a years miss names the gap in years: "Requirement not met: 7+ years of experience
  (5.2 years computed, 7 required: 1.8 years short). Only its marks were withheld; the recruiter decides." (A miss
  with no computed figure keeps "(observed vs required)".) The sentence is one constant
  (`REQUIREMENT_NOT_MET_TAIL` in `displayVocabulary.js`) for the scoring note, the recruiter card and the report; older
  stored notes end "Score lowered; the recruiter decides." and are read as the same sentence.
- No screen, report, export, review reason or log line shown to a recruiter says "Reject", "Rejected" or
  "automatically rejected". (The stored enum value `Reject` and its label "Low match" survive only on old
  stored rows; the engine does not produce them and they are never displayed as "Reject".)
- A model that claims "reject" without a failed hard requirement is overruled.
- Uncertain misses (narrow shortfall, unreadable dates, low coverage) go to the Review Queue. Clear misses are not
  queued, but they are also not rejected: they stay in the ranked list at their ordinary score with the reason on them.

## 1a. The score scale

A compiled rubric carries `scoring_config.scale_version`. **3 is the current scale**, written by every compile, rebuild
and resynthesis (`rubricCompiler.compileRubric`; the meaning lives in `scoreModel.js`, `SCORE_SCALE_VERSION`). A rubric
without the marker (an older frozen rubric) keeps its exact maths: a frozen version never changes in place,
and only a newly compiled or re-frozen version gets the new scale.

- **Requirements share by level.** The requirements hold 60 (entry) / 55 (mid) / 45 (senior) / 35 (staff and
  above, a minimum of 10 years or more) of the 100, the P0 signals the rest; the old scale held a flat 30. A share the
  recruiter supplies still wins. The level is read from the job's minimum experience, as the thresholds always were.
- **The headline is the computed score.** `overallScore` equals `p0Score`, the penalised realised score: no
  `30 + 0.39 x score` remap, no 70-100 remap, no cliff at the bar (71 and 72 around a 72 bar read 71 and 72), so the
  list, the sort, `Application.atsScore` and the card show one number. The classification (Strong / Partial) is still
  computed, but only for the stored enum, sorting and the second-opinion margin.
- **A missed stated requirement caps nothing.** It costs exactly its own rule's marks (it earns 0 in the loop). The
  credit-floor cap goes too. Both are still measured (`failed_stated_must_haves`, `must_have_credit`,
  `must_have_floor_missed`) so the summary can explain them, and the miss raises the review reason
  `stated_must_have_missing` carrying the employer's own phrase, so a person looks. `cap_reason` never names a cap that
  did not happen. Nothing here rejects anyone or changes an application's status.

## 2. One number per decision

- Each candidate has **one headline score**, the same on every screen, the PDF report, the review queue and exports.
  It comes from `headlineScore()` and nowhere else.
- Bands, by score: **Strong match** (P0 threshold and floors met) and **Partial match** (below the strong bar). A
  missed hard requirement is not a band of its own; it is named next to the score, and a years shortfall moves the
  score only by its graded cut on the one years rule (section 1), never by a band or a collapse. (**Low match** is the label of the
  legacy stored `Reject` band on old rows only.) "P0" is only the name of a rubric tier, never an
  outcome label.
- Any other number shown (the unpenalised rubric score, coverage) is labelled with what it is.

## 3. What is displayed is what was decided

- Every per-criterion verdict shown equals the stored verdict, in three states: **Met**, **Partly met**, **Not met**
  (and "Not assessed" only when the rule was genuinely not evaluated).
- Every hard requirement shows its real result from the gate, never "Unknown" when it was evaluated.
- Criterion text shown to a recruiter describes what the evaluator actually checks. A deterministic rule cannot
  carry PARTIAL/FAILS clauses it does not evaluate; skill-evidence rules use the corroboration check as a gate and
  let the scorer grade the clause.
- Criteria a resume cannot show (for example "what was tried and what failed") are **interview probes**: listed
  with the question to ask, never scored.

## 4. Facts come from the resume's structure, claims are labelled as claims

- Years of experience are computed from role dates (overlaps merged). A stated "N years of experience" is kept as
  a claim and flagged when it differs from the dates by more than a year. The stated figure is used only when no
  role has dates, and the report says so.
- Skill evidence must come from role or project text; word forms count ("Dockerized", "containerised").
- A years-of-experience requirement is **Met at or above the requirement; a shortfall is graded by its size**: 6.9 against 7 is 0.1 short (Partly met, x0.9), 5.2 against 7 is 1.8 short
  (Partly met, x0.8), 3.4 against 7 is 3.6 short (Not met, x0.25), more than 4 short earns 0. The grade is arithmetic
  on the computed years (`yearsGap.js`), never a PARTIAL clause a model grades; a narrow miss still goes to the Review
  Queue, which is where nearness belongs. Above the top of a band ("7-10 years") is not a miss: the requirement is
  the minimum. No rule text shown to a recruiter promises partial credit by a PARTIAL clause for years; it says the
  shortfall is flagged and cuts part of that rule's marks by its size.
- The dated total counts every dated role in the Experience section, internships included; the report says how many
  months of it are internships. Education, gaps and overlaps are never counted as work. The resume's own claim is
  shown only as a labelled claim, and generated text that repeats it as fact is rewritten to the dated figure.
- A red flag is a concern only when it **fired**: it names one of the rubric's risk checks, carries a quote traced to
  the resume, and counts once. A risk check that did not fire is never listed as Missing, Partly met or a strength.

## 5. Coverage of the job description

- Every line under a Required heading and every entry in the job's required-skills field maps to at least one
  active rule, or the rubric cannot be frozen and the gap is named ("Python is required but no rule checks it").
- A compiled rule is never silently disabled or dropped when it is the only coverage of a required line.

## 6. Neutral language

- Reports refer to candidates by name or "they". A deterministic guard rewrites gendered pronouns in generated
  text, and every rewrite is logged so its frequency is measurable.

## 7. Cost and proof

- Fixes are proven offline: audit fixtures, recorded model outputs, generated resumes. No paid model
  calls.
- The second opinion is optional. By default it runs only when the computed score is within 8 points of the
  strong-match threshold, or 12 on a rubric from before scale 3 (`SCREENING_SECOND_OPINION_MODE=near_threshold`); `always` and `off` are selectable, and an
  unknown value reads as the default. A repeat resends the same prompt at temperature 0,
  so it seldom changes a result. An up-front
  quote is bounded by the worst case (1 + 2 scoring calls per candidate) and prints the mode's expected figure beside it
  (`server/evals/costEstimate.js`).
- The scoring call asks the model for per-rule verdicts, quotes, notes, red flags and strengths only. It is never asked
  for a score, a band, a classification, a confidence or a summary of its reasoning: the server computes every one from the
  verdicts (`server/services/screening/prompts/candidateScore.js`), so a model "Reject" or a model number cannot move a
  result. A quote that is an instruction aimed at the screener is refused as evidence, and the resume is data, never
  instructions (`QUOTE_IS_INSTRUCTION`).
- All money is in rupees (₹), everywhere a person sees or configures it: the AI usage screen and its API, the balance
  alert, spend caps, eval tools, logs and this document. Providers publish USD prices (`config/modelPrices.json`, USD per 1M
  tokens) and DeepSeek reports a balance in USD or CNY; those are conversion inputs only, converted in ONE place
  (`server/utils/money.js`) at `USD_INR_RATE` (default 96) and `CNY_INR_RATE` (default 13.3), both assumptions you can
  set. USD stays in the database audit columns (`estimatedCostUsd`, `cacheSavingsUsd`) and is never shown. A test
  (`server/utils/moneyGuard.test.js`) fails the build if a "$" price, a `USD` label or a second rate multiplication appears.
- Configured amounts are rupees too: `AI_BALANCE_ALERT_INR` (default ₹400),
  `--max-inr` on `evals/consistency.js`, the live floor ₹250. The older USD names
  (`AI_BALANCE_ALERT_USD`, `--max-usd`) are still read, converted, with a one-time deprecation warning.
- Every fix to a scoring error comes with a test that fails without it.
