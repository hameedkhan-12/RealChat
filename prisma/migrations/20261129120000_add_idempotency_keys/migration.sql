-- Add idempotencyKey to ChatRoom (R1.1 session reliability)
ALTER TABLE "ChatRoom" ADD COLUMN IF NOT EXISTS "idempotencyKey" TEXT;

-- Add idempotencyKey to ChatMessage (R3 agent message idempotency)
ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "idempotencyKey" TEXT;

-- Unique constraint supporting ChatRoom idempotency (domain-scoped)
CREATE UNIQUE INDEX IF NOT EXISTS "ChatRoom_domainId_idempotencyKey_key"
  ON "ChatRoom" ("domainId", "idempotencyKey");

-- Unique constraint supporting ChatMessage idempotency (room-scoped)
CREATE UNIQUE INDEX IF NOT EXISTS "ChatMessage_chatRoomId_idempotencyKey_key"
  ON "ChatMessage" ("chatRoomId", "idempotencyKey");

-- Drop the now-unused CustomerResponses (customerId, stepKey) unique index
-- (R2 moved idempotency to (roomId, stepKey)).
DROP INDEX IF EXISTS "CustomerResponses_customerId_stepKey_key";
