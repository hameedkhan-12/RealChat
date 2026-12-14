-- AlterTable
ALTER TABLE "ChatBot" ADD COLUMN     "aiAgentEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "aiAgentInstructions" TEXT,
ADD COLUMN     "aiAgentMonthlyReplyLimit" INTEGER NOT NULL DEFAULT 1000;

-- CreateTable
CREATE TABLE "AiUsageEvent" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domainId" UUID NOT NULL,
    "roomId" UUID,
    "channel" "ConversationChannel" NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "cacheReadTokens" INTEGER NOT NULL DEFAULT 0,
    "cacheWriteTokens" INTEGER NOT NULL DEFAULT 0,
    "toolCalls" INTEGER NOT NULL DEFAULT 0,
    "outcome" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiUsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AiUsageEvent_domainId_createdAt_idx" ON "AiUsageEvent"("domainId", "createdAt");

-- AddForeignKey
ALTER TABLE "AiUsageEvent" ADD CONSTRAINT "AiUsageEvent_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Tenant isolation, same staged policy as every other domain table.
ALTER TABLE "AiUsageEvent" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "AiUsageEvent"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));
