-- The bulk path has no file bytes at commit, so the sha256 the duplicate-applicant check needs is taken at parse time and
-- kept on the item, like resumeText. Nullable: a missing hash only means the check falls back to phone and email.
ALTER TABLE "BulkUploadItem" ADD COLUMN "resumeHash" TEXT;
