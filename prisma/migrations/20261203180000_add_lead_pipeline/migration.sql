-- P1.2: lightweight sales pipeline on top of existing customers, conversations
-- and P1.1 project-aware qualification. Deliberately no duplicate customer,
-- conversation, answer-history or qualification stores, and no inventory,
-- payment, commission or accounting entities.

-- CreateEnum
CREATE TYPE "LeadStatus" AS ENUM ('NEW', 'CONTACTED', 'QUALIFIED', 'SITE_VISIT_SCHEDULED', 'SITE_VISIT_COMPLETED', 'NEGOTIATION', 'CONVERTED', 'LOST');

-- CreateEnum
CREATE TYPE "FollowUpStatus" AS ENUM ('PENDING', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "LeadActivityType" AS ENUM ('LEAD_CREATED', 'STATUS_CHANGED', 'ASSIGNED', 'NOTE_ADDED', 'FOLLOW_UP_CREATED', 'FOLLOW_UP_COMPLETED', 'FOLLOW_UP_CANCELLED');

-- AlterTable: follow-up reminder delivery needs an agent email address.
ALTER TABLE "User" ADD COLUMN "email" TEXT;

-- CreateTable
CREATE TABLE "Lead" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domainId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "roomId" UUID NOT NULL,
    "projectId" UUID,
    "status" "LeadStatus" NOT NULL DEFAULT 'NEW',
    "assignedToUserId" UUID,
    "lostReason" TEXT,
    "convertedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Lead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadStageHistory" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "leadId" UUID NOT NULL,
    "domainId" UUID NOT NULL,
    "fromStatus" "LeadStatus",
    "toStatus" "LeadStatus" NOT NULL,
    "changedById" UUID,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LeadStageHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadFollowUp" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domainId" UUID NOT NULL,
    "leadId" UUID NOT NULL,
    "assignedToUserId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "status" "FollowUpStatus" NOT NULL DEFAULT 'PENDING',
    "completedAt" TIMESTAMP(3),
    "reminderSentAt" TIMESTAMP(3),
    "reminderClaimedAt" TIMESTAMP(3),
    "reminderClaimToken" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeadFollowUp_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadActivity" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domainId" UUID NOT NULL,
    "leadId" UUID NOT NULL,
    "actorUserId" UUID,
    "type" "LeadActivityType" NOT NULL,
    "note" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LeadActivity_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Lead_roomId_key" ON "Lead"("roomId");

-- CreateIndex
CREATE INDEX "Lead_domainId_status_idx" ON "Lead"("domainId", "status");

-- CreateIndex
CREATE INDEX "Lead_domainId_assignedToUserId_idx" ON "Lead"("domainId", "assignedToUserId");

-- CreateIndex
CREATE INDEX "Lead_domainId_projectId_idx" ON "Lead"("domainId", "projectId");

-- CreateIndex
CREATE INDEX "Lead_domainId_createdAt_idx" ON "Lead"("domainId", "createdAt");

-- CreateIndex
CREATE INDEX "Lead_customerId_idx" ON "Lead"("customerId");

-- CreateIndex
CREATE INDEX "LeadStageHistory_domainId_leadId_createdAt_idx" ON "LeadStageHistory"("domainId", "leadId", "createdAt");

-- CreateIndex
CREATE INDEX "LeadStageHistory_domainId_createdAt_idx" ON "LeadStageHistory"("domainId", "createdAt");

-- CreateIndex
CREATE INDEX "LeadFollowUp_domainId_assignedToUserId_status_dueAt_idx" ON "LeadFollowUp"("domainId", "assignedToUserId", "status", "dueAt");

-- CreateIndex
CREATE INDEX "LeadFollowUp_domainId_leadId_idx" ON "LeadFollowUp"("domainId", "leadId");

-- CreateIndex
CREATE INDEX "LeadFollowUp_domainId_status_dueAt_idx" ON "LeadFollowUp"("domainId", "status", "dueAt");

-- CreateIndex
CREATE INDEX "LeadFollowUp_domainId_status_reminderSentAt_dueAt_idx" ON "LeadFollowUp"("domainId", "status", "reminderSentAt", "dueAt");

-- CreateIndex
CREATE INDEX "LeadActivity_domainId_leadId_createdAt_idx" ON "LeadActivity"("domainId", "leadId", "createdAt");

-- CreateIndex
CREATE INDEX "LeadActivity_domainId_createdAt_idx" ON "LeadActivity"("domainId", "createdAt");

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "ChatRoom"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "RealEstateProject"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_assignedToUserId_fkey" FOREIGN KEY ("assignedToUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadStageHistory" ADD CONSTRAINT "LeadStageHistory_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadStageHistory" ADD CONSTRAINT "LeadStageHistory_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadStageHistory" ADD CONSTRAINT "LeadStageHistory_changedById_fkey" FOREIGN KEY ("changedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadFollowUp" ADD CONSTRAINT "LeadFollowUp_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadFollowUp" ADD CONSTRAINT "LeadFollowUp_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadFollowUp" ADD CONSTRAINT "LeadFollowUp_assignedToUserId_fkey" FOREIGN KEY ("assignedToUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadActivity" ADD CONSTRAINT "LeadActivity_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadActivity" ADD CONSTRAINT "LeadActivity_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadActivity" ADD CONSTRAINT "LeadActivity_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill existing conversations that already have usable contact information
-- as NEW leads. Idempotent by design; existing rows are left untouched.
INSERT INTO "Lead" ("id", "domainId", "customerId", "roomId", "projectId", "status", "assignedToUserId", "createdAt", "updatedAt")
SELECT gen_random_uuid(), r."domainId", r."customerId", r."id", r."projectId", 'NEW', r."assignedToUserId", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "ChatRoom" r
JOIN "Customer" c ON c."id" = r."customerId"
WHERE ((c."email" IS NOT NULL AND c."email" <> '') OR (c."phone" IS NOT NULL AND c."phone" <> ''))
  AND NOT EXISTS (SELECT 1 FROM "Lead" l WHERE l."roomId" = r."id");

-- Record the initial null -> NEW transition for backfilled leads.
INSERT INTO "LeadStageHistory" ("id", "leadId", "domainId", "fromStatus", "toStatus", "createdAt")
SELECT gen_random_uuid(), l."id", l."domainId", NULL, 'NEW', CURRENT_TIMESTAMP
FROM "Lead" l
WHERE NOT EXISTS (SELECT 1 FROM "LeadStageHistory" h WHERE h."leadId" = l."id");
