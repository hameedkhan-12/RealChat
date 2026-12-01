-- R5: performance indexes for dashboard inbox and response history.
CREATE INDEX IF NOT EXISTS "ChatRoom_domainId_lastActivityAt_idx"
  ON "ChatRoom" ("domainId", "lastActivityAt" DESC);

CREATE INDEX IF NOT EXISTS "ChatRoom_assignedToUserId_idx"
  ON "ChatRoom" ("assignedToUserId");

CREATE INDEX IF NOT EXISTS "CustomerResponses_roomId_createdAt_idx"
  ON "CustomerResponses" ("roomId", "createdAt");

CREATE INDEX IF NOT EXISTS "ChatRoom_status_updatedAt_idx"
  ON "ChatRoom" ("status", "updatedAt");

CREATE INDEX IF NOT EXISTS "DomainInvite_expiresAt_idx"
  ON "DomainInvite" ("expiresAt");