-- CreateEnum
CREATE TYPE "UnitMatchReason" AS ENUM ('NEW_UNIT', 'AVAILABLE_AGAIN', 'PRICE_DROP');

-- CreateEnum
CREATE TYPE "UnitMatchStatus" AS ENUM ('OPEN', 'SENT', 'DISMISSED');

-- AlterEnum
ALTER TYPE "CommunicationEventType" ADD VALUE 'UNIT_MATCH';

-- AlterEnum
ALTER TYPE "LeadActivityType" ADD VALUE 'UNIT_MATCH_SENT';

-- AlterTable
ALTER TABLE "PropertyUnit" ADD COLUMN     "matchReason" "UnitMatchReason";

-- CreateTable
CREATE TABLE "UnitMatch" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domainId" UUID NOT NULL,
    "unitId" UUID NOT NULL,
    "leadId" UUID NOT NULL,
    "reason" "UnitMatchReason" NOT NULL,
    "price" BIGINT NOT NULL,
    "score" INTEGER NOT NULL,
    "status" "UnitMatchStatus" NOT NULL DEFAULT 'OPEN',
    "sentAt" TIMESTAMP(3),
    "sentVia" "CommunicationChannel",
    "sentById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UnitMatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UnitMatch_domainId_status_createdAt_idx" ON "UnitMatch"("domainId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "UnitMatch_leadId_idx" ON "UnitMatch"("leadId");

-- CreateIndex
CREATE UNIQUE INDEX "UnitMatch_unitId_leadId_key" ON "UnitMatch"("unitId", "leadId");

-- CreateIndex
CREATE INDEX "PropertyUnit_matchReason_idx" ON "PropertyUnit"("matchReason");

-- AddForeignKey
ALTER TABLE "UnitMatch" ADD CONSTRAINT "UnitMatch_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnitMatch" ADD CONSTRAINT "UnitMatch_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "PropertyUnit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnitMatch" ADD CONSTRAINT "UnitMatch_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Tenant isolation, as on every tenant table.
ALTER TABLE "UnitMatch" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "UnitMatch"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

-- Flag a unit for buyer matching whenever it is added, comes back on sale or
-- gets cheaper, whoever changes it (the units page, a CSV import, a release,
-- an unsold sale). A hold flags it too, so it is matched again if the hold
-- simply runs out. Units that exist today are not flagged.
CREATE OR REPLACE FUNCTION realchat_unit_match_flag() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'SOLD' THEN NEW."matchReason" := 'NEW_UNIT'; END IF;
  ELSIF NEW."price" < OLD."price" AND NEW."status" <> 'SOLD' THEN
    NEW."matchReason" := 'PRICE_DROP';
  ELSIF NEW."status" <> OLD."status" AND NEW."status" IN ('AVAILABLE', 'ON_HOLD') THEN
    NEW."matchReason" := COALESCE(OLD."matchReason", 'AVAILABLE_AGAIN');
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "PropertyUnit_match_flag"
BEFORE INSERT OR UPDATE OF "status", "price" ON "PropertyUnit"
FOR EACH ROW EXECUTE FUNCTION realchat_unit_match_flag();
