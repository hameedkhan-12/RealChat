/**
 * Shared Pusher event contracts for RealChat.
 * Used by both backend publish calls and frontend channel subscriptions.
 *
 * Pusher is notification-only: PostgreSQL is the source of truth. Events carry
 * only the identifiers/state needed to trigger an authorized refetch, never
 * visitor content or other private data.
 *
 * Canonical status contract: every ownership/status transition (including
 * handoff) publishes `room.updated`. There is no separate handoff event.
 */

/** Channel naming prefixes */
export const CHANNEL = {
  domain: (domainId: string) => `private-domain-${domainId}`,
  room: (roomId: string) => `private-room-${roomId}`,
} as const

/** Conversation lifecycle event names. */
export type ConversationEventType = 'message.created' | 'message.updated' | 'room.updated'

/** An existing message changed (reaction, delivery state). Refetch it. */
export type MessageUpdatedEvent = { type?: 'message.updated'; roomId: string; messageId: string }

/** Minimal payload published when a new message is persisted.
 *  Clients must recover the full record from the database (authorized read). */
export type MessageCreatedEvent = {
  type?: 'message.created'
  roomId: string
  messageId: string
}

/** Minimal payload published when conversation ownership/status changes.
 *  `updatedAt` is the publication timestamp and lets clients discard
 *  out-of-order duplicate deliveries from the room + domain channels. */
export type RoomUpdatedEvent = {
  type?: 'room.updated'
  roomId: string
  status: 'BOT' | 'WAITING_AGENT' | 'LIVE' | 'CLOSED'
  assignedToUserId: string | null
  updatedAt?: string
}

export type ConversationEvent = MessageCreatedEvent | RoomUpdatedEvent
