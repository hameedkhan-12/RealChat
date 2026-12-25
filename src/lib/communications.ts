/**
 * Client-safe communication primitives shared by the delivery worker, the
 * settings/dashboard UI and tests. Keep provider credentials and Prisma access
 * out of this module.
 */

export type CommunicationChannel = 'EMAIL' | 'WHATSAPP'

export type CommunicationEventType =
  | 'LEAD_CREATED'
  | 'LEAD_ASSIGNED'
  | 'FOLLOW_UP_REMINDER'
  | 'VISITOR_CONFIRMATION'
  | 'HANDOFF_REQUESTED'
  | 'LEAD_NURTURE'
  | 'VISIT_REMINDER'
  | 'VISIT_FOLLOW_UP'
  | 'DAILY_DIGEST'
  | 'WEEKLY_REPORT'
  | 'UNIT_MATCH'

export type CommunicationDeliveryStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'SENT'
  | 'DELIVERED'
  | 'READ'
  | 'FAILED'

/** Initial retry backoff. The first failure waits one minute, then backs off. */
export const COMMUNICATION_RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000] as const

/**
 * Total attempts, including the initial one. After the last attempt a
 * temporary failure becomes a permanent `FAILED` record.
 */
export const MAX_DELIVERY_ATTEMPTS = 1 + COMMUNICATION_RETRY_DELAYS_MS.length

export function retryDelayMs(attempts: number): number {
  const index = Math.min(Math.max(attempts - 1, 0), COMMUNICATION_RETRY_DELAYS_MS.length - 1)
  return COMMUNICATION_RETRY_DELAYS_MS[index]
}

export function isFinalAttempt(attempts: number): boolean {
  return attempts >= MAX_DELIVERY_ATTEMPTS
}

/**
 * Official WhatsApp Cloud API template names. They must be created and approved
 * in the Meta Business account configured for the domain. Parameters are
 * positional (`{{1}}`, `{{2}}`, ...).
 */
export const WHATSAPP_TEMPLATES = {
  LEAD_CREATED: { name: 'lead_alert', parameters: 4 },
  LEAD_ASSIGNED: { name: 'lead_assigned', parameters: 3 },
  FOLLOW_UP_REMINDER: { name: 'follow_up_reminder', parameters: 3 },
  VISITOR_CONFIRMATION: { name: 'visitor_confirmation', parameters: 2 },
  // Customer follow-ups (Marketing category in Meta): {{1}} name, {{2}} project, {{3}} company.
  LEAD_NURTURE: { name: 'lead_follow_up', parameters: 3 },
  // Utility: {{1}} name, {{2}} company, {{3}} date and time.
  VISIT_REMINDER: { name: 'visit_reminder', parameters: 3 },
  // Utility: {{1}} name, {{2}} company.
  VISIT_FOLLOW_UP: { name: 'visit_follow_up', parameters: 2 },
  // Marketing: {{1}} name, {{2}} unit and project, {{3}} price, {{4}} company.
  UNIT_MATCH: { name: 'unit_available', parameters: 4 },
} as const

export function whatsappTemplateFor(
  eventType: CommunicationEventType
): { name: string; parameters: number } | null {
  return (WHATSAPP_TEMPLATES as Record<string, { name: string; parameters: number }>)[eventType] ?? null
}

/**
 * Normalizes a phone number to the digits-only form used by WhatsApp (`wa_id`).
 * This is not a full E.164 validator: it rejects obviously invalid values
 * instead of guessing a country code.
 */
export function normalizeWhatsAppId(input: string | null | undefined): string | null {
  if (!input) return null
  const digits = input.replace(/[^\d]/g, '')
  if (digits.length < 7 || digits.length > 15) return null
  return digits
}

/**
 * Business-scoped user id: an ISO country code, an optional `ENT.` parent
 * marker, then up to 128 alphanumerics (e.g. `US.13491208655302741918`).
 * Meta requires the value to be sent back unchanged.
 */
const BSUID_RE = /^[A-Z]{2}\.(?:ENT\.)?[A-Za-z0-9]{1,128}$/

export function normalizeBsuid(input: string | null | undefined): string | null {
  const value = input?.trim()
  return value && BSUID_RE.test(value) ? value : null
}

/**
 * Send target for a stored WhatsApp thread id. A BSUID goes in `recipient`
 * (users with a username may share no phone number); a phone goes in `to`.
 * The BSUID check runs first: its digits alone could pass as a phone number.
 */
export function whatsAppRecipient(
  threadId: string | null | undefined
): { to: string } | { recipient: string } | null {
  const bsuid = normalizeBsuid(threadId)
  if (bsuid) return { recipient: bsuid }
  const waId = normalizeWhatsAppId(threadId)
  return waId ? { to: waId } : null
}

/** Masks a recipient for display in the dashboard (keeps support possible). */
export function maskRecipient(recipient: string): string {
  if (recipient.includes('@')) {
    const [local, domain] = recipient.split('@')
    if (!domain) return recipient
    const visible = local.slice(0, 2)
    return `${visible}${'*'.repeat(Math.max(local.length - 2, 1))}@${domain}`
  }
  if (recipient.length <= 4) return recipient
  return `${'*'.repeat(recipient.length - 4)}${recipient.slice(-4)}`
}

/**
 * Provider errors can contain request URLs or tokens. Store and show only a
 * short, sanitized version. The full payload is never persisted.
 */
export function sanitizeProviderError(error: unknown, maxLength = 300): string {
  const raw = error instanceof Error ? error.message : String(error ?? 'unknown error')
  const cleaned = raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/access_token=[^&\s]+/gi, 'access_token=[redacted]')
    .replace(/https?:\/\/[^\s"']+/gi, '[url]')
    .replace(/\s+/g, ' ')
    .trim()
  return (cleaned || 'unknown error').slice(0, maxLength)
}

export const DELIVERY_STATUS_LABELS: Record<CommunicationDeliveryStatus, string> = {
  PENDING: 'Pending',
  PROCESSING: 'Processing',
  SENT: 'Sent',
  DELIVERED: 'Delivered',
  READ: 'Read',
  FAILED: 'Failed',
}

export const EVENT_TYPE_LABELS: Record<CommunicationEventType, string> = {
  LEAD_CREATED: 'New lead notification',
  LEAD_ASSIGNED: 'Lead assignment notification',
  FOLLOW_UP_REMINDER: 'Follow-up reminder',
  VISITOR_CONFIRMATION: 'Visitor confirmation',
  HANDOFF_REQUESTED: 'Human handoff notification',
  LEAD_NURTURE: 'Lead follow-up',
  VISIT_REMINDER: 'Visit reminder',
  VISIT_FOLLOW_UP: 'After-visit message',
  DAILY_DIGEST: 'Daily leads summary',
  WEEKLY_REPORT: 'Weekly sales report',
  UNIT_MATCH: 'Unit available message',
}
