# Implementation details

## Configuration

Add these to the service environment; the inbox is the only required new setting.

| Variable | Default | Meaning |
| --- | --- | --- |
| `RESUME_INPUT_DIR` | Required | Inbox path; relative paths resolve from process working directory |
| `RESUME_RECURSIVE` | `false` | Include nested directories |
| `RESUME_POLL_MS` | `15000` | Delay between completed scans |
| `RESUME_STABLE_MS` | `3000` | Time between file size/mtime observations |
| `RESUME_MAX_BYTES` | `10485760` | Maximum input size, 10 MiB |
| `RESUME_CONCURRENCY` | `1` | Parallel files per process, maximum 4 |
| `RESUME_REQUEST_GAP_MS` | `1000` | Pause per processing slot between files |
| `RESUME_MAX_ATTEMPTS` | `3` | Maximum claimed processing attempts |
| `RESUME_SIMILARITY_THRESHOLD` | `0.65` | Minimum candidate/role cosine similarity |
| `RESUME_SCORE_THRESHOLD` | `0.60` | Minimum hybrid match score |
| `RESUME_ROLE_DEDUP_THRESHOLD` | `0.90` | Minimum role-description cosine for role reuse |

PDF, DOCX and legacy DOC are supported. Word extraction uses [word-extractor](https://github.com/morungos/node-word-extractor), including body text, headers, footers, text boxes and footnotes. Microsoft Word or LibreOffice is not required. Word temporary lock files (`~$...`) are ignored; extensions and file signatures must agree. Other formats fail as `UNSUPPORTED_FORMAT`. Image-only, empty, corrupt or encrypted/unreadable documents fail individually. OCR is not included. All supported documents are parsed in a child process with a 30-second deadline and 256 MiB V8 heap limit. Cleaned text over 45,000 characters is rejected rather than silently truncating professional evidence. The heap limit does not bound every native allocation; use container/OS memory limits for untrusted large-scale workloads.

## Architecture and storage

`cli.js` → folder scan/stable bounded read → SHA-256 job claim → format-specific parser in `document-child.js` → `extraction.js` → contact verification → `classifier.js` → transactional candidate/job save.

- `SemanticResumeRole`: 54 unique canonical roles from all 30 supplied taxonomy groups, plus discovered roles. Stores normalized unique name, semantic description, source, evidence terms, embedding JSON, model identity, content hash and timestamps. Repeated canonical roles merge their technology/responsibility contexts.
- `ParsedResumeCandidate`: role relation, name, nullable normalized email/phone, summary, original filename, unique resume hash, hybrid score, role source, audit metadata and timestamps. Separate from the existing `Candidate` login model because inbox resumes need neither a password nor an email. Everything is stored as plain text; values an older version encrypted are still readable with `ENCRYPTION_KEY`. Email is used for deduplication.
- `ResumeIngestionJob`: unique content hash, relative filename, status, attempts, retry time, renewable lease/token, safe error code and optional result relation. No raw resume text or file bytes are stored.

Successful repeated content is skipped before any model call. A distinct file with the same verified normalized email links to the first candidate as `DUPLICATE`; it does not overwrite the earlier profile. Without an email, only exact file-content duplicates are guaranteed to collapse. No fuzzy name/phone-based identity merging. Jobs and candidate changes commit together. Token-checked leases prevent stale workers from committing after takeover. Expired leases recover on later scans; exhausted interrupted jobs become terminal failures. Retryable provider errors back off 30 seconds, 60 seconds, etc., up to the configured attempt limit. SDK retries are also bounded to two retries per request with a 60-second request timeout. Cross-instance job claims coordinate through PostgreSQL; provider rate limits across multiple service instances still need deployment-level concurrency control.

## Prompt, schema and classification

`extraction.js` centrally defines `SYSTEM_PROMPT`, the complete JSON schema, and strict runtime validation. It requests JSON-object mode so it works with the service's configurable Groq model. The response must have exactly the ten requested fields: `candidateName`, `email`, `phoneNumber`, `currentOrPrimaryJobTitle`, `normalizedRole`, `workSummary`, `primarySkills`, `technologies`, `domainKeywords`, `yearsOfExperience`. Wrong types, extra/missing fields, missing role, incomplete output and malformed JSON are failures. Models must support JSON-object mode; unsupported configured models fail visibly.

The system prompt marks resumes as untrusted data, prohibits following embedded instructions and invented facts, prioritizes recent/repeated demonstrated responsibilities over titles and isolated tools, asks for a factual 2–4 sentence summary, and allows professions outside the controlled taxonomy. Resume text is sent in a separate JSON-encoded data message. Regex verification/fallback admits only contacts actually present in the text, lowercases/validates emails and normalizes phone punctuation while retaining an explicit country prefix. This is syntactic phone normalization, not country-specific numbering-plan validation. Prompt separation reduces injection risk but cannot guarantee factual model output; benchmark with real reviewed resumes before unattended operational use.

Embeddings reuse `lib/providers.getEmbeddings` and its existing OpenAI `text-embedding-3-small` model. Canonical inputs combine role name, technology context, typical responsibilities and domain/technical skills. Embeddings are cached in PostgreSQL, recomputed only for missing/changed canonical descriptions/model identity, in seed batches of 16. Candidate input combines normalized role, original title, summary, skills, technologies and domain keywords. It is embedded once per classification attempt. Discovery additionally embeds a reusable role description without candidate name/contact/employer fields. No pgvector extension is needed for this small taxonomy; cosine is computed in-process against stored vectors.

Hybrid score = `0.60 × nonnegative cosine + 0.25 × technology/domain coverage + 0.15 × normalized LLM-role agreement`. An existing role requires cosine ≥ 0.65, score ≥ 0.60, and either role agreement or at least half its evidence terms. These are configurable starting heuristics, **not calibrated probabilities**. The semantic floor limits accidental keyword matches; the stricter 0.90 role-to-role deduplication floor limits collapsing distinct professions. Calibrate all three thresholds on labeled in-domain and out-of-domain resumes. The automated tests use controlled vectors to verify decisions; they do not establish model accuracy at these thresholds.

If there is no accepted match, the proposed role loses common seniority prefixes and known Java-title variants. Exact normalized names are reused. The proposed description is compared against all current predefined and discovered role descriptions, reusing near-identical roles at the stricter threshold. Final compare/create uses a PostgreSQL transaction advisory lock and a unique normalized-name constraint to prevent concurrent discovered-role duplicates. Otherwise a `DISCOVERED` role is persisted. An indeterminate profession (mostly new graduates with no work history) is stored under the role `Fresher` rather than failing the resume or creating an invented role (it used to fail as `INSUFFICIENT_ROLE_EVIDENCE`).

Audit metadata retains top three ranked roles with cosine, skill coverage, agreement and hybrid score; decision path, model identities and configured thresholds; original title and extracted skills/experience. New roles have confidence 0 until an existing match can be scored; zero expresses absence of an established taxonomy match, not poor resume quality. This classifies occupational functions only; it does not score hiring suitability or make hiring decisions.

## Verification

```bash
npm test
npm run db:validate
```

Tests cover PLM-role examples, React/Node and SAP discovery, variant reuse, embedding cache, missing/invalid contacts, strict JSON, prompt/data separation, provider and embedding failures, duplicates, retries, expired/stolen leases, changing files, unsupported formats, actual PDF/DOC/DOCX parsing, header contacts, corrupt and blank documents, and CSV escaping/overwrite protection. Provider/ORM doubles keep tests offline; they do not prove live LLM injection resistance or actual PostgreSQL concurrency semantics.

For a complete staging smoke test: apply the schema and generate the client, configure an isolated inbox and staging DB/provider keys, place representative PDFs from each listed profession plus a blank PDF, and run `scan`. Inspect job statuses and exported CSV; check the stored top matches and tune thresholds against reviewed labels. Repeat the same files and verify candidate counts stay unchanged. Try a renamed byte-identical file and a different PDF with the same email. Start two workers against that staging inbox to verify real DB leases/duplicate constraints; interrupt one during processing and verify recovery after the five-minute lease expires. Credentials, schema deployment and billable live provider calls are separate from offline validation.

