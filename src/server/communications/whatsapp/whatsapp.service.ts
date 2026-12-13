import 'server-only'
import type { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import { withReaction } from '@/lib/whatsapp/content'
import { getEnv } from '@/env'
import { HttpError } from '@/lib/http'
import { decryptSecret } from '@/lib/secret-box'
import { normalizeWhatsAppId, whatsAppRecipient } from '@/lib/communications'
import type { ProviderSendResult, WhatsAppTemplateContent } from '../communication.types'
import { sendWhatsApp, type WhatsAppCredentials, type WhatsAppOutbound } from './whatsapp.provider'

/** Message body without the recipient, which the service derives from the room. */
export type AgentOutbound = Pick<WhatsAppOutbound, 'text' | 'interactive' | 'media' | 'template' | 'contextMessageId'>

export type WhatsAppConfigView = {
  id: string
  domainId: string
  phoneNumberId: string
  businessAccountId: string | null
  displayPhoneNumber: string | null
  verifiedName: string | null
  qualityRating: string | null
  onboardedVia: string
  isDefault: boolean
  isActive: boolean
  lastError: string | null
  lastVerifiedAt: Date | null
}

type ConfigRow = {
  id: string
  domainId: string
  phoneNumberId: string
  businessAccountId: string | null
  displayPhoneNumber: string | null
  verifiedName?: string | null
  qualityRating?: string | null
  onboardedVia?: string
  isDefault?: boolean
  isActive: boolean
  lastError?: string | null
  lastVerifiedAt: Date | null
}

/** Safe projection for the settings UI: never includes the access token. */
export function toConfigView(config: ConfigRow): WhatsAppConfigView {
  return {
    id: config.id,
    domainId: config.domainId,
    phoneNumberId: config.phoneNumberId,
    businessAccountId: config.businessAccountId,
    displayPhoneNumber: config.displayPhoneNumber,
    verifiedName: config.verifiedName ?? null,
    qualityRating: config.qualityRating ?? null,
    onboardedVia: config.onboardedVia ?? 'MANUAL',
    isDefault: config.isDefault ?? false,
    isActive: config.isActive,
    lastError: config.lastError ?? null,
    lastVerifiedAt: config.lastVerifiedAt,
  }
}

/** Default first, then oldest: a stable order for lists and fallbacks. */
const CONFIG_ORDER = [{ isDefault: 'desc' as const }, { createdAt: 'asc' as const }]

/**
 * The number used when no conversation decides it (notifications, legacy
 * rooms): the default if active, else the oldest active number.
 */
export async function getDefaultWhatsAppConfig(domainId: string, activeOnly = true) {
  return client.whatsAppConfig.findFirst({
    where: { domainId, ...(activeOnly ? { isActive: true } : {}) },
    orderBy: CONFIG_ORDER,
  })
}

export async function getWhatsAppConfigView(domainId: string): Promise<WhatsAppConfigView | null> {
  const config = await getDefaultWhatsAppConfig(domainId, false)
  return config ? toConfigView(config) : null
}

export async function listWhatsAppConfigViews(domainId: string): Promise<WhatsAppConfigView[]> {
  const configs = await client.whatsAppConfig.findMany({ where: { domainId }, orderBy: CONFIG_ORDER })
  return configs.map(toConfigView)
}

function toCredentials(config: {
  domainId: string
  isActive: boolean
  phoneNumberId: string
  businessAccountId: string | null
  accessTokenCiphertext: string
}): WhatsAppCredentials | null {
  if (!config.isActive || !config.phoneNumberId) return null
  const accessToken = decryptSecret(config.domainId, config.accessTokenCiphertext)
  if (!accessToken) return null
  return {
    phoneNumberId: config.phoneNumberId,
    businessAccountId: config.businessAccountId,
    accessToken,
    graphVersion: getEnv().WHATSAPP_GRAPH_VERSION,
  }
}

/**
 * Server-only credential resolution. With a config id, that number (it must
 * belong to the domain); otherwise the domain's default number. Null when
 * the number is unusable.
 */
export async function getWhatsAppCredentials(domainId: string, configId?: string | null): Promise<WhatsAppCredentials | null> {
  const config = configId
    ? await client.whatsAppConfig.findFirst({ where: { id: configId, domainId } })
    : await getDefaultWhatsAppConfig(domainId)
  return config ? toCredentials(config) : null
}

/**
 * Credentials of the number a conversation belongs to, so replies leave
 * from the number the customer wrote to. Rooms from before multi-number
 * support fall back to the default number.
 */
export async function getRoomWhatsAppCredentials(roomId: string, domainId: string): Promise<WhatsAppCredentials | null> {
  const room = await client.chatRoom.findFirst({
    where: { id: roomId, domainId },
    select: { channelRef: { select: { whatsAppConfig: true } } },
  })
  const config = room?.channelRef?.whatsAppConfig
  if (config && config.domainId === domainId) return toCredentials(config)
  return getWhatsAppCredentials(domainId)
}

export async function sendWhatsAppNotification(
  domainId: string,
  to: string,
  content: WhatsAppTemplateContent
): Promise<ProviderSendResult & { alertOperator?: boolean }> {
  const credentials = await getWhatsAppCredentials(domainId)
  if (!credentials) {
    return { status: 'FAILED', retryable: false, error: 'WHATSAPP_NOT_CONFIGURED' }
  }
  return sendWhatsApp(credentials, {
    to: normalizeWhatsAppId(to) ?? to,
    template: {
      name: content.templateName,
      languageCode: content.languageCode,
      parameters: content.parameters,
    },
  })
}

const CUSTOMER_SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000

function assertServiceWindow(lastInbound: Date | undefined) {
  if (!lastInbound || Date.now() - lastInbound.getTime() > CUSTOMER_SERVICE_WINDOW_MS) {
    throw new HttpError(409, 'WHATSAPP_WINDOW_CLOSED')
  }
}

/**
 * Free-form agent replies are only allowed inside Meta's 24-hour customer
 * service window. Outside it an approved template is required, so we fail
 * closed instead of sending a request the provider would reject.
 */
/**
 * Everything that must hold before an agent message is sent on WhatsApp:
 * a WhatsApp room of this domain, a valid recipient, an open service window
 * (unless it is a template), a usable number and, for templates, a number of
 * the template's business account. Throws the reason as an HttpError.
 */
export async function preflightAgentWhatsApp(input: {
  domainId: string
  roomId: string
  isTemplate: boolean
  templateBusinessAccountId?: string
}) {
  const room = await client.chatRoom.findFirst({
    where: { id: input.roomId, domainId: input.domainId, channel: 'WHATSAPP' },
    select: {
      externalThreadId: true,
      messages: {
        where: { senderType: 'VISITOR' },
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { createdAt: true },
      },
    },
  })
  if (!room) throw new HttpError(404, 'ROOM_NOT_FOUND')

  const target = whatsAppRecipient(room.externalThreadId)
  if (!target) throw new HttpError(409, 'WHATSAPP_RECIPIENT_INVALID')

  // Approved templates are the one way to reach a customer after the 24h
  // window; everything else needs a recent inbound message.
  if (!input.isTemplate) assertServiceWindow(room.messages[0]?.createdAt)

  const credentials = await getRoomWhatsAppCredentials(input.roomId, input.domainId)
  if (!credentials) throw new HttpError(409, 'WHATSAPP_NOT_CONFIGURED')
  // A template belongs to one WhatsApp Business Account; only numbers of
  // that account can send it.
  if (
    input.templateBusinessAccountId &&
    credentials.businessAccountId &&
    input.templateBusinessAccountId !== credentials.businessAccountId
  ) {
    throw new HttpError(409, 'TEMPLATE_WRONG_ACCOUNT')
  }
  return { target, credentials }
}

/** Whether free-form messages can be sent now, and until when. */
export async function getServiceWindow(domainId: string, roomId: string) {
  const last = await client.chatMessage.findFirst({
    where: { chatRoomId: roomId, senderType: 'VISITOR', chatRoom: { domainId } },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  })
  const closesAt = last ? new Date(last.createdAt.getTime() + CUSTOMER_SERVICE_WINDOW_MS) : null
  return { open: Boolean(closesAt && closesAt.getTime() > Date.now()), closesAt }
}

export async function sendAgentWhatsAppReply(input: {
  domainId: string
  roomId: string
  messageId: string
  content: string
  /** Rich content; defaults to `{ text: content }`. */
  outbound?: AgentOutbound
  /** WABA that owns the template being sent, checked against the room's number. */
  templateBusinessAccountId?: string
}): Promise<{ accepted: boolean; error?: string; providerMessageId?: string }> {
  const { target, credentials } = await preflightAgentWhatsApp({
    domainId: input.domainId,
    roomId: input.roomId,
    isTemplate: Boolean(input.outbound?.template),
    templateBusinessAccountId: input.templateBusinessAccountId,
  })

  const result = await sendWhatsApp(credentials, { ...target, ...(input.outbound ?? { text: input.content }) })
  if (result.status === 'ACCEPTED') {
    await client.chatMessage.updateMany({
      where: { id: input.messageId, chatRoomId: input.roomId },
      data: {
        deliveryStatus: 'SENT',
        providerMessageId: result.providerMessageId ?? null,
        deliveryError: null,
      },
    })
    return { accepted: true, providerMessageId: result.providerMessageId }
  }

  await client.chatMessage.updateMany({
    where: { id: input.messageId, chatRoomId: input.roomId },
    data: { deliveryStatus: 'FAILED', deliveryError: result.error },
  })
  return { accepted: false, error: result.error }
}

/**
 * Agent reaction to a message in a WhatsApp room (empty emoji removes it).
 * Recorded on the target message once Meta accepts it.
 */
export async function sendAgentWhatsAppReaction(input: {
  domainId: string
  roomId: string
  messageId: string
  emoji: string
}): Promise<{ accepted: boolean; error?: string }> {
  const room = await client.chatRoom.findFirst({
    where: { id: input.roomId, domainId: input.domainId, channel: 'WHATSAPP' },
    select: {
      externalThreadId: true,
      messages: {
        where: { senderType: 'VISITOR' },
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { createdAt: true },
      },
    },
  })
  if (!room) throw new HttpError(404, 'ROOM_NOT_FOUND')
  const target = await client.chatMessage.findFirst({
    where: { id: input.messageId, chatRoomId: input.roomId },
    select: { id: true, providerMessageId: true, metadata: true },
  })
  if (!target?.providerMessageId) throw new HttpError(404, 'MESSAGE_NOT_REACTABLE')
  const recipient = whatsAppRecipient(room.externalThreadId)
  if (!recipient) throw new HttpError(409, 'WHATSAPP_RECIPIENT_INVALID')
  assertServiceWindow(room.messages[0]?.createdAt)
  const credentials = await getRoomWhatsAppCredentials(input.roomId, input.domainId)
  if (!credentials) throw new HttpError(409, 'WHATSAPP_NOT_CONFIGURED')

  const result = await sendWhatsApp(credentials, {
    ...recipient,
    reaction: { messageId: target.providerMessageId, emoji: input.emoji },
  })
  if (result.status !== 'ACCEPTED') return { accepted: false, error: result.error }

  await client.chatMessage.update({
    where: { id: target.id },
    data: { metadata: withReaction(target.metadata, 'agent', input.emoji) as Prisma.InputJsonValue },
  })
  return { accepted: true }
}
