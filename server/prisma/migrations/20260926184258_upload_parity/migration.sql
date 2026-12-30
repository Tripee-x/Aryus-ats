-- AlterTable
ALTER TABLE "Application" ADD COLUMN     "screeningMode" TEXT;

-- AlterTable
ALTER TABLE "BulkUploadBatch" ADD COLUMN     "screeningMode" TEXT NOT NULL DEFAULT 'deferred';

-- AlterTable
ALTER TABLE "BulkUploadItem" ADD COLUMN     "resumeUrl" TEXT;
