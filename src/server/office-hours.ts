import 'server-only'
import type { Prisma } from '@prisma/client'
import { loadAvailabilityRules, type AvailabilityRule } from '@/lib/slots'
import { getLocalDateParts } from '@/lib/timezone'

const pad = (n: number) => n.toString().padStart(2, '0')

/**
 * Whether the business is open at `now`, judged by the same working-hours
 * rules and closed dates that drive appointment slots. Pure so it can be
 * tested without a database.
 */
export function isOpenAt(
  rules: AvailabilityRule[],
  closedDates: ReadonlySet<string>,
  timezone: string,
  now: Date
): boolean {
  const local = getLocalDateParts(timezone, now)
  const dateKey = `${local.year}-${pad(local.month + 1)}-${pad(local.day)}`
  if (closedDates.has(dateKey)) return false
  const weekday = new Date(Date.UTC(local.year, local.month, local.day)).getUTCDay()
  // Some ICU builds render midnight as hour 24.
  const minute = (local.hour % 24) * 60 + local.minute
  return rules.some((r) => r.weekday === weekday && minute >= r.startMinute && minute < r.endMinute)
}

type OfficeHoursDb = Pick<Prisma.TransactionClient, 'domain' | 'availabilityRule' | 'availabilityException'>

/** Office hours for a domain right now. */
export async function isWithinOfficeHours(db: OfficeHoursDb, domainId: string, now = new Date()): Promise<boolean> {
  const domain = await db.domain.findUnique({ where: { id: domainId }, select: { timezone: true } })
  const timezone = domain?.timezone || 'UTC'
  const rules = await loadAvailabilityRules(db, domainId)
  // Exceptions are stored as calendar dates; a two-day window around `now`
  // covers every timezone offset.
  const from = new Date(now.getTime() - 86_400_000)
  const to = new Date(now.getTime() + 86_400_000)
  const exceptions = await db.availabilityException.findMany({
    where: { domainId, closed: true, date: { gte: from, lte: to } },
    select: { date: true },
  })
  const closed = new Set(
    exceptions.map((e) => `${e.date.getUTCFullYear()}-${pad(e.date.getUTCMonth() + 1)}-${pad(e.date.getUTCDate())}`)
  )
  return isOpenAt(rules, closed, timezone, now)
}
