# R3 — Human Ownership & Agent Messaging

## 1. Ownership state transition rules

States: `BOT`, `WAITING_AGENT`, `LIVE`, `CLOSED`.

| From | To | Trigger | Who |
| --- | --- | --- | --- |
| `BOT` | `WAITING_AGENT` | Visitor requests a human (`requestHandoff`) | Widget session |
| `BOT` | `LIVE` | Agent takes over | Domain `AGENT`/`OWNER` |
| `WAITING_AGENT` | `LIVE` | Agent takes over | Domain `AGENT`/`OWNER` |
| `WAITING_AGENT` | `BOT` | Return to bot | Any domain agent (no owner yet) |
| `LIVE` | `BOT` | Return to bot | Assigned agent or domain `OWNER` |
| `BOT`/`WAITING_AGENT`/`LIVE` | `CLOSED` | Close | Any agent when unowned; assigned agent or `OWNER` when owned |
| `CLOSED` | — | Terminal in this milestone | — |

Additional rules:

- A `LIVE` conversation owned by another agent is **never** silently overwritten, including by an `OWNER`. The current owner must return it to `BOT` first.
- Returning to `BOT` and closing always clear `assignedToUserId`.
- Closing is idempotent; takeover/handoff of a closed room is rejected.
- Questionnaire completion does not touch ownership (status remains `BOT`).
- A handoff request records intent (`WAITING_AGENT` + `handoffRequestedAt`) but never assigns a human owner.

## 2. Root causes discovered

1. `createAgentMessage()` looked up the room by `id` only and omitted `domainId` from the query.
2. Ownership was validated with a plain `SELECT` inside the transaction, which does not prevent a concurrent ownership change between the check and the insert.
3. `onOwnerSendMessage()` called `assertCanAgentReply()` through the global Prisma client inside a transaction, so the preflight check was not part of the transaction.
4. `createAgentMessage()` published the Pusher event *inside* the transaction, before commit.
5. `returnConversationToBot()` and `closeConversation()` accepted a Clerk user id but never used it, so any domain agent could return or close another agent's conversation.
6. Conditional updates for return/close did not include the observed owner/status, so a stale request could undo a concurrent takeover.
7. Handoff was idempotent for status but the widget route emailed the tenant on every repeat request.
8. The takeover route accepted unvalidated body values; agent message creation had no idempotency support.

## 3. Files changed

- `src/server/conversation-ownership.ts` — centralized transitions, tenant scoping, row locking, post-commit publication, permission-aware return/close.
- `src/app/api/agent/takeover/route.ts` — zod-validated body, delegates to the ownership service.
- `src/app/api/agent/message/route.ts` — validated body, tenant/domain passed into the service, idempotency key, publish after commit.
- `src/app/api/widget/handoff/route.ts` — notifies only on the transition that created the request.
- `src/actions/conversation/index.ts` — passes membership role to return/close, validates message input, publishes after commit.
- `prisma/schema.prisma` — `ChatMessage.idempotencyKey` + `@@unique([chatRoomId, idempotencyKey])`.
- `src/__integration__/pg/setup.ts` — test pool sized for real concurrency tests.
- Tests: `agent-takeover.test.ts`, `agent-concurrency.test.ts`, `agent-message.test.ts`, `widget-handoff.test.ts`, `pg/takeover.pg.test.ts`, `pg/agent-message.pg.test.ts`, `pg/handoff.pg.test.ts`, `pg/ownership.pg.test.ts`, `pg/ai-race.pg.test.ts`.

## 4. Tenant authorization strategy

- Every authenticated mutation first calls `requireDomainAccess(domainId, 'AGENT')` or `requireResourceAccess('chatRoom', roomId, 'AGENT')`.
- `domainId` is never trusted from the room: the ownership service re-checks `room.domainId === domainId`.
- `assertTenantRoom()` scopes lookups by `{ id, domainId }`; a missing room and a wrong-tenant room both surface as `ROOM_NOT_FOUND`.
- `createAgentMessage()` locks the room row and rejects it unless `room.domainId === input.domainId`.
- Cross-tenant tests cover takeover, handoff, dashboard reads, and message writes.

## 5. Concurrency protection strategy

- **Takeover:** one conditional `UPDATE ... WHERE status IN ('BOT','WAITING_AGENT') AND assignedToUserId IS NULL`. PostgreSQL serializes the row; exactly one winner, the loser re-reads and gets `TAKEOVER_CONFLICT`.
- **Return to bot / close:** conditional updates include the observed `status` and `assignedToUserId`, so a stale request cannot undo a concurrent takeover.
- **Agent message:** `SELECT ... FOR UPDATE` on the `ChatRoom` row inside the transaction, then ownership/status validation and insert. Concurrent close/return/takeover blocks on the same row and is re-evaluated after the lock is released.
- **Idempotency:** `(chatRoomId, idempotencyKey)` unique constraint plus a pre-check under the room lock; concurrent retries serialize and return the same message.
- No advisory locks, queues, or new infrastructure.

## 6. Agent message transaction behavior

1. Validate content with zod (`trim().min(1).max(2000)`) and UUIDs.
2. Verify domain membership.
3. Open an interactive transaction and lock the room row (`FOR UPDATE`).
4. Verify tenant, `LIVE` status, and `assignedToUserId === clerkUserId`.
5. Insert the message with `senderType: 'AGENT'` (never client-controlled) and update `lastActivityAt` in the same transaction.
6. Return the persisted row. Any failure rolls back both the insert and the activity update.

## 7. Event publication behavior

- `createAgentMessage()` no longer publishes.
- The API route and the server action call `publishMessageCreated()` **after** the transaction resolves.
- `publishRoomUpdated()` runs after each ownership update commits.
- Publication failures are caught, logged via the redacting logger, and do not turn a committed database change into an error response.
- PostgreSQL remains the source of truth.

## 8. Permission enforcement changes

- Takeover and message creation require domain membership (`AGENT` or `OWNER`).
- Return-to-BOT and close now use the authenticated Clerk user id and membership role:
  - assigned agent: allowed for their own conversation;
  - `OWNER`: allowed as an explicit administrative override;
  - any other `AGENT`: `403 NOT_CONVERSATION_OWNER`.
- A non-owner can never send an agent message, even with the `OWNER` role.
- Dashboard buttons remain a convenience only; all checks run server-side.
- The existing permission model has only `OWNER` and `AGENT`; there is no separate read-only role to gate.

## 9. Handoff behavior

- A visitor handoff request atomically moves `BOT → WAITING_AGENT`, sets `handoffRequestedAt`, and leaves `assignedToUserId` null.
- Repeated requests on a waiting room are idempotent and do not create duplicate notifications.
- Returning to `BOT` clears `handoffRequestedAt`, allowing a later handoff cycle to notify again.
- Transcripts and `CustomerResponses` are untouched.
- An authorized agent can then take over the same room; an already `LIVE` room cannot be taken over by another agent.

## 10. PostgreSQL concurrency test results

- Two agents attempting takeover: exactly one `200`, one `409`; the room ends `LIVE` with a single owner.
- Message racing a close: the message waits on the row lock, then observes `CLOSED` and is rejected (`409`); no agent message is inserted.
- Message racing an ownership change: the message observes the new owner and is rejected (`403`); no message is inserted.
- Concurrent duplicate messages with the same idempotency key: one row, both requests return the same message id.
- Concurrent return-to-BOT and close: one transition wins; the room ends in `BOT` or `CLOSED` with no assigned owner.

## 11. Verification

| Command | Result | Exit code |
| --- | --- | --- |
| `npm run typecheck` | clean | 0 |
| `npm run lint` | 0 errors, 9 pre-existing warnings | 0 |
| `npm run test` | 198 passed | 0 |
| `npm run test:postgres` | 68 passed (clean disposable DB) | 0 |
| `npm run build` | 35/35 static pages | 0 |

Schema was applied to the development database with `npx prisma db push --accept-data-loss` during R3; R3.1 added a forward migration (`prisma/migrations/20261129120000_add_idempotency_keys/migration.sql`) and verified it with `prisma migrate deploy` on both a fresh and an upgraded disposable PostgreSQL database. Prisma Client was regenerated.

## 12. R3.1 — Migration safety & takeover response

### Migration drift root cause

- The repository's 6 migrations were baselined (`applied_steps_count = 0` for most), with a stub for `20261126134600_add_booking_exclusion_constraint`.
- R1.1 added `ChatRoom.idempotencyKey` + `@@unique([domainId, idempotencyKey])` and R3 added `ChatMessage.idempotencyKey` + `@@unique([chatRoomId, idempotencyKey])` via `prisma db push`, which never created a migration.
- Result: a fresh database built from `prisma/migrations` lacked both idempotency columns/constraints, and `prisma migrate status` reported "up to date" because it only compares migration names, not schema.

### Remediation

- Added `prisma/migrations/20261129120000_add_idempotency_keys/migration.sql` with `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` and `CREATE UNIQUE INDEX IF NOT EXISTS` so it is a no-op on databases that already received the columns via `db push`, but creates them on fresh databases.
- Dropped the obsolete `CustomerResponses_customerId_stepKey_key` index (R2 moved idempotency to `(roomId, stepKey)`).
- Verified on a disposable local PostgreSQL database:
  - Fresh DB: `prisma migrate deploy` applied all 7 migrations; ownership + messaging tests pass (68/68).
  - Upgraded DB: created from the 6 pre-R3 migrations, seeded with a domain/customer/room/message, then `prisma migrate deploy` applied the new migration; the seeded records survived and the idempotency columns became usable.
- No existing migration was rewritten; no `--accept-data-loss` was used.

### Known remaining schema differences (pre-existing, non-blocking)

`prisma migrate diff` on a fresh DB still reports:
- `ChatMessage.metadata`: `JSON` (migration) vs `JSONB` (schema).
- `ChatRoom.customerId` FK: `ON DELETE SET NULL` (init migration) vs `CASCADE` (schema).
- `CustomerResponses.updatedAt`: has a DB default (migration) vs none (schema, `@updatedAt`).

These originate in R0–R2 and are harmless; they are documented rather than silently rewritten.

### Takeover response correction

- `takeOverConversation()` no longer performs a follow-up `SELECT` to build the success response; the committed `UPDATE ... count === 1` is the source of truth, and the response is constructed from the known post-commit state.
- Pusher publication remains best-effort after commit.
- A test asserts that a successful takeover returns `200` with the LIVE/owner state even if a follow-up read would throw.

## 13. R3.2 - Final consistency audit

### Takeover response

- `takeOverConversation()` uses the conditional `UPDATE ... count` as the source of truth.
- On `count === 1`, the response is built from the known committed state (status `LIVE`, `assignedToUserId = clerkUserId`) with no second `SELECT`.
- Pusher publication (`publishRoomUpdated`) runs after the update and is wrapped in try/catch + `logger.warn`; a rejected trigger does not change the `200` response.
- Unit tests verify: success without a follow-up read, and success when Pusher throws.

### Schema difference analysis

| Difference | Impact | Decision |
| --- | --- | --- |
| `ChatMessage.metadata`: JSON vs JSONB | JSON is text-based; JSONB is binary, indexable, and what Prisma's `Json` expects. No data loss. | Corrected via forward migration `ALTER COLUMN ... TYPE JSONB USING ...::jsonb`. |
| `ChatRoom.customerId` FK: ON DELETE SET NULL vs CASCADE | Affects whether deleting a customer removes or orphans their rooms. Schema declares Cascade. | Corrected via drop + re-add of the FK as CASCADE. |
| `CustomerResponses.updatedAt`: DB default vs none | Cosmetic: Prisma's `@updatedAt` is client-managed; the DB default is unused by the app. | Dropped the default for parity. |
| Obsolete `CustomerResponses (customerId, stepKey)` unique index | Dead index from the pre-R2 schema; harmless but noisy. | Dropped. |

All reconciliations are forward-only, idempotent, and preserve existing data. No applied migration was rewritten.

### Migration verification

- Fresh DB: `prisma migrate deploy` applied all 9 migrations; `prisma migrate diff` reports **No difference detected.**
- Upgraded DB (6 pre-R3 migrations + seeded data): both new migrations applied; seeded records survived; diff reports **No difference detected.**
- Idempotency columns and unique indexes exist on both paths.
- Migration history is consistent.

## 14. Remaining limitations

- There is no read-only membership role in the current schema; `AGENT` is a full agent. A future `VIEWER` role would need to be gated at `requireDomainAccess`.
- `OWNER` can return or close another agent's conversation but cannot silently take over a `LIVE` conversation; an explicit "force reassign" flow is out of scope.
- Concurrent return/close losers receive `CONVERSATION_CONFLICT`/`ROOM_CLOSED` and must re-read before retrying; there is no automatic retry loop.
- Pusher publication is best-effort; if it fails after commit, clients reconcile on the next read/refresh.
- `ChatMessage.idempotencyKey` is scoped per room; the same key in different rooms is independent.
