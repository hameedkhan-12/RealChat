import 'server-only'

import { client } from '@/lib/prisma'

/** Everything the inbox's right-hand panel shows about the buyer in one conversation. */
export type ConversationLeadPanel = {
  customer: { id: string; name: string | null; email: string | null; phone: string | null }
  lead: {
    id: string
    status: string
    ownerName: string | null
    createdAt: string
  } | null
  nextFollowUp: { id: string; title: string; dueAt: string } | null
  openFollowUps: number
  units: { id: string; code: string; projectId: string; projectName: string; state: 'HELD' | 'BOUGHT'; heldUntil: string | null }[]
  plans: { id: string; title: string; status: string; viewCount: number; lastViewedAt: string | null; visitBookedAt: string | null; createdAt: string }[]
  otherConversations: { id: string; channel: 'WIDGET' | 'WHATSAPP'; status: string; lastActivityAt: string }[]
}

/**
 * Loads the panel for a room the caller may already open (checked by the page).
 * Every query is keyed by the room's own domain, lead or customer id.
 */
export async function loadConversationLeadPanel(roomId: string, domainId: string, now = new Date()): Promise<ConversationLeadPanel | null> {
  const room = await client.chatRoom.findFirst({
    where: { id: roomId, domainId },
    select: {
      customer: { select: { id: true, name: true, email: true, phone: true } },
      lead: { select: { id: true, status: true, createdAt: true, assignedTo: { select: { fullname: true } } } },
    },
  })
  if (!room) return null
  const leadId = room.lead?.id

  const [followUps, openFollowUps, held, bought, plans, others] = await Promise.all([
    leadId
      ? client.leadFollowUp.findFirst({ where: { leadId, domainId, status: 'PENDING' }, orderBy: { dueAt: 'asc' }, select: { id: true, title: true, dueAt: true } })
      : null,
    leadId ? client.leadFollowUp.count({ where: { leadId, domainId, status: 'PENDING' } }) : 0,
    leadId
      ? client.propertyUnit.findMany({
          where: { domainId, heldForLeadId: leadId, status: 'ON_HOLD', heldUntil: { gt: now } },
          orderBy: { heldUntil: 'asc' },
          take: 5,
          select: { id: true, code: true, heldUntil: true, project: { select: { id: true, name: true } } },
        })
      : [],
    leadId
      ? client.propertyUnit.findMany({
          where: { domainId, soldToLeadId: leadId, status: 'SOLD' },
          take: 5,
          select: { id: true, code: true, project: { select: { id: true, name: true } } },
        })
      : [],
    leadId
      ? client.paymentPlan.findMany({
          where: { domainId, leadId },
          orderBy: { createdAt: 'desc' },
          take: 3,
          select: { id: true, title: true, status: true, viewCount: true, lastViewedAt: true, visitBookedAt: true, createdAt: true },
        })
      : [],
    client.chatRoom.findMany({
      where: { domainId, customerId: room.customer.id, id: { not: roomId } },
      orderBy: { lastActivityAt: 'desc' },
      take: 5,
      select: { id: true, channel: true, status: true, lastActivityAt: true },
    }),
  ])

  return {
    customer: room.customer,
    lead: room.lead
      ? { id: room.lead.id, status: room.lead.status, ownerName: room.lead.assignedTo?.fullname ?? null, createdAt: room.lead.createdAt.toISOString() }
      : null,
    nextFollowUp: followUps ? { id: followUps.id, title: followUps.title, dueAt: followUps.dueAt.toISOString() } : null,
    openFollowUps,
    units: [
      ...bought.map((u) => ({ id: u.id, code: u.code, projectId: u.project.id, projectName: u.project.name, state: 'BOUGHT' as const, heldUntil: null })),
      ...held.map((u) => ({ id: u.id, code: u.code, projectId: u.project.id, projectName: u.project.name, state: 'HELD' as const, heldUntil: u.heldUntil?.toISOString() ?? null })),
    ],
    plans: plans.map((p) => ({
      id: p.id,
      title: p.title,
      status: p.status,
      viewCount: p.viewCount,
      lastViewedAt: p.lastViewedAt?.toISOString() ?? null,
      visitBookedAt: p.visitBookedAt?.toISOString() ?? null,
      createdAt: p.createdAt.toISOString(),
    })),
    otherConversations: others.map((r) => ({ id: r.id, channel: r.channel, status: r.status, lastActivityAt: r.lastActivityAt.toISOString() })),
  }
}
