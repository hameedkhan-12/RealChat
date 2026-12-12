-- CreateEnum
CREATE TYPE "CommunicationChannel" AS ENUM ('EMAIL', 'WHATSAPP');

-- CreateEnum
CREATE TYPE "CommunicationEventType" AS ENUM ('LEAD_CREATED', 'LEAD_ASSIGNED', 'FOLLOW_UP_REMINDER', 'VISITOR_CONFIRMATION', 'HANDOFF_REQUESTED');

-- CreateEnum
CREATE TYPE "CommunicationDeliveryStatus" AS ENUM ('PENDING', 'PROCESSING', 'SENT', 'FAILED');

-- CreateEnum
CREATE TYPE "ConversationChannel" AS ENUM ('WIDGET', 'WHATSAPP');

-- CreateEnum
CREATE TYPE "MessageDeliveryStatus" AS ENUM ('QUEUED', 'SENT', 'DELIVERED', 'READ', 'FAILED');

-- AlterTable
ALTER TABLE "ChatMessage" ADD COLUMN     "deliveryError" TEXT,
ADD COLUMN     "deliveryStatus" "MessageDeliveryStatus",
ADD COLUMN     "providerMessageId" TEXT;

-- AlterTable
ALTER TABLE "ChatRoom" ADD COLUMN     "channel" "ConversationChannel" NOT NULL DEFAULT 'WIDGET',
ADD COLUMN     "externalThreadId" TEXT;

-- AlterTable
ALTER TABLE "Domain" ADD COLUMN     "notifyFollowUpReminders" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "notifyLeadAssigned" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "notifyNewLeadEmail" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "notifyNewLeadWhatsApp" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "sendVisitorConfirmation" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "whatsappLeadRecipients" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "CommunicationDelivery" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domainId" UUID NOT NULL,
    "channel" "CommunicationChannel" NOT NULL,
    "eventType" "CommunicationEventType" NOT NULL,
    "recipient" TEXT NOT NULL,
    "templateKey" TEXT NOT NULL,
    "status" "CommunicationDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "providerMessageId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "lastError" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "leadId" UUID,
    "roomId" UUID,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommunicationDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppConfig" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domainId" UUID NOT NULL,
    "phoneNumberId" TEXT NOT NULL,
    "businessAccountId" TEXT,
    "displayPhoneNumber" TEXT,
    "accessTokenCiphertext" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "lastVerifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppConfig_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationDelivery_idempotencyKey_key" ON "CommunicationDelivery"("idempotencyKey");

-- CreateIndex
CREATE INDEX "CommunicationDelivery_status_nextAttemptAt_idx" ON "CommunicationDelivery"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "CommunicationDelivery_domainId_createdAt_idx" ON "CommunicationDelivery"("domainId", "createdAt");

-- CreateIndex
CREATE INDEX "CommunicationDelivery_domainId_leadId_createdAt_idx" ON "CommunicationDelivery"("domainId", "leadId", "createdAt");

-- CreateIndex
CREATE INDEX "CommunicationDelivery_domainId_channel_createdAt_idx" ON "CommunicationDelivery"("domainId", "channel", "createdAt");

-- CreateIndex
CREATE INDEX "CommunicationDelivery_channel_status_nextAttemptAt_idx" ON "CommunicationDelivery"("channel", "status", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppConfig_domainId_key" ON "WhatsAppConfig"("domainId");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppConfig_phoneNumberId_key" ON "WhatsAppConfig"("phoneNumberId");

-- CreateIndex
CREATE INDEX "WhatsAppConfig_domainId_idx" ON "WhatsAppConfig"("domainId");

-- CreateIndex
CREATE INDEX "ChatMessage_providerMessageId_idx" ON "ChatMessage"("providerMessageId");

-- CreateIndex
CREATE INDEX "ChatRoom_domainId_channel_lastActivityAt_idx" ON "ChatRoom"("domainId", "channel", "lastActivityAt");

-- CreateIndex
CREATE UNIQUE INDEX "ChatRoom_domainId_channel_externalThreadId_key" ON "ChatRoom"("domainId", "channel", "externalThreadId");

-- AddForeignKey
ALTER TABLE "CommunicationDelivery" ADD CONSTRAINT "CommunicationDelivery_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationDelivery" ADD CONSTRAINT "CommunicationDelivery_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationDelivery" ADD CONSTRAINT "CommunicationDelivery_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "ChatRoom"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsAppConfig" ADD CONSTRAINT "WhatsAppConfig_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

