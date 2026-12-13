import 'server-only'
import crypto from 'crypto'
import { getEnv } from '@/env'
import { sanitizeProviderError } from '@/lib/communications'
import { toGraphInteractive, type InteractivePayload } from '@/lib/whatsapp/content'
import type { ProviderSendResult } from '../communication.types'

export type WhatsAppCredentials = {
  phoneNumberId: string
  businessAccountId?: string | null
  accessToken: string
  graphVersion?: string
}

export type WhatsAppOutbound = {
  /** Phone number (digits). Exactly one of `to` and `recipient` is set. */
  to?: string
  /** Business-scoped user id, for users who share no phone number. */
  recipient?: string
  /** Approved template name and positional parameters. */
  template?: {
    name: string
    languageCode: string
    /** Positional body parameters (notification templates). */
    parameters?: string[]
    /** Full Graph components from `buildTemplateSend`; wins over parameters. */
    components?: Record<string, unknown>[]
  }
  /** Free-form text, allowed only inside the customer-service window. */
  text?: string
  /** Reply buttons or a list (service window only). Validate first. */
  interactive?: InteractivePayload
  /** Media by public https link (service window only). */
  media?: { kind: 'image' | 'video' | 'audio' | 'document'; link: string; caption?: string; filename?: string }
  /** Reaction to an earlier message; an empty emoji removes it. */
  reaction?: { messageId: string; emoji: string }
  /** Quote an earlier message (shown as a reply in WhatsApp). */
  contextMessageId?: string
}

/**
 * Graph API body for one message, or an error code. Pure, so every shape is
 * unit-tested without the network. Exactly one content field must be set.
 */
export function buildMessagePayload(
  message: WhatsAppOutbound
): { ok: true; payload: Record<string, unknown> } | { ok: false; error: string } {
  if (!message.to === !message.recipient) return { ok: false, error: 'INVALID_RECIPIENT' }
  const contents = [message.template, message.text, message.interactive, message.media, message.reaction].filter(
    (c) => c !== undefined && c !== ''
  )
  if (contents.length === 0) return { ok: false, error: 'NO_MESSAGE_CONTENT' }
  if (contents.length > 1) return { ok: false, error: 'MULTIPLE_MESSAGE_CONTENTS' }

  const payload: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    ...(message.to ? { to: message.to } : { recipient: message.recipient }),
    ...(message.contextMessageId && !message.reaction ? { context: { message_id: message.contextMessageId } } : {}),
  }
  if (message.template) {
    payload.type = 'template'
    payload.template = {
      name: message.template.name,
      language: { code: message.template.languageCode },
      ...(message.template.components?.length
        ? { components: message.template.components }
        : message.template.parameters?.length
          ? {
              components: [
                {
                  type: 'body',
                  parameters: message.template.parameters.map((text) => ({ type: 'text', text })),
                },
              ],
            }
          : {}),
    }
  } else if (message.text) {
    payload.type = 'text'
    payload.text = { preview_url: false, body: message.text }
  } else if (message.interactive) {
    payload.type = 'interactive'
    payload.interactive = toGraphInteractive(message.interactive)
  } else if (message.media) {
    const { kind, link, caption, filename } = message.media
    if (!/^https:\/\//i.test(link)) return { ok: false, error: 'MEDIA_LINK_NOT_HTTPS' }
    payload.type = kind
    // Meta rejects captions on audio and filenames on anything but documents.
    payload[kind] = {
      link,
      ...(caption && kind !== 'audio' ? { caption: caption.slice(0, 1024) } : {}),
      ...(filename && kind === 'document' ? { filename: filename.slice(0, 240) } : {}),
    }
  } else if (message.reaction) {
    payload.type = 'reaction'
    payload.reaction = { message_id: message.reaction.messageId, emoji: message.reaction.emoji }
  }
  return { ok: true, payload }
}

type GraphResponse = {
  messages?: Array<{ id?: string }>
  error?: {
    code?: number
    message?: string
    type?: string
    error_data?: { details?: string }
  }
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>

/**
 * Verifies Meta's `X-Hub-Signature-256` against the raw request body. Uses a
 * constant-time comparison and fails closed when the secret is not configured.
 */
export function verifyWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  appSecret: string | undefined
): boolean {
  if (!appSecret || !signatureHeader) return false
  const expected = `sha256=${crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex')}`
  const a = Buffer.from(expected)
  const b = Buffer.from(signatureHeader)
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

/** Meta's callback GET challenge. Token is app-level and server-only. */
export function verifyWebhookToken(received: string | null, expected: string | undefined): boolean {
  if (!received || !expected) return false
  const a = Buffer.from(received)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

export function classifyWhatsAppError(status: number, body: unknown): {
  retryable: boolean
  alertOperator: boolean
  message: string
} {
  const details = (body as GraphResponse)?.error
  const code = details?.code
  const message = details?.message ?? details?.error_data?.details ?? `Graph API returned ${status}`

  if (code === 190 || status === 401 || status === 403) {
    return { retryable: false, alertOperator: true, message: sanitizeProviderError(message) }
  }
  // Template/recipient policy errors stay failed until the account is fixed;
  // retrying the same invalid request cannot succeed.
  if (code && [132000, 132001, 132005, 132007, 132009, 132015, 132016, 131026, 131009, 131047].includes(code)) {
    return { retryable: false, alertOperator: false, message: sanitizeProviderError(message) }
  }
  // Meta's documented throttling codes.
  if (code && [130429, 131048, 131056].includes(code)) {
    return { retryable: true, alertOperator: false, message: sanitizeProviderError(message) }
  }
  if (status >= 500) {
    return { retryable: true, alertOperator: false, message: sanitizeProviderError(message) }
  }
  if (status >= 400) {
    return { retryable: false, alertOperator: false, message: sanitizeProviderError(message) }
  }
  return { retryable: true, alertOperator: false, message: sanitizeProviderError(message) }
}

/**
 * Official WhatsApp Cloud API send. No unofficial clients, browser sessions or
 * personal accounts are used.
 */
export async function sendWhatsApp(
  credentials: WhatsAppCredentials,
  message: WhatsAppOutbound,
  fetchImpl: FetchLike = fetch
): Promise<ProviderSendResult & { alertOperator?: boolean }> {
  const version = credentials.graphVersion || getEnv().WHATSAPP_GRAPH_VERSION
  const url = `https://graph.facebook.com/${version}/${credentials.phoneNumberId}/messages`
  const built = buildMessagePayload(message)
  if (!built.ok) return { status: 'FAILED', retryable: false, error: built.error }
  const payload = built.payload

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${credentials.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      cache: 'no-store',
    })
    const body = (await response.json().catch(() => null)) as GraphResponse | null
    if (response.ok && body?.messages?.[0]?.id) {
      return { status: 'ACCEPTED', providerMessageId: body.messages[0].id }
    }
    // A 2xx without an id is still ambiguous: treat it as a failed attempt so
    // it is bounded and visible rather than claiming success.
    if (response.ok) {
      return {
        status: 'FAILED',
        retryable: true,
        error: 'PROVIDER_ACCEPTED_WITHOUT_MESSAGE_ID',
      }
    }
    const classified = classifyWhatsAppError(response.status, body)
    return {
      status: 'FAILED',
      retryable: classified.retryable,
      error: classified.message,
      alertOperator: classified.alertOperator,
    }
  } catch (error) {
    return {
      status: 'FAILED',
      retryable: true,
      error: sanitizeProviderError(error),
    }
  }
}
