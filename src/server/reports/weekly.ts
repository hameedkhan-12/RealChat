import 'server-only'
import { client } from '@/lib/prisma'
import { resolveAnalyticsRange } from '@/lib/analytics-range'
import { enqueueDelivery } from '@/server/communications/delivery-store'
import { localParts } from '@/server/follow-ups/time'
import { buildSalesReport, type SalesReport } from '@/server/reports/sales'

/** The weekly report goes out on Monday from this hour, office time. */
export const WEEKLY_REPORT_HOUR = 9

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function shiftDate(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

function weekdayOf(date: string): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

/**
 * The finished week to report on, when `now` is Monday from 9:00 office
 * time: Monday to Sunday of the week before. Null on any other day or hour.
 */
export function reportWeek(now: Date, timezone: string): { from: string; to: string } | null {
  const { date, hour } = localParts(now, timezone)
  if (weekdayOf(date) !== 1 || hour < WEEKLY_REPORT_HOUR) return null
  return { from: shiftDate(date, -7), to: shiftDate(date, -1) }
}

/** Nothing worth an email: no chats, leads, visits, deals, plans or old-lead replies. */
export function isQuietWeek(r: SalesReport): boolean {
  const f = r.funnel
  return (
    f.conversations + f.capturedLeads + f.siteVisitsScheduled + f.convertedLeads + r.paymentPlans.created + r.oldLeads.replied === 0
  )
}

export async function weeklyReportFor(domainId: string, timezone: string, week: { from: string; to: string }) {
  const range = resolveAnalyticsRange({ preset: 'custom', timezone, from: week.from, to: week.to })
  return buildSalesReport(domainId, range)
}

/**
 * Queues last week's sales report to each workspace's notification emails,
 * once, on Monday from 9:00 office time. Skips weeks with nothing to report.
 */
export async function queueWeeklyReports(input: { now?: Date } = {}): Promise<number> {
  const now = input.now ?? new Date()
  const domains = await client.domain.findMany({
    where: { chatBot: { weeklyReportEnabled: true }, notificationEmails: { isEmpty: false } },
    select: { id: true, timezone: true, notificationEmails: true },
  })

  let queued = 0
  for (const d of domains) {
    const tz = d.timezone || 'UTC'
    const week = reportWeek(now, tz)
    if (!week) continue
    const emails = [...new Set(d.notificationEmails.map((e) => e.trim().toLowerCase()).filter((e) => EMAIL_RE.test(e)))]
    if (!emails.length) continue
    const keyOf = (email: string) => `weekly-report:${d.id}:${week.from}:${email}`

    // Cheap check first: every later pass on Monday finds it already queued.
    const done = await client.communicationDelivery.count({ where: { idempotencyKey: { in: emails.map(keyOf) } } })
    if (done >= emails.length) continue

    if (isQuietWeek(await weeklyReportFor(d.id, tz, week))) continue

    for (const email of emails) {
      queued += await enqueueDelivery(client, {
        domainId: d.id,
        channel: 'EMAIL',
        eventType: 'WEEKLY_REPORT',
        recipient: email,
        templateKey: 'weekly-report',
        idempotencyKey: keyOf(email),
        metadata: { from: week.from, to: week.to },
      })
    }
  }
  return queued
}
