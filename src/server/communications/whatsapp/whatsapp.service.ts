import 'server-only'
import { client } from '@/lib/prisma'
import { getEnv } from '@/env'
import { HttpError } from '@/lib/http'
import { decryptSecret } from '@/lib/secret-box'
import { normalizeWhatsAppId, whatsAppRecipient } from '@/lib/communications'
import type { ProviderSendResult, WhatsAppTemplateContent } from '../communication.types'
import { sendWhatsApp, type WhatsAppCredentials } from './whatsapp.provider'

export type WhatsAppConfigView = {
  domainId: string
  phoneNumberId: string
  businessAccountId: string | null
  displayPhoneNumber: string | null
  isActive: boolean
  lastVerifiedAt: Date | null
}

/** Safe projection for the settings UI: never includes the access token. */
export function toConfigView(config: {
  domainId: string
  phoneNumberId: string
  businessAccountId: string | null
  displayPhoneNumber: string | null
  isActive: boolean
  lastVerifiedAt: Date | null
}): WhatsAppConfigView {
  return {
    domainId: config.domainId,
    phoneNumberId: config.phoneNumberId,
    businessAccountId: config.businessAccountId,
    displayPhoneNumber: config.displayPhoneNumber,
    isActive: config.isActive,
    lastVerifiedAt: config.lastVerifiedAt,
  }
}

export async function getWhatsAppConfigView(domainId: string): Promise<WhatsAppConfigView | null> {
  const config = await client.whatsAppConfig.findUnique({ where: { domainId } })
  return config ? toConfigView(config) : null
}

/** Server-only credential resolution. Returns null when the channel is unusable. */
export async function getWhatsAppCredentials(domainId: string): Promise<WhatsAppCredentials | null> {
  const config = await client.whatsAppConfig.findUnique({ where: { domainId } })
  if (!config?.isActive || !config.phoneNumberId) return null
  const accessToken = decryptSecret(domainId, config.accessTokenCiphertext)
  if (!accessToken) return null
  return {
    phoneNumberId: config.phoneNumberId,
    accessToken,
    graphVersion: getEnv().WHATSAPP_GRAPH_VERSION,
  }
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

/**
 * Free-form agent replies are only allowed inside Meta's 24-hour customer
 * service window. Outside it an approved template is required, so we fail
 * closed instead of sending a request the provider would reject.
 */
export async function sendAgentWhatsAppReply(input: {
  domainId: string
  roomId: string
  messageId: string
  content: string
}): Promise<{ accepted: boolean; error?: string; providerMessageId?: string }> {
  const room = await client.chatRoom.findFirst({
    where: { id: input.roomId, domainId: input.domainId, channel: 'WHATSAPP' },
    select: {
      id: true,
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

  const lastInbound = room.messages[0]?.createdAt
  if (!lastInbound || Date.now() - lastInbound.getTime() > CUSTOMER_SERVICE_WINDOW_MS) {
    throw new HttpError(409, 'WHATSAPP_WINDOW_CLOSED')
  }

  const credentials = await getWhatsAppCredentials(input.domainId)
  if (!credentials) throw new HttpError(409, 'WHATSAPP_NOT_CONFIGURED')

  const result = await sendWhatsApp(credentials, { ...target, text: input.content })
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
