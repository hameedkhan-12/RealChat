'use server'

import { client } from '@/lib/prisma'
import { getSignedInClerk } from '@/lib/auth'
import { logger } from '@/lib/logger'
import { buildTrends, localDayKeys, type DashboardTrends } from '@/lib/dashboard-trends'
import { loadDashboardTrends, loadTodayAgenda, type TodayAgenda } from '@/server/dashboard-trends'
import type { ActionResult } from './index'

/* ============ DASHBOARD OVERVIEW ============ */

export type DashboardOverview = {
  /** LeadStatus -> number of leads, across every domain the user belongs to. */
  leadsByStatus: Record<string, number>
  recentConversations: {
    id: string
    name: string
    status: string
    lastActivityAt: string
    domainName: string
  }[]
  upcomingBookings: {
    id: string
    name: string
    email: string | null
    startsAt: string
    domainName: string
    timezone: string
  }[]
  /** Pending follow-ups assigned to the current user whose due time has passed. */
  overdueFollowUps: number
  /** Daily counts for the last 30 days, in the timezone most of the user's websites use. */
  trends: DashboardTrends
  today: TodayAgenda
}

const EMPTY_OVERVIEW: DashboardOverview = {
  leadsByStatus: {},
  recentConversations: [],
  upcomingBookings: [],
  overdueFollowUps: 0,
  trends: buildTrends([], localDayKeys(new Date(), 'UTC'), 'UTC'),
  today: { visits: [], visitsCount: 0, holdsEnding: [], holdsCount: 0, newLeads: [], newLeadsCount: 0 },
}

/** The timezone most of these websites use; ties go to the first listed. */
function mainTimezone(zones: string[]): string {
  const counts = new Map<string, number>()
  for (const z of zones) counts.set(z, (counts.get(z) ?? 0) + 1)
  let best = zones[0] ?? 'UTC'
  for (const [zone, count] of counts) if (count > (counts.get(best) ?? 0)) best = zone
  return best
}

/**
 * Everything the dashboard needs beyond the headline counters, scoped to the domains the
 * signed-in user is a member of (same scoping rule as getUserConversationStats).
 */
export const getDashboardOverview = async (): Promise<ActionResult<DashboardOverview>> => {
  const user = await getSignedInClerk()
  if (!user) return { ok: false, error: 'UNAUTHORIZED', status: 401 }
  try {

    const dbUser = await client.user.findUnique({ where: { clerkId: user.id }, select: { id: true } })
    if (!dbUser) return { ok: false, error: 'User not found', status: 404 }

    const memberships = await client.domainMember.findMany({
      where: { userId: dbUser.id },
      select: { domainId: true, domain: { select: { timezone: true } } },
      orderBy: { createdAt: 'asc' },
    })
    const domainIds = memberships.map((m) => m.domainId)
    if (domainIds.length === 0) return { ok: true, data: EMPTY_OVERVIEW }

    const now = new Date()
    const timezone = mainTimezone(memberships.map((m) => m.domain.timezone))
    const [leadGroups, rooms, bookings, overdueFollowUps, trends, today] = await Promise.all([
      client.lead.groupBy({
        by: ['status'],
        where: { domainId: { in: domainIds } },
        _count: { _all: true },
      }),
      client.chatRoom.findMany({
        where: { domainId: { in: domainIds } },
        orderBy: { lastActivityAt: 'desc' },
        take: 6,
        select: {
          id: true,
          status: true,
          lastActivityAt: true,
          customer: { select: { name: true, email: true } },
          domain: { select: { name: true } },
        },
      }),
      client.booking.findMany({
        where: { domainId: { in: domainIds }, status: 'CONFIRMED', startsAt: { gte: now } },
        orderBy: { startsAt: 'asc' },
        take: 5,
        select: {
          id: true,
          name: true,
          email: true,
          startsAt: true,
          domain: { select: { name: true, timezone: true } },
        },
      }),
      client.leadFollowUp.count({
        where: {
          domainId: { in: domainIds },
          assignedToUserId: dbUser.id,
          status: 'PENDING',
          dueAt: { lt: now },
        },
      }),
      loadDashboardTrends(domainIds, timezone, now),
      loadTodayAgenda(domainIds, timezone, now),
    ])

    const leadsByStatus: Record<string, number> = {}
    for (const group of leadGroups) leadsByStatus[group.status] = group._count._all

    return {
      ok: true,
      data: {
        leadsByStatus,
        recentConversations: rooms.map((room) => ({
          id: room.id,
          name: room.customer.name ?? room.customer.email ?? 'Anonymous visitor',
          status: room.status,
          lastActivityAt: room.lastActivityAt.toISOString(),
          domainName: room.domain.name,
        })),
        upcomingBookings: bookings.map((b) => ({
          id: b.id,
          name: b.name ?? b.email ?? 'Visitor',
          email: b.email,
          startsAt: b.startsAt.toISOString(),
          domainName: b.domain.name,
          timezone: b.domain.timezone,
        })),
        overdueFollowUps,
        trends,
        today,
      },
    }
  } catch (error) {
    logger.error('getDashboardOverview failed', { error: String(error) })
    return { ok: false, error: 'Failed to load dashboard overview', status: 500 }
  }
}
