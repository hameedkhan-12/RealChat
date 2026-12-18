-- CreateEnum
CREATE TYPE "PaymentPlanStatus" AS ENUM ('ACTIVE', 'REVOKED');

-- AlterEnum

ALTER TYPE "LeadActivityType" ADD VALUE 'PAYMENT_PLAN_CREATED';
ALTER TYPE "LeadActivityType" ADD VALUE 'PAYMENT_PLAN_VIEWED';
ALTER TYPE "LeadActivityType" ADD VALUE 'PAYMENT_PLAN_VISIT_BOOKED';
ALTER TYPE "LeadActivityType" ADD VALUE 'PAYMENT_PLAN_REVOKED';

-- CreateTable
CREATE TABLE "PaymentPlan" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domainId" UUID NOT NULL,
    "leadId" UUID NOT NULL,
    "projectId" UUID,
    "createdByUserId" UUID,
    "token" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "unitDetails" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'PKR',
    "totalPrice" BIGINT NOT NULL,
    "installments" JSONB NOT NULL,
    "note" TEXT,
    "validUntil" TIMESTAMP(3),
    "status" "PaymentPlanStatus" NOT NULL DEFAULT 'ACTIVE',
    "viewCount" INTEGER NOT NULL DEFAULT 0,
    "firstViewedAt" TIMESTAMP(3),
    "lastViewedAt" TIMESTAMP(3),
    "viewLoggedAt" TIMESTAMP(3),
    "visitBookedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentPlan_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PaymentPlan_token_key" ON "PaymentPlan"("token");

-- CreateIndex
CREATE INDEX "PaymentPlan_domainId_leadId_createdAt_idx" ON "PaymentPlan"("domainId", "leadId", "createdAt");

-- CreateIndex
CREATE INDEX "PaymentPlan_domainId_lastViewedAt_idx" ON "PaymentPlan"("domainId", "lastViewedAt");

-- AddForeignKey
ALTER TABLE "PaymentPlan" ADD CONSTRAINT "PaymentPlan_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentPlan" ADD CONSTRAINT "PaymentPlan_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentPlan" ADD CONSTRAINT "PaymentPlan_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "RealEstateProject"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentPlan" ADD CONSTRAINT "PaymentPlan_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Tenant isolation, as for every other tenant table.
ALTER TABLE "PaymentPlan" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "PaymentPlan"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));
