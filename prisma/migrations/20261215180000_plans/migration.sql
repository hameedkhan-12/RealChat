-- CreateEnum
CREATE TYPE "PlanTier" AS ENUM ('TRIAL', 'STARTER', 'GROWTH', 'AGENCY');

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('TRIALING', 'ACTIVE', 'PAST_DUE', 'CANCELED');

-- CreateEnum
CREATE TYPE "PlanRequestStatus" AS ENUM ('PENDING', 'DONE', 'DISMISSED');

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "currentPeriodEnd" TIMESTAMP(3),
ADD COLUMN     "onboardedAt" TIMESTAMP(3),
ADD COLUMN     "plan" "PlanTier" NOT NULL DEFAULT 'TRIAL',
ADD COLUMN     "subscriptionStatus" "SubscriptionStatus" NOT NULL DEFAULT 'TRIALING',
ADD COLUMN     "trialEndsAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "PlanRequest" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "workspaceId" UUID NOT NULL,
    "plan" "PlanTier" NOT NULL,
    "requestedByUserId" UUID,
    "note" TEXT,
    "status" "PlanRequestStatus" NOT NULL DEFAULT 'PENDING',
    "handledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlanRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PlanRequest_status_createdAt_idx" ON "PlanRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "PlanRequest_workspaceId_createdAt_idx" ON "PlanRequest"("workspaceId", "createdAt");

-- AddForeignKey
ALTER TABLE "PlanRequest" ADD CONSTRAINT "PlanRequest_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Workspaces that existed before plans keep working as they do today: they are
-- grandfathered onto Growth and count as already set up.
UPDATE "Workspace" SET "plan" = 'GROWTH', "subscriptionStatus" = 'ACTIVE', "onboardedAt" = "createdAt";

-- Tenant isolation, same rule as WorkspaceMember.
ALTER TABLE "PlanRequest" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "PlanRequest"
  USING ("workspaceId" IN (SELECT d."workspaceId" FROM "Domain" d WHERE d."id" = ANY (app_domain_ids())))
  WITH CHECK ("workspaceId" IN (SELECT d."workspaceId" FROM "Domain" d WHERE d."id" = ANY (app_domain_ids())));
