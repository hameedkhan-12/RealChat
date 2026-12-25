import 'server-only'

import type { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import { LEAD_STAGES } from '@/lib/lead-stages'
import { LEADS_PAGE, PIPELINE_PER_STAGE, type LeadFilters, type LeadListPage, type LeadListRow } from '@/lib/leads-list'
import { buyerCountry, OVERSEAS_PREFIXES } from '@/lib/overseas'

/** The filters as a Prisma where, without the stage. */
export function leadWhere(domainId: string, userId: string, f: LeadFilters, now: Date): Prisma.LeadWhereInput {
  // A lead merged into another as a duplicate lives on only in history.
  const where: Prisma.LeadWhereInput = { domainId, mergedIntoLeadId: null }
  if (f.agent === 'me') where.assignedToUserId = userId
  else if (f.agent === 'none') where.assignedToUserId = null
  else if (f.agent) where.assignedToUserId = f.agent
  if (f.channel) where.room = { channel: f.channel }
  if (f.overdue) where.followUps = { some: { status: 'PENDING', dueAt: { lt: now } } }
  const customer: Prisma.CustomerWhereInput[] = []
  if (f.q) {
    customer.push({
      OR: [
        { name: { contains: f.q, mode: 'insensitive' } },
        { email: { contains: f.q, mode: 'insensitive' } },
        { phone: { contains: f.q.replace(/[\s-]/g, '') } },
      ],
    })
  }
  if (f.abroad) customer.push({ OR: OVERSEAS_PREFIXES.map((p) => ({ phoneKey: { startsWith: p } })) })
  if (customer.length) where.customer = customer.length === 1 ? customer[0] : { AND: customer }
  return where
}

export function leadOrder(sort: LeadFilters['sort']): Prisma.LeadOrderByWithRelationInput[] {
  return sort === 'newest'
    ? [{ createdAt: 'desc' }, { id: 'desc' }]
    : sort === 'oldest'
      ? [{ createdAt: 'asc' }, { id: 'asc' }]
      : [{ room: { lastActivityAt: 'desc' } }, { id: 'desc' }]
}

export const LEAD_ROW_SELECT = {
  id: true,
  status: true,
  createdAt: true,
  customer: { select: { id: true, name: true, email: true, phone: true, phoneKey: true } },
  room: { select: { id: true, channel: true, lastActivityAt: true } },
  project: { select: { name: true } },
  assignedTo: { select: { fullname: true } },
  followUps: { where: { status: 'PENDING' }, orderBy: { dueAt: 'asc' }, take: 1, select: { title: true, dueAt: true } },
} satisfies Prisma.LeadSelect

export function toLeadRow(l: Prisma.LeadGetPayload<{ select: typeof LEAD_ROW_SELECT }>): LeadListRow {
  return {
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
    country: buyerCountry(l.customer.phoneKey)?.name ?? null,
    nextFollowUp: l.followUps[0] ? { title: l.followUps[0].title, dueAt: l.followUps[0].dueAt.toISOString() } : null,
    lastActivityAt: l.room.lastActivityAt.toISOString(),
    createdAt: l.createdAt.toISOString(),
  }
}

async function countByStage(where: Prisma.LeadWhereInput) {
  const groups = await client.lead.groupBy({ by: ['status'], where, _count: { _all: true } })
  const stageCounts: LeadListPage['stageCounts'] = {}
  let total = 0
  for (const g of groups) {
    stageCounts[g.status] = g._count._all
    total += g._count._all
  }
  return { stageCounts, total }
}

/**
 * One page of a website's leads plus a count per stage. Callers must have
 * checked access to `domainId`. Uses the (domainId, status), (domainId,
 * assignedToUserId) and (domainId, createdAt) indexes on Lead.
 */
export async function listLeads(domainId: string, userId: string, f: LeadFilters, offset = 0, now = new Date()): Promise<LeadListPage> {
  const where = leadWhere(domainId, userId, f, now)
  const [leads, counts] = await Promise.all([
    client.lead.findMany({
      where: f.stage ? { ...where, status: f.stage } : where,
      orderBy: leadOrder(f.sort),
      skip: Math.max(0, offset),
      take: LEADS_PAGE + 1,
      select: LEAD_ROW_SELECT,
    }),
    countByStage(where),
  ])
  return { hasMore: leads.length > LEADS_PAGE, ...counts, rows: leads.slice(0, LEADS_PAGE).map(toLeadRow) }
}

/** The pipeline board: the first `perStage` leads of every stage, latest activity first. */
export async function loadPipeline(domainId: string, userId: string, f: LeadFilters, perStage = PIPELINE_PER_STAGE, now = new Date()) {
  const where = leadWhere(domainId, userId, f, now)
  const [counts, ...columns] = await Promise.all([
    countByStage(where),
    ...LEAD_STAGES.map((status) =>
      client.lead.findMany({ where: { ...where, status }, orderBy: leadOrder('activity'), take: perStage, select: LEAD_ROW_SELECT }),
    ),
  ])
  return { ...counts, rows: columns.flat().map(toLeadRow) }
}
