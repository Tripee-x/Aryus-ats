# Eval fixtures

## `audit-2026-09-29/`: a recorded scoring run, frozen

Everything needed to prove a screening or report fix against five recorded candidates
**without a single model call** (`docs/ATS_SCORING_STRATEGY.md` section 7).

**Everything here is fictional.** Rohan Fablewala, Vikram Mythanpur, Sneha Samplekar, Ananya Fictowala and Karan Exampuri are invented
candidates; their employers and the hiring company, Wrenlow Parcels, do not exist. E-mail addresses use the reserved
`example.test` domain and phone numbers start with 00000, which is never assigned. Schools and personal projects are invented too;
certificates and product names are real public ones.
The files hold *decrypted* values on purpose (the app stores them encrypted).
Never add a real candidate to this pack, and never write a key into it.

### What is in the pack

| File | What it is |
|---|---|
| `job.json`, `jd.txt` | The Wrenlow Parcels "Senior Software Engineer" job (id `27a76cf2-…`): title, description, min/max years (7 / 10), required and preferred skills. |
| `rubric.json` | The frozen `RubricVersion` (id `72ceb942-…`, v1) with every column: `rubricDsl` (`rubric_dsl`, `scoring_rubric`, `scoring_config`, `final_evaluation_prompt`), `consensusJson`, `warnings`, and its 16 `RubricRule` rows, including the disabled datastore rule. |
| `candidates/<slug>.json` | One per candidate (`rohan`, `vikram`, `sneha`, `ananya`, `karan`): the resume text **as the app stored it** (`Application.resumeText`, not re-extracted), the stored parsed facts (`parsedResumeJson`), the `CandidateScore` row with every column (`summaryJson`, `reasoning`, `lensJson`, metrics, gate, second opinion ...) and its `EvidenceItem` rows (verdict, verified quote, verification level, evaluator). |
| `expected-truth.json` | The line-by-line truth per candidate x rule: the ACCEPTED verdicts, expected years from dates, hard-filter expectation, red-flag expectation and a one-line reason. **`signedOff` is `false`**: it is a draft until a second person has checked it. |
| `clause-verdicts.json` | Hand-written grades (stubs, not model output) for the keyword rules whose clause the model now grades. |

Application ids: Rohan `2b6efcdf`, Vikram `1ac23b0d`, Sneha `9bc309d5`, Ananya `72d1bd00`, Karan `4740b491`.
Stored scores at the time of recording (p0Score / realised): Rohan 89/89, Vikram 66/66, Sneha 61/61,
Ananya 0/6, Karan 0/0.

### The replay harness

`server/evals/replayAudit.js` (tests: `replayAudit.test.js`):

```bash
cd server
node evals/replayAudit.js                 # a table per candidate: replay vs expected-truth, plus "replay == stored"
node evals/replayAudit.js --pdf /tmp/out  # also writes the stored-row report PDF for each candidate
NODE_ENV=test node --test evals/replayAudit.test.js
```

```js
const { loadAuditFixtures, reportModelFor, renderReportPdf, rescore, truthDiff, storedDiff } = require('./evals/replayAudit');
const result = await rescore('sneha');            // { p0Score, overallScore, classification, realised, perRule, experienceYears, summary, hardFilters, redFlags, ... }
const rows   = truthDiff('sneha', result);        // [{ slug, kind, key, expected, actual, status: 'ok' | 'mismatch', reason }]
const model  = reportModelFor('sneha');           // the report model from the STORED rows, as atsController.downloadCandidateReport builds it
```

`rescore(slug, opts)` runs the **real** screening runner (`createScreeningRunner(...).scoreApplication`) around
in-memory repositories: resume parsing, timeline, integrity scan, PII masking, evidence gate, deterministic rules,
hard-filter gate, second-opinion reconciliation, score model and recruiter summary are the code under test. Only the
model call is replaced, through the runner's existing `callModel` injection: no production file was changed. Options:
`now` (the frozen clock, default = when the candidate was scored), `facts: 'reparse' | 'stored'` (re-parse the
resume text with the CURRENT parser, the default, or start from the stored parsed facts), `rubric` (score against a
different rubric row), `extraMatches` (recorded verdicts for a rule the recorded model was never asked, e.g. one a later
change turns from deterministic to model-graded).

**What "recorded model output" means.** The app never stored the model's raw JSON. The replay rebuilds a scoring
response from what it did store: each rule's verdict and verified quote (`EvidenceItem`), the model's own headline
numbers (`modelReportedJson`), its reasoning, the lens and the verified red flags. The replay is exact for every
verdict, quote, score, gate, second opinion and review flag (`storedDiff` checks 26 stored columns and found no
difference at the time of recording). Not stored, so not replayed: the model's per-rule `note` sentences and its
`strengths` list. They only colour three summary fields (`oneLine`, `whyStrong`, `whyCautious`), which is why
`storedDiff` ignores exactly those. Rules decided in code (R1, the hard filter) have no recorded model verdict
by construction; the code decides them, which is what is replayed.

**Zero model calls, enforced three ways.** The model is a stub that answers only `RESUME_LENS` and `CANDIDATE_SCORE`
from the fixtures and throws on anything else; every provider key variable is blanked for the duration of a
`rescore`; the structuring fallback (the pipeline's one other model call) is not wired in.

**Determinism.** `Date` is frozen to `now` during a rescore (a role ending "Present" would otherwise read
differently every month), then restored.

### Truth table vs the code today

`truthDiff` compares the replay with `expected-truth.json`. `replayAudit.test.js` lists the current mismatches in
`KNOWN_MISMATCHES`: five, one per candidate, all because the JD asks for Python and no rule in the frozen rubric
checks it (`LANG-PYTHON`, shown as `actual: null`). A change that fixes a mismatch deletes its line (the test says so);
a new disagreement fails the suite; each known mismatch also runs as a `todo` test. A stored column that changes on
purpose goes in `INTENTIONALLY_CHANGED` with the reason.

### Changing the pack

The files are maintained by hand. The JD text appears in `jd.txt`, `job.json` and every `jd_quote` of `rubric.json`,
and resume lines are quoted in the evidence rows and in `clause-verdicts.json`: change all of them together.
`jdHash` in `rubric.json` is the SHA-256 of the job description. Then run
`NODE_ENV=test node --test evals/replayAudit.test.js`.
