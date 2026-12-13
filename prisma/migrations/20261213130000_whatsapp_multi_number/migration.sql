-- DropIndex
DROP INDEX "Channel_domainId_type_key";

-- DropIndex
DROP INDEX "WhatsAppConfig_domainId_idx";

-- DropIndex
DROP INDEX "WhatsAppConfig_domainId_key";

-- AlterTable
ALTER TABLE "WhatsAppConfig" ADD COLUMN     "businessId" TEXT,
ADD COLUMN     "isDefault" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "lastError" TEXT,
ADD COLUMN     "onboardedVia" TEXT NOT NULL DEFAULT 'MANUAL',
ADD COLUMN     "qualityRating" TEXT,
ADD COLUMN     "registrationPinCiphertext" TEXT,
ADD COLUMN     "verifiedName" TEXT;

-- CreateIndex
CREATE INDEX "Channel_domainId_type_idx" ON "Channel"("domainId", "type");

-- CreateIndex
CREATE INDEX "WhatsAppConfig_domainId_isDefault_idx" ON "WhatsAppConfig"("domainId", "isDefault");

-- CreateIndex
CREATE INDEX "WhatsAppConfig_businessAccountId_idx" ON "WhatsAppConfig"("businessAccountId");


-- Every domain had at most one number so far: it becomes the default.
UPDATE "WhatsAppConfig" SET "isDefault" = true;

-- Threads become per business number (see ChatRoom in schema.prisma).
-- DropIndex
DROP INDEX "ChatRoom_domainId_channel_externalThreadId_key";

-- CreateIndex
CREATE INDEX "ChatRoom_domainId_channel_externalThreadId_idx" ON "ChatRoom"("domainId", "channel", "externalThreadId");

-- CreateIndex
CREATE UNIQUE INDEX "ChatRoom_channelId_externalThreadId_key" ON "ChatRoom"("channelId", "externalThreadId");

