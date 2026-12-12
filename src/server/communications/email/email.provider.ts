import 'server-only'
import { sendMail, type MailInput } from '@/lib/mail'
import { sanitizeProviderError } from '@/lib/communications'
import type { EmailContent, ProviderSendResult } from '../communication.types'

type MailError = {
  code?: string
  responseCode?: number
  response?: string
}

export type EmailSend = (mail: MailInput) => Promise<unknown>

/**
 * Classifies SMTP failures. Invalid recipients, authentication and other hard
 * 4xx replies are permanent; connection/timeout and 5xx replies are retried.
 * Authentication failures also alert the operator in the delivery worker.
 */
export function classifyMailError(error: unknown): {
  retryable: boolean
  alertOperator: boolean
  message: string
} {
  const info = (error ?? {}) as MailError
  const code = typeof info.code === 'string' ? info.code.toUpperCase() : ''
  const responseCode = typeof info.responseCode === 'number' ? info.responseCode : 0

  if (code === 'EAUTH') {
    return { retryable: false, alertOperator: true, message: sanitizeProviderError(error) }
  }
  if (code === 'EENVELOPE' || code === 'EADDRESS') {
    return { retryable: false, alertOperator: false, message: sanitizeProviderError(error) }
  }
  if (['ETIMEDOUT', 'ECONNECTION', 'ECONNRESET', 'ESOCKET', 'EAI_AGAIN', 'EDNS'].includes(code)) {
    return { retryable: true, alertOperator: false, message: sanitizeProviderError(error) }
  }
  if ([421, 450, 451, 452].includes(responseCode)) {
    // Greylisting / temporary rate limit: follow the provider's own retry hint.
    return { retryable: true, alertOperator: false, message: sanitizeProviderError(error) }
  }
  if (responseCode >= 400 && responseCode < 500) {
    return { retryable: false, alertOperator: false, message: sanitizeProviderError(error) }
  }
  // SMTP 550/551/552/553/554 are hard rejections even though they are 5xx.
  if ([550, 551, 552, 553, 554].includes(responseCode)) {
    return { retryable: false, alertOperator: false, message: sanitizeProviderError(error) }
  }
  // Unknown failures (including 5xx) get bounded retries.
  return { retryable: true, alertOperator: false, message: sanitizeProviderError(error) }
}

/**
 * Thin adapter over the single existing nodemailer implementation. Provider
 * errors are returned, never thrown, so the worker can persist a retry state.
 */
export async function sendEmail(
  input: { to: string; content: EmailContent },
  send: EmailSend = sendMail
): Promise<ProviderSendResult & { alertOperator?: boolean }> {
  try {
    const info = await send({
      to: input.to,
      subject: input.content.subject,
      text: input.content.text,
      html: input.content.html,
    })
    const messageId =
      info && typeof info === 'object' && 'messageId' in info
        ? String((info as { messageId?: unknown }).messageId ?? '')
        : ''
    return { status: 'ACCEPTED', ...(messageId ? { providerMessageId: messageId } : {}) }
  } catch (error) {
    const classified = classifyMailError(error)
    return {
      status: 'FAILED',
      retryable: classified.retryable,
      error: classified.message,
      alertOperator: classified.alertOperator,
    }
  }
}
