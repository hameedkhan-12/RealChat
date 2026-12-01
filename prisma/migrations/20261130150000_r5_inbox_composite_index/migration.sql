-- R5.1: composite index matching inbox ordering (lastActivityAt DESC, id ASC)
-- so the domain listing avoids a sort over all of a tenant's conversations.
DROP INDEX IF EXISTS "ChatRoom_domainId_lastActivityAt_idx";
CREATE INDEX IF NOT EXISTS "ChatRoom_domainId_lastActivityAt_id_idx"
  ON "ChatRoom" ("domainId", "lastActivityAt" DESC, "id" ASC);