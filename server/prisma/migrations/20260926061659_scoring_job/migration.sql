-- CreateTable
CREATE TABLE "ScoringJob" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'score',
    "applicationId" TEXT,
    "jobId" TEXT,
    "bulkItemId" TEXT,
    "payload" JSONB,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "leaseUntil" TIMESTAMP(3),
    "lastError" TEXT,
    "result" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScoringJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ScoringJob_status_leaseUntil_idx" ON "ScoringJob"("status", "leaseUntil");

-- CreateIndex
CREATE INDEX "ScoringJob_applicationId_idx" ON "ScoringJob"("applicationId");

-- CreateIndex
CREATE INDEX "ScoringJob_bulkItemId_idx" ON "ScoringJob"("bulkItemId");
