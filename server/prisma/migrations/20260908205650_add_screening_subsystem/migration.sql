-- CreateEnum
CREATE TYPE "RubricStatus" AS ENUM ('draft', 'frozen', 'superseded');

-- CreateEnum
CREATE TYPE "ScreeningRunStatus" AS ENUM ('queued', 'running', 'paused', 'completed', 'failed', 'cancelled');

-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "publishedAt" TIMESTAMP(3),
ADD COLUMN     "screeningEngine" TEXT NOT NULL DEFAULT 'advanced';

-- AlterTable
ALTER TABLE "Application" ADD COLUMN     "candidateEnteredJson" JSONB,
ADD COLUMN     "cohort" TEXT,
ADD COLUMN     "duplicateOfId" TEXT,
ADD COLUMN     "ingestionRefusalJson" JSONB,
ADD COLUMN     "parsedResumeJson" JSONB,
ADD COLUMN     "recruiterEnteredJson" JSONB;

-- AlterTable
ALTER TABLE "ActivityLog" ADD COLUMN     "actorId" TEXT;

-- AlterTable
ALTER TABLE "AILog" ADD COLUMN     "cachedTokens" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "estimatedCostInr" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "provider" TEXT;

-- CreateTable
CREATE TABLE "RubricVersion" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "jdHash" TEXT NOT NULL,
    "status" "RubricStatus" NOT NULL DEFAULT 'draft',
    "jdAnalysisJson" JSONB,
    "rubricDsl" JSONB,
    "finalEvaluationPrompt" TEXT,
    "consensusJson" JSONB,
    "compilesUsed" INTEGER,
    "agreementScore" INTEGER,
    "warnings" JSONB,
    "proxyWarnings" JSONB,
    "frozenAt" TIMESTAMP(3),
    "frozenById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RubricVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RubricRule" (
    "id" TEXT NOT NULL,
    "rubricVersionId" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "fieldTarget" TEXT,
    "weight" INTEGER,
    "hardFilter" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'active',
    "scorePenalty" INTEGER,
    "source" TEXT,
    "provenance" JSONB,

    CONSTRAINT "RubricRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScreeningRun" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "rubricVersionId" TEXT,
    "status" "ScreeningRunStatus" NOT NULL DEFAULT 'queued',
    "total" INTEGER NOT NULL DEFAULT 0,
    "completed" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "cancelRequested" BOOLEAN NOT NULL DEFAULT false,
    "pauseRequested" BOOLEAN NOT NULL DEFAULT false,
    "errors" JSONB,
    "startedById" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScreeningRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CandidateScore" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "rubricVersionId" TEXT NOT NULL,
    "screeningRunId" TEXT,
    "classification" TEXT NOT NULL,
    "overallScore" INTEGER,
    "p0Score" INTEGER,
    "baselinePass" BOOLEAN NOT NULL DEFAULT false,
    "confidence" TEXT,
    "needsHumanReview" BOOLEAN NOT NULL DEFAULT false,
    "reasoning" TEXT,
    "summaryJson" JSONB,
    "resumeQualityJson" JSONB,
    "integrityJson" JSONB,
    "lensDegraded" BOOLEAN NOT NULL DEFAULT false,
    "lensJson" JSONB,
    "modelInfo" JSONB,
    "evidenceCoverage" DOUBLE PRECISION,
    "verifiedQuoteRate" DOUBLE PRECISION,
    "coverageLimited" BOOLEAN NOT NULL DEFAULT false,
    "scoreMetricsJson" JSONB,
    "modelReportedJson" JSONB,
    "capReason" TEXT,
    "mustHaveCredit" DOUBLE PRECISION,
    "mustHaveWeight" DOUBLE PRECISION,
    "mustHaveEvaluatedWeight" DOUBLE PRECISION,
    "gateJson" JSONB,
    "edgeCaseFlags" JSONB,
    "secondOpinionJson" JSONB,
    "promptHash" TEXT,
    "promptTokens" INTEGER,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CandidateScore_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EvidenceItem" (
    "id" TEXT NOT NULL,
    "candidateScoreId" TEXT NOT NULL,
    "ruleId" TEXT,
    "verdict" TEXT NOT NULL,
    "evidenceQuote" TEXT,
    "quoteVerified" BOOLEAN,
    "sourceField" TEXT,
    "reasonCode" TEXT,
    "confidence" TEXT,
    "verificationLevel" TEXT,
    "evaluator" TEXT,
    "reviewReasons" JSONB,

    CONSTRAINT "EvidenceItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScreeningDecisionLog" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT,
    "jobId" TEXT,
    "actorId" TEXT,
    "action" TEXT NOT NULL,
    "detailJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScreeningDecisionLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewAssignment" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "reviewerId" TEXT NOT NULL,
    "assignedById" TEXT,
    "stage" TEXT NOT NULL,
    "feedback" TEXT,
    "recommendation" TEXT,
    "submittedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiUsageLog" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "feature" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "promptTokens" INTEGER NOT NULL DEFAULT 0,
    "cachedTokens" INTEGER NOT NULL DEFAULT 0,
    "freshInputTokens" INTEGER NOT NULL DEFAULT 0,
    "completionTokens" INTEGER NOT NULL DEFAULT 0,
    "reasoningTokens" INTEGER NOT NULL DEFAULT 0,
    "totalTokens" INTEGER NOT NULL DEFAULT 0,
    "estimatedCostUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "estimatedCostInr" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "usdInrRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "cacheSavingsUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "unpriced" BOOLEAN NOT NULL DEFAULT false,
    "jobId" TEXT,
    "applicationId" TEXT,
    "rubricVersionId" TEXT,
    "actorId" TEXT,
    "stage" TEXT,
    "outcome" TEXT NOT NULL DEFAULT 'ok',
    "attempt" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "AiUsageLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErasureLog" (
    "id" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "requestedBy" TEXT,
    "fieldsCleared" JSONB NOT NULL,
    "filesDeleted" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErasureLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BulkUploadBatch" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "uploadedById" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'reviewing',
    "totalCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BulkUploadBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BulkUploadItem" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "candidateName" TEXT,
    "candidateEmail" TEXT,
    "phone" TEXT,
    "resumeText" TEXT,
    "status" TEXT NOT NULL DEFAULT 'parsed',
    "applicationId" TEXT,
    "atsScore" INTEGER,
    "failureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BulkUploadItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RubricVersion_jobId_idx" ON "RubricVersion"("jobId");

-- CreateIndex
CREATE INDEX "RubricVersion_status_idx" ON "RubricVersion"("status");

-- CreateIndex
CREATE UNIQUE INDEX "RubricVersion_jobId_version_key" ON "RubricVersion"("jobId", "version");

-- CreateIndex
CREATE INDEX "RubricRule_rubricVersionId_idx" ON "RubricRule"("rubricVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "RubricRule_rubricVersionId_ruleId_key" ON "RubricRule"("rubricVersionId", "ruleId");

-- CreateIndex
CREATE INDEX "ScreeningRun_jobId_idx" ON "ScreeningRun"("jobId");

-- CreateIndex
CREATE INDEX "ScreeningRun_status_idx" ON "ScreeningRun"("status");

-- CreateIndex
CREATE INDEX "CandidateScore_applicationId_idx" ON "CandidateScore"("applicationId");

-- CreateIndex
CREATE INDEX "CandidateScore_rubricVersionId_idx" ON "CandidateScore"("rubricVersionId");

-- CreateIndex
CREATE INDEX "CandidateScore_classification_idx" ON "CandidateScore"("classification");

-- CreateIndex
CREATE INDEX "CandidateScore_needsHumanReview_idx" ON "CandidateScore"("needsHumanReview");

-- CreateIndex
CREATE INDEX "CandidateScore_evidenceCoverage_idx" ON "CandidateScore"("evidenceCoverage");

-- CreateIndex
CREATE INDEX "EvidenceItem_candidateScoreId_idx" ON "EvidenceItem"("candidateScoreId");

-- CreateIndex
CREATE INDEX "EvidenceItem_ruleId_idx" ON "EvidenceItem"("ruleId");

-- CreateIndex
CREATE INDEX "ScreeningDecisionLog_applicationId_idx" ON "ScreeningDecisionLog"("applicationId");

-- CreateIndex
CREATE INDEX "ScreeningDecisionLog_createdAt_idx" ON "ScreeningDecisionLog"("createdAt");

-- CreateIndex
CREATE INDEX "ReviewAssignment_reviewerId_submittedAt_idx" ON "ReviewAssignment"("reviewerId", "submittedAt");

-- CreateIndex
CREATE INDEX "ReviewAssignment_applicationId_idx" ON "ReviewAssignment"("applicationId");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewAssignment_applicationId_reviewerId_stage_key" ON "ReviewAssignment"("applicationId", "reviewerId", "stage");

-- CreateIndex
CREATE INDEX "AiUsageLog_createdAt_idx" ON "AiUsageLog"("createdAt");

-- CreateIndex
CREATE INDEX "AiUsageLog_feature_idx" ON "AiUsageLog"("feature");

-- CreateIndex
CREATE INDEX "AiUsageLog_provider_model_idx" ON "AiUsageLog"("provider", "model");

-- CreateIndex
CREATE INDEX "AiUsageLog_jobId_idx" ON "AiUsageLog"("jobId");

-- CreateIndex
CREATE INDEX "AiUsageLog_applicationId_idx" ON "AiUsageLog"("applicationId");

-- CreateIndex
CREATE INDEX "AiUsageLog_outcome_idx" ON "AiUsageLog"("outcome");

-- CreateIndex
CREATE INDEX "ErasureLog_candidateId_idx" ON "ErasureLog"("candidateId");

-- CreateIndex
CREATE INDEX "ErasureLog_createdAt_idx" ON "ErasureLog"("createdAt");

-- CreateIndex
CREATE INDEX "BulkUploadBatch_jobId_idx" ON "BulkUploadBatch"("jobId");

-- CreateIndex
CREATE INDEX "BulkUploadBatch_uploadedById_idx" ON "BulkUploadBatch"("uploadedById");

-- CreateIndex
CREATE INDEX "BulkUploadItem_batchId_idx" ON "BulkUploadItem"("batchId");

-- AddForeignKey
ALTER TABLE "RubricVersion" ADD CONSTRAINT "RubricVersion_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RubricRule" ADD CONSTRAINT "RubricRule_rubricVersionId_fkey" FOREIGN KEY ("rubricVersionId") REFERENCES "RubricVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScreeningRun" ADD CONSTRAINT "ScreeningRun_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScreeningRun" ADD CONSTRAINT "ScreeningRun_rubricVersionId_fkey" FOREIGN KEY ("rubricVersionId") REFERENCES "RubricVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CandidateScore" ADD CONSTRAINT "CandidateScore_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CandidateScore" ADD CONSTRAINT "CandidateScore_rubricVersionId_fkey" FOREIGN KEY ("rubricVersionId") REFERENCES "RubricVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CandidateScore" ADD CONSTRAINT "CandidateScore_screeningRunId_fkey" FOREIGN KEY ("screeningRunId") REFERENCES "ScreeningRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvidenceItem" ADD CONSTRAINT "EvidenceItem_candidateScoreId_fkey" FOREIGN KEY ("candidateScoreId") REFERENCES "CandidateScore"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewAssignment" ADD CONSTRAINT "ReviewAssignment_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewAssignment" ADD CONSTRAINT "ReviewAssignment_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "Staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityLog" ADD CONSTRAINT "ActivityLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BulkUploadBatch" ADD CONSTRAINT "BulkUploadBatch_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BulkUploadBatch" ADD CONSTRAINT "BulkUploadBatch_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "Staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BulkUploadItem" ADD CONSTRAINT "BulkUploadItem_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "BulkUploadBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

