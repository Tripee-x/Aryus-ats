-- The prompt-cache saving in rupees beside the USD audit column.
-- Nullable on purpose: NULL = not converted yet, so scripts/backfillInr.js can fill old rows (USD x the row's
-- stored usdInrRate) without mistaking them for rows that saved nothing.
ALTER TABLE "AiUsageLog" ADD COLUMN "cacheSavingsInr" DOUBLE PRECISION;
