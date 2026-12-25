'use server'

import { client } from '@/lib/prisma'
import {
  requireDomainAccess,
  requireResourceAccess,
} from '@/lib/auth'
import { action } from '@/lib/action'
import { HttpError } from '@/lib/errors'
import {
  LeadAssignInputSchema,
  LeadFollowUpInputSchema,
  LeadNoteInputSchema,
  LeadTransitionInputSchema,
  type LeadFollowUpInput,
  type LeadStatus,
} from '@/lib/validation'
import {
  LEAD_STAGES,
  LEAD_STAGE_LABELS,
  changeLeadStatus,
  completeLeadFollowUp,
  cancelLeadFollowUp,
  createLeadFollowUp,
  ensureLeadForRoomStandalone,
} from '@/server/leads'
import { enqueueBusinessNotifications } from '@/server/communications/communication.service'
import { listLeads } from '@/server/leads/list'
import { parseLeadFilters, type LeadListPage } from '@/lib/leads-list'

export type ActionResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number; issues?: { path: string; message: string }[] }

const LEAD_CARD_SELECT = {
  id: true,
  status: true,
  assignedToUserId: true,
  createdAt: true,
  updatedAt: true,
  convertedAt: true,
  customer: { select: { id: true, name: true, email: true, phone: true } },
  project: { select: { id: true, name: true } },
  assignedTo: { select: { id: true, fullname: true, email: true } },
  room: {
    select: {
      id: true,
      status: true,
      lastActivityAt: true,
      qualification: { select: { status: true, budget: true } },
    },
  },
  followUps: {
    where: { status: 'PENDING' as const },
    orderBy: { dueAt: 'asc' as const },
    take: 1,
    select: { id: true, title: true, dueAt: true, status: true },
  },
} as const

function mapLeadCard(lead: any) {
  return {
    id: lead.id,
    status: lead.status,
    statusLabel: LEAD_STAGE_LABELS[lead.status as LeadStatus] ?? lead.status,
    assignedToUserId: lead.assignedToUserId,
    assignedTo: lead.assignedTo,
    customer: lead.customer,
    project: lead.project,
    qualificationStatus: lead.room?.qualification?.status ?? null,
    budget: lead.room?.qualification?.budget ?? null,
    conversationId: lead.room?.id ?? null,
    conversationStatus: lead.room?.status ?? null,
    lastActivityAt: lead.room?.lastActivityAt ?? lead.updatedAt,
    nextFollowUp: lead.followUps?.[0] ?? null,
    createdAt: lead.createdAt,
  }
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

/* ============================== LEADS ============================== */

export type LeadListFilter = {
  status?: LeadStatus | 'ALL'
  assignedToUserId?: string | null
  projectId?: string
  search?: string
}

export const onListLeads = async (
  domainId: string,
  filter: LeadListFilter = {},
  cursor?: string,
  limit = 20
): Promise<ActionResult<{ items: any[]; nextCursor: string | null }>> => {
  return action(async () => {
    await requireDomainAccess(domainId, 'AGENT')
    const parsedLimit = Math.min(Math.max(limit, 1), 50)

    const where: any = { domainId }
    if (filter.status && filter.status !== 'ALL') where.status = filter.status
    if (filter.assignedToUserId !== undefined) {
      where.assignedToUserId = filter.assignedToUserId
    }
    if (filter.projectId) where.projectId = filter.projectId
    if (filter.search) {
      where.customer = {
        OR: [
          { name: { contains: filter.search, mode: 'insensitive' } },
          { email: { contains: filter.search, mode: 'insensitive' } },
          { phone: { contains: filter.search, mode: 'insensitive' } },
        ],
      }
    }
    if (cursor) {
      const [createdAt, id] = cursor.split('|')
      where.OR = [
        ...(where.OR ?? []),
        { createdAt: { lt: new Date(createdAt) } },
        { createdAt: new Date(createdAt), id: { lt: id } },
      ]
    }

    const leads = await client.lead.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: parsedLimit + 1,
      select: LEAD_CARD_SELECT,
    })

    const hasMore = leads.length > parsedLimit
    const items = hasMore ? leads.slice(0, parsedLimit) : leads
    const nextCursor = hasMore
      ? `${items[parsedLimit - 1].createdAt.toISOString()}|${items[parsedLimit - 1].id}`
      : null

    return { items: items.map(mapLeadCard), nextCursor }
  })
}

export const onGetLeadPipeline = async (
  domainId: string,
  options: { perStage?: number; assignedToUserId?: string | null; projectId?: string } = {}
): Promise<ActionResult<any>> => {
  return action(async () => {
    const access = await requireDomainAccess(domainId, 'AGENT')
    const perStage = Math.min(Math.max(options.perStage ?? 20, 1), 50)

    const base: any = { domainId }
    if (options.assignedToUserId !== undefined) {
      base.assignedToUserId = options.assignedToUserId
    }
    if (options.projectId) base.projectId = options.projectId

    const counts = await client.lead.groupBy({
      by: ['status'],
      where: base,
      _count: { _all: true },
    })
    const countByStatus = new Map(counts.map((c) => [c.status, c._count._all]))

    const stages = await Promise.all(
      LEAD_STAGES.map(async (status) => {
        const leads = await client.lead.findMany({
          where: { ...base, status },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: perStage,
          select: LEAD_CARD_SELECT,
        })
        return {
          status,
          label: LEAD_STAGE_LABELS[status],
          count: countByStatus.get(status) ?? 0,
          leads: leads.map(mapLeadCard),
          limited: (countByStatus.get(status) ?? 0) > leads.length,
        }
      })
    )

    return { stages, total: stages.reduce((sum, s) => sum + s.count, 0), role: access.membership.role }
  })
}

/**
 * Customer-level detail used by the existing /leads/[customerId] route. The
 * optional Lead row augments existing customer/conversation data; it never
 * replaces it.
 */
export const onGetLeadDetail = async (customerId: string): Promise<ActionResult<any>> => {
  return action(async () => {
    const access = await requireResourceAccess('customer', customerId, 'AGENT')

    const customer = await client.customer.findUnique({
      where: { id: customerId, domainId: access.domainId },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        consentAt: true,
        createdAt: true,
        mergedIntoCustomerId: true,
        chatRooms: {
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            status: true,
            createdAt: true,
            lastActivityAt: true,
            flowCompletedAt: true,
            project: { select: { id: true, name: true, type: true, status: true } },
            qualification: {
              select: {
                id: true,
                propertyType: true,
                budget: true,
                purpose: true,
                timeline: true,
                contactPreference: true,
                status: true,
                notes: true,
                updatedAt: true,
              },
            },
            lead: { select: { id: true, status: true, assignedToUserId: true, mergedIntoLeadId: true } },
          },
        },
      },
    })
    if (!customer) throw new HttpError(404, 'CUSTOMER_NOT_FOUND')

    // The open lead first; a lead merged in as a duplicate is only history.
    const selectedRoom =
      customer.chatRooms.find((r) => r.lead && !r.lead.mergedIntoLeadId) ??
      customer.chatRooms.find((r) => r.lead) ??
      customer.chatRooms.find((r) => r.project || r.qualification) ??
      customer.chatRooms[0] ??
      null

    const leadId = selectedRoom?.lead?.id ?? null
    const lead = leadId
      ? await client.lead.findFirst({
          where: { id: leadId, domainId: access.domainId },
          select: {
            id: true,
            status: true,
            assignedToUserId: true,
            convertedAt: true,
            lostReason: true,
            createdAt: true,
            updatedAt: true,
            project: { select: { id: true, name: true } },
            assignedTo: { select: { id: true, fullname: true, email: true } },
            room: { select: { id: true, status: true } },
            followUps: {
              orderBy: [{ status: 'asc' }, { dueAt: 'asc' }],
              take: 100,
              select: {
                id: true,
                title: true,
                description: true,
                dueAt: true,
                status: true,
                completedAt: true,
                assignedToUserId: true,
                assignedTo: { select: { id: true, fullname: true } },
              },
            },
            activities: {
              orderBy: { createdAt: 'desc' },
              take: 100,
              select: {
                id: true,
                type: true,
                note: true,
                metadata: true,
                createdAt: true,
                actor: { select: { id: true, fullname: true } },
              },
            },
            stageHistory: {
              orderBy: { createdAt: 'desc' },
              take: 50,
              select: {
                id: true,
                fromStatus: true,
                toStatus: true,
                note: true,
                createdAt: true,
                changedBy: { select: { id: true, fullname: true } },
              },
            },
          },
        })
      : null

    const members =
      access.membership.role === 'OWNER'
        ? (
            await client.domainMember.findMany({
              where: { domainId: access.domainId },
              orderBy: { createdAt: 'asc' },
              select: {
                userId: true,
                role: true,
                user: { select: { id: true, fullname: true, email: true } },
              },
            })
          ).map((m) => ({
            userId: m.userId,
            role: m.role,
            fullname: m.user.fullname,
            email: m.user.email,
          }))
        : []

    return {
      customer,
      rooms: customer.chatRooms,
      selectedRoomId: selectedRoom?.id ?? null,
      lead,
      role: access.membership.role,
      currentUserId: access.user.id,
      members,
    }
  })
}

/** Manual capture for an existing conversation that already has contact info. */
export const onCreateLeadFromRoom = async (roomId: string): Promise<ActionResult<any>> => {
  return action(async () => {
    await requireResourceAccess('chatRoom', roomId, 'AGENT')
    const lead = await ensureLeadForRoomStandalone(roomId)
    if (!lead) throw new HttpError(422, 'LEAD_CONTACT_REQUIRED')
    return lead
  })
}

export const onChangeLeadStatus = async (
  leadId: string,
  input: {
    status: LeadStatus
    note?: string | null
    lostReason?: string | null
  }
): Promise<ActionResult<any>> => {
  return action(async () => {
    const access = await requireResourceAccess('lead', leadId, 'AGENT')
    const parsed = LeadTransitionInputSchema.parse(input)
    const result = await changeLeadStatus({
      leadId,
      domainId: access.domainId,
      actorUserId: access.user.id,
      role: access.membership.role,
      status: parsed.status,
      note: parsed.note,
      lostReason: parsed.lostReason,
    })
    return { lead: result.lead, changed: result.changed }
  })
}

export const onAssignLead = async (
  leadId: string,
  input: { assignedToUserId: string | null }
): Promise<ActionResult<any>> => {
  return action(async () => {
    const access = await requireResourceAccess('lead', leadId, 'AGENT')
    const parsed = LeadAssignInputSchema.parse(input)

    if (parsed.assignedToUserId) {
      const target = await client.domainMember.findUnique({
        where: {
          domainId_userId: {
            domainId: access.domainId,
            userId: parsed.assignedToUserId,
          },
        },
        select: { userId: true },
      })
      if (!target) throw new HttpError(422, 'AGENT_NOT_IN_DOMAIN')
      if (
        access.membership.role !== 'OWNER' &&
        parsed.assignedToUserId !== access.user.id
      ) {
        throw new HttpError(403, 'FORBIDDEN')
      }
    }

    return client.$transaction(async (tx) => {
      const lead = await tx.lead.findFirst({
        where: { id: leadId, domainId: access.domainId },
        select: { id: true, assignedToUserId: true, assignedTo: { select: { email: true } } },
      })
      if (!lead) throw new HttpError(404, 'LEAD_NOT_FOUND')

      // An AGENT may only release their own assignment.
      if (
        access.membership.role !== 'OWNER' &&
        lead.assignedToUserId &&
        lead.assignedToUserId !== access.user.id
      ) {
        throw new HttpError(403, 'FORBIDDEN')
      }

      if (lead.assignedToUserId === parsed.assignedToUserId) {
        return { lead, changed: false }
      }

      const updated = await tx.lead.update({
        where: { id: lead.id },
        data: { assignedToUserId: parsed.assignedToUserId },
      })
      const assignment = await tx.leadActivity.create({
        data: {
          leadId: lead.id,
          domainId: access.domainId,
          actorUserId: access.user.id,
          type: 'ASSIGNED',
          metadata: {
            fromUserId: lead.assignedToUserId,
            toUserId: parsed.assignedToUserId,
          },
        },
        select: { id: true },
      })
      if (parsed.assignedToUserId) {
        await enqueueBusinessNotifications(tx, {
          domainId: access.domainId,
          eventType: 'LEAD_ASSIGNED',
          leadId: lead.id,
          occurrenceKey: assignment.id,
          emailRecipient: lead.assignedTo?.email,
          metadata: { assignedByUserId: access.user.id },
        })
      }
      return { lead: updated, changed: true }
    })
  })
}

export const onAddLeadNote = async (leadId: string, note: string): Promise<ActionResult<any>> => {
  return action(async () => {
    const access = await requireResourceAccess('lead', leadId, 'AGENT')
    const parsed = LeadNoteInputSchema.parse({ note })
    return client.leadActivity.create({
      data: {
        leadId,
        domainId: access.domainId,
        actorUserId: access.user.id,
        type: 'NOTE_ADDED',
        note: parsed.note,
      },
      select: {
        id: true,
        type: true,
        note: true,
        createdAt: true,
        actor: { select: { id: true, fullname: true } },
      },
    })
  })
}

export const onGetLeadActivity = async (
  leadId: string,
  cursor?: string,
  limit = 50
): Promise<ActionResult<{ items: any[]; nextCursor: string | null }>> => {
  return action(async () => {
    const access = await requireResourceAccess('lead', leadId, 'AGENT')
    const parsedLimit = Math.min(Math.max(limit, 1), 100)
    const where: any = { leadId, domainId: access.domainId }
    if (cursor) {
      const [createdAt, id] = cursor.split('|')
      where.OR = [
        { createdAt: { lt: new Date(createdAt) } },
        { createdAt: new Date(createdAt), id: { lt: id } },
      ]
    }
    const activities = await client.leadActivity.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: parsedLimit + 1,
      select: {
        id: true,
        type: true,
        note: true,
        metadata: true,
        createdAt: true,
        actor: { select: { id: true, fullname: true } },
      },
    })
    const hasMore = activities.length > parsedLimit
    const items = hasMore ? activities.slice(0, parsedLimit) : activities
    return {
      items,
      nextCursor: hasMore
        ? `${items[parsedLimit - 1].createdAt.toISOString()}|${items[parsedLimit - 1].id}`
        : null,
    }
  })
}

/* ============================ FOLLOW-UPS ============================ */

async function resolveFollowUpAssignee(
  domainId: string,
  role: 'OWNER' | 'AGENT',
  actorUserId: string,
  requested?: string | null
): Promise<string> {
  const target = requested ?? actorUserId
  if (target !== actorUserId) {
    if (role !== 'OWNER') throw new HttpError(403, 'FORBIDDEN')
    const member = await client.domainMember.findUnique({
      where: { domainId_userId: { domainId, userId: target } },
      select: { userId: true },
    })
    if (!member) throw new HttpError(422, 'AGENT_NOT_IN_DOMAIN')
  }
  return target
}

export const onCreateLeadFollowUp = async (
  leadId: string,
  input: LeadFollowUpInput
): Promise<ActionResult<any>> => {
  return action(async () => {
    const access = await requireResourceAccess('lead', leadId, 'AGENT')
    const parsed = LeadFollowUpInputSchema.parse(input)

    const now = Date.now()
    if (parsed.dueAt.getTime() > now + 2 * 365 * 24 * 60 * 60 * 1000) {
      throw new HttpError(400, 'INVALID_DUE_DATE')
    }

    const assignedToUserId = await resolveFollowUpAssignee(
      access.domainId,
      access.membership.role,
      access.user.id,
      parsed.assignedToUserId
    )

    return createLeadFollowUp({
      leadId,
      domainId: access.domainId,
      assignedToUserId,
      title: parsed.title,
      description: parsed.description,
      dueAt: parsed.dueAt,
      actorUserId: access.user.id,
    })
  })
}

export const onListLeadFollowUps = async (
  domainId: string,
  filter: {
    scope?: 'today' | 'upcoming' | 'overdue' | 'completed' | 'all'
    assignedToUserId?: string
    leadId?: string
  } = {},
  cursor?: string,
  limit = 20
): Promise<ActionResult<any>> => {
  return action(async () => {
    const access = await requireDomainAccess(domainId, 'AGENT')
    const parsedLimit = Math.min(Math.max(limit, 1), 50)
    const scope = filter.scope ?? 'upcoming'
    const now = new Date()

    const where: any = { domainId }
    if (filter.leadId) where.leadId = filter.leadId
    // Agents only see their own tasks; OWNER may inspect any agent.
    if (access.membership.role === 'OWNER') {
      if (filter.assignedToUserId) where.assignedToUserId = filter.assignedToUserId
    } else {
      where.assignedToUserId = access.user.id
    }

    if (scope === 'completed') {
      where.status = 'COMPLETED'
    } else if (scope === 'all') {
      // no status restriction
    } else {
      where.status = 'PENDING'
      if (scope === 'today') {
        const start = startOfDay(now)
        const end = new Date(start)
        end.setDate(end.getDate() + 1)
        where.dueAt = { gte: start, lt: end }
      } else if (scope === 'upcoming') {
        where.dueAt = { gte: now }
      } else if (scope === 'overdue') {
        where.dueAt = { lt: now }
      }
    }

    const dateField = scope === 'completed' ? 'completedAt' : 'dueAt'
    const direction = scope === 'completed' ? 'desc' : 'asc'
    if (cursor) {
      const [value, id] = cursor.split('|')
      const boundary = new Date(value)
      where.OR = [
        { [dateField]: { [direction === 'asc' ? 'gt' : 'lt']: boundary } },
        { [dateField]: boundary, id: { [direction === 'asc' ? 'gt' : 'lt']: id } },
      ]
    }

    const followUps = await client.leadFollowUp.findMany({
      where,
      orderBy: [{ [dateField]: direction }, { id: direction }],
      take: parsedLimit + 1,
      select: {
        id: true,
        title: true,
        description: true,
        dueAt: true,
        status: true,
        completedAt: true,
        reminderSentAt: true,
        assignedToUserId: true,
        assignedTo: { select: { id: true, fullname: true, email: true } },
        lead: {
          select: {
            id: true,
            status: true,
            customer: { select: { id: true, name: true, email: true, phone: true } },
            project: { select: { id: true, name: true } },
          },
        },
      },
    })

    const hasMore = followUps.length > parsedLimit
    const items = hasMore ? followUps.slice(0, parsedLimit) : followUps
    const boundaryItem: any = items[items.length - 1]
    const nextCursor = hasMore
      ? `${(boundaryItem[dateField] ?? boundaryItem.dueAt).toISOString?.() ?? boundaryItem.dueAt.toISOString()}|${boundaryItem.id}`
      : null

    const [today, overdue, completed] = await Promise.all([
      client.leadFollowUp.count({
        where: {
          ...scopeAssignee(access.membership.role, access.user.id, filter.assignedToUserId),
          domainId,
          status: 'PENDING',
          dueAt: { gte: startOfDay(now), lt: new Date(startOfDay(now).getTime() + 24 * 60 * 60 * 1000) },
        },
      }),
      client.leadFollowUp.count({
        where: {
          ...scopeAssignee(access.membership.role, access.user.id, filter.assignedToUserId),
          domainId,
          status: 'PENDING',
          dueAt: { lt: now },
        },
      }),
      client.leadFollowUp.count({
        where: {
          ...scopeAssignee(access.membership.role, access.user.id, filter.assignedToUserId),
          domainId,
          status: 'COMPLETED',
        },
      }),
    ])

    return {
      items,
      nextCursor,
      counts: { today, overdue, completed },
    }
  })
}

function scopeAssignee(
  role: 'OWNER' | 'AGENT',
  userId: string,
  requested?: string
): { assignedToUserId?: string } {
  if (role === 'OWNER') return requested ? { assignedToUserId: requested } : {}
  return { assignedToUserId: userId }
}

/** Lead-scoped follow-up list for the detail page (view access only). */
export const onGetLeadFollowUps = async (leadId: string): Promise<ActionResult<any[]>> => {
  return action(async () => {
    const access = await requireResourceAccess('lead', leadId, 'AGENT')
    return client.leadFollowUp.findMany({
      where: { leadId, domainId: access.domainId },
      orderBy: [{ status: 'asc' }, { dueAt: 'asc' }],
      take: 200,
      select: {
        id: true,
        title: true,
        description: true,
        dueAt: true,
        status: true,
        completedAt: true,
        reminderSentAt: true,
        assignedToUserId: true,
        assignedTo: { select: { id: true, fullname: true } },
      },
    })
  })
}

export const onCompleteLeadFollowUp = async (followUpId: string): Promise<ActionResult<any>> => {
  return action(async () => {
    const access = await requireResourceAccess('leadFollowUp', followUpId, 'AGENT')
    const result = await completeLeadFollowUp({
      followUpId,
      domainId: access.domainId,
      actorUserId: access.user.id,
      role: access.membership.role,
    })
    return { followUp: result.followUp, changed: result.changed }
  })
}

export const onCancelLeadFollowUp = async (followUpId: string): Promise<ActionResult<any>> => {
  return action(async () => {
    const access = await requireResourceAccess('leadFollowUp', followUpId, 'AGENT')
    const result = await cancelLeadFollowUp({
      followUpId,
      domainId: access.domainId,
      actorUserId: access.user.id,
      role: access.membership.role,
    })
    return { followUp: result.followUp, changed: result.changed }
  })
}

/** More rows of the leads page. Filters arrive as the page's query string and are re-parsed here. */
export const onGetLeadsPage = async (domainId: string, query: string, offset: number): Promise<ActionResult<LeadListPage>> => {
  return action(async () => {
    const access = await requireDomainAccess(domainId)
    const filters = parseLeadFilters(Object.fromEntries(new URLSearchParams(query.slice(0, 500))))
    return listLeads(domainId, access.user.id, filters, Math.min(Math.max(0, Math.trunc(offset) || 0), 10_000))
  })
}
