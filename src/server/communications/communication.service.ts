import 'server-only'
import type { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import {
  isFinalAttempt,
  retryDelayMs,
  sanitizeProviderError,
  type CommunicationChannel,
  type CommunicationEventType,
} from '@/lib/communications'
import { enqueueDelivery, claimDeliveries } from './delivery-store'
import { renderNotification } from './notification-content'
import { sendEmail, type EmailSend } from './email/email.provider'
import { sendWhatsAppNotification } from './whatsapp/whatsapp.service'
import type {
  DeliveryMetadata,
  ProviderSendResult,
  RenderedNotification,
} from './communication.types'

type Db = Prisma.TransactionClient | typeof client

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function validEmails(value: string[] | null | undefined): string[] {
  return (value ?? []).map((v) => v.trim()).filter((v) => EMAIL_RE.test(v) && v.length <= 320)
}

export type NotifyEventInput = {
  domainId: string
  eventType: CommunicationEventType
  leadId?: string | null
  roomId?: string | null
  /** Distinguishes repeated occurrences of the same event for one entity. */
  occurrenceKey?: string | null
  /** Pre-resolved recipient override (used for visitor confirmations). */
  emailRecipient?: string | null
  whatsappRecipient?: string | null
  metadata?: DeliveryMetadata | null
}

/**
 * Resolves domain preferences and creates the notification rows inside the
 * caller's transaction. Disabled preferences simply create no rows; they never
 * fail the business operation.
 */
export async function enqueueBusinessNotifications(
  db: Db,
  input: NotifyEventInput
): Promise<number> {
  const domain = await db.domain.findUnique({
    where: { id: input.domainId },
    select: {
      notificationEmails: true,
      whatsappLeadRecipients: true,
      notifyNewLeadEmail: true,
      notifyNewLeadWhatsApp: true,
      notifyLeadAssigned: true,
      notifyFollowUpReminders: true,
      sendVisitorConfirmation: true,
    },
  })
  if (!domain) return 0
  const whatsappReady = Boolean(
    await db.whatsAppConfig.findFirst({
      where: { domainId: input.domainId, isActive: true },
      select: { id: true },
    })
  )

  const suffix = input.occurrenceKey ?? input.leadId ?? input.roomId ?? 'unknown'
  const metadata = input.metadata ?? null
  let created = 0

  const addEmail = async (recipient: string, templateKey: string, key: string) => {
    if (!EMAIL_RE.test(recipient) || recipient.length > 320) return
    created += await enqueueDelivery(db, {
      domainId: input.domainId,
      channel: 'EMAIL',
      eventType: input.eventType,
      recipient,
      templateKey,
      idempotencyKey: key,
      leadId: input.leadId ?? null,
      roomId: input.roomId ?? null,
      metadata,
    })
  }
  const addWhatsApp = async (recipient: string, templateKey: string, key: string) => {
    const digits = recipient.replace(/\D/g, '')
    if (digits.length < 7 || digits.length > 15) return
    created += await enqueueDelivery(db, {
      domainId: input.domainId,
      channel: 'WHATSAPP',
      eventType: input.eventType,
      recipient: digits,
      templateKey,
      idempotencyKey: key,
      leadId: input.leadId ?? null,
      roomId: input.roomId ?? null,
      metadata,
    })
  }

  switch (input.eventType) {
    case 'LEAD_CREATED': {
      const emails = validEmails(domain.notificationEmails)
      if (domain.notifyNewLeadEmail) {
        for (const email of emails) {
          await addEmail(email, 'lead-created', `lead-created:${input.leadId}:${email}`)
        }
      }
      if (domain.notifyNewLeadWhatsApp && whatsappReady) {
        for (const number of domain.whatsappLeadRecipients ?? []) {
          await addWhatsApp(number, 'lead-created', `lead-created:wa:${input.leadId}:${number.replace(/\D/g, '')}`)
        }
      }
      break
    }
    case 'LEAD_ASSIGNED':
      if (domain.notifyLeadAssigned) {
        const override = input.emailRecipient
        const emails = override ? validEmails([override]) : validEmails(domain.notificationEmails)
        for (const email of emails) {
          await addEmail(email, 'lead-assigned', `lead-assigned:${input.leadId}:${suffix}:${email}`)
        }
      }
      break
    case 'FOLLOW_UP_REMINDER':
      if (domain.notifyFollowUpReminders) {
        const override = input.emailRecipient
        const emails = override ? validEmails([override]) : validEmails(domain.notificationEmails)
        for (const email of emails) {
          await addEmail(email, 'follow-up-reminder', `follow-up-reminder:${suffix}:${email}`)
        }
      }
      break
    case 'VISITOR_CONFIRMATION':
      if (domain.sendVisitorConfirmation) {
        if (input.emailRecipient) await addEmail(input.emailRecipient, 'visitor-confirmation', `visitor-confirmation:${input.leadId}`)
        if (input.whatsappRecipient && whatsappReady) {
          await addWhatsApp(input.whatsappRecipient, 'visitor-confirmation', `visitor-confirmation:wa:${input.leadId}`)
        }
      }
      break
    case 'HANDOFF_REQUESTED': {
      const emails = validEmails(domain.notificationEmails)
      for (const email of emails) {
        await addEmail(email, 'handoff', `handoff:${input.roomId}:${suffix}:${email}`)
      }
      break
    }
  }
  return created
}

/**
 * Enqueues reminders for follow-ups that are approaching. Idempotent by the
 * follow-up id, so this can run in every cron pass without duplicates.
 */
export async function enqueueDueFollowUpReminders(input: {
  now?: Date
  windowHours?: number
  limit?: number
} = {}): Promise<number> {
  const now = input.now ?? new Date()
  const windowEnd = new Date(now.getTime() + (input.windowHours ?? 24) * 60 * 60 * 1000)
  const candidates = await client.leadFollowUp.findMany({
    where: {
      status: 'PENDING',
      reminderSentAt: null,
      dueAt: { lte: windowEnd },
    },
    orderBy: { dueAt: 'asc' },
    take: Math.min(input.limit ?? 100, 200),
    select: {
      id: true,
      leadId: true,
      domainId: true,
      assignedTo: { select: { email: true } },
    },
  })
  let created = 0
  for (const followUp of candidates) {
    created += await enqueueBusinessNotifications(client, {
      domainId: followUp.domainId,
      eventType: 'FOLLOW_UP_REMINDER',
      leadId: followUp.leadId,
      occurrenceKey: followUp.id,
      emailRecipient: followUp.assignedTo.email,
      metadata: { followUpId: followUp.id },
    })
  }
  return created
}

export type NotificationSender = (input: {
  channel: CommunicationChannel
  domainId: string
  recipient: string
  rendered: RenderedNotification
}) => Promise<ProviderSendResult & { alertOperator?: boolean }>

const defaultSender: NotificationSender = async ({ channel, domainId, recipient, rendered }) => {
  if (channel === 'EMAIL') {
    if (rendered.channel !== 'EMAIL') return { status: 'FAILED', retryable: false, error: 'CHANNEL_MISMATCH' }
    return sendEmail({ to: recipient, content: rendered.content })
  }
  if (rendered.channel !== 'WHATSAPP') {
    return { status: 'FAILED', retryable: false, error: 'CHANNEL_MISMATCH' }
  }
  return sendWhatsAppNotification(domainId, recipient, rendered.content)
}

export type ProcessResult = {
  claimed: number
  sent: number
  retried: number
  failed: number
}

async function finalizeSuccess(id: string, providerMessageId: string | undefined, now: Date) {
  const delivery = await client.communicationDelivery.findUnique({
    where: { id },
    select: {
      eventType: true,
      leadId: true,
      roomId: true,
      metadata: true,
    },
  })
  await client.communicationDelivery.update({
    where: { id },
    data: {
      status: 'SENT',
      sentAt: now,
      providerMessageId: providerMessageId ?? null,
      lastError: null,
      nextAttemptAt: null,
    },
  })
  if (!delivery) return
  const metadata = (delivery.metadata ?? {}) as DeliveryMetadata
  if (delivery.eventType === 'FOLLOW_UP_REMINDER' && metadata.followUpId) {
    await client.leadFollowUp.updateMany({
      where: { id: metadata.followUpId, reminderSentAt: null },
      data: { reminderSentAt: now },
    })
  }
  if (delivery.eventType === 'LEAD_CREATED' && delivery.roomId) {
    await client.chatRoom.updateMany({
      where: { id: delivery.roomId, leadNotifiedAt: null },
      data: { leadNotifiedAt: now },
    })
  }
}

async function finalizeFailure(
  id: string,
  result: Extract<ProviderSendResult, { status: 'FAILED' }> & { alertOperator?: boolean },
  attempts: number,
  now: Date
) {
  if (result.alertOperator) {
    logger.error('communication provider authentication failed', {
      deliveryId: id,
      error: result.error,
    })
  }
  if (!result.retryable || isFinalAttempt(attempts)) {
    await client.communicationDelivery.update({
      where: { id },
      data: { status: 'FAILED', lastError: result.error, nextAttemptAt: null },
    })
    return 'failed' as const
  }
  await client.communicationDelivery.update({
    where: { id },
    data: {
      status: 'PENDING',
      lastError: result.error,
      nextAttemptAt: new Date(now.getTime() + retryDelayMs(attempts)),
    },
  })
  return 'retried' as const
}

/**
 * Claims and processes pending deliveries. A sender can be injected by tests;
 * production uses the existing email provider and the official WhatsApp API.
 * The claim is database-backed, so concurrent cron executions are safe.
 */
export async function processPendingDeliveries(input: {
  channel: CommunicationChannel
  limit?: number
  now?: Date
  sender?: NotificationSender
  emailSend?: EmailSend
} = { channel: 'EMAIL' }): Promise<ProcessResult> {
  const now = input.now ?? new Date()
  const injectedEmailSend = input.emailSend
  const sender: NotificationSender =
    input.sender ??
    (injectedEmailSend
      ? (args) => channelSend({ ...args, emailSend: injectedEmailSend })
      : defaultSender)
  const claimed = await claimDeliveries({ channel: input.channel, limit: input.limit, now })
  const result: ProcessResult = { claimed: claimed.length, sent: 0, retried: 0, failed: 0 }

  for (const id of claimed) {
    const delivery = await client.communicationDelivery.findUnique({ where: { id } })
    if (!delivery) continue
    try {
      const rendered = await renderNotification({
        domainId: delivery.domainId,
        channel: delivery.channel,
        eventType: delivery.eventType,
        leadId: delivery.leadId,
        roomId: delivery.roomId,
        metadata: delivery.metadata,
      })
      if (!rendered) {
        const outcome = await finalizeFailure(
          id,
          { status: 'FAILED', retryable: false, error: 'NOTIFICATION_CONTEXT_MISSING' },
          delivery.attempts,
          now
        )
        result[outcome] += 1
        continue
      }
      const outcome = await sender({
        channel: delivery.channel,
        domainId: delivery.domainId,
        recipient: delivery.recipient,
        rendered,
      })
      if (outcome.status === 'ACCEPTED') {
        await finalizeSuccess(id, outcome.providerMessageId, now)
        result.sent += 1
      } else {
        result[await finalizeFailure(id, outcome, delivery.attempts, now)] += 1
      }
    } catch (error) {
      result[
        await finalizeFailure(
          id,
          {
            status: 'FAILED',
            retryable: true,
            error: sanitizeProviderError(error),
          },
          delivery.attempts,
          now
        )
      ] += 1
    }
  }
  return result
}

async function channelSend(input: {
  channel: CommunicationChannel
  domainId: string
  recipient: string
  rendered: RenderedNotification
  emailSend: EmailSend
}): Promise<ProviderSendResult & { alertOperator?: boolean }> {
  if (input.channel === 'EMAIL') {
    if (input.rendered.channel !== 'EMAIL') return { status: 'FAILED', retryable: false, error: 'CHANNEL_MISMATCH' }
    return sendEmail({ to: input.recipient, content: input.rendered.content }, input.emailSend)
  }
  if (input.rendered.channel !== 'WHATSAPP') {
    return { status: 'FAILED', retryable: false, error: 'CHANNEL_MISMATCH' }
  }
  return sendWhatsAppNotification(input.domainId, input.recipient, input.rendered.content)
}

/** Manual retry of a failed delivery. Idempotency key stays the same. */
export async function retryFailedDelivery(input: { id: string; domainId: string }): Promise<boolean> {
  const updated = await client.communicationDelivery.updateMany({
    where: { id: input.id, domainId: input.domainId, status: 'FAILED' },
    data: {
      status: 'PENDING',
      attempts: 0,
      nextAttemptAt: null,
      lastError: null,
      providerMessageId: null,
    },
  })
  return updated.count > 0
}

export async function listLeadDeliveries(domainId: string, leadId: string) {
  return client.communicationDelivery.findMany({
    where: { domainId, leadId },
    orderBy: { createdAt: 'desc' },
    take: 100,
    select: {
      id: true,
      channel: true,
      eventType: true,
      recipient: true,
      templateKey: true,
      status: true,
      providerMessageId: true,
      attempts: true,
      sentAt: true,
      lastError: true,
      createdAt: true,
    },
  })
}
