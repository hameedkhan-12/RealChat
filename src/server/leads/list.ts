import 'server-only'

import type { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import { LEADS_PAGE, type LeadFilters, type LeadListPage } from '@/lib/leads-list'

/**
 * One page of a website's leads plus a count per stage. Callers must have
 * checked access to `domainId`. Uses the (domainId, status), (domainId,
 * assignedToUserId) and (domainId, createdAt) indexes on Lead.
 */
export async function listLeads(domainId: string, userId: string, f: LeadFilters, offset = 0, now = new Date()): Promise<LeadListPage> {
  const where: Prisma.LeadWhereInput = { domainId }
  if (f.agent === 'me') where.assignedToUserId = userId
  else if (f.agent === 'none') where.assignedToUserId = null
  else if (f.agent) where.assignedToUserId = f.agent
  if (f.channel) where.room = { channel: f.channel }
  if (f.overdue) where.followUps = { some: { status: 'PENDING', dueAt: { lt: now } } }
  if (f.q) {
    where.customer = {
      OR: [
        { name: { contains: f.q, mode: 'insensitive' } },
        { email: { contains: f.q, mode: 'insensitive' } },
        { phone: { contains: f.q.replace(/[\s-]/g, '') } },
      ],
    }
  }
  const listWhere: Prisma.LeadWhereInput = f.stage ? { ...where, status: f.stage } : where
  const orderBy: Prisma.LeadOrderByWithRelationInput[] =
    f.sort === 'newest'
      ? [{ createdAt: 'desc' }, { id: 'desc' }]
      : f.sort === 'oldest'
        ? [{ createdAt: 'asc' }, { id: 'asc' }]
        : [{ room: { lastActivityAt: 'desc' } }, { id: 'desc' }]

  const [leads, groups] = await Promise.all([
    client.lead.findMany({
      where: listWhere,
      orderBy,
      skip: Math.max(0, offset),
      take: LEADS_PAGE + 1,
      select: {
        id: true,
        status: true,
        createdAt: true,
        customer: { select: { id: true, name: true, email: true, phone: true } },
        room: { select: { id: true, channel: true, lastActivityAt: true } },
        project: { select: { name: true } },
        assignedTo: { select: { fullname: true } },
        followUps: { where: { status: 'PENDING' }, orderBy: { dueAt: 'asc' }, take: 1, select: { title: true, dueAt: true } },
      },
    }),
    client.lead.groupBy({ by: ['status'], where, _count: { _all: true } }),
  ])

  const stageCounts: LeadListPage['stageCounts'] = {}
  let total = 0
  for (const g of groups) {
    stageCounts[g.status] = g._count._all
    total += g._count._all
  }

  return {
    hasMore: leads.length > LEADS_PAGE,
    stageCounts,
    total,
    rows: leads.slice(0, LEADS_PAGE).map((l) => ({
      id: l.id,
      customerId: l.customer.id,
      name: l.customer.name || l.customer.email || l.customer.phone || 'Unnamed lead',
      phone: l.customer.phone,
      email: l.customer.email,
      status: l.status,
      channel: l.room.channel,
      roomId: l.room.id,
      project: l.project?.name ?? null,
      agent: l.assignedTo?.fullname ?? null,
      nextFollowUp: l.followUps[0] ? { title: l.followUps[0].title, dueAt: l.followUps[0].dueAt.toISOString() } : null,
      lastActivityAt: l.room.lastActivityAt.toISOString(),
      createdAt: l.createdAt.toISOString(),
    })),
  }
}
