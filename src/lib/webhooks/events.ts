/** Events a CRM can subscribe to. Names are part of the public contract. */
export const WEBHOOK_EVENTS = [
  { type: 'lead.created', label: 'New lead', help: 'A visitor left a phone number or email.' },
  { type: 'lead.status_changed', label: 'Lead stage changed', help: 'Someone moved a lead in the pipeline.' },
  { type: 'booking.created', label: 'Visit booked', help: 'A visitor booked an appointment.' },
  { type: 'handoff.requested', label: 'Visitor asked for a person', help: 'A visitor tapped "Talk to a person".' },
] as const

export type WebhookEventType = (typeof WEBHOOK_EVENTS)[number]['type'] | 'ping'

export const WEBHOOK_EVENT_TYPES = WEBHOOK_EVENTS.map((e) => e.type) as [WebhookEventType, ...WebhookEventType[]]

/** Versioned envelope every delivery carries. */
export type WebhookEnvelope<T = unknown> = {
  id: string
  type: WebhookEventType
  apiVersion: '2026-12-14'
  createdAt: string
  domain: { id: string; name: string }
  data: T
}

export const WEBHOOK_API_VERSION = '2026-12-14' as const
