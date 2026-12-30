# Secure resume storage

From `server`, run `npm run resumes:cloud:sync -- --dry-run` to check eligible files, then `npm run resumes:cloud:sync` to upload and verify them. Use `npm run resumes:cloud:watch` for ongoing scans (default every 60 seconds). Ctrl+C drains the current file and stops. Supervise watch mode with your normal service manager for unattended operation.

For an initial single-file check, use `npm run resumes:cloud:sync -- --limit=1`. Files are attached only after their original content is parsed; ten unmatched files, for example, means ten source documents without an exact parsed-candidate hash, not ten upload errors. The scan does not start resume extraction.

Configuration loads `server/.env`, then `resume-service/.env` (or `RESUME_ENV_FILE`), then OS environment overrides. It uses `RESUME_INPUT_DIR`, `RESUME_RECURSIVE`, `RESUME_MAX_BYTES`, `DATABASE_URL`, and the existing `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`. Relative inbox paths resolve against `resume-service`, matching its normal launch directory. Backend Cloudinary credentials must use the same account as the uploader.

Optional settings:

```
RESUME_CLOUDINARY_FOLDER=recruitment/client-pool/resumes
RESUME_CLOUD_POLL_MS=60000
```

Only PDF, DOC, and DOCX files whose SHA-256 hash matches a parsed candidate are attached. Unparsed files are counted as unmatched; retry after parsing. Paths escaping the configured folder and unstable or oversized files are rejected/deferred. Originals stay in place.

Assets use `raw/authenticated` storage at `<folder>/<candidate-id>/<sha256>.<ext>`, without names or contact information in public IDs. Uploads never overwrite. After a signed download verifies the stored bytes, an asset reference is atomically merged into candidate metadata, preserving extraction fields. Repeated scans skip stored hashes; failed uploads are retried on the next scan. A successful upload followed by a database failure is recoverable using the same deterministic asset ID. No schema migration is needed.

The recruiter profile offers **Download resume** after storage succeeds. The staff-authenticated endpoint `/api/ats/client-pool/resumes/:id/download` checks access using the same staff role guard as the directory, downloads with a 60-second Cloudinary API signature, verifies size/hash, and returns the file with `private, no-store`. Cloudinary signed URLs and credentials are never returned to the browser. Refresh the directory after an upload pass.

Cloudinary access documentation: https://cloudinary.com/documentation/control_access_to_media

Run offline security tests: `node --test services/secureResumeStorage.test.js`.
