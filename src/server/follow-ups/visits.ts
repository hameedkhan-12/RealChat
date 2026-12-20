import 'server-only'
import type { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import { normalizeWhatsAppId, WHATSAPP_TEMPLATES } from '@/lib/communications'
import { enqueueDelivery } from '@/server/communications/delivery-store'
import { nextDaytime } from '@/server/follow-ups/time'
import { resolvePlan, type PlanTier, type SubscriptionStatus } from '@/lib/plans'

const HOUR = 3_600_000

type BookingRow = {
  id: string
  domainId: string
  email: string | null
  phone: string | null
  customerId: string | null
  domain: {
    timezone: string
    chatBot: { visitWhatsAppEnabled: boolean } | null
    workspace: { plan: PlanTier; subscriptionStatus: SubscriptionStatus; trialEndsAt: Date | null; currentPeriodEnd: Date | null }
    whatsAppConfigs: { id: string }[]
    whatsAppTemplates: { name: string }[]
  }
}

const bookingSelect = {
  id: true,
  domainId: true,
  email: true,
  phone: true,
  customerId: true,
  domain: {
    select: {
      timezone: true,
      chatBot: { select: { visitWhatsAppEnabled: true } },
      workspace: { select: { plan: true, subscriptionStatus: true, trialEndsAt: true, currentPeriodEnd: true } },
      whatsAppConfigs: { where: { isActive: true }, select: { id: true }, take: 1 },
      whatsAppTemplates: {
        where: { name: { in: [WHATSAPP_TEMPLATES.VISIT_REMINDER.name, WHATSAPP_TEMPLATES.VISIT_FOLLOW_UP.name] as string[] }, status: 'APPROVED' },
        select: { name: true },
      },
    },
  },
} as const

/** Email and/or WhatsApp for one booking message; the booking row's marker was already claimed. */
async function enqueueForBooking(
  db: Prisma.TransactionClient,
  b: BookingRow,
  eventType: 'VISIT_REMINDER' | 'VISIT_FOLLOW_UP',
  key: string,
  metadata: { bookingId: string; reminder?: '24h' | '1h' },
  now: Date
) {
  let queued = 0
  const email = b.email?.trim()
  if (email) {
    queued += await enqueueDelivery(db, {
      domainId: b.domainId,
      channel: 'EMAIL',
      eventType,
      recipient: email,
      templateKey: key,
      idempotencyKey: `${key}:${b.id}:email`,
      metadata,
    })
  }
  const phone = normalizeWhatsAppId(b.phone)
  const template = WHATSAPP_TEMPLATES[eventType].name
  // Emails are part of booking itself; WhatsApp visit messages are a plan feature.
  const whatsappReady =
    b.domain.chatBot?.visitWhatsAppEnabled !== false &&
    resolvePlan(b.domain.workspace, now).plan.features.followUps &&
    b.domain.whatsAppConfigs.length > 0 &&
    b.domain.whatsAppTemplates.some((t) => t.name === template)
  if (phone && whatsappReady) {
    queued += await enqueueDelivery(db, {
      domainId: b.domainId,
      channel: 'WHATSAPP',
      eventType,
      recipient: phone,
      templateKey: key,
      idempotencyKey: `${key}:${b.id}:wa`,
      metadata,
    })
  }
  return queued
}

export type VisitRunResult = { reminders24h: number; reminders1h: number; afterVisit: number }

/**
 * Visit reminders (24 h and 1 h before) and the after-visit message (2 h after
 * the end, in daytime), through the delivery outbox. Each booking's marker is
 * claimed with a conditional update in the same transaction as the enqueue,
 * so concurrent cron passes cannot send twice. A booking made shortly before its start skips the reminder that
 * would arrive right after the confirmation.
 */
export async function runVisitMessages(input: { now?: Date; limit?: number } = {}): Promise<VisitRunResult> {
  const now = input.now ?? new Date()
  const take = input.limit ?? 100
  const result: VisitRunResult = { reminders24h: 0, reminders1h: 0, afterVisit: 0 }

  const windows = [
    { reminder: '24h' as const, ahead: 24 * HOUR, minLead: 20 * HOUR, field: 'reminder24hSentAt' as const },
    { reminder: '1h' as const, ahead: 1 * HOUR, minLead: 2 * HOUR, field: 'reminder1hSentAt' as const },
  ]
  for (const w of windows) {
    const due = await client.booking.findMany({
      where: { status: 'CONFIRMED', startsAt: { gt: now, lte: new Date(now.getTime() + w.ahead) }, [w.field]: null },
      select: { ...bookingSelect, startsAt: true, createdAt: true },
      orderBy: { startsAt: 'asc' },
      take,
    })
    for (const b of due) {
      // Claim and enqueue commit together: exactly one pass queues it.
      const queued = await client.$transaction(async (tx) => {
        const claim = await tx.booking.updateMany({ where: { id: b.id, [w.field]: null }, data: { [w.field]: now } })
        // Booked too close to the visit: the confirmation is the reminder.
        if (claim.count === 0 || b.startsAt.getTime() - b.createdAt.getTime() < w.minLead) return false
        await enqueueForBooking(tx, b, 'VISIT_REMINDER', `visit-reminder-${w.reminder}`, { bookingId: b.id, reminder: w.reminder }, now)
        return true
      })
      if (queued) result[w.reminder === '24h' ? 'reminders24h' : 'reminders1h'] += 1
    }
  }

  const ended = await client.booking.findMany({
    where: {
      // Staff may already have marked the visit; the message thanks a visitor and nudges a no-show alike.
      status: { in: ['CONFIRMED', 'COMPLETED', 'NO_SHOW'] },
      followUpSentAt: null,
      endsAt: { gte: new Date(now.getTime() - 48 * HOUR), lte: new Date(now.getTime() - 2 * HOUR) },
    },
    select: bookingSelect,
    take,
  })
  for (const b of ended) {
    if (nextDaytime(now, b.domain.timezone || 'UTC') > now) continue
    const queued = await client.$transaction(async (tx) => {
      const claim = await tx.booking.updateMany({ where: { id: b.id, followUpSentAt: null }, data: { followUpSentAt: now } })
      if (claim.count === 0) return false
      await enqueueForBooking(tx, b, 'VISIT_FOLLOW_UP', 'visit-follow-up', { bookingId: b.id }, now)
      return true
    })
    if (queued) result.afterVisit += 1
  }
  return result
}
