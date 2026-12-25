import 'server-only'
import type { ConversationChannel, LeadStatus, Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/errors'
import { emailKey, phoneKey } from '@/lib/contact-keys'

/**
 * The same buyer often arrives more than once: website chat today, WhatsApp
 * tomorrow, a different agent's ad next week. Each arrival is its own lead.
 * This module finds those repeats (same buyer record, same phone or same
 * email), sends a repeat buyer to the agent who already has them, and merges
 * two leads into one when the owner confirms.
 */

type Db = Prisma.TransactionClient | typeof client
export type MatchReason = 'same contact' | 'phone' | 'email'

export type DuplicateLead = {
  leadId: string
  customerId: string
  name: string
  phone: string | null
  email: string | null
  channel: ConversationChannel
  status: LeadStatus
  agent: { id: string; fullname: string } | null
  createdAt: Date
  matchedBy: MatchReason[]
}

const LEAD_SELECT = {
  id: true,
  customerId: true,
  status: true,
  createdAt: true,
  assignedTo: { select: { id: true, fullname: true } },
  room: { select: { channel: true } },
  customer: { select: { name: true, phone: true, email: true, phoneKey: true, emailKey: true } },
} satisfies Prisma.LeadSelect
type LeadRow = Prisma.LeadGetPayload<{ select: typeof LEAD_SELECT }>

function toDuplicate(row: LeadRow, reasons: MatchReason[]): DuplicateLead {
  return {
    leadId: row.id,
    customerId: row.customerId,
    name: row.customer.name || row.customer.phone || row.customer.email || 'Unnamed buyer',
    phone: row.customer.phone,
    email: row.customer.email,
    channel: row.room.channel,
    status: row.status,
    agent: row.assignedTo,
    createdAt: row.createdAt,
    matchedBy: reasons,
  }
}

/** Other open (not merged) leads for the same buyer, oldest first. */
export async function findDuplicatesOf(
  db: Db,
  input: { domainId: string; customerId: string; phone: string | null; email: string | null; excludeLeadId?: string }
): Promise<DuplicateLead[]> {
  const pk = phoneKey(input.phone)
  const ek = emailKey(input.email)
  const or: Prisma.LeadWhereInput[] = [{ customerId: input.customerId }]
  if (pk) or.push({ customer: { phoneKey: pk } })
  if (ek) or.push({ customer: { emailKey: ek } })
  const rows = await db.lead.findMany({
    where: {
      domainId: input.domainId,
      mergedIntoLeadId: null,
      customer: { mergedIntoCustomerId: null },
      ...(input.excludeLeadId ? { id: { not: input.excludeLeadId } } : {}),
      OR: or,
    },
    orderBy: { createdAt: 'asc' },
    take: 20,
    select: LEAD_SELECT,
  })
  return rows.map((r) => {
    const reasons: MatchReason[] = []
    if (r.customerId === input.customerId) reasons.push('same contact')
    if (pk && r.customer.phoneKey === pk) reasons.push('phone')
    if (ek && r.customer.emailKey === ek) reasons.push('email')
    return toDuplicate(r, reasons)
  })
}

/** For the lead page: the other leads that look like this one's buyer. */
export async function findLeadDuplicates(domainId: string, leadId: string): Promise<DuplicateLead[]> {
  const lead = await client.lead.findFirst({
    where: { id: leadId, domainId },
    select: { id: true, customerId: true, mergedIntoLeadId: true, customer: { select: { phone: true, email: true } } },
  })
  if (!lead || lead.mergedIntoLeadId) return []
  return findDuplicatesOf(client, {
    domainId,
    customerId: lead.customerId,
    phone: lead.customer.phone,
    email: lead.customer.email,
    excludeLeadId: lead.id,
  })
}

/**
 * Who should own a brand-new lead: if the website sends repeat buyers to
 * their agent and an earlier lead for this buyer has one, that agent.
 */
export async function repeatBuyerOwner(
  db: Db,
  input: { domainId: string; customerId: string; phone: string | null; email: string | null; roomId: string }
): Promise<{ match: DuplicateLead | null; assignTo: string | null }> {
  const matches = await findDuplicatesOf(db, input)
  const match = matches[0] ?? null
  if (!match) return { match: null, assignTo: null }
  const bot = await db.chatBot.findUnique({ where: { domainId: input.domainId }, select: { repeatBuyerSameAgent: true } })
  if (bot && !bot.repeatBuyerSameAgent) return { match, assignTo: null }
  const withAgent = matches.find((m) => m.agent)
  if (!withAgent?.agent) return { match, assignTo: null }
  // Only if they still work on this website.
  const member = await db.domainMember.findFirst({
    where: { domainId: input.domainId, userId: withAgent.agent.id },
    select: { id: true },
  })
  return { match: withAgent, assignTo: member ? withAgent.agent.id : null }
}

export type DuplicateGroup = { key: string; leads: DuplicateLead[] }

/**
 * Every set of open leads that look like one buyer, newest set first.
 * Leads join a set when they share a buyer record, a phone or an email
 * (and so on transitively).
 */
export async function listDuplicateGroups(domainId: string, limit = 100): Promise<DuplicateGroup[]> {
  const candidates = await client.$queryRaw<
    Array<{ id: string; customerId: string; phoneKey: string | null; emailKey: string | null }>
  >`
    SELECT id, "customerId", "phoneKey", "emailKey" FROM (
      SELECT l."id", l."customerId", c."phoneKey", c."emailKey",
        count(*) OVER (PARTITION BY l."customerId") AS cc,
        count(*) OVER (PARTITION BY c."phoneKey") AS pc,
        count(*) OVER (PARTITION BY c."emailKey") AS ec
      FROM "Lead" l
      JOIN "Customer" c ON c."id" = l."customerId"
      WHERE l."domainId" = ${domainId}::uuid AND l."mergedIntoLeadId" IS NULL AND c."mergedIntoCustomerId" IS NULL
    ) x
    WHERE cc > 1 OR ("phoneKey" IS NOT NULL AND pc > 1) OR ("emailKey" IS NOT NULL AND ec > 1)
    LIMIT 2000
  `
  if (candidates.length === 0) return []

  // Union-find over the shared keys.
  const parent = new Map<string, string>()
  const find = (x: string): string => {
    let root = x
    while (parent.get(root) !== root) root = parent.get(root)!
    parent.set(x, root)
    return root
  }
  const union = (a: string, b: string) => parent.set(find(a), find(b))
  const firstByKey = new Map<string, string>()
  for (const c of candidates) {
    parent.set(c.id, c.id)
  }
  for (const c of candidates) {
    for (const key of [`c:${c.customerId}`, c.phoneKey && `p:${c.phoneKey}`, c.emailKey && `e:${c.emailKey}`]) {
      if (!key) continue
      const seen = firstByKey.get(key)
      if (seen) union(c.id, seen)
      else firstByKey.set(key, c.id)
    }
  }
  const sets = new Map<string, string[]>()
  for (const c of candidates) sets.set(find(c.id), [...(sets.get(find(c.id)) ?? []), c.id])

  const rows = await client.lead.findMany({
    where: { id: { in: candidates.map((c) => c.id) } },
    select: LEAD_SELECT,
  })
  const byId = new Map(rows.map((r) => [r.id, r]))
  const groups: DuplicateGroup[] = []
  for (const ids of sets.values()) {
    if (ids.length < 2) continue
    const leads = ids
      .map((id) => byId.get(id)!)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    const first = leads[0]
    groups.push({
      key: first.id,
      leads: leads.map((l, i) => {
        if (i === 0) return toDuplicate(l, [])
        const reasons: MatchReason[] = []
        if (leads.some((o) => o.id !== l.id && o.customerId === l.customerId)) reasons.push('same contact')
        if (l.customer.phoneKey && leads.some((o) => o.id !== l.id && o.customer.phoneKey === l.customer.phoneKey)) reasons.push('phone')
        if (l.customer.emailKey && leads.some((o) => o.id !== l.id && o.customer.emailKey === l.customer.emailKey)) reasons.push('email')
        return toDuplicate(l, reasons)
      }),
    })
  }
  return groups
    .sort((a, b) => b.leads[b.leads.length - 1].createdAt.getTime() - a.leads[a.leads.length - 1].createdAt.getTime())
    .slice(0, limit)
}

/**
 * Merge `mergeLeadId` into `keepLeadId`. The kept lead keeps its stage and
 * agent (or takes the other's agent if it had none). The other lead closes as
 * Lost: Duplicate and points at the kept one. When the two are different
 * buyer records, every chat, answer, booking and WhatsApp identity moves to
 * the kept buyer, and the old record is emptied and marked merged.
 */
export async function mergeLeads(input: { domainId: string; keepLeadId: string; mergeLeadId: string; actorUserId: string }) {
  if (input.keepLeadId === input.mergeLeadId) throw new HttpError(400, 'LEAD_MERGE_SAME')
  return client.$transaction(async (tx) => {
    // Lock both, in a fixed order, so two merges can't cross.
    const ids = [input.keepLeadId, input.mergeLeadId].sort()
    await tx.$queryRaw`SELECT 1 FROM "Lead" WHERE "id" IN (${ids[0]}::uuid, ${ids[1]}::uuid) ORDER BY "id" FOR UPDATE`
    const select = {
      id: true,
      domainId: true,
      status: true,
      customerId: true,
      assignedToUserId: true,
      mergedIntoLeadId: true,
      customer: { select: { id: true, name: true, email: true, phone: true, consentAt: true, optedOutAt: true } },
    } satisfies Prisma.LeadSelect
    const [keep, dup] = await Promise.all([
      tx.lead.findFirst({ where: { id: input.keepLeadId, domainId: input.domainId }, select }),
      tx.lead.findFirst({ where: { id: input.mergeLeadId, domainId: input.domainId }, select }),
    ])
    if (!keep || !dup) throw new HttpError(404, 'LEAD_NOT_FOUND')
    if (keep.mergedIntoLeadId || dup.mergedIntoLeadId) throw new HttpError(409, 'LEAD_ALREADY_MERGED')
    // Never close the lead that bought in favour of one that didn't.
    if (dup.status === 'CONVERTED' && keep.status !== 'CONVERTED') throw new HttpError(409, 'LEAD_MERGE_KEEP_CONVERTED')

    if (keep.customerId !== dup.customerId) {
      const from = dup.customerId
      const to = keep.customerId
      await tx.customer.update({
        where: { id: to },
        data: {
          name: keep.customer.name || dup.customer.name,
          email: keep.customer.email || dup.customer.email,
          phone: keep.customer.phone || dup.customer.phone,
          consentAt: keep.customer.consentAt ?? dup.customer.consentAt,
          // A buyer who said stop anywhere stays stopped.
          optedOutAt: keep.customer.optedOutAt ?? dup.customer.optedOutAt,
        },
      })
      await tx.chatRoom.updateMany({ where: { customerId: from }, data: { customerId: to } })
      await tx.customerResponses.updateMany({ where: { customerId: from }, data: { customerId: to } })
      await tx.booking.updateMany({ where: { customerId: from }, data: { customerId: to } })
      await tx.contactIdentity.updateMany({ where: { customerId: from }, data: { customerId: to } })
      await tx.lead.updateMany({ where: { customerId: from }, data: { customerId: to } })
      await tx.customer.updateMany({ where: { mergedIntoCustomerId: from }, data: { mergedIntoCustomerId: to } })
      // Emptied so nothing (WhatsApp lookups, duplicate checks) finds it again.
      await tx.customer.update({ where: { id: from }, data: { mergedIntoCustomerId: to, phone: null, email: null } })
    }

    const now = new Date()
    await tx.lead.update({
      where: { id: dup.id },
      data: { status: 'LOST', lostReason: 'Duplicate', mergedIntoLeadId: keep.id },
    })
    if (dup.status !== 'LOST') {
      await tx.leadStageHistory.create({
        data: { leadId: dup.id, domainId: input.domainId, fromStatus: dup.status, toStatus: 'LOST', changedById: input.actorUserId, note: 'Merged as a duplicate' },
      })
    }
    if (!keep.assignedToUserId && dup.assignedToUserId) {
      await tx.lead.update({ where: { id: keep.id }, data: { assignedToUserId: dup.assignedToUserId } })
    }
    await tx.leadFollowUp.updateMany({ where: { leadId: dup.id, status: 'PENDING' }, data: { leadId: keep.id } })
    await tx.leadNurture.updateMany({ where: { leadId: dup.id, status: 'ACTIVE' }, data: { status: 'STOPPED' } })
    await tx.propertyUnit.updateMany({ where: { heldForLeadId: dup.id }, data: { heldForLeadId: keep.id } })
    await tx.paymentPlan.updateMany({ where: { leadId: dup.id }, data: { leadId: keep.id } })
    await tx.leadActivity.createMany({
      data: [
        { domainId: input.domainId, leadId: keep.id, actorUserId: input.actorUserId, type: 'LEAD_MERGED', metadata: { mergedLeadId: dup.id }, createdAt: now },
        { domainId: input.domainId, leadId: dup.id, actorUserId: input.actorUserId, type: 'LEAD_MERGED', metadata: { mergedIntoLeadId: keep.id }, createdAt: now },
      ],
    })
    return { keepLeadId: keep.id, customerId: keep.customerId }
  })
}
