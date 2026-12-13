'use server'

import { client } from '@/lib/prisma'
import { requireDomainAccess, requireResourceAccess, requireUser } from '@/lib/auth'
import { action } from '@/lib/action'
import { logger } from '@/lib/logger'
import { HttpError } from '@/lib/errors'
import { LeadQualificationInputSchema, type LeadQualificationInput } from '@/lib/validation'
import { z } from 'zod'
import { getServiceWindow, sendAgentWhatsAppReaction } from '@/server/communications/whatsapp/whatsapp.service'
import { AgentMessageBody, sendAgentMessage } from '@/server/conversations/agent-send'
import type { MessageContent } from '@/lib/whatsapp/content'
import { templateNeeds } from '@/lib/whatsapp/templates'
import { publishMessageUpdated } from '@/server/conversation-ownership'
import {
  requestHandoff,
  takeOverConversation,
  returnConversationToBot,
  closeConversation,
  createAgentMessage,
  publishMessageCreated,
  RoomNotFoundError,
  TakeoverConflictError,
  NotConversationOwnerError,
  RoomClosedError,
  RoomNotClaimableError,
} from '@/server/conversation-ownership'

export type ActionResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number }

export type ChatRoomStatus = 'BOT' | 'WAITING_AGENT' | 'LIVE' | 'CLOSED'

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
}

export const onRequestHandoff = async (roomId: string): Promise<ActionResult> => {
  const access = await requireResourceAccess('chatRoom', roomId)
  try {
    const result = await requestHandoff(roomId, access.domainId)
    return { ok: true, data: result }
  } catch (e) {
    if (e instanceof RoomNotFoundError) return { ok: false, error: e.code, status: 404 }
    if (e instanceof RoomNotClaimableError) return { ok: false, error: e.code, status: 409 }
    if (e instanceof HttpError) return { ok: false, error: e.code, status: e.status }
    logger.error('onRequestHandoff failed', { error: String(e), roomId })
    return { ok: false, error: 'Failed to request handoff', status: 500 }
  }
}

export const onTakeoverConversation = async (roomId: string): Promise<ActionResult> => {
  const { user } = await requireUser()
  const access = await requireResourceAccess('chatRoom', roomId)
  try {
    const result = await takeOverConversation(roomId, access.domainId, user.id)
    return { ok: true, data: result }
  } catch (e) {
    if (e instanceof RoomNotFoundError) return { ok: false, error: e.code, status: 404 }
    if (e instanceof RoomClosedError) return { ok: false, error: e.code, status: 409 }
    if (e instanceof TakeoverConflictError) return { ok: false, error: e.code, status: 409 }
    if (e instanceof HttpError) return { ok: false, error: e.code, status: e.status }
    logger.error('onTakeoverConversation failed', { error: String(e), roomId })
    return { ok: false, error: 'Failed to take over conversation', status: 500 }
  }
}

export const onCloseConversation = async (id: string): Promise<ActionResult> => {
  const { user } = await requireUser()
  const access = await requireResourceAccess('chatRoom', id)
  try {
    const result = await closeConversation(id, access.domainId, user.id, access.membership.role)
    return { ok: true, data: result }
  } catch (e) {
    if (e instanceof RoomClosedError) return { ok: true, data: { status: 'CLOSED' } }
    if (e instanceof RoomNotFoundError) return { ok: false, error: e.code, status: 404 }
    if (e instanceof HttpError) return { ok: false, error: e.code, status: e.status }
    logger.error('onCloseConversation failed', { error: String(e), chatRoomId: id })
    return { ok: false, error: 'Failed to close conversation', status: 500 }
  }
}

export const onReturnToBot = async (id: string): Promise<ActionResult> => {
  const { user } = await requireUser()
  const access = await requireResourceAccess('chatRoom', id)
  try {
    const result = await returnConversationToBot(id, access.domainId, user.id, access.membership.role)
    return { ok: true, data: result }
  } catch (e) {
    if (e instanceof RoomClosedError) return { ok: false, error: e.code, status: 409 }
    if (e instanceof RoomNotFoundError) return { ok: false, error: e.code, status: 404 }
    if (e instanceof HttpError) return { ok: false, error: e.code, status: e.status }
    logger.error('onReturnToBot failed', { error: String(e), chatRoomId: id })
    return { ok: false, error: 'Failed to return to bot', status: 500 }
  }
}

export const onGetConversationMode = async (id: string) => {
  const access = await requireResourceAccess('chatRoom', id)
  try {
    const chatRoom = await client.chatRoom.findFirst({
      where: { id, domainId: access.domainId },
      select: { status: true },
    })
    return chatRoom ? { live: chatRoom.status === 'LIVE', status: chatRoom.status } : null
  } catch (error) {
    logger.error('onGetConversationMode failed', { error: String(error), chatRoomId: id })
  }
}

export type ConversationState = {
  id: string
  status: ChatRoomStatus
  assignedToUserId: string | null
  handoffRequestedAt: Date | null
  lastActivityAt: Date | null
  assignedAgent: { id: string; fullname: string | null } | null
}

/**
 * Authoritative room state for realtime reconciliation. `room.updated` is only
 * a notification; the dashboard always calls this after receiving it instead
 * of trusting the event payload.
 */
export const onGetConversationState = async (
  id: string
): Promise<ActionResult<ConversationState>> => {
  const access = await requireResourceAccess('chatRoom', id)
  try {
    const room = await client.chatRoom.findFirst({
      where: { id, domainId: access.domainId },
      select: {
        id: true,
        status: true,
        assignedToUserId: true,
        handoffRequestedAt: true,
        lastActivityAt: true,
        assignedTo: { select: { id: true, fullname: true } },
      },
    })
    if (!room) return { ok: false, error: 'ROOM_NOT_FOUND', status: 404 }

    const { assignedTo, ...rest } = room
    return { ok: true, data: { ...rest, assignedAgent: assignedTo } }
  } catch (error) {
    logger.error('onGetConversationState failed', { error: String(error), chatRoomId: id })
    return { ok: false, error: 'Failed to load conversation state', status: 500 }
  }
}

export const onOwnerSendMessage = async (
  domainId: string,
  chatroom: string,
  message: string,
  /** WhatsApp rooms: rich content and quoting (see AgentMessageBody). */
  options: { whatsapp?: unknown; replyToMessageId?: string; idempotencyKey?: string } = {}
): Promise<ActionResult> => {
  const parsed = AgentMessageBody.safeParse({
    domainId,
    chatRoomId: chatroom,
    content: message?.trim() ? message : undefined,
    ...options,
  })
  if (!parsed.success) return { ok: false, error: 'VALIDATION', status: 400 }

  const { user } = await requireDomainAccess(parsed.data.domainId, 'AGENT')
  try {
    // One shared path with the API route: preflight, locked insert,
    // publish after commit, then the provider send.
    const { message: created, whatsapp } = await sendAgentMessage(user.id, parsed.data)
    return {
      ok: true,
      data: {
        message: [{ ...created, role: 'assistant' }],
        ...(whatsapp ? { whatsapp } : {}),
      },
    }
  } catch (e) {
    if (e instanceof NotConversationOwnerError) return { ok: false, error: e.code, status: 403 }
    if (e instanceof RoomClosedError) return { ok: false, error: e.code, status: 409 }
    if (e instanceof RoomNotFoundError) return { ok: false, error: e.code, status: 404 }
    if (e instanceof HttpError) return { ok: false, error: e.code, status: e.status }
    logger.error('onOwnerSendMessage failed', { error: String(e), chatRoomId: chatroom })
    return { ok: false, error: 'Failed to send message', status: 500 }
  }
}

function messageDisplay(metadata: unknown): { content: MessageContent | null; reactions: Record<string, string> } {
  const m = (metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {}) as Record<string, unknown>
  return {
    content: (m.content as MessageContent | undefined) ?? null,
    reactions: (m.reactions as Record<string, string> | undefined) ?? {},
  }
}

/** Composer state for a WhatsApp room: service window and sendable templates. */
export const onGetWhatsAppComposer = async (roomId: string): Promise<ActionResult> => {
  const access = await requireResourceAccess('chatRoom', z.string().uuid().parse(roomId))
  const room = await client.chatRoom.findFirst({
    where: { id: roomId, domainId: access.domainId },
    select: { channel: true, channelRef: { select: { whatsAppConfig: { select: { businessAccountId: true } } } } },
  })
  if (room?.channel !== 'WHATSAPP') return { ok: false, error: 'NOT_A_WHATSAPP_ROOM', status: 409 }
  const businessAccountId =
    room.channelRef?.whatsAppConfig?.businessAccountId ??
    (await client.whatsAppConfig.findFirst({
      where: { domainId: access.domainId, isActive: true },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
      select: { businessAccountId: true },
    }))?.businessAccountId ??
    null
  const [window, templates] = await Promise.all([
    getServiceWindow(access.domainId, roomId),
    businessAccountId
      ? client.whatsAppTemplate.findMany({
          where: { domainId: access.domainId, businessAccountId, status: 'APPROVED' },
          orderBy: [{ name: 'asc' }, { language: 'asc' }],
          select: { id: true, name: true, language: true, category: true, parameterFormat: true, components: true },
        })
      : Promise.resolve([]),
  ])
  return {
    ok: true,
    data: { window, templates: templates.map((t) => ({ ...t, needs: templateNeeds(t) })) },
  }
}

/** React to a message in a WhatsApp conversation; an empty emoji removes it. */
export const onReactToMessage = async (
  domainId: string,
  roomId: string,
  messageId: string,
  emoji: string
): Promise<ActionResult> => {
  const parsed = z
    .object({ domainId: z.string().uuid(), roomId: z.string().uuid(), messageId: z.string().uuid(), emoji: z.string().max(16) })
    .safeParse({ domainId, roomId, messageId, emoji })
  if (!parsed.success) return { ok: false, error: 'VALIDATION', status: 400 }
  await requireDomainAccess(parsed.data.domainId, 'AGENT')
  try {
    const result = await sendAgentWhatsAppReaction({
      domainId: parsed.data.domainId,
      roomId: parsed.data.roomId,
      messageId: parsed.data.messageId,
      emoji: parsed.data.emoji,
    })
    if (!result.accepted) return { ok: false, error: result.error ?? 'WHATSAPP_SEND_FAILED', status: 502 }
    await publishMessageUpdated(parsed.data.roomId, parsed.data.messageId, parsed.data.domainId)
    return { ok: true, data: null }
  } catch (e) {
    if (e instanceof HttpError) return { ok: false, error: e.code, status: e.status }
    throw e
  }
}

export const onGetDomainChatRooms = async (
  domainId: string,
  filter?: 'WAITING_AGENT' | 'LIVE' | 'CLOSED' | 'BOT',
  search?: string,
  cursor?: string,
  limit = 20
): Promise<ActionResult<{ items: ChatRoomItem[]; nextCursor: string | null }>> => {
  await requireDomainAccess(domainId)

  const parsedLimit = Math.min(Math.max(limit, 1), 50)

  const where: any = { domainId }
  if (filter) where.status = filter
  if (search) {
    where.customer = {
      OR: [
        { name: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
      ],
    }
  }

  // Cursor-based pagination: (lastActivityAt DESC, id ASC) lexicographic predicate
  if (cursor) {
    const [lastActivityAt, id] = cursor.split('|')
    where.OR = [
      { lastActivityAt: { lt: new Date(lastActivityAt) } },
      { lastActivityAt: new Date(lastActivityAt), id: { gt: id } },
    ]
  }

  try {
    const rooms = await client.chatRoom.findMany({
      where,
      orderBy: [{ lastActivityAt: 'desc' }, { id: 'asc' }],
      take: parsedLimit + 1,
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
        qualification: { select: { status: true } },
        customer: {
          select: {
            id: true,
            email: true,
            name: true,
            phone: true,
          },
        },
        messages: {
          select: { id: true, senderType: true, message: true, createdAt: true, seen: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    })

    const hasMore = rooms.length > parsedLimit
    const items = hasMore ? rooms.slice(0, parsedLimit) : rooms
    const nextCursor = hasMore
      ? `${items[parsedLimit - 1].lastActivityAt.toISOString()}|${items[parsedLimit - 1].id}`
      : null

    return {
      ok: true,
      data: {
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
          latestMessage: r.messages[0]?.message || null,
          project: r.project,
          qualificationStatus: r.qualification?.status ?? null,
        })),
        nextCursor,
      },
    }
  } catch (error) {
    logger.error('onGetDomainChatRooms failed', { error: String(error), domainId })
    return { ok: false, error: 'Failed to load conversations', status: 500 }
  }
}

export const onGetChatMessages = async (
  id: string,
  cursor?: string,
  limit = 50
): Promise<ActionResult> => {
  // Resolve the room's tenant first, then scope the actual read by BOTH the
  // room id and that domain. Authorization and the query cannot drift apart.
  const access = await requireResourceAccess('chatRoom', id)

  const parsedLimit = Math.min(Math.max(limit, 1), 100)

  const where: any = { chatRoomId: id }

  // Cursor-based pagination: (createdAt ASC, id ASC) lexicographic predicate
  if (cursor) {
    const [createdAt, msgId] = cursor.split('|')
    where.OR = [
      { createdAt: { gt: new Date(createdAt) } },
      { createdAt: new Date(createdAt), id: { gt: msgId } },
    ]
  }

  try {
    const room = await client.chatRoom.findFirst({
      where: { id, domainId: access.domainId },
      select: {
        id: true,
        status: true,
        lastActivityAt: true,
        customer: { select: { email: true, name: true, phone: true } },
        messages: {
          select: {
            id: true,
            senderType: true,
            message: true,
            createdAt: true,
            seen: true,
            senderUserId: true,
            deliveryStatus: true,
            deliveryError: true,
            providerMessageId: true,
            kind: true,
            metadata: true,
          },
          where,
          // Without a cursor the transcript needs the LATEST messages: the
          // oldest-first page stopped showing new messages after the 50th.
          orderBy: cursor
            ? [{ createdAt: 'asc' }, { id: 'asc' }]
            : [{ createdAt: 'desc' }, { id: 'desc' }],
          take: parsedLimit + 1,
        },
      },
    })
    if (!room) return { ok: true, data: undefined }

    const hasMore = room.messages.length > parsedLimit
    const page = hasMore ? room.messages.slice(0, parsedLimit) : room.messages
    const items = cursor ? page : [...page].reverse()
    // After a cursor: more newer messages follow. Latest page: none newer.
    const nextCursor =
      cursor && hasMore ? `${items[parsedLimit - 1].createdAt.toISOString()}|${items[parsedLimit - 1].id}` : null

    return {
      ok: true,
      data: [
        {
          id: room.id,
          status: room.status,
          lastActivityAt: room.lastActivityAt,
          customer: room.customer,
          message: items.map(({ metadata, ...m }) => ({
            ...m,
            // Only the display parts of metadata reach the client.
            ...messageDisplay(metadata),
            role: m.senderType === 'VISITOR' ? 'user' : 'assistant',
          })),
          nextCursor,
          hasOlder: !cursor && hasMore,
        },
      ],
    }
  } catch (error) {
    logger.error('onGetChatMessages failed', { error: String(error), chatRoomId: id })
    return { ok: false, error: 'Failed to load messages', status: 500 }
  }
}

export const onViewUnReadMessages = async (id: string) => {
  await requireResourceAccess('chatRoom', id)
  try {
    await client.chatMessage.updateMany({ where: { chatRoomId: id }, data: { seen: true } })
  } catch (error) {
    logger.error('onViewUnReadMessages failed', { error: String(error), chatRoomId: id })
  }
}

export const onRealTimeChat = async (
  chatRoom: string,
  message: string,
  id: string,
  role: 'assistant' | 'user'
) => {
  // TODO(Phase 2): send via server-only Pusher on private channels
  void chatRoom; void message; void id; void role
}

export type LeadQualificationView = {
  id: string
  propertyType: string | null
  budget: string | null
  purpose: string | null
  timeline: string | null
  contactPreference: string | null
  status: string
  notes: string | null
  updatedAt: Date
} | null

/** Authorized structured summary for one conversation. */
export const onGetLeadQualification = async (
  roomId: string
): Promise<ActionResult<{
  project: { id: string; name: string; type: string; status: string } | null
  qualification: LeadQualificationView
}>> => {
  return action(async () => {
    const access = await requireResourceAccess('chatRoom', roomId, 'AGENT')
    const room = await client.chatRoom.findFirst({
      where: { id: roomId, domainId: access.domainId },
      select: {
        project: { select: { id: true, name: true, type: true, status: true } },
        qualification: {
          select: {
            id: true,
            propertyType: true,
            budget: true,
            purpose: true,
            timeline: true,
            contactPreference: true,
            status: true,
            notes: true,
            updatedAt: true,
          },
        },
      },
    })
    if (!room) throw new HttpError(404, 'ROOM_NOT_FOUND')
    return { project: room.project, qualification: room.qualification }
  })
}

/**
 * Agent/owner edit of the structured lead projection only. CustomerResponses
 * (the original questionnaire history) is intentionally never written here.
 */
export const onUpdateLeadQualification = async (
  roomId: string,
  input: LeadQualificationInput
): Promise<ActionResult<LeadQualificationView>> => {
  return action(async () => {
    const access = await requireResourceAccess('chatRoom', roomId, 'AGENT')
    const parsed = LeadQualificationInputSchema.parse(input)

    const room = await client.chatRoom.findFirst({
      where: { id: roomId, domainId: access.domainId },
      select: { id: true },
    })
    if (!room) throw new HttpError(404, 'ROOM_NOT_FOUND')

    const qualification = await client.leadQualification.upsert({
      where: { roomId },
      create: {
        roomId,
        domainId: access.domainId,
        propertyType: parsed.propertyType ?? null,
        budget: parsed.budget ?? null,
        purpose: parsed.purpose ?? null,
        timeline: parsed.timeline ?? null,
        contactPreference: parsed.contactPreference ?? null,
        status: parsed.status ?? 'NEW',
        notes: parsed.notes ?? null,
        updatedByUserId: access.user.id,
      },
      update: {
        ...(parsed.propertyType !== undefined && { propertyType: parsed.propertyType }),
        ...(parsed.budget !== undefined && { budget: parsed.budget }),
        ...(parsed.purpose !== undefined && { purpose: parsed.purpose }),
        ...(parsed.timeline !== undefined && { timeline: parsed.timeline }),
        ...(parsed.contactPreference !== undefined && {
          contactPreference: parsed.contactPreference,
        }),
        ...(parsed.status !== undefined && { status: parsed.status }),
        ...(parsed.notes !== undefined && { notes: parsed.notes }),
        updatedByUserId: access.user.id,
      },
      select: {
        id: true,
        propertyType: true,
        budget: true,
        purpose: true,
        timeline: true,
        contactPreference: true,
        status: true,
        notes: true,
        updatedAt: true,
      },
    })
    return qualification
  })
}

export const onGetCustomerAnswers = async (customerId: string): Promise<ActionResult> => {
  return action(async () => {
    const access = await requireResourceAccess('customer', customerId, 'AGENT')
    const customer = await client.customer.findUnique({
      where: { id: customerId, domainId: access.domainId },
      select: {
        email: true,
        name: true,
        phone: true,
        consentAt: true,
        questions: { select: { id: true, question: true, answered: true, stepKey: true, createdAt: true }, orderBy: { createdAt: 'asc' } },
        chatRooms: {
          select: {
            id: true,
            status: true,
            createdAt: true,
            flowCompletedAt: true,
            project: { select: { id: true, name: true, type: true, status: true } },
            qualification: {
              select: {
                id: true,
                propertyType: true,
                budget: true,
                purpose: true,
                timeline: true,
                contactPreference: true,
                status: true,
                notes: true,
                updatedAt: true,
              },
            },
          },
          orderBy: { createdAt: 'desc' },
        },
      },
    })
    if (!customer) return { ok: false, error: 'FORBIDDEN', status: 403 }
    return { ok: true, data: customer }
  })
}
