-- Reconcile pre-existing schema drift so a fresh database matches prisma/schema.prisma.
-- All statements are idempotent and preserve existing data.

-- Drop the obsolete CustomerResponses (customerId, stepKey) unique index
-- (R2 moved idempotency to (roomId, stepKey)).
DROP INDEX IF EXISTS "CustomerResponses_customerId_stepKey_key";

-- ChatMessage.metadata: store as JSONB (Prisma's Json type) instead of JSON.
ALTER TABLE "ChatMessage"
  ALTER COLUMN "metadata" TYPE JSONB USING "metadata"::jsonb;

-- ChatRoom.customerId: cascade on customer deletion, matching the schema's
-- onDelete: Cascade (the init migration declared SET NULL).
ALTER TABLE "ChatRoom" DROP CONSTRAINT IF EXISTS "ChatRoom_customerId_fkey";
ALTER TABLE "ChatRoom"
  ADD CONSTRAINT "ChatRoom_customerId_fkey"
  FOREIGN KEY ("customerId") REFERENCES "Customer"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- CustomerResponses.updatedAt: Prisma manages @updatedAt client-side; the
-- database should not carry a default.
ALTER TABLE "CustomerResponses" ALTER COLUMN "updatedAt" DROP DEFAULT;
