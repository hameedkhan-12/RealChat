import 'server-only'
import type { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/http'
import { logger } from '@/lib/logger'
import { normalizeWhatsAppId } from '@/lib/communications'
import { publishMessageCreated } from '@/server/conversation-ownership'
import { enqueueDelivery } from '../delivery-store'

/** Minimal official Cloud API webhook shape (only fields we consume). */
export type WhatsAppWebhookPayload = {
  object?: string
  entry?: Array<{
    changes?: Array<{
      value?: {
        metadata?: { phone_number_id?: string; display_phone_number?: string }
        contacts?: Array<{ wa_id?: string; profile?: { name?: string } }>
        messages?: Array<{
          id?: string
          from?: string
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

async function resolveCustomer(input: ChannelContext & {
  waId: string
  name: string | null
}) {
  // A known identity is an exact unique-index hit; no phone scan needed.
  const identity = await client.contactIdentity.findUnique({
    where: { domainId_kind_externalId: { domainId: input.domainId, kind: 'WA_ID', externalId: input.waId } },
    select: { customerId: true },
  })
  if (identity) return identity.customerId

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

  const created = await client.customer.create({
    data: {
      domainId: input.domainId,
      name: input.name,
      phone: `+${input.waId}`,
      // The person initiated contact with the business, which is the existing
      // consent signal for this channel. No widget consent is copied over.
      consentAt: new Date(),
    },
    select: { id: true },
  })
  return created.id
}

/** Records the wa_id → customer link; a concurrent writer winning is fine. */
async function rememberIdentity(input: ChannelContext & { waId: string; customerId: string }) {
  await client.contactIdentity.createMany({
    data: {
      workspaceId: input.workspaceId,
      domainId: input.domainId,
      customerId: input.customerId,
      channelType: 'WHATSAPP',
      kind: 'WA_ID',
      externalId: input.waId,
    },
    skipDuplicates: true,
  })
}

async function resolveRoom(input: ChannelContext & { waId: string; name: string | null }) {
  const existing = await client.chatRoom.findFirst({
    where: {
      domainId: input.domainId,
      channel: 'WHATSAPP',
      externalThreadId: input.waId,
    },
    select: { id: true },
  })
  if (existing) return { roomId: existing.id, created: false }

  const customerId = await resolveCustomer(input)
  await rememberIdentity({ ...input, customerId })
  try {
    const room = await client.chatRoom.create({
      data: {
        domainId: input.domainId,
        channelId: input.channelId,
        customerId,
        channel: 'WHATSAPP',
        externalThreadId: input.waId,
        status: 'WAITING_AGENT',
        handoffRequestedAt: new Date(),
      },
      select: { id: true },
    })
    return { roomId: room.id, created: true }
  } catch (error) {
    if (!isUniqueError(error)) throw error
    const raced = await client.chatRoom.findFirst({
      where: {
        domainId: input.domainId,
        channel: 'WHATSAPP',
        externalThreadId: input.waId,
      },
      select: { id: true },
    })
    if (!raced) throw error
    return { roomId: raced.id, created: false }
  }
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
        const providerMessageId = incoming.id?.trim()
        const waId = normalizeWhatsAppId(incoming.from)
        const text = messageText(incoming)
        if (!providerMessageId || !waId || !text) {
          result.skipped += 1
          continue
        }
        const contactName = value.contacts?.find((c) => normalizeWhatsAppId(c.wa_id) === waId)?.profile?.name ?? null
        const { roomId } = await resolveRoom({
          domainId: config.domainId,
          workspaceId: config.domain.workspaceId,
          channelId: config.channel?.id ?? null,
          waId,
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
