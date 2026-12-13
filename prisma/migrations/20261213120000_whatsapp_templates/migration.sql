-- CreateEnum
CREATE TYPE "WhatsAppTemplateCategory" AS ENUM ('MARKETING', 'UTILITY', 'AUTHENTICATION');

-- CreateTable
CREATE TABLE "WhatsAppTemplate" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domainId" UUID NOT NULL,
    "businessAccountId" TEXT NOT NULL,
    "metaTemplateId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "category" "WhatsAppTemplateCategory" NOT NULL,
    "status" TEXT NOT NULL,
    "parameterFormat" TEXT NOT NULL DEFAULT 'POSITIONAL',
    "components" JSONB NOT NULL,
    "qualityScore" TEXT,
    "rejectedReason" TEXT,
    "lastSyncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WhatsAppTemplate_businessAccountId_metaTemplateId_idx" ON "WhatsAppTemplate"("businessAccountId", "metaTemplateId");

-- CreateIndex
CREATE INDEX "WhatsAppTemplate_domainId_status_idx" ON "WhatsAppTemplate"("domainId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppTemplate_domainId_metaTemplateId_key" ON "WhatsAppTemplate"("domainId", "metaTemplateId");

-- CreateIndex
CREATE INDEX "WhatsAppTemplate_domainId_name_language_idx" ON "WhatsAppTemplate"("domainId", "name", "language");

-- AddForeignKey
ALTER TABLE "WhatsAppTemplate" ADD CONSTRAINT "WhatsAppTemplate_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Tenant isolation, same staged policy as every other domain table.
ALTER TABLE "WhatsAppTemplate" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "WhatsAppTemplate"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));
