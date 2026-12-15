import 'server-only'
import { client } from '@/lib/prisma'
import { enqueueDelivery } from '@/server/communications/delivery-store'
import { leadHeat } from '@/lib/lead-heat'
import { formatVisitTime, localParts, zonedTime } from '@/server/follow-ups/time'
import type { DigestLead } from '@/server/communications/templates/follow-ups'

const HOUR = 3_600_000
/** The summary goes out from this hour, office time. */
export const DIGEST_HOUR = 9
const COLD_AFTER_MS = 72 * HOUR
const MAX_ROWS = 15

const validEmails = (list: string[]) => [...new Set(list.map((e) => e.trim().toLowerCase()).filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)))]

export type DigestData = {
  date: string
  newLeads: DigestLead[]
  visits: { name: string; when: string }[]
  goingCold: DigestLead[]
  agent: { replies: number; handoffs: number } | null
}

const leadSelect = {
  customer: { select: { name: true, email: true, phone: true } },
  project: { select: { name: true } },
  room: { select: { qualification: { select: { budget: true, timeline: true, propertyType: true } } } },
} as const

type LeadRow = {
  customer: { name: string | null; email: string | null; phone: string | null }
  project: { name: string } | null
  room: { qualification: { budget: string | null; timeline: string | null; propertyType: string | null } | null }
}

function digestLead(l: LeadRow, booked: boolean): DigestLead {
  const q = l.room.qualification
  return {
    name: l.customer.name?.trim() || l.customer.phone || l.customer.email || 'Visitor',
    heat: leadHeat({
      phone: l.customer.phone,
      email: l.customer.email,
      project: l.project?.name,
      budget: q?.budget,
      timeline: q?.timeline,
      propertyType: q?.propertyType,
      hasBooking: booked,
    }),
    details: [l.project?.name, q?.propertyType, q?.budget, q?.timeline, l.customer.phone || l.customer.email]
      .filter(Boolean)
      .join(' · ') || 'No details yet',
  }
}

const HEAT_ORDER = { hot: 0, warm: 1, cold: 2 } as const

/** What the morning summary shows. Read at send time, so it is current. */
export async function buildDigestData(domainId: string, now: Date, timezone: string): Promise<DigestData> {
  const { date } = localParts(now, timezone)
  const dayStart = zonedTime(date, 0, timezone)
  const dayEnd = new Date(dayStart.getTime() + 24 * HOUR)
  const since = new Date(now.getTime() - 24 * HOUR)

  const [fresh, visits, cold, usage, bookedCustomers] = await Promise.all([
    client.lead.findMany({
      where: { domainId, createdAt: { gte: since } },
      select: { ...leadSelect, customerId: true },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
    client.booking.findMany({
      where: { domainId, status: 'CONFIRMED', startsAt: { gte: dayStart, lt: dayEnd } },
      select: { name: true, email: true, phone: true, startsAt: true },
      orderBy: { startsAt: 'asc' },
      take: MAX_ROWS,
    }),
    client.lead.findMany({
      where: {
        domainId,
        status: { in: ['NEW', 'CONTACTED', 'QUALIFIED'] },
        updatedAt: { lt: new Date(now.getTime() - COLD_AFTER_MS) },
        createdAt: { gte: new Date(now.getTime() - 30 * 24 * HOUR) },
      },
      select: leadSelect,
      orderBy: { updatedAt: 'asc' },
      take: 50,
    }),
    client.aiUsageEvent.groupBy({
      by: ['outcome'],
      where: { domainId, createdAt: { gte: since }, outcome: { in: ['replied', 'handoff'] } },
      _count: { _all: true },
    }),
    client.booking.findMany({
      where: { domainId, status: 'CONFIRMED', createdAt: { gte: since } },
      select: { customerId: true },
    }),
  ])

  const booked = new Set(bookedCustomers.map((b) => b.customerId))
  const sortByHeat = (a: DigestLead, b: DigestLead) => HEAT_ORDER[a.heat] - HEAT_ORDER[b.heat]
  const count = (o: string) => usage.find((u) => u.outcome === o)?._count._all ?? 0

  return {
    date,
    newLeads: fresh.map((l) => digestLead(l, booked.has(l.customerId))).sort(sortByHeat).slice(0, MAX_ROWS),
    visits: visits.map((v) => ({ name: v.name || v.phone || v.email || 'Visitor', when: formatVisitTime(v.startsAt, timezone) })),
    goingCold: cold.map((l) => digestLead(l, false)).sort(sortByHeat).slice(0, MAX_ROWS),
    agent: usage.length ? { replies: count('replied'), handoffs: count('handoff') } : null,
  }
}

/**
 * Queues each workspace's morning summary once a day, from 9:00 office time,
 * to its notification emails. Skips days with nothing to report.
 */
export async function queueDailyDigests(input: { now?: Date } = {}): Promise<number> {
  const now = input.now ?? new Date()
  const domains = await client.domain.findMany({
    where: { chatBot: { dailyDigestEnabled: true }, notificationEmails: { isEmpty: false } },
    select: { id: true, timezone: true, notificationEmails: true },
  })

  let queued = 0
  for (const d of domains) {
    const tz = d.timezone || 'UTC'
    const { date, hour } = localParts(now, tz)
    if (hour < DIGEST_HOUR) continue
    const emails = validEmails(d.notificationEmails)
    if (!emails.length) continue
    const keyOf = (email: string) => `digest:${d.id}:${date}:${email}`

    // Cheap check first: most passes of the day find it already queued.
    const done = await client.communicationDelivery.count({ where: { idempotencyKey: { in: emails.map(keyOf) } } })
    if (done >= emails.length) continue

    const data = await buildDigestData(d.id, now, tz)
    if (!data.newLeads.length && !data.visits.length && !data.goingCold.length) continue

    for (const email of emails) {
      queued += await enqueueDelivery(client, {
        domainId: d.id,
        channel: 'EMAIL',
        eventType: 'DAILY_DIGEST',
        recipient: email,
        templateKey: 'daily-digest',
        idempotencyKey: keyOf(email),
        metadata: { date },
      })
    }
  }
  return queued
}
