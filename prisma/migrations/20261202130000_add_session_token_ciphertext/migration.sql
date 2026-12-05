-- P0.3: keep an encrypted, recoverable copy of the visitor session token so a
-- retry with the same (domainId, idempotencyKey) can return the exact token that
-- was already issued. The SHA-256 hash stays the only authentication lookup key;
-- plaintext tokens are never stored.
--
-- Ciphertext is AES-256-GCM (versioned payload) with AAD binding it to the
-- tenant and room. Rows created before this migration have NULL here and are
-- rotated once (under a row lock) the next time their idempotency key is used.
ALTER TABLE "ChatRoom" ADD COLUMN IF NOT EXISTS "sessionTokenCiphertext" TEXT;
