-- P1.3: lead attribution and conversion analytics.
-- Adds a lead-bound first/last-touch snapshot, a small append-only conversion
-- event log, and the normalized first-touch columns on ChatRoom. The existing
-- ChatRoom.pageUrl/utm capture stays the single browser-provided source.

-- CreateEnum
CREATE TYPE "LeadConversionEventType" AS ENUM (
  'CONVERSATION_STARTED',
  'LEAD_CAPTURED',
  'LEAD_QUALIFIED',
  'SITE_VISIT_SCHEDULED',
  'SITE_VISIT_COMPLETED',
  'LEAD_CONVERTED',
  'LEAD_LOST'
);

-- AlterTable
ALTER TABLE "ChatRoom"
  ADD COLUMN "referrer" TEXT,
  ADD COLUMN "gclid" TEXT,
  ADD COLUMN "fbclid" TEXT,
  ADD COLUMN "landingPath" TEXT,
  ADD COLUMN "lastTouch" JSONB;

-- CreateIndex
CREATE INDEX "ChatRoom_domainId_landingPath_idx" ON "ChatRoom"("domainId", "landingPath");
CREATE INDEX "ChatRoom_domainId_createdAt_idx" ON "ChatRoom"("domainId", "createdAt");

-- CreateTable
CREATE TABLE "LeadAttribution" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "domainId" UUID NOT NULL,
  "leadId" UUID NOT NULL,
  "firstSource" TEXT,
  "firstMedium" TEXT,
  "firstCampaign" TEXT,
  "firstContent" TEXT,
  "firstTerm" TEXT,
  "firstReferrer" TEXT,
  "firstLandingPath" TEXT,
  "firstGclid" TEXT,
  "firstFbclid" TEXT,
  "firstTouchAt" TIMESTAMP(3) NOT NULL,
  "lastSource" TEXT,
  "lastMedium" TEXT,
  "lastCampaign" TEXT,
  "lastContent" TEXT,
  "lastTerm" TEXT,
  "lastReferrer" TEXT,
  "lastLandingPath" TEXT,
  "lastGclid" TEXT,
  "lastFbclid" TEXT,
  "lastTouchAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LeadAttribution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadConversionEvent" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "domainId" UUID NOT NULL,
  "leadId" UUID,
  "roomId" UUID,
  "projectId" UUID,
  "eventType" "LeadConversionEventType" NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "dedupeKey" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LeadConversionEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LeadAttribution_leadId_key" ON "LeadAttribution"("leadId");
CREATE INDEX "LeadAttribution_domainId_firstSource_idx" ON "LeadAttribution"("domainId", "firstSource");
CREATE INDEX "LeadAttribution_domainId_lastSource_idx" ON "LeadAttribution"("domainId", "lastSource");
CREATE INDEX "LeadAttribution_domainId_firstCampaign_idx" ON "LeadAttribution"("domainId", "firstCampaign");
CREATE INDEX "LeadAttribution_domainId_lastCampaign_idx" ON "LeadAttribution"("domainId", "lastCampaign");
CREATE INDEX "LeadAttribution_domainId_firstLandingPath_idx" ON "LeadAttribution"("domainId", "firstLandingPath");
CREATE INDEX "LeadAttribution_domainId_lastLandingPath_idx" ON "LeadAttribution"("domainId", "lastLandingPath");

CREATE UNIQUE INDEX "LeadConversionEvent_dedupeKey_key" ON "LeadConversionEvent"("dedupeKey");
CREATE INDEX "LeadConversionEvent_domainId_eventType_occurredAt_idx"
  ON "LeadConversionEvent"("domainId", "eventType", "occurredAt");
CREATE INDEX "LeadConversionEvent_domainId_leadId_occurredAt_idx"
  ON "LeadConversionEvent"("domainId", "leadId", "occurredAt");
CREATE INDEX "LeadConversionEvent_domainId_projectId_eventType_occurredAt_idx"
  ON "LeadConversionEvent"("domainId", "projectId", "eventType", "occurredAt");
CREATE INDEX "LeadConversionEvent_domainId_occurredAt_idx"
  ON "LeadConversionEvent"("domainId", "occurredAt");

-- AddForeignKey
ALTER TABLE "LeadAttribution"
  ADD CONSTRAINT "LeadAttribution_domainId_fkey"
  FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LeadAttribution"
  ADD CONSTRAINT "LeadAttribution_leadId_fkey"
  FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "LeadConversionEvent"
  ADD CONSTRAINT "LeadConversionEvent_domainId_fkey"
  FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LeadConversionEvent"
  ADD CONSTRAINT "LeadConversionEvent_leadId_fkey"
  FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LeadConversionEvent"
  ADD CONSTRAINT "LeadConversionEvent_roomId_fkey"
  FOREIGN KEY ("roomId") REFERENCES "ChatRoom"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LeadConversionEvent"
  ADD CONSTRAINT "LeadConversionEvent_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "RealEstateProject"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill the normalized first-touch landing path from the raw page URL.
UPDATE "ChatRoom"
SET "landingPath" = COALESCE(
  NULLIF(substring("pageUrl" FROM '^https?://[^/]+(/[^?#]*)'), ''),
  CASE WHEN "pageUrl" IS NOT NULL THEN '/' END
)
WHERE "pageUrl" IS NOT NULL AND "landingPath" IS NULL;

-- Backfill a lead attribution snapshot for leads captured before P1.3.
-- First touch comes from the session's original capture; last touch starts
-- equal to first touch because no later touch was recorded historically.
INSERT INTO "LeadAttribution" (
  "domainId", "leadId",
  "firstSource", "firstMedium", "firstCampaign", "firstContent", "firstTerm",
  "firstReferrer", "firstLandingPath", "firstGclid", "firstFbclid", "firstTouchAt",
  "lastSource", "lastMedium", "lastCampaign", "lastContent", "lastTerm",
  "lastReferrer", "lastLandingPath", "lastGclid", "lastFbclid", "lastTouchAt",
  "createdAt", "updatedAt"
)
SELECT
  l."domainId",
  l."id",
  NULLIF(lower(btrim(r."utm"->>'utm_source')), ''),
  NULLIF(lower(btrim(r."utm"->>'utm_medium')), ''),
  NULLIF(btrim(r."utm"->>'utm_campaign'), ''),
  NULLIF(btrim(r."utm"->>'utm_content'), ''),
  NULLIF(btrim(r."utm"->>'utm_term'), ''),
  r."referrer",
  COALESCE(
    NULLIF(substring(r."pageUrl" FROM '^https?://[^/]+(/[^?#]*)'), ''),
    CASE WHEN r."pageUrl" IS NOT NULL THEN '/' END
  ),
  r."gclid",
  r."fbclid",
  r."createdAt",
  NULLIF(lower(btrim(r."utm"->>'utm_source')), ''),
  NULLIF(lower(btrim(r."utm"->>'utm_medium')), ''),
  NULLIF(btrim(r."utm"->>'utm_campaign'), ''),
  NULLIF(btrim(r."utm"->>'utm_content'), ''),
  NULLIF(btrim(r."utm"->>'utm_term'), ''),
  r."referrer",
  COALESCE(
    NULLIF(substring(r."pageUrl" FROM '^https?://[^/]+(/[^?#]*)'), ''),
    CASE WHEN r."pageUrl" IS NOT NULL THEN '/' END
  ),
  r."gclid",
  r."fbclid",
  r."createdAt",
  now(),
  now()
FROM "Lead" l
JOIN "ChatRoom" r ON r."id" = l."roomId"
ON CONFLICT ("leadId") DO NOTHING;

-- Backfill LEAD_CAPTURED for existing leads so the funnel has a complete base.
INSERT INTO "LeadConversionEvent" (
  "domainId", "leadId", "roomId", "projectId", "eventType", "occurredAt", "dedupeKey"
)
SELECT
  l."domainId", l."id", l."roomId", l."projectId", 'LEAD_CAPTURED', l."createdAt",
  'lead_captured:' || l."id"
FROM "Lead" l
ON CONFLICT ("dedupeKey") DO NOTHING;

-- Backfill stage events from the immutable stage history.
INSERT INTO "LeadConversionEvent" (
  "domainId", "leadId", "roomId", "projectId", "eventType", "occurredAt", "dedupeKey"
)
SELECT
  h."domainId",
  h."leadId",
  l."roomId",
  l."projectId",
  (CASE h."toStatus"::text
    WHEN 'QUALIFIED' THEN 'LEAD_QUALIFIED'
    WHEN 'SITE_VISIT_SCHEDULED' THEN 'SITE_VISIT_SCHEDULED'
    WHEN 'SITE_VISIT_COMPLETED' THEN 'SITE_VISIT_COMPLETED'
    WHEN 'CONVERTED' THEN 'LEAD_CONVERTED'
    WHEN 'LOST' THEN 'LEAD_LOST'
  END)::"LeadConversionEventType",
  h."createdAt",
  'stage:' || h."id"
FROM "LeadStageHistory" h
JOIN "Lead" l ON l."id" = h."leadId"
WHERE h."toStatus"::text IN (
  'QUALIFIED', 'SITE_VISIT_SCHEDULED', 'SITE_VISIT_COMPLETED', 'CONVERTED', 'LOST'
)
ON CONFLICT ("dedupeKey") DO NOTHING;
