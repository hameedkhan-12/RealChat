-- CreateEnum
CREATE TYPE "MetaDeliveryStatus" AS ENUM ('PENDING', 'PROCESSING', 'SENT', 'FAILED', 'SKIPPED');

-- CreateTable
CREATE TABLE "MetaConversionsConfig" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domainId" UUID NOT NULL,
    "pixelId" TEXT NOT NULL,
    "accessTokenCiphertext" TEXT NOT NULL,
    "testEventCode" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastSentAt" TIMESTAMP(3),
    "lastError" TEXT,
    "lastErrorAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MetaConversionsConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MetaConversionDelivery" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domainId" UUID NOT NULL,
    "conversionEventId" UUID NOT NULL,
    "eventName" TEXT NOT NULL,
    "status" "MetaDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MetaConversionDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignSpend" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domainId" UUID NOT NULL,
    "campaign" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignSpend_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MetaConversionsConfig_domainId_key" ON "MetaConversionsConfig"("domainId");

-- CreateIndex
CREATE UNIQUE INDEX "MetaConversionDelivery_conversionEventId_key" ON "MetaConversionDelivery"("conversionEventId");

-- CreateIndex
CREATE INDEX "MetaConversionDelivery_status_updatedAt_idx" ON "MetaConversionDelivery"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "MetaConversionDelivery_domainId_createdAt_idx" ON "MetaConversionDelivery"("domainId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignSpend_domainId_campaign_key" ON "CampaignSpend"("domainId", "campaign");

-- AddForeignKey
ALTER TABLE "MetaConversionsConfig" ADD CONSTRAINT "MetaConversionsConfig_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MetaConversionDelivery" ADD CONSTRAINT "MetaConversionDelivery_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MetaConversionDelivery" ADD CONSTRAINT "MetaConversionDelivery_conversionEventId_fkey" FOREIGN KEY ("conversionEventId") REFERENCES "LeadConversionEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignSpend" ADD CONSTRAINT "CampaignSpend_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Tenant isolation, as for every other tenant table.
ALTER TABLE "MetaConversionsConfig" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "MetaConversionsConfig"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "MetaConversionDelivery" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "MetaConversionDelivery"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "CampaignSpend" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "CampaignSpend"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));
