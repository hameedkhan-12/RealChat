import 'server-only'
import { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'

import type { InboxPageData, InboxStatus } from '@/lib/inbox'
export type { InboxStatus }

export type ChatRoomItem = {
  id: string
  status: string
  createdAt: Date
  lastActivityAt: Date | null
  consentAt: Date | null
  flowCompletedAt: Date | null
  pageUrl: string | null
  customer: {
    id: string
    email: string | null
    name: string | null
    phone: string | null
  }
  assignedToUserId: string | null
  latestMessage: string | null
  project: { id: string; name: string } | null
  qualificationStatus: string | null
  channel: 'WIDGET' | 'WHATSAPP'
  unread: number
  leadStatus: string | null
  assigneeName: string | null
}

export type InboxPage = { items: ChatRoomItem[]; nextCursor: string | null }

export type InboxQuery = {
  domainId: string
  status?: InboxStatus
  search?: string
  cursor?: string
  limit?: number
}

/** Cursor = `lastActivityAt ISO|id`. Anything malformed is ignored (first page). */
function parseCursor(cursor?: string): { at: Date; id: string } | null {
  if (!cursor) return null
  const sep = cursor.lastIndexOf('|')
  if (sep <= 0) return null
  const at = new Date(cursor.slice(0, sep))
  const id = cursor.slice(sep + 1)
  return Number.isNaN(at.getTime()) || !id ? null : { at, id }
}

/**
 * Latest message text per room, one indexed probe per room
 * (`ChatMessage(chatRoomId, createdAt)`). A nested `messages: { take: 1 }`
 * select would load every message of every listed room and trim in memory.
 */
async function latestMessages(roomIds: string[]): Promise<Map<string, string>> {
  if (roomIds.length === 0) return new Map()
  const rows = await client.$queryRaw<Array<{ roomId: string; message: string }>>(Prisma.sql`
    SELECT r.id::text AS "roomId", m.message
    FROM unnest(${roomIds}::uuid[]) AS r(id)
    CROSS JOIN LATERAL (
      SELECT message FROM "ChatMessage"
      WHERE "chatRoomId" = r.id
      ORDER BY "createdAt" DESC
      LIMIT 1
    ) m
  `)
  return new Map(rows.map((r) => [r.roomId, r.message]))
}

/** Unopened buyer messages per room, from `ChatMessage(chatRoomId, createdAt)`. */
async function unreadCounts(roomIds: string[]): Promise<Map<string, number>> {
  if (roomIds.length === 0) return new Map()
  const rows = await client.$queryRaw<Array<{ roomId: string; count: number }>>(Prisma.sql`
    SELECT "chatRoomId"::text AS "roomId", COUNT(*)::int AS count
    FROM "ChatMessage"
    WHERE "chatRoomId" = ANY(${roomIds}::uuid[]) AND "senderType" = 'VISITOR' AND seen = false
    GROUP BY "chatRoomId"
  `)
  return new Map(rows.map((r) => [r.roomId, r.count]))
}

/**
 * One page of a website's inbox, newest activity first. Callers must have
 * checked access to `domainId` already.
 */
export async function listChatRooms(q: InboxQuery): Promise<InboxPage> {
  const limit = Math.min(Math.max(q.limit ?? 20, 1), 50)
  const where: Prisma.ChatRoomWhereInput = { domainId: q.domainId }
  if (q.status) where.status = q.status
  const search = q.search?.trim()
  if (search) {
    where.customer = {
      OR: [
        { name: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { phone: { contains: search } },
      ],
    }
  }
  const cursor = parseCursor(q.cursor)
  if (cursor) {
    where.OR = [
      { lastActivityAt: { lt: cursor.at } },
      { lastActivityAt: cursor.at, id: { gt: cursor.id } },
    ]
  }

  const rooms = await client.chatRoom.findMany({
    where,
    orderBy: [{ lastActivityAt: 'desc' }, { id: 'asc' }],
    take: limit + 1,
    select: {
      id: true,
      status: true,
      createdAt: true,
      lastActivityAt: true,
      consentAt: true,
      flowCompletedAt: true,
      pageUrl: true,
      assignedToUserId: true,
      project: { select: { id: true, name: true } },
      channel: true,
      qualification: { select: { status: true } },
      lead: { select: { status: true } },
      assignedTo: { select: { fullname: true } },
      customer: { select: { id: true, email: true, name: true, phone: true } },
    },
  })

  const hasMore = rooms.length > limit
  const items = hasMore ? rooms.slice(0, limit) : rooms
  const last = items[items.length - 1]
  const nextCursor = hasMore && last?.lastActivityAt ? `${last.lastActivityAt.toISOString()}|${last.id}` : null
  const ids = items.map((r) => r.id)
  const [latest, unread] = await Promise.all([latestMessages(ids), unreadCounts(ids)])

  return {
    items: items.map((r) => ({
      id: r.id,
      status: r.status,
      createdAt: r.createdAt,
      lastActivityAt: r.lastActivityAt,
      consentAt: r.consentAt,
      flowCompletedAt: r.flowCompletedAt,
      pageUrl: r.pageUrl,
      customer: r.customer,
      assignedToUserId: r.assignedToUserId,
      latestMessage: latest.get(r.id) || null,
      project: r.project,
      qualificationStatus: r.qualification?.status ?? null,
      channel: r.channel,
      unread: unread.get(r.id) ?? 0,
      leadStatus: r.lead?.status ?? null,
      assigneeName: r.assignedTo?.fullname ?? null,
    })),
    nextCursor,
  }
}

/** Dates to ISO strings, for the client list (props and the JSON API alike). */
export function toInboxPageData(page: InboxPage): InboxPageData {
  return {
    nextCursor: page.nextCursor,
    items: page.items.map((r) => ({
      id: r.id,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
      lastActivityAt: r.lastActivityAt?.toISOString() ?? null,
      customer: r.customer,
      assignedToUserId: r.assignedToUserId,
      latestMessage: r.latestMessage,
      project: r.project,
      qualificationStatus: r.qualificationStatus,
      channel: r.channel,
      unread: r.unread,
      leadStatus: r.leadStatus,
      assigneeName: r.assigneeName,
    })),
  }
}
