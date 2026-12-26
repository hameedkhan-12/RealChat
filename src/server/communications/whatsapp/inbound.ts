import 'server-only'
import type { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/http'
import { logger } from '@/lib/logger'
import { normalizeBsuid, normalizeWhatsAppId } from '@/lib/communications'
import { phoneKey } from '@/lib/contact-keys'
import { publishMessageCreated, publishMessageUpdated } from '@/server/conversation-ownership'
import { isAgentActive } from '@/server/agent/run'
import { confirmOptOut, handleReactivationReply } from '@/server/reactivation'
import { enqueueDelivery } from '../delivery-store'
import { applyTemplateWebhook, type TemplateWebhookChange } from './templates'
import { needsTranscript } from '@/lib/voice-notes'
import { parseInboundMessage, withReaction, type InboundWhatsAppMessage } from '@/lib/whatsapp/content'

/** Minimal official Cloud API webhook shape (only fields we consume). */
export type WhatsAppWebhookPayload = {
  object?: string
  entry?: Array<{
    /** WhatsApp Business Account id. */
    id?: string
    changes?: Array<{
      field?: string
      value?: TemplateWebhookChange['value'] & {
        metadata?: { phone_number_id?: string; display_phone_number?: string }
        contacts?: Array<{ wa_id?: string; user_id?: string; profile?: { name?: string; username?: string } }>
        messages?: Array<
          InboundWhatsAppMessage & {
            from?: string
            from_user_id?: string
            system?: { type?: string; user_id?: string; previous_user_id?: string }
            timestamp?: string
          }
        >
        statuses?: Array<{
          id?: string
          status?: string
          recipient_id?: string
          timestamp?: string
          errors?: Array<{ code?: number; title?: string }>
        }>
      }
    }>
  }>
}

export type WebhookResult = {
  inboundMessages: number
  duplicateMessages: number
  statusUpdates: number
  identityChanges: number
  reactions: number
  templateUpdates: number
  skipped: number
  /** Rooms the AI agent owns that got new messages; the caller runs the agent. */
  agentRoomIds: string[]
  /** Voice notes to transcribe; the caller does it before the agent runs. */
  voiceMessageIds: string[]
}

const STATUS_MAP: Record<string, 'SENT' | 'DELIVERED' | 'READ' | 'FAILED'> = {
  sent: 'SENT',
  delivered: 'DELIVERED',
  read: 'READ',
  failed: 'FAILED',
}

/** Delivery states in the only order they may advance. */
const STATUS_ORDER = ['QUEUED', 'SENT', 'DELIVERED', 'READ', 'FAILED'] as const

function isUniqueError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'P2002')
}

type ChannelContext = { domainId: string; workspaceId: string; channelId: string | null }

/**
 * Who sent an inbound message. Meta always sends the BSUID
 * (`from_user_id`) and omits the phone (`from`) when a user with a username
 * shares none, so either may be missing, but never both.
 */
type SenderIds = { waId: string | null; bsuid: string | null }

function identityKeys(ids: SenderIds) {
  return [
    ...(ids.bsuid ? [{ kind: 'WA_BSUID' as const, externalId: ids.bsuid }] : []),
    ...(ids.waId ? [{ kind: 'WA_ID' as const, externalId: ids.waId }] : []),
  ]
}

async function resolveCustomer(input: ChannelContext & SenderIds & { name: string | null }) {
  // A known identity is an exact unique-index hit; BSUID wins over phone
  // because it survives a phone number change.
  const identities = await client.contactIdentity.findMany({
    where: { domainId: input.domainId, OR: identityKeys(input) },
    select: { kind: true, customerId: true },
  })
  const known = identities.find((i) => i.kind === 'WA_BSUID') ?? identities[0]
  if (known) return known.customerId

  if (input.waId) {
    // Only an exact, unambiguous match inside this domain may be reused: the
    // same number given in a website chat (any format: 03xx, +92, 0092) is
    // the same buyer. Two or more matches always create a fresh customer.
    const matches = await client.customer.findMany({
      where: { domainId: input.domainId, phoneKey: phoneKey(input.waId), mergedIntoCustomerId: null },
      select: { id: true },
      take: 2,
    })
    if (matches.length === 1) return matches[0].id
  }

  const created = await client.customer.create({
    data: {
      domainId: input.domainId,
      name: input.name,
      phone: input.waId ? `+${input.waId}` : null,
      // The person initiated contact with the business, which is the existing
      // consent signal for this channel. No widget consent is copied over.
      consentAt: new Date(),
    },
    select: { id: true },
  })
  return created.id
}

/** Records the sender's ids for this customer; an existing link is kept. */
async function rememberIdentities(input: ChannelContext & SenderIds & { customerId: string }) {
  await client.contactIdentity.createMany({
    data: identityKeys(input).map((key) => ({
      workspaceId: input.workspaceId,
      domainId: input.domainId,
      customerId: input.customerId,
      channelType: 'WHATSAPP' as const,
      ...key,
    })),
    skipDuplicates: true,
  })
}

/** Thread keys, phone first: a thread started by phone keeps its key when
 *  the user later adopts a username. */
function threadKeys(ids: SenderIds): string[] {
  return [ids.waId, ids.bsuid].filter((v): v is string => Boolean(v))
}

/** Threads are per business number; legacy rooms without one still match. */
function channelScope(channelId: string | null) {
  return channelId ? { OR: [{ channelId }, { channelId: null }] } : {}
}

async function findRoom(domainId: string, channelId: string | null, ids: SenderIds) {
  return client.chatRoom.findFirst({
    where: { domainId, channel: 'WHATSAPP', externalThreadId: { in: threadKeys(ids) }, ...channelScope(channelId) },
    orderBy: { createdAt: 'asc' },
    select: { id: true, customerId: true },
  })
}

async function resolveRoom(input: ChannelContext & SenderIds & { name: string | null }) {
  const existing = await findRoom(input.domainId, input.channelId, input)
  if (existing) {
    // A sender seen with both ids links the second one to the same contact,
    // so a later BSUID-only message still lands in this thread's contact.
    if (input.waId && input.bsuid) await rememberIdentities({ ...input, customerId: existing.customerId })
    return { roomId: existing.id, created: false }
  }

  const customerId = await resolveCustomer(input)
  await rememberIdentities({ ...input, customerId })

  // A known contact writing under its other id (e.g. BSUID only, after the
  // thread was keyed on the phone) continues its existing thread.
  const contactThread = await client.chatRoom.findFirst({
    where: { domainId: input.domainId, channel: 'WHATSAPP', customerId, ...channelScope(input.channelId) },
    orderBy: { lastActivityAt: 'desc' },
    select: { id: true },
  })
  if (contactThread) return { roomId: contactThread.id, created: false }

  // With the AI agent on, it answers first and hands off when needed;
  // otherwise the thread waits for the sales team as before.
  const agentFirst = await isAgentActive(input.domainId)
  try {
    const room = await client.chatRoom.create({
      data: {
        domainId: input.domainId,
        channelId: input.channelId,
        customerId,
        channel: 'WHATSAPP',
        externalThreadId: threadKeys(input)[0],
        status: agentFirst ? 'BOT' : 'WAITING_AGENT',
        handoffRequestedAt: agentFirst ? null : new Date(),
      },
      select: { id: true },
    })
    return { roomId: room.id, created: true }
  } catch (error) {
    if (!isUniqueError(error)) throw error
    const raced = await findRoom(input.domainId, input.channelId, input)
    if (!raced) throw error
    return { roomId: raced.id, created: false }
  }
}

/**
 * `user_changed_user_id`: the user's BSUID was reissued. Move the stored
 * identity and any thread keyed on the old BSUID to the new one.
 */
async function applyBsuidChange(domainId: string, previous: string, next: string): Promise<boolean> {
  return client.$transaction(async (tx) => {
    const taken = await tx.contactIdentity.findUnique({
      where: { domainId_kind_externalId: { domainId, kind: 'WA_BSUID', externalId: next } },
      select: { id: true },
    })
    const moved = taken
      ? { count: 0 }
      : await tx.contactIdentity.updateMany({
          where: { domainId, kind: 'WA_BSUID', externalId: previous },
          data: { externalId: next },
        })
    const rooms = await tx.chatRoom.updateMany({
      where: { domainId, channel: 'WHATSAPP', externalThreadId: previous },
      data: { externalThreadId: next },
    })
    return moved.count + rooms.count > 0
  })
}

type WebhookStatus = {
  id?: string
  status?: string
  recipient_id?: string
  timestamp?: string
  errors?: Array<{ code?: number; title?: string }>
}

async function applyStatusUpdate(input: {
  domainId: string
  status: WebhookStatus
}): Promise<boolean> {
  const providerMessageId = input.status.id
  const mapped = STATUS_MAP[input.status.status ?? '']
  if (!providerMessageId || !mapped) return false
  // Meta delivers statuses out of order. Each update only applies from an
  // earlier state, in the WHERE clause, so read never falls back to
  // delivered and a failed message is never revived, even under races.
  const earlier = STATUS_ORDER.slice(0, STATUS_ORDER.indexOf(mapped))
  const errorText = input.status.errors?.[0]?.title
  const updated = await client.chatMessage.updateMany({
    where: {
      providerMessageId,
      chatRoom: { domainId: input.domainId, channel: 'WHATSAPP' },
      OR: [{ deliveryStatus: null }, { deliveryStatus: { in: earlier } }],
    },
    data: {
      deliveryStatus: mapped,
      ...(mapped === 'FAILED' && errorText ? { deliveryError: errorText.slice(0, 300) } : {}),
    },
  })
  // Notification deliveries are tracked by the provider message id too, so a
  // webhook can advance an outbound email/WhatsApp notification from
  // "provider accepted" to delivered/read/failed.
  const notifications = await client.communicationDelivery.updateMany({
    where: {
      domainId: input.domainId,
      providerMessageId,
      status: { in: ['PENDING', 'PROCESSING', ...earlier.filter((st) => st !== 'QUEUED')] },
    },
    data: { status: mapped },
  })
  if (updated.count + notifications.count > 0) return true
  // Known but already further along: still a handled status, not a skip.
  const known = await client.chatMessage.count({
    where: { providerMessageId, chatRoom: { domainId: input.domainId, channel: 'WHATSAPP' } },
  })
  return known > 0
}

/**
 * Processes one verified Cloud API webhook payload. All lookups are derived
 * from the configured `phone_number_id` — no sender-supplied domain or room id
 * is trusted. Duplicate provider events are idempotent by message id.
 */
export async function processWhatsAppWebhook(payload: WhatsAppWebhookPayload): Promise<WebhookResult> {
  const result: WebhookResult = {
    inboundMessages: 0,
    duplicateMessages: 0,
    statusUpdates: 0,
    identityChanges: 0,
    reactions: 0,
    templateUpdates: 0,
    skipped: 0,
    agentRoomIds: [],
    voiceMessageIds: [],
  }
  if (payload.object !== 'whatsapp_business_account') return result

  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value
      if (!value) continue
      if (change.field && change.field !== 'messages') {
        // Account-level events (templates) are keyed by WABA id, not phone.
        if (entry.id && (await applyTemplateWebhook(entry.id, change))) result.templateUpdates += 1
        else result.skipped += 1
        continue
      }
      const phoneNumberId = value.metadata?.phone_number_id
      if (!phoneNumberId) {
        result.skipped += 1
        continue
      }
      const config = await client.whatsAppConfig.findUnique({
        where: { phoneNumberId },
        select: {
          domainId: true,
          isActive: true,
          channel: { select: { id: true } },
          domain: { select: { workspaceId: true } },
        },
      })
      if (!config?.isActive) {
        result.skipped += 1
        continue
      }

      for (const status of value.statuses ?? []) {
        if (await applyStatusUpdate({ domainId: config.domainId, status })) {
          result.statusUpdates += 1
        }
      }

      for (const incoming of value.messages ?? []) {
        if (incoming.type === 'system' && incoming.system?.type === 'user_changed_user_id') {
          const previous = normalizeBsuid(incoming.system.previous_user_id)
          const next = normalizeBsuid(incoming.system.user_id)
          if (previous && next && (await applyBsuidChange(config.domainId, previous, next))) {
            result.identityChanges += 1
          } else {
            result.skipped += 1
          }
          continue
        }
        const providerMessageId = incoming.id?.trim()
        const waId = normalizeWhatsAppId(incoming.from)
        const bsuid = normalizeBsuid(incoming.from_user_id)
        const parsed = parseInboundMessage(incoming)
        if (!providerMessageId || (!waId && !bsuid) || parsed.type === 'ignored') {
          result.skipped += 1
          continue
        }
        if (parsed.type === 'reaction') {
          if (await applyCustomerReaction(config.domainId, parsed.targetMessageId, parsed.emoji)) {
            result.reactions += 1
          } else {
            result.skipped += 1
          }
          continue
        }
        const content = parsed.content
        const contact = value.contacts?.find(
          (c) => (bsuid && c.user_id === bsuid) || (waId && normalizeWhatsAppId(c.wa_id) === waId)
        )
        const contactName = contact?.profile?.name ?? contact?.profile?.username ?? null
        const { roomId } = await resolveRoom({
          domainId: config.domainId,
          workspaceId: config.domain.workspaceId,
          channelId: config.channel?.id ?? null,
          waId,
          bsuid,
          name: contactName?.slice(0, 200) ?? null,
        })
        const idempotencyKey = `wa-in:${providerMessageId}`
        let messageId: string
        try {
          const created = await client.chatMessage.create({
            data: {
              chatRoomId: roomId,
              message: content.text,
              kind: content.kind,
              senderType: 'VISITOR',
              idempotencyKey,
              providerMessageId,
              metadata: {
                channel: 'WHATSAPP',
                providerMessageId,
                waId,
                bsuid,
                content,
              } as Prisma.InputJsonValue,
            },
            select: { id: true },
          })
          messageId = created.id
        } catch (error) {
          if (!isUniqueError(error)) throw error
          result.duplicateMessages += 1
          continue
        }

        // A lead we re-contacted answering: "stop" opts them out, anything
        // else reopens the conversation for the AI agent or the team.
        const reactivation = await handleReactivationReply({ domainId: config.domainId, roomId, text: content.text }).catch(
          (error) => {
            logger.warn('reactivation reply handling failed', { roomId, error: error instanceof Error ? error.message : String(error) })
            return { matched: false } as const
          }
        )

        const touched = await client.chatRoom.update({
          where: { id: roomId },
          data: { lastActivityAt: new Date() },
          select: { status: true },
        })
        await publishMessageCreated(roomId, messageId, config.domainId)
        result.inboundMessages += 1
        if (needsTranscript(content)) result.voiceMessageIds.push(messageId)

        if (reactivation.matched && reactivation.optedOut) {
          await confirmOptOut(config.domainId, roomId).catch((error) =>
            logger.warn('opt-out confirmation failed', { roomId, error: error instanceof Error ? error.message : String(error) })
          )
          continue
        }

        // The agent answers rooms it owns; the team is emailed when it hands off.
        if (touched.status === 'BOT') {
          if (!result.agentRoomIds.includes(roomId)) result.agentRoomIds.push(roomId)
          continue
        }

        const domain = await client.domain.findFirst({
          where: { id: config.domainId },
          select: { notificationEmails: true },
        })
        const recipients = (domain?.notificationEmails ?? []).filter(Boolean)
        if (recipients.length) {
          await enqueueDelivery(client, {
            domainId: config.domainId,
            channel: 'EMAIL',
            eventType: 'HANDOFF_REQUESTED',
            recipient: recipients.join(','),
            templateKey: 'handoff',
            idempotencyKey: `wa-handoff:${providerMessageId}`,
            roomId,
            metadata: { providerMessageId },
          })
        }
      }
    }
  }
  return result
}

/**
 * A customer reaction annotates the message it targets (inbound or our own)
 * instead of adding a message. An empty emoji removes it.
 */
async function applyCustomerReaction(domainId: string, targetMessageId: string, emoji: string): Promise<boolean> {
  const target = await client.chatMessage.findFirst({
    where: { providerMessageId: targetMessageId, chatRoom: { domainId, channel: 'WHATSAPP' } },
    select: { id: true, chatRoomId: true, metadata: true },
  })
  if (!target) return false
  await client.chatMessage.update({
    where: { id: target.id },
    data: { metadata: withReaction(target.metadata, 'customer', emoji) as Prisma.InputJsonValue },
  })
  await publishMessageUpdated(target.chatRoomId, target.id, domainId)
  return true
}

/** Surface unexpected webhook processing errors without leaking payload data. */
export function logWebhookError(error: unknown) {
  logger.error('whatsapp webhook processing failed', {
    error: error instanceof Error ? error.message : String(error),
  })
}

export function isWebhookPayloadError(error: unknown): boolean {
  return error instanceof HttpError
}
