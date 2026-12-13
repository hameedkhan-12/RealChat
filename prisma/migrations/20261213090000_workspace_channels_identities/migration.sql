-- CreateEnum
CREATE TYPE "WorkspaceRole" AS ENUM ('OWNER', 'ADMIN', 'AGENT', 'VIEWER');

-- CreateEnum
CREATE TYPE "WorkspaceStatus" AS ENUM ('ACTIVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "ChannelType" AS ENUM ('WIDGET', 'WHATSAPP');

-- CreateEnum
CREATE TYPE "ContactIdentityKind" AS ENUM ('WIDGET_VISITOR', 'WA_ID', 'WA_BSUID');

-- AlterTable
ALTER TABLE "ChatRoom" ADD COLUMN     "channelId" UUID;

-- AlterTable
ALTER TABLE "Domain" ADD COLUMN     "workspaceId" UUID;

-- CreateTable
CREATE TABLE "Workspace" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "status" "WorkspaceStatus" NOT NULL DEFAULT 'ACTIVE',
    "clerkOrgId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Workspace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkspaceMember" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "workspaceId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "role" "WorkspaceRole" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkspaceMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Channel" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "workspaceId" UUID NOT NULL,
    "type" "ChannelType" NOT NULL,
    "name" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "domainId" UUID NOT NULL,
    "whatsAppConfigId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Channel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContactIdentity" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "workspaceId" UUID NOT NULL,
    "domainId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "channelType" "ChannelType" NOT NULL,
    "kind" "ContactIdentityKind" NOT NULL,
    "externalId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ContactIdentity_pkey" PRIMARY KEY ("id")
);

-- ---------------------------------------------------------------------------
-- Backfill. Every existing domain joins one workspace per owner: a user who
-- owns three domains gets one workspace holding all three. A domain with no
-- OWNER member gets a workspace of its own. Unique indexes are created after
-- the backfill below, so these statements also prove the data fits them.
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE "_domain_ws" ON COMMIT DROP AS
SELECT DISTINCT ON (d."id")
  d."id" AS "domainId",
  d."name" AS "domainName",
  m."userId" AS "ownerId",
  COALESCE(m."userId", d."id") AS "groupKey"
FROM "Domain" d
LEFT JOIN "DomainMember" m ON m."domainId" = d."id" AND m."role" = 'OWNER'
ORDER BY d."id", m."createdAt" ASC NULLS LAST;

CREATE TEMP TABLE "_ws" ON COMMIT DROP AS
SELECT g."groupKey", gen_random_uuid() AS "workspaceId",
  COALESCE(u."fullname" || ' workspace', g."domainName") AS "name"
FROM (
  SELECT DISTINCT ON ("groupKey") "groupKey", "ownerId", "domainName"
  FROM "_domain_ws" ORDER BY "groupKey", "domainName"
) g
LEFT JOIN "User" u ON u."id" = g."ownerId";

INSERT INTO "Workspace" ("id", "name", "slug", "updatedAt")
SELECT "workspaceId", "name", 'ws-' || substr(md5("groupKey"::text), 1, 16), CURRENT_TIMESTAMP
FROM "_ws";

UPDATE "Domain" d SET "workspaceId" = w."workspaceId"
FROM "_domain_ws" dw JOIN "_ws" w ON w."groupKey" = dw."groupKey"
WHERE d."id" = dw."domainId";

ALTER TABLE "Domain" ALTER COLUMN "workspaceId" SET NOT NULL;

-- A user keeps the highest role they hold on any domain of the workspace.
INSERT INTO "WorkspaceMember" ("workspaceId", "userId", "role", "createdAt")
SELECT DISTINCT ON (d."workspaceId", m."userId")
  d."workspaceId", m."userId", m."role"::text::"WorkspaceRole", m."createdAt"
FROM "DomainMember" m JOIN "Domain" d ON d."id" = m."domainId"
ORDER BY d."workspaceId", m."userId", (m."role" = 'OWNER') DESC, m."createdAt";

INSERT INTO "Channel" ("workspaceId", "type", "name", "externalId", "domainId", "updatedAt")
SELECT d."workspaceId", 'WIDGET', d."name", d."publicKey", d."id", CURRENT_TIMESTAMP
FROM "Domain" d;

INSERT INTO "Channel" ("workspaceId", "type", "name", "externalId", "isActive", "domainId", "whatsAppConfigId", "updatedAt")
SELECT d."workspaceId", 'WHATSAPP', COALESCE(c."displayPhoneNumber", c."phoneNumberId"), c."phoneNumberId",
  c."isActive", d."id", c."id", CURRENT_TIMESTAMP
FROM "WhatsAppConfig" c JOIN "Domain" d ON d."id" = c."domainId";

UPDATE "ChatRoom" r SET "channelId" = ch."id"
FROM "Channel" ch
WHERE ch."domainId" = r."domainId" AND ch."type"::text = r."channel"::text;

INSERT INTO "ContactIdentity" ("workspaceId", "domainId", "customerId", "channelType", "kind", "externalId")
SELECT DISTINCT ON (r."domainId", r."externalThreadId")
  d."workspaceId", r."domainId", r."customerId", 'WHATSAPP', 'WA_ID', r."externalThreadId"
FROM "ChatRoom" r JOIN "Domain" d ON d."id" = r."domainId"
WHERE r."channel" = 'WHATSAPP' AND r."externalThreadId" IS NOT NULL
ORDER BY r."domainId", r."externalThreadId", r."createdAt";

-- CreateIndex
CREATE UNIQUE INDEX "Workspace_slug_key" ON "Workspace"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "Workspace_clerkOrgId_key" ON "Workspace"("clerkOrgId");

-- CreateIndex
CREATE INDEX "WorkspaceMember_userId_idx" ON "WorkspaceMember"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceMember_workspaceId_userId_key" ON "WorkspaceMember"("workspaceId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "Channel_whatsAppConfigId_key" ON "Channel"("whatsAppConfigId");

-- CreateIndex
CREATE INDEX "Channel_workspaceId_type_idx" ON "Channel"("workspaceId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "Channel_type_externalId_key" ON "Channel"("type", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "Channel_domainId_type_key" ON "Channel"("domainId", "type");

-- CreateIndex
CREATE INDEX "ContactIdentity_customerId_idx" ON "ContactIdentity"("customerId");

-- CreateIndex
CREATE INDEX "ContactIdentity_workspaceId_kind_externalId_idx" ON "ContactIdentity"("workspaceId", "kind", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "ContactIdentity_domainId_kind_externalId_key" ON "ContactIdentity"("domainId", "kind", "externalId");

-- CreateIndex
CREATE INDEX "ChatRoom_channelId_lastActivityAt_idx" ON "ChatRoom"("channelId", "lastActivityAt");

-- CreateIndex
CREATE INDEX "Domain_workspaceId_idx" ON "Domain"("workspaceId");

-- AddForeignKey
ALTER TABLE "WorkspaceMember" ADD CONSTRAINT "WorkspaceMember_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceMember" ADD CONSTRAINT "WorkspaceMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Channel" ADD CONSTRAINT "Channel_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Channel" ADD CONSTRAINT "Channel_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Channel" ADD CONSTRAINT "Channel_whatsAppConfigId_fkey" FOREIGN KEY ("whatsAppConfigId") REFERENCES "WhatsAppConfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContactIdentity" ADD CONSTRAINT "ContactIdentity_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContactIdentity" ADD CONSTRAINT "ContactIdentity_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContactIdentity" ADD CONSTRAINT "ContactIdentity_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Domain" ADD CONSTRAINT "Domain_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatRoom" ADD CONSTRAINT "ChatRoom_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "Channel"("id") ON DELETE SET NULL ON UPDATE CASCADE;

