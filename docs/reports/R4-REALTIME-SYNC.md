# R4 — Realtime Synchronization

## 1. Canonical event contract

- `message.created` — `{ roomId, messageId }`. Published to **both** the room channel (`private-room-<id>`) and the domain channel (`private-domain-<id>`). Never contains message content or visitor data.
- `room.updated` — `{ roomId, status, assignedToUserId, updatedAt }`. The single status/ownership event. `handoff.requested` is removed; handoff transitions are published as `room.updated`.
- Pusher is notification-only. PostgreSQL remains the source of truth; clients refetch authoritative state through authorized actions after every event.

## 2. Event publication (backend)

- `src/server/conversation-ownership.ts`: `publishMessageCreated(roomId, messageId, domainId)` and `publishRoomUpdated(...)` now publish to room + domain channels using `Promise.allSettled`, so one channel failure cannot suppress the other and never fails the committed write.
- `src/app/api/widget/message/route.ts`: removed the local `publishMessageEvent` helper; all publication goes through the ownership service with the room's `domainId`.
- `src/app/api/agent/message/route.ts` and `src/actions/conversation/index.ts`: pass `domainId` into `publishMessageCreated`.

## 3. Authorized read path

- `onGetChatMessages(id, cursor, limit)` now scopes the query by `domainId` (via `requireResourceAccess`) in addition to the room id, and returns `lastActivityAt`.
- New `onGetConversationState(id)` returns authoritative status, assigned owner, handoff timestamp, last activity, and the assigned agent's identity.
- Widget messages endpoint already enforces session auth and returns `status` (409 on CLOSED).

## 4. Dashboard inbox

- `src/app/(dashboard)/conversations/page.tsx` links now point to `/conversations/<id>` (the unused `?room=` query is gone).
- New `ConversationsRealtime` client component subscribes to the domain channel and calls `router.refresh()` (coalesced) on `message.created`, `room.updated`, and reconnect — no polling.
- Connection status pill shown in the inbox header.

## 5. Dashboard conversation detail

- New `ConversationDetail` client component owns status, assigned agent, and last activity; both `ConversationHeader` and `ConversationActions` re-render from it.
- `ConversationRealtime` reconciles messages (dedupe by id, chronological, coalesced bursts, race guards) and state on every event and on reconnect; shows disconnected banner, error + retry, and disables the composer for CLOSED / non-assigned agents.
- `ConversationActions` implements takeover/close/return with loading, conflict, closed, and permission errors, and refreshes authoritative state after each result (including lost races).
- `ConversationHeader` shows "Bot handling" for BOT and never displays an id as an agent owner.

## 6. Widget

- `useChatBot` subscribes to `room.updated` and reconciles status/messages from PostgreSQL; tracks `realtimeConnected`; disables sending when CLOSED; dedupes optimistic visitor bubbles against persisted copies; marks handoff idempotent (no duplicate confirmation).
- Composer hidden for CLOSED; LIVE/WAITING show the appropriate notice.
- Pusher auth uses `Authorization: Bearer <sessionToken>` only (never query params).

## 7. Hook rewrite

- `useDashboardPusher` returns `{ connected }`, accepts `onReconnect`, dedupes message/room events across the room + domain channels, ignores other rooms, and removes all bindings/channels on conversation change and unmount.

## 8. Tests added/updated

- `src/__integration__/pusher-auth.test.ts`, `src/__integration__/pg/pusher-auth.pg.test.ts`: missing/expired/cross-room/cross-tenant/query-token cases.
- `src/__integration__/agent-message.test.ts`: publication to room + domain channels.
- `src/__integration__/realtime-events.test.t*s`: publication to both channels, minimal payload, swallowed failures, independent channels, takeover race publication.
- `src/__integration__/pg/dashboard.pg.test.ts`: `onGetConversationState`, cross-tenant rejection, chronological ordering.
- `src/hooks/dashboard/__tests__/use-dashboard-pusher.test.tsx`: subscription, dedupe, connection state, reconnect, conversation switch, unmount cleanup.
- `src/hooks/chatbot/__tests__/use-chatbot.test.tsx`: room.updated status sync, reconnect reconcile, message dedupe, cross-room ignore, CLOSED disables sending, cleanup.
- `src/components/dashboard/conversations/__tests__/conversation-actions.test.tsx`: takeover success/conflict, BOT, owner override, closed, double-click guard.
- `src/components/dashboard/conversations/__tests__/conversation-realtime.test.tsx`: state sync, cross-room ignore, message dedupe, error+retry, composer gating, disconnected banner.
- Existing unit mocks updated for the new `domainChannel`/`findFirst` shapes.

## 9. Verification

- `npm run typecheck` — 0 errors.
- `npm run lint` — 0 errors (8 pre-existing warnings).
- `npm run test` — 33 files, 237 tests passed.
- `npm run test:postgres` (realchat_existing) — 8 files, 74 tests passed.
- `npm run test:postgres` (realchat_fresh) — 8 files, 74 tests passed.
- `npm run build` — compiled successfully (35 routes).

R5 (hardening/performance) intentionally not started.