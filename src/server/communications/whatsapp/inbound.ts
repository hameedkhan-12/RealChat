import 'server-only'
import type { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/http'
import { logger } from '@/lib/logger'
import { normalizeBsuid, normalizeWhatsAppId } from '@/lib/communications'
import { publishMessageCreated } from '@/server/conversation-ownership'
import { enqueueDelivery } from '../delivery-store'

/** Minimal official Cloud API webhook shape (only fields we consume). */
export type WhatsAppWebhookPayload = {
  object?: string
  entry?: Array<{
    changes?: Array<{
      value?: {
        metadata?: { phone_number_id?: string; display_phone_number?: string }
        contacts?: Array<{ wa_id?: string; user_id?: string; profile?: { name?: string; username?: string } }>
        messages?: Array<{
          id?: string
          from?: string
          from_user_id?: string
          system?: { type?: string; user_id?: string; previous_user_id?: string }
          type?: string
          timestamp?: string
          text?: { body?: string }
          button?: { text?: string }
        }>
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
  skipped: number
}

const STATUS_MAP: Record<string, 'SENT' | 'DELIVERED' | 'READ' | 'FAILED'> = {
  sent: 'SENT',
  delivered: 'DELIVERED',
  read: 'READ',
  failed: 'FAILED',
}

function isUniqueError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'P2002')
}

type WebhookMessage = {
  id?: string
  from?: string
  from_user_id?: string
  system?: { type?: string; user_id?: string; previous_user_id?: string }
  type?: string
  timestamp?: string
  text?: { body?: string }
  button?: { text?: string }
}

function messageText(message: WebhookMessage): string | null {
  const type = message.type ?? 'text'
  if (type === 'text') return message.text?.body?.trim() ?? null
  if (type === 'button') return message.button?.text?.trim() ?? null
  return null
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
    // Only an exact, unambiguous match inside this domain may be reused. A
    // partial phone match or multiple matches always creates a fresh customer.
    const candidates = await client.customer.findMany({
      where: { domainId: input.domainId, phone: { not: null } },
      select: { id: true, phone: true },
      take: 500,
    })
    const matches = candidates.filter(
      (candidate) => normalizeWhatsAppId(candidate.phone) === input.waId
    )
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

async function findRoom(domainId: string, ids: SenderIds) {
  return client.chatRoom.findFirst({
    where: { domainId, channel: 'WHATSAPP', externalThreadId: { in: threadKeys(ids) } },
    orderBy: { createdAt: 'asc' },
    select: { id: true, customerId: true },
  })
}

async function resolveRoom(input: ChannelContext & SenderIds & { name: string | null }) {
  const existing = await findRoom(input.domainId, input)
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
    where: { domainId: input.domainId, channel: 'WHATSAPP', customerId },
    orderBy: { lastActivityAt: 'desc' },
    select: { id: true },
  })
  if (contactThread) return { roomId: contactThread.id, created: false }

  try {
    const room = await client.chatRoom.create({
      data: {
        domainId: input.domainId,
        channelId: input.channelId,
        customerId,
        channel: 'WHATSAPP',
        externalThreadId: threadKeys(input)[0],
        status: 'WAITING_AGENT',
        handoffRequestedAt: new Date(),
      },
      select: { id: true },
    })
    return { roomId: room.id, created: true }
  } catch (error) {
    if (!isUniqueError(error)) throw error
    const raced = await findRoom(input.domainId, input)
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
  const message = await client.chatMessage.findFirst({
    where: {
      providerMessageId,
      chatRoom: { domainId: input.domainId, channel: 'WHATSAPP' },
    },
    select: { id: true, chatRoomId: true },
  })
  if (!message) return false
  const errorText = input.status.errors?.[0]?.title
  await client.chatMessage.update({
    where: { id: message.id },
    data: {
      deliveryStatus: mapped,
      ...(mapped === 'FAILED' && errorText ? { deliveryError: errorText.slice(0, 300) } : {}),
    },
  })
  // Notification deliveries are tracked by the provider message id too, so a
  // webhook can advance an outbound email/WhatsApp notification from
  // "provider accepted" to delivered/read/failed.
  await client.communicationDelivery.updateMany({
    where: { domainId: input.domainId, providerMessageId },
    data: { status: mapped },
  })
  return true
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
    skipped: 0,
  }
  if (payload.object !== 'whatsapp_business_account') return result

  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value
      if (!value) continue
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
        const text = messageText(incoming)
        if (!providerMessageId || (!waId && !bsuid) || !text) {
          result.skipped += 1
          continue
        }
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
              message: text.slice(0, 4000),
              senderType: 'VISITOR',
              idempotencyKey,
              metadata: {
                channel: 'WHATSAPP',
                providerMessageId,
                waId,
                bsuid,
              } satisfies Prisma.InputJsonValue,
            },
            select: { id: true },
          })
          messageId = created.id
        } catch (error) {
          if (!isUniqueError(error)) throw error
          result.duplicateMessages += 1
          continue
        }

        await client.chatRoom.update({
          where: { id: roomId },
          data: { lastActivityAt: new Date() },
        })
        await publishMessageCreated(roomId, messageId, config.domainId)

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
        result.inboundMessages += 1
      }
    }
  }
  return result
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
