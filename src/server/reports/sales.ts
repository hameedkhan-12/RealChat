import 'server-only'

import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/http'
import { loadAvailabilityRules } from '@/lib/slots'
import { resolveAnalyticsRange, type AnalyticsPreset, type AnalyticsRange } from '@/lib/analytics-range'
import { getAnalyticsOverview, utcTimestamp, type AnalyticsOverview } from '@/server/analytics'
import { isOpenAt } from '@/server/office-hours'

/**
 * The owner's sales report: what the team and the AI did for sales in a
 * period, compared with the period just before it. Every query is bounded by
 * `domainId` and the half-open range [from, to).
 */

export type SalesFunnel = Pick<
  AnalyticsOverview,
  'conversations' | 'capturedLeads' | 'qualifiedLeads' | 'siteVisitsScheduled' | 'siteVisitsCompleted' | 'convertedLeads' | 'lostLeads' | 'conversionRate'
>

export type ChannelRow = { channel: 'WIDGET' | 'WHATSAPP'; conversations: number; leads: number; visits: number; won: number }

export type TeamRow = {
  userId: string
  name: string
  leads: number
  visits: number
  won: number
  lost: number
  /** Median seconds from the buyer's first message to this person's first reply. */
  medianReplySeconds: number | null
  replied: number
}

export type SalesReport = {
  range: { preset: AnalyticsPreset; from: string; to: string; timezone: string; label: string }
  previousRange: { from: string; to: string }
  funnel: SalesFunnel
  previous: SalesFunnel
  speed: {
    /** Median seconds to the first answer (AI, flow or person). */
    medianFirstReplySeconds: number | null
    /** Median seconds to the first answer from a person, where one replied. */
    medianTeamReplySeconds: number | null
    /** Conversations where no one answered at all. */
    unanswered: number
  }
  afterHours: { leads: number; ofTotal: number }
  ai: { conversations: number; handledAlone: number; handedToTeam: number; replies: number } | null
  channels: ChannelRow[]
  paymentPlans: { created: number; opened: number; visitsBooked: number }
  oldLeads: { messaged: number; replied: number; stillLooking: number; optedOut: number }
  team: TeamRow[]
  lostReasons: { reason: string; count: number }[]
}

const n = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : v == null ? 0 : Number(v))
const seconds = (v: unknown) => (v == null ? null : Math.round(Number(v)))

/** The period of the same length that ends where this one starts. */
export function previousPeriod(from: Date, to: Date): { from: Date; to: Date } {
  const length = to.getTime() - from.getTime()
  return { from: new Date(from.getTime() - length), to: from }
}

/** Percentage change, rounded; null when there is nothing to compare with. */
export function change(current: number, previous: number): number | null {
  if (previous <= 0) return current > 0 ? null : 0
  return Math.round(((current - previous) / previous) * 100)
}

function funnelOf(o: AnalyticsOverview): SalesFunnel {
  return {
    conversations: o.conversations,
    capturedLeads: o.capturedLeads,
    qualifiedLeads: o.qualifiedLeads,
    siteVisitsScheduled: o.siteVisitsScheduled,
    siteVisitsCompleted: o.siteVisitsCompleted,
    convertedLeads: o.convertedLeads,
    lostLeads: o.lostLeads,
    conversionRate: o.conversionRate,
  }
}

/**
 * First buyer message and first answers for every conversation started in
 * the range. One pass over the message index per room (LATERAL + LIMIT 1).
 */
async function replyTimes(domainId: string, from: Date, to: Date) {
  return client.$queryRaw<
    Array<{ roomId: string; firstVisitorAt: Date | null; firstReplyAt: Date | null; firstAgentAt: Date | null; agentId: string | null }>
  >`
    SELECT r."id" AS "roomId", v."createdAt" AS "firstVisitorAt", rep."createdAt" AS "firstReplyAt",
           ag."createdAt" AS "firstAgentAt", ag."senderUserId" AS "agentId"
    FROM "ChatRoom" r
    LEFT JOIN LATERAL (
      SELECT m."createdAt" FROM "ChatMessage" m
      WHERE m."chatRoomId" = r."id" AND m."senderType" = 'VISITOR'
      ORDER BY m."createdAt" ASC LIMIT 1
    ) v ON true
    LEFT JOIN LATERAL (
      SELECT m."createdAt" FROM "ChatMessage" m
      WHERE m."chatRoomId" = r."id" AND m."senderType" <> 'VISITOR' AND m."createdAt" >= v."createdAt"
      ORDER BY m."createdAt" ASC LIMIT 1
    ) rep ON true
    LEFT JOIN LATERAL (
      SELECT m."createdAt", m."senderUserId" FROM "ChatMessage" m
      WHERE m."chatRoomId" = r."id" AND m."senderType" = 'AGENT' AND m."createdAt" >= v."createdAt"
      ORDER BY m."createdAt" ASC LIMIT 1
    ) ag ON true
    WHERE r."domainId" = ${domainId}::uuid
      AND r."createdAt" >= ${utcTimestamp(from)} AND r."createdAt" < ${utcTimestamp(to)}
  `
}

export function median(values: number[]): number | null {
  if (!values.length) return null
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2
}

async function channelRows(domainId: string, from: Date, to: Date): Promise<ChannelRow[]> {
  const rows = await client.$queryRaw<Array<{ channel: 'WIDGET' | 'WHATSAPP'; conversations: number; leads: number; visits: number; won: number }>>`
    WITH rooms AS (
      SELECT "channel", COUNT(*)::int AS conversations FROM "ChatRoom"
      WHERE "domainId" = ${domainId}::uuid AND "createdAt" >= ${utcTimestamp(from)} AND "createdAt" < ${utcTimestamp(to)}
      GROUP BY "channel"
    ),
    leads AS (
      SELECT r."channel", COUNT(*)::int AS leads FROM "Lead" l JOIN "ChatRoom" r ON r."id" = l."roomId"
      WHERE l."domainId" = ${domainId}::uuid AND l."createdAt" >= ${utcTimestamp(from)} AND l."createdAt" < ${utcTimestamp(to)}
      GROUP BY r."channel"
    ),
    events AS (
      SELECT r."channel",
        COUNT(DISTINCT e."leadId") FILTER (WHERE e."eventType" = 'SITE_VISIT_SCHEDULED')::int AS visits,
        COUNT(DISTINCT e."leadId") FILTER (WHERE e."eventType" = 'LEAD_CONVERTED')::int AS won
      FROM "LeadConversionEvent" e JOIN "Lead" l ON l."id" = e."leadId" JOIN "ChatRoom" r ON r."id" = l."roomId"
      WHERE e."domainId" = ${domainId}::uuid AND e."occurredAt" >= ${utcTimestamp(from)} AND e."occurredAt" < ${utcTimestamp(to)}
        AND e."eventType" IN ('SITE_VISIT_SCHEDULED', 'LEAD_CONVERTED')
      GROUP BY r."channel"
    )
    SELECT c.channel, COALESCE(rooms.conversations, 0) AS conversations, COALESCE(leads.leads, 0) AS leads,
           COALESCE(events.visits, 0) AS visits, COALESCE(events.won, 0) AS won
    FROM (VALUES ('WIDGET'::"ConversationChannel"), ('WHATSAPP'::"ConversationChannel")) AS c(channel)
    LEFT JOIN rooms ON rooms."channel" = c.channel
    LEFT JOIN leads ON leads."channel" = c.channel
    LEFT JOIN events ON events."channel" = c.channel
  `
  return rows.map((r) => ({ channel: r.channel, conversations: n(r.conversations), leads: n(r.leads), visits: n(r.visits), won: n(r.won) }))
}

async function teamRows(domainId: string, from: Date, to: Date) {
  return client.$queryRaw<Array<{ userId: string; name: string; leads: number; visits: number; won: number; lost: number }>>`
    WITH assigned AS (
      SELECT "assignedToUserId" AS uid, COUNT(*)::int AS leads FROM "Lead"
      WHERE "domainId" = ${domainId}::uuid AND "assignedToUserId" IS NOT NULL
        AND "createdAt" >= ${utcTimestamp(from)} AND "createdAt" < ${utcTimestamp(to)}
      GROUP BY 1
    ),
    outcomes AS (
      SELECT l."assignedToUserId" AS uid,
        COUNT(DISTINCT e."leadId") FILTER (WHERE e."eventType" = 'SITE_VISIT_SCHEDULED')::int AS visits,
        COUNT(DISTINCT e."leadId") FILTER (WHERE e."eventType" = 'LEAD_CONVERTED')::int AS won,
        COUNT(DISTINCT e."leadId") FILTER (WHERE e."eventType" = 'LEAD_LOST')::int AS lost
      FROM "LeadConversionEvent" e JOIN "Lead" l ON l."id" = e."leadId"
      WHERE e."domainId" = ${domainId}::uuid AND l."assignedToUserId" IS NOT NULL
        AND e."occurredAt" >= ${utcTimestamp(from)} AND e."occurredAt" < ${utcTimestamp(to)}
      GROUP BY 1
    )
    SELECT u."id" AS "userId", u."fullname" AS name, COALESCE(a.leads, 0) AS leads, COALESCE(o.visits, 0) AS visits,
           COALESCE(o.won, 0) AS won, COALESCE(o.lost, 0) AS lost
    FROM "User" u
    LEFT JOIN assigned a ON a.uid = u."id"
    LEFT JOIN outcomes o ON o.uid = u."id"
    WHERE a.uid IS NOT NULL OR o.uid IS NOT NULL
  `
}

export async function buildSalesReport(domainId: string, range: AnalyticsRange): Promise<SalesReport> {
  const { from, to, timezone } = range
  const prev = previousPeriod(from, to)
  const inRange = { gte: from, lt: to }

  const [current, previous, times, channels, team, ai, aiRooms, plans, oldLeads, lost, newLeads, rules] = await Promise.all([
    getAnalyticsOverview(domainId, from, to),
    getAnalyticsOverview(domainId, prev.from, prev.to),
    replyTimes(domainId, from, to),
    channelRows(domainId, from, to),
    teamRows(domainId, from, to),
    client.aiUsageEvent.groupBy({ by: ['outcome'], where: { domainId, createdAt: inRange }, _count: { _all: true } }),
    client.$queryRaw<Array<{ rooms: number; withAgent: number; handedOff: number }>>`
      SELECT COUNT(DISTINCT a."roomId")::int AS rooms,
        COUNT(DISTINCT a."roomId") FILTER (WHERE EXISTS (
          SELECT 1 FROM "ChatMessage" m WHERE m."chatRoomId" = a."roomId" AND m."senderType" = 'AGENT'
        ))::int AS "withAgent",
        COUNT(DISTINCT a."roomId") FILTER (WHERE a."outcome" = 'handoff')::int AS "handedOff"
      FROM "AiUsageEvent" a
      WHERE a."domainId" = ${domainId}::uuid AND a."roomId" IS NOT NULL
        AND a."createdAt" >= ${utcTimestamp(from)} AND a."createdAt" < ${utcTimestamp(to)}
    `,
    client.$queryRaw<Array<{ created: number; opened: number; booked: number }>>`
      SELECT COUNT(*)::int AS created,
        COUNT(*) FILTER (WHERE "firstViewedAt" IS NOT NULL)::int AS opened,
        COUNT(*) FILTER (WHERE "visitBookedAt" IS NOT NULL)::int AS booked
      FROM "PaymentPlan"
      WHERE "domainId" = ${domainId}::uuid AND "createdAt" >= ${utcTimestamp(from)} AND "createdAt" < ${utcTimestamp(to)}
    `,
    client.$queryRaw<Array<{ messaged: number; replied: number; looking: number; stopped: number }>>`
      SELECT
        COUNT(*) FILTER (WHERE "sentAt" >= ${utcTimestamp(from)} AND "sentAt" < ${utcTimestamp(to)})::int AS messaged,
        COUNT(*) FILTER (WHERE "repliedAt" >= ${utcTimestamp(from)} AND "repliedAt" < ${utcTimestamp(to)} AND "status" <> 'OPTED_OUT')::int AS replied,
        COUNT(*) FILTER (WHERE "status" = 'INTERESTED' AND "outcomeAt" >= ${utcTimestamp(from)} AND "outcomeAt" < ${utcTimestamp(to)})::int AS looking,
        COUNT(*) FILTER (WHERE "status" = 'OPTED_OUT' AND "outcomeAt" >= ${utcTimestamp(from)} AND "outcomeAt" < ${utcTimestamp(to)})::int AS stopped
      FROM "ReactivationTarget"
      WHERE "domainId" = ${domainId}::uuid
    `,
    client.$queryRaw<Array<{ reason: string; count: number }>>`
      SELECT COALESCE(NULLIF(TRIM(l."lostReason"), ''), 'No reason given') AS reason, COUNT(DISTINCT l."id")::int AS count
      FROM "LeadConversionEvent" e JOIN "Lead" l ON l."id" = e."leadId"
      WHERE e."domainId" = ${domainId}::uuid AND e."eventType" = 'LEAD_LOST'
        AND e."occurredAt" >= ${utcTimestamp(from)} AND e."occurredAt" < ${utcTimestamp(to)}
      GROUP BY 1 ORDER BY 2 DESC, 1 ASC LIMIT 5
    `,
    client.lead.findMany({ where: { domainId, createdAt: inRange }, select: { createdAt: true, room: { select: { createdAt: true } } } }),
    loadAvailabilityRules(client, domainId),
  ])

  const firstReply: number[] = []
  const teamReply: number[] = []
  const byAgent = new Map<string, number[]>()
  let unanswered = 0
  for (const t of times) {
    if (!t.firstVisitorAt) continue
    if (!t.firstReplyAt) unanswered++
    else firstReply.push((t.firstReplyAt.getTime() - t.firstVisitorAt.getTime()) / 1000)
    if (t.firstAgentAt) {
      const s = (t.firstAgentAt.getTime() - t.firstVisitorAt.getTime()) / 1000
      teamReply.push(s)
      if (t.agentId) byAgent.set(t.agentId, [...(byAgent.get(t.agentId) ?? []), s])
    }
  }

  // A lead "after hours" started its conversation while the office was closed.
  const noClosedDates = new Set<string>()
  const afterHours = rules.length ? newLeads.filter((l) => !isOpenAt(rules, noClosedDates, timezone, l.room.createdAt)).length : 0

  const count = (o: string) => ai.find((a) => a.outcome === o)?._count._all ?? 0
  const aiRoom = aiRooms[0]
  const teamIds = new Set([...team.map((t) => t.userId), ...byAgent.keys()])
  const missing = [...teamIds].filter((id) => !team.some((t) => t.userId === id))
  const extraUsers = missing.length ? await client.user.findMany({ where: { id: { in: missing } }, select: { id: true, fullname: true } }) : []
  const teamOut: TeamRow[] = [
    ...team.map((t) => ({ userId: t.userId, name: t.name, leads: n(t.leads), visits: n(t.visits), won: n(t.won), lost: n(t.lost) })),
    ...extraUsers.map((u) => ({ userId: u.id, name: u.fullname, leads: 0, visits: 0, won: 0, lost: 0 })),
  ]
    .map((t) => {
      const r = byAgent.get(t.userId) ?? []
      return { ...t, replied: r.length, medianReplySeconds: seconds(median(r)) }
    })
    .sort((a, b) => b.won - a.won || b.visits - a.visits || b.leads - a.leads || a.name.localeCompare(b.name))

  return {
    range: { preset: range.preset, from: from.toISOString(), to: to.toISOString(), timezone, label: range.label },
    previousRange: { from: prev.from.toISOString(), to: prev.to.toISOString() },
    funnel: funnelOf(current),
    previous: funnelOf(previous),
    speed: {
      medianFirstReplySeconds: seconds(median(firstReply)),
      medianTeamReplySeconds: seconds(median(teamReply)),
      unanswered,
    },
    afterHours: { leads: afterHours, ofTotal: newLeads.length },
    ai:
      aiRoom && n(aiRoom.rooms) > 0
        ? {
            conversations: n(aiRoom.rooms),
            handledAlone: n(aiRoom.rooms) - n(aiRoom.withAgent),
            handedToTeam: n(aiRoom.handedOff),
            replies: count('replied'),
          }
        : null,
    channels,
    paymentPlans: { created: n(plans[0]?.created), opened: n(plans[0]?.opened), visitsBooked: n(plans[0]?.booked) },
    oldLeads: {
      messaged: n(oldLeads[0]?.messaged),
      replied: n(oldLeads[0]?.replied),
      stillLooking: n(oldLeads[0]?.looking),
      optedOut: n(oldLeads[0]?.stopped),
    },
    team: teamOut,
    lostReasons: lost.map((l) => ({ reason: l.reason, count: n(l.count) })),
  }
}

export async function getSalesReport(input: { domainId: string; preset: AnalyticsPreset; from?: string; to?: string; now?: Date }) {
  const domain = await client.domain.findUnique({ where: { id: input.domainId }, select: { timezone: true } })
  if (!domain) throw new HttpError(404, 'DOMAIN_NOT_FOUND')
  let range: AnalyticsRange
  try {
    range = resolveAnalyticsRange({ preset: input.preset, timezone: domain.timezone, from: input.from, to: input.to, now: input.now })
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : 'INVALID_DATE_RANGE')
  }
  return buildSalesReport(input.domainId, range)
}

