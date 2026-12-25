import { after } from 'next/server'
import type { Prisma, ChatRoomStatus } from '@prisma/client'
import type { MessageContent } from '@/lib/whatsapp/content'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/http'
import { logger } from '@/lib/logger'
import { getPusherServer, roomChannel, domainChannel } from '@/lib/pusher-server'

export type DomainRole = 'OWNER' | 'AGENT'

export class RoomNotFoundError extends HttpError {
  constructor() { super(404, 'ROOM_NOT_FOUND') }
}

export class RoomClosedError extends HttpError {
  constructor() { super(409, 'ROOM_CLOSED') }
}

export class TakeoverConflictError extends HttpError {
  constructor() { super(409, 'TAKEOVER_CONFLICT') }
}

export class NotConversationOwnerError extends HttpError {
  constructor() { super(403, 'NOT_CONVERSATION_OWNER') }
}

export class RoomNotClaimableError extends HttpError {
  constructor() { super(409, 'ROOM_NOT_CLAIMABLE') }
}

/** Raised when a conditional ownership transition lost a race and the caller
 *  should retry after re-reading the room. */
export class ConversationConflictError extends HttpError {
  constructor() { super(409, 'CONVERSATION_CONFLICT') }
}

/** Statuses an agent may claim. BOT conversations can be taken over directly;
 *  WAITING_AGENT means the visitor explicitly asked for a human. CLOSED is
 *  terminal and LIVE belongs to whoever already owns it. */
const CLAIMABLE_STATUSES: ChatRoomStatus[] = ['BOT', 'WAITING_AGENT']

const ROOM_SELECT = {
  id: true,
  domainId: true,
  status: true,
  assignedToUserId: true,
  handoffRequestedAt: true,
} as const

const MESSAGE_SELECT = {
  id: true,
  message: true,
  senderType: true,
  senderUserId: true,
  idempotencyKey: true,
  createdAt: true,
} as const

/** Tenant-scoped room lookup. Missing room and wrong-tenant room both return
 *  ROOM_NOT_FOUND so callers cannot probe for another tenant's IDs. */
export async function assertTenantRoom(roomId: string, domainId: string) {
  const room = await client.chatRoom.findFirst({
    where: { id: roomId, domainId },
    select: ROOM_SELECT,
  })
  if (!room) throw new RoomNotFoundError()
  return room
}

async function publishRoomUpdated(
  roomId: string,
  domainId: string,
  status: string,
  assignedToUserId: string | null,
) {
  const pusher = getPusherServer()
  if (!pusher) return
  const payload = {
    roomId,
    status,
    assignedToUserId,
    updatedAt: new Date().toISOString(),
  }
  // Publish to both channels independently: the room channel drives the open
  // conversation view, the domain channel drives the inbox list. A failure on
  // one must not suppress the other, and must never fail the committed write.
  await afterResponse(async () => {
    const results = await Promise.allSettled([
      pusher.trigger(roomChannel(roomId), 'room.updated', payload),
      pusher.trigger(domainChannel(domainId), 'room.updated', payload),
    ])
    for (const result of results) {
      if (result.status === 'rejected') {
        logger.warn('pusher room.updated publish failed', { roomId, error: String(result.reason) })
      }
    }
  })
}

/**
 * Realtime events are only hints (every client re-reads the database), so the
 * visitor or agent must never wait for Pusher. Inside a request the publish
 * runs right after the response is sent; elsewhere (scripts, workers, tests)
 * it runs inline.
 */
async function afterResponse(task: () => Promise<void>): Promise<void> {
  try {
    after(task)
    return
  } catch {
    // Not inside a request.
  }
  await task()
}

/** Publish an already-committed message. Callers must invoke this *after* the
 *  database transaction commits; never inside a transaction.
 *
 *  The room channel updates the open transcript (dashboard + widget); the
 *  domain channel updates the dashboard inbox ordering/last message. */
async function publishMessageEvent(
  event: 'message.created' | 'message.updated',
  roomId: string,
  messageId: string,
  domainId: string
) {
  const pusher = getPusherServer()
  if (!pusher) return
  const payload = { roomId, messageId }
  await afterResponse(async () => {
    const results = await Promise.allSettled([
      pusher.trigger(roomChannel(roomId), event, payload),
      pusher.trigger(domainChannel(domainId), event, payload),
    ])
    for (const result of results) {
      if (result.status === 'rejected') {
        logger.warn(`pusher ${event} publish failed`, { roomId, messageId, error: String(result.reason) })
      }
    }
  })
}

export function publishMessageCreated(roomId: string, messageId: string, domainId: string) {
  return publishMessageEvent('message.created', roomId, messageId, domainId)
}

/** An existing message changed (reaction, delivery state). Clients refetch it. */
export function publishMessageUpdated(roomId: string, messageId: string, domainId: string) {
  return publishMessageEvent('message.updated', roomId, messageId, domainId)
}

/** Widget session → BOT → WAITING_AGENT. Idempotent on repeated requests and
 *  never assigns a human owner. */
export async function requestHandoff(roomId: string, domainId: string) {
  const room = await assertTenantRoom(roomId, domainId)

  if (room.status === 'WAITING_AGENT') {
    return { ok: true, chatRoomId: room.id, status: 'WAITING_AGENT' as const, transitioned: false }
  }
  if (room.status === 'CLOSED' || room.status === 'LIVE') {
    throw new RoomNotClaimableError()
  }

  // Atomic claim: only change if the room is still BOT and unassigned.
  const updated = await client.chatRoom.updateMany({
    where: { id: roomId, domainId, status: 'BOT', assignedToUserId: null },
    data: {
      status: 'WAITING_AGENT',
      handoffRequestedAt: new Date(),
      lastActivityAt: new Date(),
    },
  })

  if (updated.count === 0) {
    // Lost a race. Report the actual state rather than claiming success.
    const fresh = await client.chatRoom.findFirst({
      where: { id: roomId, domainId },
      select: { status: true },
    })
    if (!fresh) throw new RoomNotFoundError()
    if (fresh.status === 'WAITING_AGENT') {
      return { ok: true, chatRoomId: room.id, status: 'WAITING_AGENT' as const, transitioned: false }
    }
    throw new RoomNotClaimableError()
  }

  await publishRoomUpdated(roomId, domainId, 'WAITING_AGENT', null)
  return { ok: true, chatRoomId: room.id, status: 'WAITING_AGENT' as const, transitioned: true }
}

/** Clerk agent → BOT|WAITING_AGENT → LIVE. Atomic conditional update.
 *  Concurrent attempts: exactly one winner. A LIVE conversation owned by
 *  another agent is never silently overwritten. */
export async function takeOverConversation(roomId: string, domainId: string, clerkUserId: string) {
  // The time is read by the database after the row lock is granted, not in
  // JS before the UPDATE waits on it: when an AI reply holds the lock and
  // commits first, the takeover is then always stamped after that reply.
  const count = await client.$executeRaw`
    UPDATE "ChatRoom"
    SET status = 'LIVE', "assignedToUserId" = ${clerkUserId}::uuid,
        "lastActivityAt" = clock_timestamp(), "updatedAt" = clock_timestamp()
    WHERE id = ${roomId}::uuid AND "domainId" = ${domainId}::uuid
      AND status::text = ANY(${CLAIMABLE_STATUSES}::text[])
      AND "assignedToUserId" IS NULL`

  if (count === 0) {
    const fresh = await client.chatRoom.findFirst({
      where: { id: roomId, domainId },
      select: ROOM_SELECT,
    })
    if (!fresh) throw new RoomNotFoundError()
    if (fresh.status === 'CLOSED') throw new RoomClosedError()
    if (fresh.status === 'LIVE' && fresh.assignedToUserId === clerkUserId) {
      // Idempotent: this agent already owns the conversation.
      return { ok: true, chatRoom: fresh, alreadyOwned: true }
    }
    throw new TakeoverConflictError()
  }

  // The conditional UPDATE above is the source of truth for the committed
  // state, so we must not depend on a second read to build the response.
  const chatRoom = {
    id: roomId,
    domainId,
    status: 'LIVE' as const,
    assignedToUserId: clerkUserId,
    handoffRequestedAt: null,
  }
  await publishRoomUpdated(roomId, domainId, 'LIVE', clerkUserId)
  return { ok: true, chatRoom, alreadyOwned: false }
}

/** Owner, or an OWNER-role administrator, → LIVE/WAITING_AGENT → BOT.
 *  Clears the human assignment. */
export async function returnConversationToBot(
  roomId: string,
  domainId: string,
  clerkUserId: string,
  role: DomainRole,
) {
  const room = await assertTenantRoom(roomId, domainId)

  if (room.status === 'BOT') {
    return { ok: true, chatRoomId: room.id, status: 'BOT' as const }
  }
  if (room.status === 'CLOSED') throw new RoomClosedError()

  if (
    room.status === 'LIVE' &&
    room.assignedToUserId &&
    room.assignedToUserId !== clerkUserId &&
    role !== 'OWNER'
  ) {
    throw new NotConversationOwnerError()
  }

  // Include the observed owner in the predicate so a concurrent takeover
  // cannot be undone by a stale request.
  const where: Prisma.ChatRoomWhereInput = { id: roomId, domainId, status: room.status }
  if (room.status === 'LIVE') where.assignedToUserId = room.assignedToUserId
  else where.assignedToUserId = null

  const updated = await client.chatRoom.updateMany({
    where,
    data: {
      status: 'BOT',
      assignedToUserId: null,
      handoffRequestedAt: null,
      lastActivityAt: new Date(),
    },
  })

  if (updated.count === 0) {
    const fresh = await client.chatRoom.findFirst({
      where: { id: roomId, domainId },
      select: { id: true, status: true, assignedToUserId: true },
    })
    if (!fresh) throw new RoomNotFoundError()
    if (fresh.status === 'BOT') return { ok: true, chatRoomId: room.id, status: 'BOT' as const }
    if (fresh.status === 'CLOSED') throw new RoomClosedError()
    if (
      fresh.status === 'LIVE' &&
      fresh.assignedToUserId !== clerkUserId &&
      role !== 'OWNER'
    ) {
      throw new NotConversationOwnerError()
    }
    throw new ConversationConflictError()
  }

  await publishRoomUpdated(roomId, domainId, 'BOT', null)
  return { ok: true, chatRoomId: room.id, status: 'BOT' as const }
}

/** Owner, or an OWNER-role administrator, → CLOSED. Terminal. */
export async function closeConversation(
  roomId: string,
  domainId: string,
  clerkUserId: string,
  role: DomainRole,
) {
  const room = await assertTenantRoom(roomId, domainId)

  if (room.status === 'CLOSED') {
    return { ok: true, chatRoomId: room.id, status: 'CLOSED' as const }
  }
  if (
    room.status === 'LIVE' &&
    room.assignedToUserId &&
    room.assignedToUserId !== clerkUserId &&
    role !== 'OWNER'
  ) {
    throw new NotConversationOwnerError()
  }

  const where: Prisma.ChatRoomWhereInput = { id: roomId, domainId, status: room.status }
  if (room.status === 'LIVE') where.assignedToUserId = room.assignedToUserId
  else where.assignedToUserId = null

  const updated = await client.chatRoom.updateMany({
    where,
    data: { status: 'CLOSED', assignedToUserId: null, lastActivityAt: new Date() },
  })

  if (updated.count === 0) {
    const fresh = await client.chatRoom.findFirst({
      where: { id: roomId, domainId },
      select: { id: true, status: true, assignedToUserId: true },
    })
    if (!fresh) throw new RoomNotFoundError()
    if (fresh.status === 'CLOSED') {
      return { ok: true, chatRoomId: room.id, status: 'CLOSED' as const }
    }
    if (
      fresh.status === 'LIVE' &&
      fresh.assignedToUserId !== clerkUserId &&
      role !== 'OWNER'
    ) {
      throw new NotConversationOwnerError()
    }
    throw new ConversationConflictError()
  }

  await publishRoomUpdated(roomId, domainId, 'CLOSED', null)
  return { ok: true, chatRoomId: room.id, status: 'CLOSED' as const }
}

type LockedRoom = {
  id: string
  domainId: string
  status: ChatRoomStatus
  assignedToUserId: string | null
  channel: 'WIDGET' | 'WHATSAPP'
}

/** Lock the room row for the duration of the surrounding transaction.
 *  This is what makes "verify ownership then insert" atomic: concurrent
 *  ownership transitions block on this row until the message commits. */
async function lockRoom(tx: Prisma.TransactionClient, roomId: string): Promise<LockedRoom | null> {
  const rows = await tx.$queryRaw<LockedRoom[]>`
    SELECT "id", "domainId", "status", "assignedToUserId", "channel"
    FROM "ChatRoom"
    WHERE "id" = ${roomId}::uuid
    FOR UPDATE
  `
  return rows[0] ?? null
}

export type CreateAgentMessageInput = {
  roomId: string
  domainId: string
  clerkUserId: string
  content: string
  idempotencyKey?: string
  /** Structured WhatsApp content (media, interactive). WhatsApp rooms only. */
  richContent?: MessageContent
}

/** Create an agent message inside a transaction while holding a row lock on
 *  the conversation. Ownership, status, tenant and message insert are one
 *  atomic unit. Publication happens in the caller after commit. */
export async function createAgentMessage(
  tx: Prisma.TransactionClient,
  input: CreateAgentMessageInput,
) {
  const room = await lockRoom(tx, input.roomId)
  if (!room || room.domainId !== input.domainId) throw new RoomNotFoundError()
  if (room.status === 'CLOSED') throw new RoomClosedError()
  if (input.richContent && room.channel !== 'WHATSAPP') {
    throw new HttpError(409, 'RICH_CONTENT_WHATSAPP_ONLY')
  }
  if (room.status !== 'LIVE' || room.assignedToUserId !== input.clerkUserId) {
    throw new NotConversationOwnerError()
  }

  // Because every agent message locks the same room row, a retry with the same
  // idempotency key is serialized behind the original insert and sees it here.
  if (input.idempotencyKey) {
    const existing = await tx.chatMessage.findFirst({
      where: { chatRoomId: input.roomId, idempotencyKey: input.idempotencyKey },
      select: MESSAGE_SELECT,
    })
    if (existing) return { ...existing, channel: room.channel }
  }

  const message = await tx.chatMessage.create({
    data: {
      chatRoomId: input.roomId,
      message: input.content,
      senderType: 'AGENT',
      senderUserId: input.clerkUserId,
      idempotencyKey: input.idempotencyKey ?? null,
      deliveryStatus: room.channel === 'WHATSAPP' ? 'QUEUED' : null,
      kind: input.richContent?.kind ?? null,
      metadata:
        room.channel === 'WHATSAPP'
          ? ({
              channel: 'WHATSAPP',
              ...(input.richContent ? { content: input.richContent } : {}),
            } as Prisma.InputJsonValue)
          : undefined,
    },
    select: MESSAGE_SELECT,
  })

  await tx.chatRoom.update({
    where: { id: input.roomId },
    data: { lastActivityAt: new Date() },
  })

  return { ...message, channel: room.channel }
}
