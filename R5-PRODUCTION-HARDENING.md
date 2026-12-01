# R5 — Production Hardening & Performance

## 1. Security audit findings

- Authentication boundaries: Clerk protects dashboard routes via middleware; widget routes authenticate via hashed bearer session token (`requireWidgetSession`); Pusher auth checks widget session or Clerk membership.
- `assertSameOrigin` was missing on `widget/handoff`; added. Other mutation routes already enforced it.
- `manage/cancel` token comparison used `!==` on SHA-256 hex; switched to `safeEqual` (timing-safe).
- `agent/invite/create` accepted a free-form `domainId`; now requires a UUID.
- `agent/invite/accept` could 500 on concurrent accept (unique constraint); now maps `P2002` to `TOKEN_ALREADY_USED`.
- `widget/booking` had a duplicate `!rl.success` check that ignored the per-session limiter; fixed to check `sessionRl`.
- `widget-auth.getTurnstileConfig` read `process.env` directly; routed through `getEnv()` with a safe fallback for tests.
- `middleware` frame-ancestor cache touched for LRU ordering; bounded at 500 entries.

## 2. Vulnerabilities discovered and fixed

- Timing side-channel on manage-token comparison (fixed).
- IDOR hardening: `onGetConversationMode` now scopes by `domainId`.
- `onGetChatMessages` and `onGetConversationState` scope by `domainId` in addition to room id.
- AI output was being discarded as `INVALID_OUTPUT` because the provider returned `{answer, shouldEscalate}` while the wrapper expected `{answer, canAnswer, usedKnowledgeIds, abstainReason}`. Aligned the provider to return the full structured object and mapped knowledge indices to real ids.
- Unbounded in-memory rate-limit map now sweeps expired entries when it exceeds 5000 keys.

## 3. Tenant isolation results

- All conversation reads (`onGetChatMessages`, `onGetConversationState`, `onGetConversationMode`, `onGetDomainChatRooms`) are scoped by `domainId` derived from `requireResourceAccess`, not client input.
- Pusher channel authorization enforces widget session room/domain match and Clerk domain membership.
- Added/kept cross-tenant PG tests for message and state reads.

## 4. Rate-limit configuration

- Upstash Redis sliding window with per-instance memory fallback.
- Public widget endpoints use `failClosed=true` (session, message, booking, availability, handoff, invites).
- Added `assertSameOrigin` to handoff.
- `getClientIp` now reads `TRUSTED_PROXY_COUNT` via `getEnv()` with a fallback.
- Memory fallback bounded with TTL sweep.

Documented limits (per route): session 10/min + 100/day per IP, 300/min per public key; message 60/min per IP and per room; handoff 10/min per IP; booking 10/min per IP + 20/min per room; takeover 10/min per IP; agent message 30/min per IP; pusher auth 60/min per IP; config 120/min per IP; frame-policy 300/min per IP.

## 5. Database indexes reviewed or added

Added (forward migration `20261130140000_r5_performance_indexes`):
- `ChatRoom (domainId, lastActivityAt DESC)` — unfiltered inbox sort.
- `ChatRoom (assignedToUserId)` — agent workload/assignment queries.
- `ChatRoom (status, updatedAt)` — cron retention scan.
- `CustomerResponses (roomId, createdAt)` — ordered response history.
- `DomainInvite (expiresAt)` — expiry cleanup.

Existing indexes (domain, status, lastActivity, message history, customer) retained; no speculative indexes added.

## 6. Query optimizations

- `onGetConversationState` now uses the `assignedTo` relation instead of a second `user.findUnique`.
- `onGetConversationMode` scoped by domain.
- Cron housekeeping uses a single `updateMany` instead of per-row updates.
- AI knowledge retrieval still caps at 200 rows and 4000 chars (unchanged).

## 7. Pagination verification

- Inbox: cursor pagination on `(lastActivityAt DESC, id ASC)`, server-capped page size 50.
- Message history: cursor pagination on `(createdAt ASC, id ASC)`, server-capped page size 100.
- All large collections bounded; stable ordering preserved.

## 8. AI provider reliability changes

- Fixed schema mismatch so AI answers are no longer discarded.
- Provider now requests and validates structured JSON (`answer`, `canAnswer`, `usedKnowledgeIds`, `abstainReason`).
- Knowledge references mapped from model indices to real ids; out-of-range indices discarded.
- Per-attempt timeout reduced to 10s (was 15s); retry delay 500ms.
- Prompt-injection mitigation and redaction preserved; empty/invalid JSON handled explicitly.

## 9. Environment variable audit

- Added `NEXT_PUBLIC_APP_NAME` and `NEXT_PUBLIC_UPLOAD_CARE_PUBLIC_KEY` to the schema.
- Removed `SENTRY_DSN` from production-required (optional, no-op when absent).
- AI credentials validated as a complete set (all three or none).
- `.env.example` updated with uploadcare key.
- `getEnv()` still validates at startup; build phase skips strict checks.

## 10. Logging and redaction changes

- Sentry `init` now runs once instead of per error.
- Logger redaction continues to strip email/phone/name/message/token/secret/password keys and PII patterns.
- No conversation transcripts logged by default.

## 11. Migration and backup documentation

- New forward migration added (no existing migration rewritten).
- Production command: `npx prisma migrate deploy`.
- Backup/restore procedure documented in `docs/backup-restore.md`.

## 12. Tests added

- AI provider tests updated to the aligned contract.
- Widget handoff mock updated for `assertSameOrigin`.
- Existing 237 unit + 74 PG tests still pass.

## 13. Performance measurements

Not measured in this environment; no fabricated numbers. Bottlenecks identified:
- `onGetDomainChatRooms` correlated `messages take:1` may be heavy for large tenants.
- Knowledge retrieval ranks in memory over up to 200 rows.

## 14. Final verification

- `npm run typecheck` — 0 errors
- `npm run lint` — 0 errors (8 pre-existing warnings)
- `npm run test` — 33 files, 237 tests passed
- `npm run test:postgres` (existing + fresh) — 8 files, 74 tests each, passed
- `npm run build` — compiled successfully

## 15. Remaining production risks

- Rate-limit memory fallback is per-instance and bypassable in multi-instance deployments unless Upstash is configured.
- No edge-level rate limiting; cron endpoint relies on secret only.
- AI provider latency budget (10s x 3) can still delay responses on slow providers.
- Knowledge retrieval and inbox listing may need DB-side optimization at scale.
- No external observability platform; Sentry optional.