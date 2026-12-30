-- AlterTable
ALTER TABLE "AiUsageLog" ADD COLUMN     "correlationId" TEXT;

-- CreateIndex
CREATE INDEX "AiUsageLog_correlationId_idx" ON "AiUsageLog"("correlationId");
