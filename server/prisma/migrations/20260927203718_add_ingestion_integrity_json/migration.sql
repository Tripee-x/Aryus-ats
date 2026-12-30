-- AlterTable
ALTER TABLE "Application" ADD COLUMN     "ingestionIntegrityJson" JSONB;

-- AlterTable
ALTER TABLE "BulkUploadItem" ADD COLUMN     "ingestionIntegrityJson" JSONB;
