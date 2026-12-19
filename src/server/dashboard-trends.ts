import 'server-only'

import { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import { utcTimestamp } from '@/server/analytics'
import { buildTrends, localDayKeys, zonedMidnight, TREND_DAYS, type DashboardTrends, type TrendRow } from '@/lib/dashboard-trends'

/**
 * Data for the dashboard's charts and "Today" list. Every query is bounded by
 * the caller's `domainIds` and indexed by (domainId, createdAt/startsAt).
 */

/** The local calendar day of a UTC timestamp column, as YYYY-MM-DD. */
function localDay(column: Prisma.Sql, tz: string) {
  return Prisma.sql`to_char((${column} AT TIME ZONE 'UTC') AT TIME ZONE ${tz}, 'YYYY-MM-DD')`
}

function safeZone(tz: string) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return tz
  } catch {
    return 'UTC'
  }
}

/**
 * Daily counts for the last 30 local days, split by channel, in one round trip:
 * conversations started, leads captured, visits booked (not cancelled) and
 * sales won. A visit takes the channel of the buyer's latest conversation.
 */
export async function loadDashboardTrends(domainIds: string[], timezone: string, now = new Date()): Promise<DashboardTrends> {
  const tz = safeZone(timezone)
  const days = localDayKeys(now, tz, TREND_DAYS)
  if (domainIds.length === 0) return buildTrends([], days, tz)
  const from = utcTimestamp(zonedMidnight(days[0], tz))
  const to = utcTimestamp(now)

  const rows = await client.$queryRaw<TrendRow[]>`
    SELECT metric, channel, day, COUNT(*)::int AS count FROM (
      SELECT 'conversations' AS metric, r."channel"::text AS channel, ${localDay(Prisma.sql`r."createdAt"`, tz)} AS day
      FROM "ChatRoom" r
      WHERE r."domainId" = ANY(${domainIds}::uuid[]) AND r."createdAt" >= ${from} AND r."createdAt" <= ${to}
      UNION ALL
      SELECT 'leads', r."channel"::text, ${localDay(Prisma.sql`l."createdAt"`, tz)}
      FROM "Lead" l JOIN "ChatRoom" r ON r."id" = l."roomId"
      WHERE l."domainId" = ANY(${domainIds}::uuid[]) AND l."createdAt" >= ${from} AND l."createdAt" <= ${to}
      UNION ALL
      SELECT 'visits', COALESCE(last_room."channel", 'WIDGET'), ${localDay(Prisma.sql`b."createdAt"`, tz)}
      FROM "Booking" b
      LEFT JOIN LATERAL (
        SELECT cr."channel"::text AS channel FROM "ChatRoom" cr
        WHERE cr."customerId" = b."customerId" AND cr."domainId" = b."domainId"
        ORDER BY cr."createdAt" DESC LIMIT 1
      ) last_room ON true
      WHERE b."domainId" = ANY(${domainIds}::uuid[]) AND b."status" <> 'CANCELLED'
        AND b."createdAt" >= ${from} AND b."createdAt" <= ${to}
      UNION ALL
      SELECT 'won', COALESCE(r."channel"::text, 'WIDGET'), ${localDay(Prisma.sql`e."occurredAt"`, tz)}
      FROM "LeadConversionEvent" e LEFT JOIN "ChatRoom" r ON r."id" = e."roomId"
      WHERE e."domainId" = ANY(${domainIds}::uuid[]) AND e."eventType" = 'LEAD_CONVERTED'
        AND e."occurredAt" >= ${from} AND e."occurredAt" <= ${to}
    ) events
    GROUP BY metric, channel, day
  `
  return buildTrends(rows, days, tz)
}

export type TodayAgenda = {
  visits: { id: string; name: string; startsAt: string; timezone: string; domainName: string }[]
  visitsCount: number
  holdsEnding: { id: string; code: string; projectId: string; projectName: string; leadName: string | null; heldUntil: string }[]
  holdsCount: number
  newLeads: { id: string; customerId: string; name: string; createdAt: string; domainName: string }[]
  newLeadsCount: number
}

const LIST = 4
const HOLD_WINDOW_MS = 48 * 60 * 60 * 1000
const NEW_LEAD_WINDOW_MS = 14 * 24 * 60 * 60 * 1000

/**
 * What needs doing today: visits starting today (local time), holds that end
 * within 48 hours, and leads from the last 14 days still in the NEW stage.
 */
export async function loadTodayAgenda(domainIds: string[], timezone: string, now = new Date()): Promise<TodayAgenda> {
  const empty: TodayAgenda = { visits: [], visitsCount: 0, holdsEnding: [], holdsCount: 0, newLeads: [], newLeadsCount: 0 }
  if (domainIds.length === 0) return empty
  const tz = safeZone(timezone)
  const [today, tomorrow] = localDayKeys(new Date(now.getTime() + 24 * 60 * 60 * 1000), tz, 2)
  const start = zonedMidnight(today, tz)
  const end = zonedMidnight(tomorrow, tz)

  const visitWhere = { domainId: { in: domainIds }, status: 'CONFIRMED' as const, startsAt: { gte: start, lt: end } }
  const holdWhere = {
    domainId: { in: domainIds },
    status: 'ON_HOLD' as const,
    heldUntil: { gt: now, lte: new Date(now.getTime() + HOLD_WINDOW_MS) },
  }
  const leadWhere = { domainId: { in: domainIds }, status: 'NEW' as const, createdAt: { gte: new Date(now.getTime() - NEW_LEAD_WINDOW_MS) } }

  const [visits, visitsCount, holds, holdsCount, leads, newLeadsCount] = await Promise.all([
    client.booking.findMany({
      where: visitWhere,
      orderBy: { startsAt: 'asc' },
      take: LIST,
      select: { id: true, name: true, email: true, startsAt: true, domain: { select: { name: true, timezone: true } } },
    }),
    client.booking.count({ where: visitWhere }),
    client.propertyUnit.findMany({
      where: holdWhere,
      orderBy: { heldUntil: 'asc' },
      take: LIST,
      select: {
        id: true,
        code: true,
        heldUntil: true,
        project: { select: { id: true, name: true } },
        heldFor: { select: { customer: { select: { name: true, email: true } } } },
      },
    }),
    client.propertyUnit.count({ where: holdWhere }),
    client.lead.findMany({
      where: leadWhere,
      orderBy: { createdAt: 'asc' },
      take: LIST,
      select: { id: true, createdAt: true, customer: { select: { id: true, name: true, email: true } }, domain: { select: { name: true } } },
    }),
    client.lead.count({ where: leadWhere }),
  ])

  return {
    visits: visits.map((b) => ({
      id: b.id,
      name: b.name ?? b.email ?? 'Visitor',
      startsAt: b.startsAt.toISOString(),
      timezone: b.domain.timezone,
      domainName: b.domain.name,
    })),
    visitsCount,
    holdsEnding: holds.map((u) => ({
      id: u.id,
      code: u.code,
      projectId: u.project.id,
      projectName: u.project.name,
      leadName: u.heldFor?.customer.name ?? u.heldFor?.customer.email ?? null,
      heldUntil: (u.heldUntil as Date).toISOString(),
    })),
    holdsCount,
    newLeads: leads.map((l) => ({
      id: l.id,
      customerId: l.customer.id,
      name: l.customer.name ?? l.customer.email ?? 'Unnamed lead',
      createdAt: l.createdAt.toISOString(),
      domainName: l.domain.name,
    })),
    newLeadsCount,
  }
}
