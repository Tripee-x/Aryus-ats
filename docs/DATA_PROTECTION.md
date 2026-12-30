# Data protection — what the code does

An inventory of the mechanisms in this codebase that handle candidate data, each
with the file that implements it. This is an engineering description, not a
legal certification. Whether it satisfies DPDP Act 2023, GDPR, or any other
regime is a question for counsel.

## What a model sees

| Mechanism | Where | What it does |
|---|---|---|
| PII masking before every screening model call | `server/services/screening/piiMask.js` | Name → reversible `[[NAME]]` token (restored only on the recruiter-facing result). Email, phone, URLs, education institution → one-way redaction. Runs once at ingestion; every downstream step (compaction, evidence cards, lens, scoring, quote verification) uses the same masked text. |
| Demographic-level redaction | `server/services/compliance/pii.js` | Address/location and institution redaction shared with the masking layer. |
| Providers are off-region | `server/services/ai/providers.js` | DeepSeek (default), Kimi, Groq, OpenAI. All of them are outside India. |
| Masking for interviews and phone screening | `maskForInterview` in `server/services/screening/piiMask.js`, used by `server/controllers/interviewController.js`, `server/controllers/applicationController.js` and `server/services/voiceScreeningAIService.js` | The same redactions, plus PAN, voter card and passport numbers. The first name stays, so the interviewer can address the candidate. |
| **Not masked:** what a candidate types or says | `server/services/groq.js` | Chat answers, multiple-choice answers and speech go to the provider as given, for the next question and for the report. |
| **Not removed:** hidden text in a resume | `server/services/screening/integrityScanner.js`, `server/services/ingestion/integrityGate.js` | Sentences recognised as instructions to the screener are cut out before a model call. Other hidden text (tiny, or in the colour of the page) is flagged for the recruiter but still sent. |

## What is stored

| Mechanism | Where | What it does |
|---|---|---|
| Field-level encryption at rest | `server/db/encryption.js`, allowlist in `server/db/encryptedFields.js` | Resume text, parsed facts, questionnaire answers, evidence quotes, recruiter summaries, decision-log detail, notes and feedback are encrypted on write and decrypted on read through the Prisma extension in `server/db/client.js`. `scoreMetricsJson` is deliberately NOT encrypted: it carries rule ids and verdicts only. |
| Retention | `server/services/compliance/retention.js`, `server/scripts/retentionSweep.js` | `RETENTION_DAYS` (default 365, read only in `retention.js`). A candidate whose every application has been idle longer than that has resume content purged — text, parsed facts, answers, quotes, summaries, stored files — and an `ErasureLog` row written. The account survives (content mode). Run nightly: `0 3 * * * cd server && npm run retention:sweep` (`-- --dry` to list without changing). |
| Erasure on request | `server/controllers/erasureController.js` | `DELETE /api/candidate/me/data` (the candidate, signed in) and `DELETE /api/screening/candidates/:id/data` (hr_admin / super_admin). Identity mode: content purge plus name, email, phone, PAN, location and password anonymised. Logged in `ErasureLog` with who asked. |
| What survives an erasure | `retention.js` (`SCORE_CONTENT_FIELDS`) | `CandidateScore.classification`, `overallScore`, `p0Score`, `scoreMetricsJson` — numbers and rule verdicts, no text — so adverse-impact monitoring over past decisions still works. |

## What a rubric may do

| Mechanism | Where | What it does |
|---|---|---|
| Protected-attribute proxy scan | `server/services/compliance/proxyScanner.js` | Every compiled rule is scanned for proxies (institution tier, age, gender, caste/religion, and more). High-severity findings require a named acknowledgment to freeze. |
| Hard-filter block | `proxyScanner.blockingFindings`, enforced in `screeningRunner.freezeRubric` | A hard filter resting on a high-severity proxy cannot be frozen at all (422 `PROXY_BLOCKED`, logged as `rubric_freeze_blocked`). `PROXY_BLOCK_HARD_FILTERS=false` restores acknowledgment-only. |
| Evidence-quote verification | `server/services/screening/evidenceGate.js` | A verdict stands only if its quote traces to the candidate's own document (exact, or with a word-form slip). A quote the resume does not contain never becomes a rejection. |
| Hard filters re-checked server-side | `server/services/screening/hardFilterGate.js` | A rejection is never the model's word alone; an unsubstantiated Reject claim is demoted. |
| Adverse-impact monitoring | `server/services/compliance/adverseImpact.js`, wired in `screeningRunner.adverseImpactForJob` | Four-fifths rule over cohorts a recruiter recorded (`Application.cohort`, set from the candidate page). Cohorts are never inferred from a resume; small groups are marked unreliable. Shown on the rubric page once frozen. |

## Not covered by code

- **Independent bias audit.** The proxy scanner and adverse-impact check are the
  engine's own safeguards. No third party has audited them. That is an external
  engagement, not a feature.
- **Legal sign-off.** Nothing here asserts compliance with any statute.
