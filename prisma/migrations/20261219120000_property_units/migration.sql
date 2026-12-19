-- CreateEnum
CREATE TYPE "UnitStatus" AS ENUM ('AVAILABLE', 'ON_HOLD', 'SOLD');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "LeadActivityType" ADD VALUE 'UNIT_HELD';
ALTER TYPE "LeadActivityType" ADD VALUE 'UNIT_SOLD';

-- CreateTable
CREATE TABLE "PropertyUnit" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domainId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'Apartment',
    "bedrooms" INTEGER,
    "size" TEXT,
    "floor" TEXT,
    "block" TEXT,
    "price" BIGINT NOT NULL,
    "status" "UnitStatus" NOT NULL DEFAULT 'AVAILABLE',
    "features" TEXT,
    "floorPlanUrl" TEXT,
    "heldForLeadId" UUID,
    "heldUntil" TIMESTAMP(3),
    "soldToLeadId" UUID,
    "soldAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PropertyUnit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PropertyUnit_domainId_status_price_idx" ON "PropertyUnit"("domainId", "status", "price");

-- CreateIndex
CREATE INDEX "PropertyUnit_projectId_status_idx" ON "PropertyUnit"("projectId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PropertyUnit_projectId_code_key" ON "PropertyUnit"("projectId", "code");

-- AddForeignKey
ALTER TABLE "PropertyUnit" ADD CONSTRAINT "PropertyUnit_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyUnit" ADD CONSTRAINT "PropertyUnit_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "RealEstateProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyUnit" ADD CONSTRAINT "PropertyUnit_heldForLeadId_fkey" FOREIGN KEY ("heldForLeadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyUnit" ADD CONSTRAINT "PropertyUnit_soldToLeadId_fkey" FOREIGN KEY ("soldToLeadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Tenant isolation, as for every other tenant table.
ALTER TABLE "PropertyUnit" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "PropertyUnit"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));
