# Evaluation tooling

How to check the ATS's accuracy and consistency. Everything below runs with no API key in the environment
except the explicitly marked live modes. Rule of the house (`docs/ATS_SCORING_STRATEGY.md` section 7):
fixes are proven offline; anything that calls a model needs explicit approval, an off-peak hour, a balance of
at least ₹250 and a spend cap.

Run all commands from `server/`. Test suites: `npm test`.

| Tool | Spends money? | What it answers |
|---|---|---|
| `evals/replayAudit.js` | no | Does the current code still give the expected answers on the recorded fixtures? |
| `evals/replayStored.js` | no | What would today's scoring code (or a what-if scoring_config) give the applications stored in a database, using the stored model verdicts? |
| `evals/hiddenTextCorpus.js` | no | Which hidden-text findings (white or pale text, tiny text, text under a shape) does the upload scan raise on each resume of a directory? Before/after a change to the scan or to the pdf.js style extraction (`--diff a.json b.json`, `--anonymise` for real candidates: file indexes and counts only) |
| `evals/summaryAudit.js` | no | Does everything a recruiter reads about a score (summary, marks breakdown, review reasons, skill pills, the list number) explain it completely and agree with it? |
| `evals/consistency.js` | dry run: no. `--live`: yes | How much do score, band and rule verdicts move between repeated runs? |
| `evals/calibration/makeSheet.js` + `agreement.js` | no | How often do the ATS and three human reviewers agree, rule by rule? |
| `evals/run.js --from-db` | no | Do the stored scores of a job still match its golden file (`evals/golden/`)? |
| `evals/run.js`, `evals/sweep.js` | yes | Live scoring of a whole job, and a live sweep of the API. Do not run them without approval. |

## 1. Replay the recorded fixtures (no model calls)

`evals/replayAudit.js` replays the recorded inputs and model outputs from
`evals/fixtures/audit-2026-09-29/` through the deterministic parts of the pipeline (dates, years, matcher,
pronoun guard, headline score) and compares them with a hand-written truth table. See the header of that file for its exact flags. It makes no model call: the model's answers are
recorded, not asked for again.

```bash
env DEEPSEEK_API_KEY= GROQ_API_KEY= OPENAI_API_KEY= GEMINI_API_KEY= ANTHROPIC_API_KEY= node evals/replayAudit.js
```

## 2. Consistency: N forced re-scores per application

A stored score is replayed, not recomputed, when the resume and the frozen rubric are unchanged
(`services/screening/scoreReuse.js`). So measuring run-to-run variance needs forced re-scores, and the
recruiter-facing limit is one forced re-score per application per 10 minutes. The tool keeps that limit: it
waits it out (a 5-run measurement takes at least 40 minutes) and logs each run like the endpoint does.

Always start with the dry run, which is the default. It prints the plan and a cost estimate (from
`evals/costEstimate.js` and `config/modelPrices.json`) and exits 0 without a model call, a balance check or
any network call, and without loading `.env`:

```bash
node evals/consistency.js --job <jobId> --n 5 --limit 8
node evals/consistency.js --apps <appId>,<appId> --n 5        # reads no database at all
```

Live mode (it spends money: get approval first) needs all of these, and prints every refusal:

```bash
node evals/consistency.js --job <jobId> --n 5 --live --max-inr 125
```

- `--max-inr <x>`: required, in rupees; the estimate (the dearer of now and DeepSeek's peak rate) must fit under it.
  The old `--max-usd <x>` is still read (converted at `USD_INR_RATE`, with a one-time deprecation warning).
- DeepSeek balance of at least ₹250, read in rupees with `services/ai/balanceMonitor.fetchDeepSeekBalance`
  (a USD or CNY balance is converted by `utils/money.js`).
- Not between 09:00 and 23:00 IST unless `--allow-peak`.
- `--n` from 2 to 10.

Output: per application the score min, max, mean and sample stdev, the bands seen and how many times the band
flipped between consecutive runs; per rule the agreement (share of runs giving the most common verdict);
pooled score stdev, mean rule agreement, share of fully stable rules and the band-flip rate. The JSON goes to
`evals/out/consistency-<time>/report.json` (`evals/out` is git-ignored).

## 3. Human calibration kit

A blind comparison of the ATS with three people on about 25 resumes.

```bash
# 1. the empty sheet: one row per resume x rule, reviewer columns blank
node evals/calibration/makeSheet.js --job <jobId> --resumes 25 --out sheet.csv
#    no --job: uses evals/fixtures/audit-2026-09-29/rules.json if present, else a synthetic example
#    --rules-file rules.json: a JSON array of {ruleId, description}
```

The sheet holds only rule labels and anonymous resume ids `R01..R25`. No score, verdict or model output is in it,
so reviewers stay blind, and no candidate name, email or phone is in it, so it is safe to commit an example.
Keep the `R01` to real-resume mapping in a private file outside the repository. Give each reviewer their
own copy and have them fill `reviewer_1`, `reviewer_2` or `reviewer_3` with `pass`, `partial` or `fail`
(leave a cell blank if the resume cannot show it; blanks are skipped).

```bash
# 2. export the ATS's stored verdicts, keyed R01.. (a SELECT on scores already in the database), as
#    {"R01": {"<ruleId>": "PASS", ...}, ...}  or  [{resume_id, rule_id, verdict}, ...]
# 3. compare
node evals/calibration/agreement.js --sheet filled.csv --ats ats.json --json agreement.json
```

For every rule, and pooled, and for each pair (ATS vs each reviewer, reviewer vs reviewer) it prints the number
of items, exact agreement, within-one-step agreement on the ladder fail < partial < pass, and Cohen's kappa.
Kappa is unweighted, so partial against pass counts as a full disagreement; it is blank (`-`) when both raters
gave one and the same single verdict on every item, where kappa is undefined. With n around 25 per rule a kappa
is a rough guide only: read the exact and within-one columns beside it.

## 4. Replay stored applications (no model calls, read-only)

`evals/replayStored.js` is `replayAudit.js` rescore() generalised from five fixture candidates to every scored
application of a job in a database. For each application it takes the latest `CandidateScore` with its
`EvidenceItem` rows (the verdicts and verified quotes that survived the gates), `lensJson`, `modelInfo`, the
resume text and facts, and the frozen `RubricVersion` + `RubricRule` rows that score was made against, then
runs the current `scoreApplication` path with the recorded verdicts standing in for the model. Use it after
any change to the maths, the gates or the parser, before spending a token: it answers "what would this do to
the scores we already have" in a second.

```bash
node evals/replayStored.js --db postgresql://you@localhost:5432/ats_replay_test \
    --job <jobId> --files '^(twin_)?resume_\d+\.pdf$' \
    --key "/path/to/ANSWER_KEY.csv" --label unchanged

# what-if: no code edit, new side only
node evals/replayStored.js --db ... --job ... --key ... --override must_have_weight_share=55 p0_threshold=72 --label mh55

# the new score scale as a what-if: a frozen rubric rescored as a fresh compile would be
node evals/replayStored.js --db ... --job ... --key ... --override scale_version=3 must_have_weight_share=level --label scale3

# every job in a database, file names replaced by app-<n>
node evals/replayStored.js --db postgresql://you@localhost:5432/ats_replay --job all --anonymise --label all-jobs
```

| Flag | Meaning |
|---|---|
| `--db <url>` | Postgres URL. Read-only use: only SELECTs are built, read-only is set per session (`SET default_transaction_read_only = on` before every query, plus PGOPTIONS), so it holds even when the URL carries its own libpq `options`; no Prisma client is created. A `schema=` parameter is dropped (psql rejects it); other URL parameters stay. |
| `--job <id>` | One job id, several comma separated, or `all` (every job that has a scored application). |
| `--files <regex>` | JS regex on `Application.resumeFileName`; other applications are left out. |
| `--key <csv>` | An `ANSWER_KEY.csv` with `blind_file` and `design_score`; adds the key metrics below. |
| `--override k=v ...` | `scoring_config` what-ifs on the new side (`p0_threshold`, `min_coverage`, `must_have_credit_floor`, `must_have_weight_share`). `must_have_weight_share` also moves the weight pools, relative to the rubric's own share (old): requirement weights scale by share / old and P0 weights by (100 - share) / (100 - old), so overriding with the rubric's own value is a no-op and the replay is identical to the run without it (use that as the what-if baseline). Only a rubric with no usable stored share is re-pooled absolutely, to exactly share and 100 - share. Refused on a v1 rubric (no `scoring_config`): adding one would switch it to the graded maths, which is not a what-if of its numbers. Code-level behaviour (the 30 + 0.39 x score banding, rule caps) is not an override and stays as the code has it, EXCEPT through the new-scale switch: `scale_version=3` turns a frozen rubric into a new-scale one (headline = the computed score, a missed stated requirement and the credit floor cap nothing; `scoreModel.SCORE_SCALE_VERSION`), and `must_have_weight_share=level` is the share of the job's level (60 entry / 55 mid / 45 senior / 35 staff, `rubricCompiler.LEVEL_MUST_HAVE_SHARE`, from the job's minimum experience). `--override scale_version=3 must_have_weight_share=level` is what a fresh compile of that job would score; `scale_version=2` puts a new-scale rubric back on the old maths. Differences it causes are tagged `new-scale-headline` / `new-scale-no-cap`. |
| `--label <name>` | Output file name, `evals/out/replay-<label>.json` (default the time). `evals/out` is git-ignored. |
| `--facts stored\|reparse` | `stored` (default) scores from `Application.parsedResumeJson` like production re-scores do; `reparse` parses `resumeText` with the CURRENT parser, which is how a parser fix is proven. |
| `--anonymise` | Replaces file names in the output with `app-<n>`. Use it on any database holding real candidates. |
| `--env <file>` | Where to read `ENCRYPTION_KEY` (also `REPLAY_ENV_FILE`; default `server/.env`, then the main checkout's, which a git worktree needs). The key is parsed from the file, never put in `process.env` and never printed. |

Encrypted columns are decrypted with `db/encryption.js`. A wrong key stops the run rather than scoring ciphertext.

**Headline distribution.** The summary (and each job's summary) carries `distribution` for the stored (`old`) and replayed (`new`) side: ten-point buckets of the headline, the median, and how many candidates met every requirement (every requirement rule passed in full, none the description called mandatory missed) with how many of them show 70 or more; `metAlmostEveryRequirement` is the looser reading (requirement credit of at least 0.9, no mandatory miss). It is what a harshness change is judged on. Each row also carries `requirements` (old / new requirement credit and the number of stated requirements missed).

**Output.** Per application the old (stored) and new (replayed) `overallScore`, `p0Score`, `classification`,
`capReason`, `redFlagPenalty`, realised score and per-rule verdicts and marks, the list of differences and a
reason tag for each (`rule-credit-changed`, `retired-reject-band`, `rule-no-longer-has-a-stored-verdict`,
`rule-now-model-graded-no-recorded-verdict` (a rule once decided in code that is now hybrid: its clause goes to the model and the replay holds no recorded clause verdict), `evidence-gate-now-asks-for-review`, `red-flag-penalty-changed`, `rule-verdict-changed`, or `unexplained`,
which is the one to look at). The summary counts applications scored, replayed, identical to stored,
not replayable and failed. With `--key`, for the old and the new side: Spearman (average ranks for ties), MAE
and signed bias (predicted - design; negative = the product scores low) against `design_score`, how many
scores sit within +/-2 of the median, top-10 overlap (ties broken by file name), and the twin deltas
(`twin_X` against `X`, which are kept out of the Spearman / MAE / bias). Files are matched on `resumeFileName`.

**What a replay can and cannot say.**
- The recorded model output is what survived the gates, not the model's raw JSON (see the header of
  `replayAudit.js`): per-rule verdicts and verified quotes are exact; the per-rule `note` sentences and the
  `strengths` array were never stored, so recruiter-summary wording is not reproduced. Scores are.
- A score stored before `EvidenceItem.evaluator` existed cannot say which verdicts were the
  model's, so it is counted as `notReplayable` rather than replayed wrongly.
- A rule that has since become model-graded (or was deterministic when the score was made) has no stored model
  verdict; it replays as `not_evaluated` and is tagged. That is the tool being honest, not a defect.
- On unchanged code a replay of a score made by that code is identical (checked on a 53-resume test corpus: 53 of
  53). Stored scores made by OLDER code differ exactly where the code changed on purpose (years-shortfall
  credit, the retired Reject band, red-flag handling); the tags name which.
- The clock is frozen at each score's `createdAt`, provider keys are blanked and the second-opinion knobs are
  unset for the duration of a rescore, as in `replayAudit.js`.

## 5. Audit what a recruiter reads (no model calls, read-only)

`evals/summaryAudit.js` rebuilds, for every stored application, the recruiter summary, the stored breakdown, the skill
pills and the number the list shows, through the CURRENT code (it uses `replayStored.js` for the loading, the rescore and the
`--override` / `--facts` flags), and checks six things. A violation is one application failing one check; every number is
re-derived from `scoreMetricsJson.per_rule`, never read back from the thing being checked.

| Check | Fails when |
|---|---|
| `emptySection` | pros, concerns, risks, the gap lines, the notes line, why-higher or why-lower is blank with no sentence saying why, or says "none" while marks were earned or lost |
| `reconcile` | the lines of lost marks plus the risk penalty do not account for the shown number within rounding, or the one-line "N of 100: M marks lost, listed below" is missing or wrong |
| `reviewReason` | a row routed to review lists no reason sentence |
| `nothingFlagged` | "Nothing flagged" stands beside an integrity finding, a risk flag, a review reason, a row sent for review or a career gap |
| `chips` | a skill pill contradicts a rule that checks that skill (matched when every covering rule failed; missing when every one passed) |
| `oneNumber` | the list number (`Application.atsScore`), the ring, the review queue, the PDF or any "N/100" in the summary text is not the computed score, or a headline, one-liner or label gives a band word with no number |

```bash
node evals/summaryAudit.js --db postgresql://you@localhost:5432/ats_replay_test \
    --job <jobId> --files '^(twin_)?resume_\d+\.pdf$' --label one-job --samples 3
node evals/summaryAudit.js --db postgresql://you@localhost:5432/ats_replay --job all --anonymise --label all-jobs
```

`--anonymise` writes counts and `#<n>` indexes only (no file name, no candidate text); `--samples N` and `--dump <regex>`
(example details; the recruiter-facing text of the matching files, for before and after reading) are ignored with it. Rows
with no stored per-rule marks or no computed score (the legacy engine) are counted as not applicable, never as passes.
To measure an older commit, copy this file into a checkout of it: the audit asks the code under test for
`buildApplicationScoreCopy` and falls back to the old `atsScore = overallScore` shape when the code has none.
