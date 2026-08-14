-- CreateEnum
CREATE TYPE "ProspectStatus" AS ENUM ('NEW', 'CONTACTED', 'NEGOTIATING', 'WON', 'LOST');

-- CreateEnum
CREATE TYPE "CalendarSyncStatus" AS ENUM ('OK', 'FAILED', 'NEVER_RUN');

-- AlterTable
ALTER TABLE "properties" ADD COLUMN     "icalEventCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "icalSyncError" TEXT,
ADD COLUMN     "icalSyncStatus" "CalendarSyncStatus" NOT NULL DEFAULT 'NEVER_RUN';

-- CreateTable
CREATE TABLE "property_prospects" (
    "id" UUID NOT NULL,
    "status" "ProspectStatus" NOT NULL DEFAULT 'NEW',
    "sourceUrl" TEXT NOT NULL,
    "sourceSite" TEXT,
    "title" TEXT NOT NULL,
    "city" TEXT,
    "estimatedCapacity" INTEGER,
    "contactName" TEXT,
    "contactPhone" TEXT,
    "contactEmail" TEXT,
    "notes" TEXT,
    "lastContactedAt" TIMESTAMP(3),
    "assignedUserId" UUID,
    "convertedProviderId" UUID,
    "convertedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "property_prospects_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "property_prospects_status_createdAt_idx" ON "property_prospects"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "property_prospects_sourceUrl_key" ON "property_prospects"("sourceUrl");

-- AddForeignKey
ALTER TABLE "property_prospects" ADD CONSTRAINT "property_prospects_assignedUserId_fkey" FOREIGN KEY ("assignedUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_prospects" ADD CONSTRAINT "property_prospects_convertedProviderId_fkey" FOREIGN KEY ("convertedProviderId") REFERENCES "providers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
