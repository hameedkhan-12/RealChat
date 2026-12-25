import type { CommunicationEventType } from '@/lib/communications'

export type EmailContent = {
  subject: string
  text: string
  html: string
}

export type WhatsAppTemplateContent = {
  /** Approved template name in the Meta Business account. */
  templateName: string
  languageCode: string
  /** Ordered body parameters for {{1}}, {{2}}, ... */
  parameters: string[]
}

export type RenderedNotification =
  | { channel: 'EMAIL'; content: EmailContent }
  | { channel: 'WHATSAPP'; content: WhatsAppTemplateContent }

export type ProviderSendResult =
  | { status: 'ACCEPTED'; providerMessageId?: string }
  | {
      status: 'FAILED'
      /** Retry only transient failures; permanent failures are not retried. */
      retryable: boolean
      /** Sanitized, safe to persist and show to an agent. */
      error: string
    }

/** Deterministic shape stored in `CommunicationDelivery.metadata`. */
export type DeliveryMetadata = {
  followUpId?: string
  assignedByUserId?: string
  /** WhatsApp message id that triggered a handoff alert. */
  providerMessageId?: string
  /** Lead follow-up number, from 1. */
  step?: number
  bookingId?: string
  /** Which visit reminder. */
  reminder?: '24h' | '1h'
  /** Daily summary date in the office timezone, YYYY-MM-DD. */
  date?: string
  /** Weekly report period in the office timezone, YYYY-MM-DD, both days included. */
  from?: string
  to?: string
  /** The unit match a "unit available" message is about. */
  unitMatchId?: string
}

export type NotificationEvent = {
  eventType: CommunicationEventType
  domainId: string
  leadId?: string | null
  roomId?: string | null
  metadata?: DeliveryMetadata | null
}
