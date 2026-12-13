import 'server-only'
import crypto from 'crypto'
import { getEnv } from '@/env'
import { sanitizeProviderError } from '@/lib/communications'
import type { ProviderSendResult } from '../communication.types'

export type WhatsAppCredentials = {
  phoneNumberId: string
  accessToken: string
  graphVersion?: string
}

export type WhatsAppOutbound = {
  /** Phone number (digits). Exactly one of `to` and `recipient` is set. */
  to?: string
  /** Business-scoped user id, for users who share no phone number. */
  recipient?: string
  /** Approved template name and positional parameters. */
  template?: { name: string; languageCode: string; parameters: string[] }
  /** Free-form text, allowed only inside the customer-service window. */
  text?: string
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
  if (!message.to === !message.recipient) {
    return { status: 'FAILED', retryable: false, error: 'INVALID_RECIPIENT' }
  }
  const payload: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    ...(message.to ? { to: message.to } : { recipient: message.recipient }),
  }
  if (message.template) {
    payload.type = 'template'
    payload.template = {
      name: message.template.name,
      language: { code: message.template.languageCode },
      components: [
        {
          type: 'body',
          parameters: message.template.parameters.map((text) => ({ type: 'text', text })),
        },
      ],
    }
  } else if (message.text) {
    payload.type = 'text'
    payload.text = { preview_url: false, body: message.text }
  } else {
    return { status: 'FAILED', retryable: false, error: 'NO_MESSAGE_CONTENT' }
  }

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
