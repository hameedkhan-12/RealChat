-- CreateEnum
CREATE TYPE "NurtureStatus" AS ENUM ('ACTIVE', 'STOPPED', 'COMPLETED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "CommunicationEventType" ADD VALUE 'LEAD_NURTURE';
ALTER TYPE "CommunicationEventType" ADD VALUE 'VISIT_REMINDER';
ALTER TYPE "CommunicationEventType" ADD VALUE 'VISIT_FOLLOW_UP';
ALTER TYPE "CommunicationEventType" ADD VALUE 'DAILY_DIGEST';

-- AlterTable
ALTER TABLE "Booking" ADD COLUMN     "followUpSentAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "ChatBot" ADD COLUMN     "dailyDigestEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "followUpDelaysHours" INTEGER[] DEFAULT ARRAY[24, 72, 168]::INTEGER[],
ADD COLUMN     "followUpsEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "visitWhatsAppEnabled" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "LeadNurture" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domainId" UUID NOT NULL,
    "leadId" UUID NOT NULL,
    "status" "NurtureStatus" NOT NULL DEFAULT 'ACTIVE',
    "step" INTEGER NOT NULL DEFAULT 0,
    "nextAt" TIMESTAMP(3),
    "lastSentAt" TIMESTAMP(3),
    "stopReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeadNurture_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LeadNurture_leadId_key" ON "LeadNurture"("leadId");

-- CreateIndex
CREATE INDEX "LeadNurture_status_nextAt_idx" ON "LeadNurture"("status", "nextAt");

-- CreateIndex
CREATE INDEX "LeadNurture_domainId_status_idx" ON "LeadNurture"("domainId", "status");

-- AddForeignKey
ALTER TABLE "LeadNurture" ADD CONSTRAINT "LeadNurture_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadNurture" ADD CONSTRAINT "LeadNurture_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Tenant isolation, same staged policy as every other domain table.
ALTER TABLE "LeadNurture" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "LeadNurture"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

-- Existing leads are not enrolled: follow-ups start with leads captured after this release.
