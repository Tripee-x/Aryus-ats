# Standalone resume parsing service

Run this folder by itself. It has its own npm package, dependencies, environment configuration and PostgreSQL schema. You can copy `resume-service` into another repository or machine. It does not import or start anything from `server` or `client`.

It watches your resume folder, extracts details with an AI provider, classifies roles using embeddings, saves results and exports `Role | Work Summary | Phone Number | Email` as CSV. Accepts PDF, Word `.docx`, and legacy Word `.doc` files. There is no UI or HTTP server.

## One-time setup

You need Node.js 22.13 or newer, a dedicated PostgreSQL database, and a Groq, DeepSeek or OpenAI key.

From the repository root:

```bash
cd resume-service
npm ci
cp .env.example .env
```

Edit `.env`: set `DATABASE_URL`, `RESUME_INPUT_DIR` and at least one provider key. Without `OPENAI_API_KEY` there are no embeddings, so roles are matched without them. `.env` is gitignored.

**Candidate details are stored as plain text.** This service does not encrypt names, phone numbers or summaries, so restrict access to its database.

Create the PostgreSQL database first, then create its three service tables:

```bash
npm run db:setup
npm run db:generate
```

Use a dedicated database. Do not run this reduced schema's `db push` against the main application's database. Dependency installation and tests do not deploy schema changes.

## Run only this service

From `resume-service`:

```bash
npm start
```

Save complete PDF or Word resumes in `resume-service/inbox` or your configured folder. Files are picked up automatically and never moved or deleted. For large files, copy as `.part` and rename to `.pdf`, `.docx`, or `.doc` when copying finishes. Ctrl+C stops new work and drains current processing.

## Other commands

```bash
npm run scan
npm run status
npm run export -- ./exports/candidates.csv
npm run retry-failed
npm test
```

- `scan`: process once, suitable for scheduled jobs.
- `status`: job counts grouped by status and error code.
- `export`: create a new CSV with the four requested columns.
- `retry-failed`: reset terminal failures for the next scan.
- `test`: offline tests including actual PDF and Word parsing; no provider or database calls.

Export directories must exist. Exports never overwrite existing files; use a new filename each time. Restrict access to candidate exports and keep them outside the inbox. Discard partial output if an export fails. Scan exits with code 2 when files failed or were deferred, 1 on fatal errors, and 0 on a completed pass.

The service reads its own `.env`; OS environment variables take precedence. Optionally set `RESUME_ENV_FILE` to an existing environment file to reuse secrets without copying them, overriding `DATABASE_URL` with the dedicated service database URL. `GROQ_MODEL` defaults to `openai/gpt-oss-120b`. Usage is written as JSON process logs.

For unattended operation, supervise `npm start` or `node cli.js watch` with your OS service manager. No HTTP port is opened. PostgreSQL and outbound access to the AI provider are still required.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for thresholds, retries, role discovery, storage, file limits and staging verification.

After upgrading an already-running worker, restart it. If Word files were previously marked unsupported, run `npm run retry-failed` to process them again.

Set `RESUME_SYNC_NAUKRI=true` to update `resume_service.parsed_to_naukri_candidate_mapping` as resumes are ingested. This optional integration requires the existing `resume_service.naukri_candidate_tracker` and mapping tables in the same database. It matches nonempty emails case-insensitively or the last ten phone digits; unmatched resumes are still saved. Mapping writes commit with each candidate and use the ingestion retry policy on failure. Already processed files refresh their mappings on subsequent scans without repeating extraction. Restart the worker after changing `.env`.

Resume extraction tries Groq first and falls back to the other configured providers when Groq is rate-limited, unavailable, or has missing/invalid credentials or an inaccessible model. `RESUME_OPENAI_MODEL` defaults to the small `gpt-4.1-mini` model. Groq requests do not retry internally before falling back. After an availability error the worker skips Groq for at least 60 seconds (longer when its `Retry-After` header requests it), then tries Groq again. Logs report fallback HTTP status and actual model usage without resume content. OpenAI request failures use `OPENAI_REQUEST_FAILED`; existing extraction validation and job retry rules still apply. After restarting, use `npm run retry-failed` to requeue previously exhausted jobs.
