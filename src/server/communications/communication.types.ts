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
}

export type NotificationEvent = {
  eventType: CommunicationEventType
  domainId: string
  leadId?: string | null
  roomId?: string | null
  metadata?: DeliveryMetadata | null
}
