-- CreateEnum
CREATE TYPE "ReactivationCampaignStatus" AS ENUM ('DRAFT', 'RUNNING', 'PAUSED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "ReactivationTargetStatus" AS ENUM ('QUEUED', 'SENT', 'REPLIED', 'INTERESTED', 'NOT_INTERESTED', 'OPTED_OUT', 'SKIPPED', 'FAILED');

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "optedOutAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ReactivationCampaign" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domainId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "status" "ReactivationCampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "templateId" UUID,
    "variables" JSONB NOT NULL DEFAULT '{}',
    "dailyLimit" INTEGER NOT NULL DEFAULT 50,
    "createdByUserId" UUID,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "lastSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReactivationCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReactivationTarget" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domainId" UUID NOT NULL,
    "campaignId" UUID NOT NULL,
    "leadId" UUID NOT NULL,
    "status" "ReactivationTargetStatus" NOT NULL DEFAULT 'QUEUED',
    "messageId" UUID,
    "sentAt" TIMESTAMP(3),
    "repliedAt" TIMESTAMP(3),
    "outcomeAt" TIMESTAMP(3),
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReactivationTarget_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReactivationCampaign_status_idx" ON "ReactivationCampaign"("status");

-- CreateIndex
CREATE INDEX "ReactivationCampaign_domainId_createdAt_idx" ON "ReactivationCampaign"("domainId", "createdAt");

-- CreateIndex
CREATE INDEX "ReactivationTarget_campaignId_status_createdAt_idx" ON "ReactivationTarget"("campaignId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "ReactivationTarget_domainId_leadId_status_idx" ON "ReactivationTarget"("domainId", "leadId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ReactivationTarget_campaignId_leadId_key" ON "ReactivationTarget"("campaignId", "leadId");

-- AddForeignKey
ALTER TABLE "ReactivationCampaign" ADD CONSTRAINT "ReactivationCampaign_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReactivationCampaign" ADD CONSTRAINT "ReactivationCampaign_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "WhatsAppTemplate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReactivationCampaign" ADD CONSTRAINT "ReactivationCampaign_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReactivationTarget" ADD CONSTRAINT "ReactivationTarget_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReactivationTarget" ADD CONSTRAINT "ReactivationTarget_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "ReactivationCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReactivationTarget" ADD CONSTRAINT "ReactivationTarget_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Tenant isolation, as for every other tenant table.
ALTER TABLE "ReactivationCampaign" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ReactivationCampaign"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "ReactivationTarget" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ReactivationTarget"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));
